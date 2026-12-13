// Tests for the intelligence modules (Phases 2-5): unit tests on synthetic input, then a real crawl of a local fixture.
import http from 'node:http';
import zlib from 'node:zlib';
import assert from 'node:assert';
import { inspectSite } from './src/services/browserInspector.js';
import { normColor, analyzeCss } from './src/services/intel/cssAnalyzer.js';
import { analyzeScript } from './src/services/intel/jsInspector.js';
import { detectTech } from './src/services/intel/techDetector.js';
import { classify } from './src/services/intel/assetCatalog.js';
import { securityHeaders } from './src/services/intel/seoAnalyzer.js';

let fails = 0;
const t = async (n, fn) => { try { await fn(); console.log('PASS', n); } catch (e) { fails++; console.log('FAIL', n, '-', e.message.split('\n')[0]); } };

// ---------- unit tests ----------
await t('css: colour normalisation (hex, rgb, hsl, names)', () => {
  assert.equal(normColor('#FFF'), '#ffffff'); assert.equal(normColor('rgb(1, 2, 3)'), '#010203');
  assert.equal(normColor('hsl(210 50% 40%)'), '#336699'); assert.equal(normColor('red'), '#ff0000'); assert.equal(normColor('transparent'), null);
});
await t('css: variables, breakpoints (em→px), keyframes, @font-face, malformed file does not crash', () => {
  const r = analyzeCss([{ name: 'a.css', origin: 'external', css: ':root{--a:#fff}@media (min-width:48em){a{color:red}}@keyframes k{to{opacity:1}}@font-face{font-family:X;src:url(/x.woff2)}' }, { name: 'bad.css', origin: 'external', css: 'a{color:' }]);
  assert.equal(r.variables[0].name, '--a'); assert.equal(r.responsive.breakpoints[0].px, '768px'); assert.deepEqual(r.animations.keyframes, ['k']);
  assert.equal(r.typography.fontFaces[0].src[0], '/x.woff2');
});
await t('js: AST finds fetch/XHR/axios endpoints, listeners, imports; ignores strings in comments', () => {
  const r = analyzeScript('// fetch("/api/comment")\nimport a from "./a.js";fetch("/api/u",{method:"post"});x.open("GET","/api/x");axios.get("/v1/z");b.addEventListener("click",f);import("./l.js")');
  const keys = r.endpoints.map(e => `${e.method} ${e.url}`);
  assert(keys.includes('POST /api/u') && keys.includes('GET /api/x') && keys.includes('GET /v1/z'), keys.join());
  assert(!keys.some(k => k.includes('comment'))); assert.deepEqual(r.listeners, ['click']); assert.deepEqual(r.imports, ['./a.js']); assert.deepEqual(r.dynamicImports, ['./l.js']);
  assert.equal(analyzeScript('function ((').parsed, false);
});
await t('tech: needs evidence; version from banner; weak signal alone is not reported', () => {
  const mk = (raw, found = new Map(), headers = {}) => detectTech({ pages: [{ final: 'https://x/', raw, dom: '', headers }], found });
  const r = mk('<div class="flex px-4">', new Map([['https://x/a.css', { type: 'stylesheet', body: '/*! tailwindcss v3.4.1 */ *{--tw-ring:0}' }]]));
  const tw = r.technologies.find(x => x.name === 'Tailwind CSS'); assert(tw && tw.version === '3.4.1' && tw.level === 'high' && tw.evidence.length >= 2);
  const weak = mk('<div class="flex px-4">'); assert(!weak.technologies.some(x => x.name === 'Tailwind CSS'), 'class pattern alone must not be reported'); assert(weak.possible.some(x => x.name === 'Tailwind CSS'));
  assert(!mk('<html><body>react is a word here</body></html>').technologies.some(x => x.name === 'React'));
  assert(mk('', new Map(), { server: 'nginx/1.24.0' }).technologies.some(x => x.name === 'Nginx' && x.version === '1.24.0'));
});
await t('assets: classification by content-type and extension', () => { assert.equal(classify('https://x/a.woff2'), 'font'); assert.equal(classify('https://x/a', 'image/png'), 'image'); assert.equal(classify('https://x/a.js', 'text/javascript'), null); });
await t('security headers: missing CSP/HSTS lowers the score, version disclosure flagged', () => {
  const bad = securityHeaders({ server: 'nginx/1.2' }), good = securityHeaders({ 'strict-transport-security': 'x', 'content-security-policy': "default-src 'self'; frame-ancestors 'none'", 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'permissions-policy': 'camera=()' });
  assert(bad.score < 60 && good.score === 100 && bad.versionDisclosure.length === 1);
});

