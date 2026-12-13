// Serves one captured site on its own local origin. Node built-ins only (also shipped in the ZIP).
import http from 'node:http';
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export async function startPreview(meta, read, mode = 'original', port = 0) {
  const missing = [];
  const server = http.createServer((req, res) => {
    if (!/^(127\.0\.0\.1|localhost)(:|$)/.test(req.headers.host || '')) return res.writeHead(403).end();
    const key = req.url;
    res.setHeader('Content-Security-Policy', "default-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval'; connect-src 'self'; form-action 'self'" + (mode === 'reconstructed' ? "; script-src 'none'" : ''));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (meta.redirects[key]) return res.writeHead(302, { Location: meta.redirects[key] }).end();
    const page = meta.routes[key], hit = page || meta.assets[key] || meta.assets[key.split('?')[0]];
    if (!hit) {
      const [p, q] = key.split('?'), alt = (p.endsWith('/') ? p.slice(0, -1) : p + '/') + (q ? '?' + q : '');
      if (meta.routes[alt]) return res.writeHead(302, { Location: alt }).end();
      missing.push(key);
      return res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html><h1>Page unavailable</h1><p>This route was not captured: <code>${key.replace(/[<>&"]/g, '')}</code></p>`);
    }
    let body = read((page ? mode + '/' : 'original/') + hit.file);
    if (body == null) return res.writeHead(404).end();
    if (/html|css/.test(hit.type)) {
      let t = String(body);
      for (const [abs, local] of meta.external) t = t.split(abs).join(local);
      for (const h of meta.hosts) t = t.replace(new RegExp(`(?:https?:)?//${esc(h)}(?:/|(?=["'?#)\\s]))`, 'g'), '/');
      t = t.replace(/\s(integrity|crossorigin)(=("[^"]*"|'[^']*'))?(?=[\s/>])/g, '');
      if (mode === 'reconstructed') t = t.replace(/href=(["'])\/?#!?\//g, 'href=$1/__hash/');
      body = t;
    }
    res.writeHead(200, { 'Content-Type': hit.type }).end(body);
  });
  await new Promise(r => server.listen(port, '127.0.0.1', r));
  return { server, missing, url: `http://127.0.0.1:${server.address().port}` };
}
