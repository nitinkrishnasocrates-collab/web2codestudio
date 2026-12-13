import http from 'node:http';
import assert from 'node:assert';
import { chromium } from 'playwright';
import { inspectSite } from './src/services/browserInspector.js';
import { startPreview } from './src/services/preview.js';
const names = ['/', '/about', '/projects/', '/projects/alpha', '/contact', ...Array.from({ length: 47 }, (_, i) => `/p/${i + 1}`)];
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const assetsMap = { '/s.css': ['text/css', '@import "/b.css"; h1{color:rgb(1,2,3)}'], '/b.css': ['text/css', 'body{background:url(/i.png)}'], '/i.png': ['image/png', png],
  '/a.js': ['text/javascript', "go.onclick=async()=>{const m=await import('/chunk.js');const d=await (await fetch('/d.json')).json();out.textContent=m.v+d.v};fetch('/d.json')"],
  '/chunk.js': ['text/javascript', "export const v='chunk-'"], '/d.json': ['application/json', '{"v":"json"}'] };
assetsMap['/a.js'][1] += ';const routes=[{path:"/hidden"}];\n//# sourceMappingURL=a.js.map';
assetsMap['/a.js.map'] = ['application/json', JSON.stringify({ sources: ['../src/App.jsx'], sourcesContent: ['export default 1;'] })];
const site = http.createServer((q, r) => {
  const send = (t, b) => r.writeHead(200, { 'content-type': t }).end(b), u = q.url, i = names.indexOf(u);
  if (assetsMap[u]) return send(...assetsMap[u]);
  if (u === '/hidden') return send('text/html', '<h1>/hidden</h1>');
  if (i < 0) return r.writeHead(404).end('no');
  const links = [...names.slice(0, 5), names[i + 1], i === 4 && '/missing'].filter(Boolean);
  send('text/html', `<title>${u}</title><link rel="stylesheet" href="/s.css"><h1>${u}</h1><img src="/i.png">${links.map(l => `<a id="l${l.replace(/\W/g, '_')}" href="${l}">${l}</a> `).join('')}<button id="go">go</button><p id="out"></p><script type="module" src="/a.js"></script>`);
});
await new Promise(r => site.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${site.address().port}`;
const files = await inspectSite(origin + '/', { direct: true });
site.closeAllConnections(); site.close(); // preview must work with the source offline
const meta = JSON.parse(files['metadata/routes.json']);
const pv = await startPreview(meta, f => files[f]);
const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined }), page = await b.newPage(), bad = [];
page.on('response', r => r.status() >= 400 && !r.url().endsWith('favicon.ico') && bad.push(r.url()));
page.on('request', r => r.url().startsWith(origin) && bad.push('leak ' + r.url()));
const at = async p => { await page.waitForURL(pv.url + p); assert.equal(await page.textContent('h1'), p); };
let fails = 0;
const t = async (n, fn) => { try { await fn(); console.log('PASS', n); } catch (e) { fails++; console.log('FAIL', n, e.message.split('\n')[0]); } };
await t(`captures all 53 pages (got ${Object.keys(meta.routes).length})`, () => assert.equal(Object.keys(meta.routes).length, 53));
await t('home', async () => { await page.goto(pv.url + '/'); await at('/'); });
for (const p of ['/about', '/projects/', '/projects/alpha', '/contact']) await t('click ' + p, async () => { await page.click('#l' + p.replace(/\W/g, '_')); await at(p); });
await t('back', async () => { await page.goBack(); await at('/projects/alpha'); });
await t('forward', async () => { await page.goForward(); await at('/contact'); });
await t('refresh nested route', async () => { await page.goto(pv.url + '/p/30'); await page.reload(); await at('/p/30'); });
await t('every route loads with CSS and image, no failures', async () => { for (const p of names) { await page.goto(pv.url + p, { waitUntil: 'load' }); await at(p); assert(await page.evaluate(() => document.images[0].naturalWidth === 1 && getComputedStyle(document.querySelector('h1')).color === 'rgb(1, 2, 3)'), p); } assert.deepEqual(bad, []); });
await t('JS: dynamic chunk and JSON', async () => { await page.click('#go'); await page.waitForFunction(() => out.textContent === 'chunk-json'); });
await t('missing page reported, not homepage', async () => { const r = await page.goto(pv.url + '/missing'); assert.equal(r.status(), 404); assert.equal(await page.textContent('h1'), 'Page unavailable'); assert(JSON.parse(files['metadata/inspection-report.json']).brokenPages.some(x => x.url.endsWith('/missing'))); });
await t('export files contain pages and assets', () => { const keys = Object.keys(files); for (const f of ['original/p/47/index.html', 'reconstructed/about/index.html', 'original/chunk.js', 'original/i.png', 'serve.mjs', 'preview.js']) assert(f in files, f); assert(keys.some(k => k.startsWith('original/d.json'))); });
await t('unlinked route found in bundle; source recovered', () => { assert(meta.routes['/hidden']); assert.equal(files['sources/src/App.jsx'], 'export default 1;'); });
await b.close(); pv.server.closeAllConnections(); pv.server.close();
console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