// ---------- integration: crawl a real local site ----------
const png = (w, h, [r, g, b]) => { // minimal valid PNG
  const crc = zlib.crc32 ?? (buf => { let c, x = ~0; for (const v of buf) { c = (x ^ v) & 255; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; x = (x >>> 8) ^ c; } return ~x >>> 0; });
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]), c = Buffer.alloc(4); c.writeUInt32BE(crc(td) >>> 0); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.concat(Array.from({ length: h }, () => Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => [r, g, b]).flat())])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
};
const hero = png(4, 3, [200, 30, 30]), other = png(2, 2, [10, 10, 200]);
const assets = {
  '/style.css': ['text/css', '/*! Bootstrap v5.3.2 */\n:root{--brand:#336699}body{font-family:Inter,sans-serif;color:#222;background:url(/bg.png)}h1{font-size:2rem;color:var(--brand)}.row{display:grid;grid-template-columns:1fr 1fr}@media (max-width:768px){.row{display:block}}@keyframes fade{to{opacity:1}}'],
  '/jq.js': ['text/javascript', '/*! jQuery v3.6.0 | (c) OpenJS */\nwindow.jQuery=function(){};jQuery.fn={jquery:"3.6.0"};'],
  '/app.js': ['text/javascript', 'document.getElementById("f").addEventListener("submit",e=>{e.preventDefault();fetch("/api/save",{method:"POST"})});'],
  '/hero.png': ['image/png', hero], '/hero-copy.png': ['image/png', hero], '/bg.png': ['image/png', other], '/favicon.png': ['image/png', png(1, 1, [0, 200, 0])],
};
const page = (title, body, extra = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width"><meta name="generator" content="WordPress 6.4"><link rel="icon" href="/favicon.png"><link rel="stylesheet" href="/style.css">${extra}</head><body>${body}<script src="/jq.js"></script><script src="/app.js"></script><script>window.boot=function(){return fetch('/api/boot')};</script></body></html>`;
const site = http.createServer((q, r) => {
  const h = { server: 'nginx/1.24.0', 'x-powered-by': 'Express' }, u = q.url.split('?')[0];
  if (assets[u]) return r.writeHead(200, { ...h, 'content-type': assets[u][0] }).end(assets[u][1]);
  if (u === '/') return r.writeHead(200, { ...h, 'content-type': 'text/html' }).end(page('Home page of the demo shop', `<nav aria-label="Main"><a href="/about">About</a><a href="https://example.org/">Out</a></nav><h1>Welcome</h1><h1>Second</h1><img src="/hero.png" alt="Hero"><img src="/hero-copy.png"><img srcset="/bg.png 1x"><form id="f" action="/api/save" method="post"><label for="e">Email</label><input id="e" name="email" type="email" required><button>Send</button></form><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table><ul><li>x</li></ul>`, '<meta name="description" content="A demo shop used for testing the analyzers, with enough text to be a description."><script type="application/ld+json">{"@type":"Organization","name":"Demo"}</script>'));
  if (u === '/about') return r.writeHead(200, { ...h, 'content-type': 'text/html' }).end(page('Home page of the demo shop', '<h1>About</h1><p>short</p>'));
  r.writeHead(404).end('no');
});
await new Promise(r => site.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${site.address().port}`;
const files = await inspectSite(origin + '/', { direct: true, max: 10 });
site.closeAllConnections(); site.close();
if (process.env.DUMP_INTEL) { // used by the UI smoke test
  const fs = await import('node:fs'); fs.mkdirSync(process.env.DUMP_INTEL, { recursive: true });
  for (const [k, v] of Object.entries(files)) if (k.startsWith('metadata/intel/')) fs.writeFileSync(`${process.env.DUMP_INTEL}/${k.split('/').pop()}`, v);
  fs.writeFileSync(`${process.env.DUMP_INTEL}/hero.png`, files[Object.keys(files).find(k => k.endsWith('hero.png') && k.startsWith('original/'))]);
}
const J = n => JSON.parse(files[`metadata/intel/${n}.json`]);

await t('intel: all report files written and no module errors', () => {
  for (const n of ['html', 'css', 'javascript', 'assets', 'technologies', 'seo', 'summary']) assert(files[`metadata/intel/${n}.json`], n);
  assert.deepEqual(J('summary').errors, []);
});
await t('html: forms, tables, headings, nav, JSON-LD extracted', () => {
  const p = J('html').pages.find(x => x.url.endsWith('/'));
  assert.equal(p.forms.length, 1); assert.equal(p.forms[0].method, 'POST'); assert(p.forms[0].fields.find(f => f.name === 'email' && f.required && f.labelled));
  assert.equal(p.tables[0].rows, 2); assert.equal(p.headings.filter(h => h.level === 1).length, 2); assert.equal(p.navigation[0].links.length, 2);
  assert.equal(p.structuredData.jsonld[0].name, 'Demo'); assert.equal(p.links.externalCount, 1);
});
await t('css: palette, variable, breakpoint, keyframes, grid from the live crawl', () => {
  const c = J('css'); assert(c.palette.some(x => x.hex === '#336699')); assert(c.variables.some(v => v.name === '--brand'));
  assert(c.responsive.breakpoints.some(b => b.px === '768px')); assert(c.animations.keyframes.includes('fade')); assert(c.layout.gridDeclarations >= 1);
  assert(c.typography.families.some(f => f.family === 'Inter'));
});
await t('js: load order keeps document order; inline script found; POST /api/save endpoint from AST', () => {
  const j = J('javascript'), seq = j.loadOrder[0].scripts.map(s => s.kind === 'external' ? s.url.split('/').pop() : 'inline');
  assert.deepEqual(seq, ['jq.js', 'app.js', 'inline']);
  assert(j.endpoints.some(e => e.method === 'POST' && e.url === '/api/save')); assert(j.endpoints.some(e => e.url === '/api/boot'));
  assert(j.eventListeners.some(l => l.event === 'submit')); assert(files['extracted/inline-scripts/script-0.js'].includes('/api/boot'));
});
await t('assets: dimensions, sizes, roles, duplicate detection', () => {
  const a = J('assets'), by = n => a.assets.find(x => x.url.endsWith(n));
  assert.equal(by('/hero.png').width, 4); assert.equal(by('/hero.png').height, 3); assert(by('/hero.png').bytes > 0);
  assert(by('/favicon.png').roles.includes('favicon')); assert(by('/bg.png').roles.includes('css-reference'));
  assert.equal(a.duplicates.length, 1); assert.equal(a.duplicates[0].copies, 2); assert(a.duplicates[0].urls.some(u => u.endsWith('hero-copy.png')));
  assert(a.assets.every(x => x.file && files[x.file]), 'every asset points at a real exported file');
});
await t('tech: detects what has evidence and nothing else', () => {
  const names = J('technologies').technologies.map(x => x.name), by = n => J('technologies').technologies.find(x => x.name === n);
  for (const n of ['WordPress', 'Bootstrap', 'jQuery', 'Nginx', 'Express']) assert(names.includes(n), `${n} missing from ${names}`);
  assert.equal(by('Bootstrap').version, '5.3.2'); assert.equal(by('jQuery').version, '3.6.0'); assert(by('WordPress').evidence.length >= 1 && by('WordPress').evidence[0].resource);
  for (const n of ['React', 'Angular', 'Vue.js', 'Next.js', 'Shopify', 'Cloudflare']) assert(!names.includes(n), `${n} must not be claimed`);
});
await t('seo: missing alt, duplicate titles, h1 count, missing description, security headers', () => {
  const s = J('seo'), home = s.pages.find(p => p.url.endsWith('/') && !p.url.endsWith('about'));
  assert.equal(home.images.missingAlt, 2); assert.equal(home.h1Count, 2); assert(home.openGraph && home.issues.some(i => /Open Graph/.test(i.message)));
  assert.equal(s.duplicateTitles.length, 1); assert(s.pages.find(p => p.url.endsWith('/about')).issues.some(i => /meta description/.test(i.message)));
  assert(s.securityHeaders.results.find(r => r.header === 'Content-Security-Policy').present === false); assert(s.securityHeaders.versionDisclosure.length >= 1);
});
console.log(fails ? `${fails} FAILED` : 'all intel tests passed');
process.exit(fails ? 1 : 0);
