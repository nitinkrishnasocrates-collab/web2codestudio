import dns from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';
import ipaddr from 'ipaddr.js';

export async function resolvePublic(host) {
  const list = await dns.lookup(host.replace(/^\[|\]$/g, ''), { all: true });
  const ok = list.every(({ address }) => ipaddr.process(address).range() === 'unicast');
  if (!list.length || !ok) throw new Error('Private or local addresses are blocked');
  return list.sort((a, b) => a.family - b.family)[0].address; // IPv4 first: many PCs have no IPv6 route
}
export async function assertPublicUrl(raw) {
  let u; try { u = new URL(raw); } catch { throw new Error('Invalid URL'); }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw new Error('Use a plain http or https URL');
  await resolvePublic(u.hostname);
  return u.href;
}
// All browser traffic goes through here: each connection (including redirects) is
// resolved, checked, and made to the checked IP, which stops SSRF and DNS rebinding.
export async function startProxy() {
  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url);
      if (u.port && u.port !== '443') throw new Error('port');
      const up = http.request({ host: await resolvePublic(u.hostname), port: u.port || 80, path: u.pathname + u.search, method: req.method, headers: req.headers },
        r => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
      up.on('error', () => res.destroy());
      req.pipe(up);
    } catch { res.writeHead(403).end(); }
  });
  server.on('connect', async (req, client, head) => {
    client.on('error', () => {});
    try {
      const i = req.url.lastIndexOf(':'), port = Number(req.url.slice(i + 1));
      if (![80, 443].includes(port)) throw new Error('port');
      const up = net.connect(port, await resolvePublic(req.url.slice(0, i)), () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        up.write(head); up.pipe(client); client.pipe(up);
      });
      up.on('error', () => client.destroy());
      client.on('close', () => up.destroy());
    } catch { client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return server;
}
