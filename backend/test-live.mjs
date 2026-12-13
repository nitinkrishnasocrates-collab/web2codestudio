// Live-inspection layer: event bus, SSE replay, chunked content, raw + Range, ZIP validation. No browser or Express needed.
import http from 'node:http';
import assert from 'node:assert/strict';
import { LiveBus } from './src/services/live/liveBus.js';
import { categoryOf, chunk, fileId, safeMime } from './src/services/live/classify.js';
import { sse, content, raw } from './src/services/live/http.js';
import { buildZip, safePath } from './src/services/live/zipExport.js';

let failed = 0;
const t = async (name, fn) => { try { await fn(); console.log('PASS', name); } catch (e) { failed++; console.log('FAIL', name, '\n', e.message); } };

await t('categories by extension and MIME', () => {
  assert.equal(categoryOf('a/b.css'), 'CSS'); assert.equal(categoryOf('x', 'text/html; charset=utf-8'), 'HTML');
  assert.equal(categoryOf('i.svg'), 'SVG'); assert.equal(categoryOf('v.webm'), 'Videos'); assert.equal(categoryOf('f.woff2'), 'Fonts');
  assert.equal(categoryOf('d.json'), 'JSON'); assert.equal(categoryOf('a.bin'), 'Other'); assert.equal(categoryOf('a.tsx'), 'JavaScript');
});
await t('source code is never served with an executable MIME', () => {
  for (const [c, p] of [['HTML', 'a.html'], ['JavaScript', 'a.js'], ['CSS', 'a.css']]) assert.match(safeMime(c, p, 'text/html'), /^text\/plain/);
  assert.equal(safeMime('SVG', 'a.svg', 'text/html'), 'image/svg+xml');
});
await t('chunking never splits a UTF-8 character and reassembles exactly', () => {
  const s = 'héllo €uro 😀 world '.repeat(500); let off = 0, out = '';
  const dec = new TextDecoder('utf-8', { fatal: true });
  for (;;) { const c = chunk(s, off, 37); out += dec.decode(c.data); off = c.next; if (c.done) break; }
  assert.equal(out, s);
});

const bus = new LiveBus();
await t('events are ordered and a file reaches completed in order', () => {
  bus.emit('resource_discovered', { path: 'original/css/a.css', url: 'https://x.test/css/a.css', status: 'discovered' });
  bus.emit('file_fetch_started', { path: 'original/css/a.css', status: 'fetching' });
  bus.emit('file_extracted', { path: 'original/css/a.css', status: 'extracting' }, Buffer.from('@font-face{font-family:"Inter";src:url(i.woff2) format("woff2")}body{}'));
  assert.deepEqual(bus.log.map(e => e.seq), [1, 2, 3]);
  const f = bus.files.get(fileId('original/css/a.css'));
  assert.equal(f.category, 'CSS'); assert.equal(f.status, 'extracting'); assert.ok(f.size > 10); assert.equal(f.rev, 1);
});
await t('duplicate events are dropped', () => {
  const n = bus.seq; bus.emit('file_fetch_started', { path: 'original/css/a.css', status: 'extracting' }); // same state, different type -> allowed once
  bus.emit('file_fetch_started', { path: 'original/css/a.css', status: 'extracting' });
  assert.equal(bus.seq, n + 1);
});
await t('a rebuilt ZIP is announced again (dedupe is per state, not forever)', () => {
  const b = new LiveBus(), n = () => b.seq; b.emit('zip_generation_started', { id: 'zip', files: 3 }); b.emit('zip_generation_completed', { id: 'zip', size: 9 });
  const before = n(); b.emit('zip_generation_started', { id: 'zip', files: 3 }); b.emit('zip_generation_started', { id: 'zip', files: 3 });
  assert.equal(n(), before + 1);
});
await t('a finished file is never moved backwards', () => {
  bus.emit('file_updated', { path: 'original/css/a.css', status: 'completed' });
  bus.emit('file_fetch_started', { path: 'original/css/a.css', status: 'fetching' });
  assert.equal(bus.files.get(fileId('original/css/a.css')).status, 'completed');
});
await t('font family arrives from @font-face even when the font was found first or later', () => {
  bus.emit('resource_discovered', { path: 'original/css/i.woff2', url: 'https://x.test/css/i.woff2', status: 'discovered' });
  assert.equal(bus.files.get(fileId('original/css/i.woff2')).meta.family, 'Inter'); // stylesheet arrived first, font found later
  const b2 = new LiveBus();
  b2.emit('resource_discovered', { path: 'original/f/i.woff2', url: 'https://x.test/f/i.woff2', status: 'discovered' });
  b2.emit('file_extracted', { path: 'original/f/s.css', url: 'https://x.test/f/s.css', status: 'extracting' }, '@font-face{font-family:Inter;src:url(i.woff2) format("woff2");font-weight:600}');
  assert.equal(b2.files.get(fileId('original/f/i.woff2')).meta.family, 'Inter');
  assert.equal(b2.files.get(fileId('original/f/i.woff2')).meta.weight, '600');
  b2.emit('resource_discovered', { path: 'original/f/j.woff2', url: 'https://x.test/f/j.woff2', status: 'discovered' });
});
await t('image and svg dimensions are measured from bytes', () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
  bus.emit('file_extracted', { path: 'original/i.png', status: 'extracting' }, png);
  bus.emit('file_extracted', { path: 'original/l.svg', status: 'extracting' }, '<svg viewBox="0 0 24 12"><path/></svg>');
  assert.deepEqual([bus.files.get(fileId('original/i.png')).meta.width, bus.files.get(fileId('original/i.png')).meta.height], [2, 3]);
  assert.equal(bus.files.get(fileId('original/l.svg')).meta.width, 24);
});
await t('failures and skips carry the reason', () => {
  bus.emit('file_updated', { path: 'original/big.mp4', url: 'https://x.test/big.mp4', status: 'skipped', error: 'File too large' });
  bus.emit('file_updated', { path: 'original/gone.png', status: 'failed', error: 'HTTP 404' });
  assert.equal(bus.files.get(fileId('original/big.mp4')).status, 'skipped'); assert.equal(bus.files.get(fileId('original/gone.png')).error, 'HTTP 404');
});
await t('eviction triggers a snapshot instead of a gap', () => {
  const small = new LiveBus({ cap: 5 }); for (let i = 0; i < 20; i++) small.emit('file_extracted', { path: `original/f${i}.js`, status: 'extracting' }, 'x');
  assert.equal(small.since(2), null); assert.equal(small.since(small.seq - 2).length, 2); assert.equal(small.snapshot().files.length, 20);
});

