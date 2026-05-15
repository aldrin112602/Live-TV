/**
 * IPTV CORS Proxy Server
 * Usage: node proxy.js
 * Then open iptv-player.html in your browser
 */

const http = require('http');
const https = require('https');
const url = require('url');

const PORT = 8765;

const server = http.createServer((req, res) => {
  // CORS headers — allow everything from localhost
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // Health check
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', port: PORT }));
    return;
  }

  // Extract target URL from query param: /proxy?url=https://...
  const parsed = url.parse(req.url, true);
  const target = parsed.query.url;

  if (!target) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Missing ?url= parameter' }));
    return;
  }

  let targetUrl;
  try {
    targetUrl = new URL(decodeURIComponent(target));
  } catch (e) {
    res.writeHead(400);
    res.end('Invalid URL');
    return;
  }

  console.log(`[proxy] → ${targetUrl.href}`);

  const isHttps = targetUrl.protocol === 'https:';
  const lib = isHttps ? https : http;

  const options = {
    hostname: targetUrl.hostname,
    port: targetUrl.port || (isHttps ? 443 : 80),
    path: targetUrl.pathname + (targetUrl.search || ''),
    method: req.method,
    headers: {
      'User-Agent': req.headers['user-agent'] || 'Mozilla/5.0',
      'Accept': '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
      // Forward range requests (important for seeking)
      ...(req.headers['range'] ? { 'Range': req.headers['range'] } : {}),
      // Some streams need a Referer
      'Referer': targetUrl.origin + '/',
    },
    timeout: 15000,
  };

  const proxyReq = lib.request(options, (proxyRes) => {
    // Re-write Location headers in redirects to go through proxy
    const headers = { ...proxyRes.headers };
    delete headers['access-control-allow-origin'];
    delete headers['access-control-allow-credentials'];

    if (headers.location) {
      const absLocation = headers.location.startsWith('http')
        ? headers.location
        : `${targetUrl.origin}${headers.location}`;
      headers.location = `http://localhost:${PORT}/proxy?url=${encodeURIComponent(absLocation)}`;
    }

    // Re-write m3u8 playlists so segment URLs also go through proxy
    const contentType = proxyRes.headers['content-type'] || '';
    const isM3U8 = contentType.includes('mpegurl') ||
                   contentType.includes('x-mpegURL') ||
                   targetUrl.pathname.endsWith('.m3u8') ||
                   targetUrl.pathname.endsWith('.m3u');

    if (isM3U8) {
      let body = '';
      proxyRes.setEncoding('utf8');
      proxyRes.on('data', chunk => body += chunk);
      proxyRes.on('end', () => {
        // Rewrite segment and sub-playlist URLs
        const rewritten = rewriteM3U8(body, targetUrl);
        res.writeHead(proxyRes.statusCode, {
          ...headers,
          'Content-Type': 'application/vnd.apple.mpegurl',
          'Access-Control-Allow-Origin': '*',
          'Content-Length': Buffer.byteLength(rewritten),
        });
        res.end(rewritten);
      });
    } else {
      res.writeHead(proxyRes.statusCode, {
        ...headers,
        'Access-Control-Allow-Origin': '*',
      });
      proxyRes.pipe(res);
    }
  });

  proxyReq.on('error', (e) => {
    console.error(`[proxy] error: ${e.message}`);
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ error: e.message }));
    }
  });

  proxyReq.on('timeout', () => {
    proxyReq.destroy();
    if (!res.headersSent) {
      res.writeHead(504, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ error: 'Upstream timeout' }));
    }
  });

  req.pipe(proxyReq);
});

/**
 * Rewrites all URLs in an M3U8 playlist to go through this proxy.
 * Handles relative paths, absolute paths, and full URLs.
 */
function rewriteM3U8(content, baseUrl) {
  const base = baseUrl.href.substring(0, baseUrl.href.lastIndexOf('/') + 1);
  const origin = baseUrl.origin;

  return content.split('\n').map(line => {
    const trimmed = line.trim();

    // Skip empty lines and comment lines (except URI= attributes)
    if (!trimmed || (trimmed.startsWith('#') && !trimmed.includes('URI="'))) {
      // But rewrite URI="..." inside tags like #EXT-X-KEY
      return line.replace(/URI="([^"]+)"/g, (match, uri) => {
        return `URI="${proxyUrl(resolveUrl(uri, base, origin))}"`;
      });
    }

    // Non-comment lines are segment URLs or sub-playlist URLs
    if (!trimmed.startsWith('#')) {
      return proxyUrl(resolveUrl(trimmed, base, origin));
    }

    return line;
  }).join('\n');
}

function resolveUrl(u, base, origin) {
  if (u.startsWith('http://') || u.startsWith('https://')) return u;
  if (u.startsWith('//')) return 'https:' + u;
  if (u.startsWith('/')) return origin + u;
  return base + u;
}

function proxyUrl(u) {
  return `http://localhost:${PORT}/proxy?url=${encodeURIComponent(u)}`;
}

server.listen(PORT, '127.0.0.1', () => {
  console.log('');
  console.log('  ╔══════════════════════════════════════╗');
  console.log('  ║       IPTV CORS Proxy Server         ║');
  console.log(`  ║   Running on http://localhost:${PORT}   ║`);
  console.log('  ╠══════════════════════════════════════╣');
  console.log('  ║  1. Keep this terminal open          ║');
  console.log('  ║  2. Open iptv-player.html            ║');
  console.log('  ║  3. Toggle proxy ON in the player    ║');
  console.log('  ╚══════════════════════════════════════╝');
  console.log('');
});