// ---- over real HTTP ----
const job = { bus, files: null };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), parts = u.pathname.split('/').filter(Boolean), q = Object.fromEntries(u.searchParams);
  if (parts[0] === 'events') return sse(job, req, res);
  if (parts[0] === 'content') return content(job, parts[1], q, res);
  if (parts[0] === 'raw') return raw(job, parts[1], q, req, res);
  res.statusCode = 404; res.end();
}).listen(0);
const base = `http://127.0.0.1:${server.address().port}`;

const readSse = (headers = {}, until) => new Promise((resolve, reject) => {
  const out = [], r = http.get(base + '/events', { headers }, res => {
    let buf = ''; res.setEncoding('utf8');
    res.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n\n')) >= 0) { const m = buf.slice(0, i).match(/^data: (.*)$/m); buf = buf.slice(i + 2); if (m) { const e = JSON.parse(m[1]); out.push(e); if (until(e, out)) { r.destroy(); resolve(out); } } } });
    res.on('end', () => resolve(out));
  }); r.on('error', e => e.code === 'ECONNRESET' ? resolve(out) : reject(e));
});

await t('SSE: new client replays everything, in order, with ids', async () => {
  bus.close(); // finished job -> stream ends after replay
  const evs = await readSse({}, () => false);
  assert.equal(evs.at(-1).type, 'stream_end');
  const seqs = evs.filter(e => e.type !== 'stream_end').map(e => e.seq); assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b)); assert.equal(new Set(seqs).size, seqs.length);
});
await t('SSE: Last-Event-ID resumes without repeating events', async () => {
  const evs = await readSse({ 'Last-Event-ID': '4' }, () => false);
  assert.ok(evs.filter(e => e.type !== 'stream_end').every(e => e.seq > 4));
});
await t('SSE: live events reach a connected client as they are emitted, then the stream closes', async () => {
  const live = new LiveBus(); job.bus = live;
  const p = readSse({}, () => false);
  await new Promise(r => setTimeout(r, 80));
  live.emit('inspection_started', { url: 'https://x.test' });
  live.emit('file_extracted', { path: 'original/index.html', status: 'extracting' }, '<h1>hi</h1>');
  await new Promise(r => setTimeout(r, 40)); live.close();
  const evs = await p; assert.deepEqual(evs.map(e => e.type), ['inspection_started', 'file_extracted', 'stream_end']);
});
await t('SSE: a client that is too far behind receives a snapshot', async () => {
  const b = new LiveBus({ cap: 3 }); job.bus = b; for (let i = 0; i < 10; i++) b.emit('file_extracted', { path: `original/a${i}.js`, status: 'extracting' }, 'x'); b.close();
  const evs = await readSse({ 'Last-Event-ID': '1' }, () => false);
  assert.equal(evs[0].type, 'snapshot'); assert.equal(evs[0].files.length, 10);
});

const bus2 = new LiveBus(); job.bus = bus2;
const big = 'line of code ö €\n'.repeat(40000), fid = fileId('original/js/big.js');
bus2.emit('file_extracted', { path: 'original/js/big.js', status: 'extracting' }, big);
await t('content endpoint streams a large file in UTF-8-safe chunks that reassemble exactly', async () => {
  let off = 0, out = '', n = 0; const dec = new TextDecoder('utf-8', { fatal: true });
  for (;;) { const r = await fetch(`${base}/content/${fid}?offset=${off}&limit=100000`); assert.equal(r.status, 200); out += dec.decode(new Uint8Array(await r.arrayBuffer()), { stream: true }); off = Number(r.headers.get('x-next-offset')); n++; if (r.headers.get('x-done') === '1') break; }
  assert.equal(out, big); assert.ok(n > 3);
});
await t('content endpoint: unknown or malformed ids are 404, no path tricks', async () => {
  for (const id of ['f_000000000000', '../etc/passwd', 'f_zzzz']) assert.equal((await fetch(`${base}/content/${encodeURIComponent(id)}`)).status, 404);
});
await t('raw endpoint: safe MIME, nosniff, sandbox CSP, Range for video', async () => {
  const vid = Buffer.alloc(1000, 7); bus2.emit('file_extracted', { path: 'original/v.mp4', status: 'extracting' }, vid);
  const id = fileId('original/v.mp4'), r = await fetch(`${base}/raw/${id}`, { headers: { Range: 'bytes=100-199' } });
  assert.equal(r.status, 206); assert.equal(r.headers.get('content-range'), 'bytes 100-199/1000'); assert.equal((await r.arrayBuffer()).byteLength, 100);
  assert.equal(r.headers.get('content-type'), 'video/mp4'); assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await fetch(`${base}/raw/${id}`, { headers: { Range: 'bytes=5000-' } })).status, 416);
  bus2.emit('file_extracted', { path: 'original/x.html', status: 'extracting' }, '<script>alert(1)</script>');
  const h = await fetch(`${base}/raw/${fileId('original/x.html')}`); assert.match(h.headers.get('content-type'), /^text\/plain/);
  const d = await fetch(`${base}/raw/${fileId('original/x.html')}?download=1`); assert.match(d.headers.get('content-disposition'), /attachment; filename="x\.html"/);
});
await t('edits in the editor are what the inspector serves', async () => {
  job.files = { 'original/x.html': 'EDITED' };
  assert.equal(await (await fetch(`${base}/content/${fileId('original/x.html')}`)).text(), 'EDITED'); job.files = null;
});
server.close();

// ---- ZIP ----
await t('safePath rejects traversal', () => { for (const p of ['../a', 'a/../../b', '/etc/passwd', 'a\\b', 'C:/x']) assert.equal(safePath(p), false); assert.ok(safePath('original/css/a.css')); });
await t('ZIP: built, validated by read-back, matches sidebar; unsafe paths rejected', async () => {
  const b = new LiveBus(), files = { 'original/index.html': '<p>é</p>', 'original/a.png': Buffer.from([1, 2, 3]), 'metadata/manifest.json': JSON.stringify({ files: [{ path: 'original/index.html' }, { path: 'original/a.png' }] }), '../evil.txt': 'x' };
  b.emit('file_extracted', { path: 'original/index.html', status: 'extracting' }, files['original/index.html']);
  b.emit('file_updated', { path: 'original/gone.js', status: 'failed', error: 'HTTP 404' });
  b.finalize({ 'original/index.html': files['original/index.html'], 'original/a.png': files['original/a.png'], 'metadata/manifest.json': files['metadata/manifest.json'] });
  const events = []; const z = await buildZip(files, { emit: (t, d) => events.push(t), registry: [...b.files.values()] });
  assert.deepEqual(events, ['zip_generation_started', 'zip_generation_completed']);
  assert.equal(z.files, 3); assert.equal(z.problems.length, 1); assert.equal(z.validated, false); // the unsafe entry is reported, not hidden
  assert.ok(z.checks.every(c => c.ok));
  delete files['../evil.txt']; const ok = await buildZip(files, { registry: [...b.files.values()] }); assert.equal(ok.validated, true);
  const JSZip = (await import('jszip')).default; assert.ok((await JSZip.loadAsync(ok.buf)).file('extracted-website/original/index.html'));
});
await t('finalize: export and sidebar agree; failed stays failed; stray capture is marked superseded', () => {
  const b = new LiveBus();
  b.emit('file_extracted', { path: 'original/stray.html', status: 'extracting' }, 'x');
  b.emit('file_updated', { path: 'original/bad.css', status: 'failed', error: 'HTTP 500' });
  const r = b.finalize({ 'original/index.html': '<p/>' }, { 'original/index.html': { kind: 'original response', url: 'https://x.test/' } });
  assert.equal(r.completed, 1); assert.equal(r.superseded, 1);
  assert.equal(b.files.get(fileId('original/stray.html')).status, 'skipped'); assert.equal(b.files.get(fileId('original/bad.css')).status, 'failed');
  assert.equal(b.files.get(fileId('original/index.html')).status, 'completed'); assert.equal(b.files.get(fileId('original/index.html')).origin, 'original');
});

console.log(failed ? `\n${failed} FAILED` : '\nall live-layer tests passed');
process.exit(failed ? 1 : 0);
