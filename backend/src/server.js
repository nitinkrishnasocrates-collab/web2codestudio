import express from 'express';
import rateLimit from 'express-rate-limit';
import JSZip from 'jszip';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertPublicUrl } from './services/securityService.js';
import { inspectSource } from './services/sourceInspector.js';
import { inspectSite } from './services/browserInspector.js';
import { LiveBus } from './services/live/liveBus.js';
import { sse, content as liveContent, raw as liveRaw } from './services/live/http.js';
import { buildZip } from './services/live/zipExport.js';

const app = express(), jobs = new Map(), sources = new Map();
let inspecting = false;
app.set('trust proxy', 1);
const isText = p => /\.(html?|css|m?js|jsx|tsx?|vue|svelte|scss|json|map|md|svg|csv|xml|txt|bat)$/.test(p);
async function previews(job, files) {
  const meta = JSON.parse(files['metadata/routes.json']);
  // Preview is served through this Express app, so it also works on Render.
  job.preview = {
    original: `/api/jobs/${job.id}/preview/original`,
    reconstructed: `/api/jobs/${job.id}/preview/reconstructed`,
    start: meta.start,
    routes: Object.keys(meta.routes)
  };
}
// Build + validate the full export once, right after extraction; edits invalidate it and the next download rebuilds it.
async function makeZip(job) {
  const z = await buildZip(job.files, { emit: (t, d) => job.bus.emit(t, { id: 'zip', ...d }), registry: [...job.bus.files.values()] });
  job.zip = z.size < 250e6 ? z.buf : null; // very large archives are rebuilt on request instead of held in memory
  job.zipInfo = { size: z.size, files: z.files, validated: z.validated, checks: z.checks, problems: z.problems };
  return z;
}
let running = 0;
app.post('/api/inspect', rateLimit({ windowMs: 60000, limit: 6 }), express.json(), async (req, res) => {
  try {
    const url = await assertPublicUrl(req.body.url);
    if (running >= 2) return res.status(429).json({ error: 'The server is busy. Try again in a minute.' });
    const id = randomUUID(), bus = new LiveBus(), job = { id, state: 'running', done: 0, total: 1, current: url, bus };
    jobs.set(id, job);
    if (jobs.size > 5) {
      const [old, j] = jobs.entries().next().value;
      j.bus?.close();
      jobs.delete(old);
    }
    running++;
    const onEvent = (type, d, body) => {
      if (type === 'asset_preview_ready' && d.kind === 'screenshot') job.screenshot = body; // live preview image for the centre panel
      bus.emit(type, type === 'asset_preview_ready' ? { ...d, id: 'screenshot' } : d, type === 'asset_preview_ready' ? undefined : body);
    };
    inspectSite(url, { max: Math.min(Math.max(Number(req.body.max) || 100, 1), 20000), depth: Math.min(Math.max(Number(req.body.depth ?? 50), 0), 1000), cancelled: () => job.cancelled, staticSnapshot: !!req.body.staticSnapshot, onEvent }, p => { Object.assign(job, p); bus.emit('progress', { id: 'progress', ...p }); })
      .then(async files => {
        await previews(job, files);
        Object.assign(job, { files, state: 'done' });
        // make the sidebar match the export exactly, then package and validate the ZIP
        const kinds = Object.fromEntries(JSON.parse(files['metadata/manifest.json']).files.map(f => [f.path, f]));
        bus.finalize(files, kinds);
        const all = [...bus.files.values()], count = st => all.filter(f => f.status === st).length;
        bus.summary = { files: count('completed'), failed: count('failed'), skipped: count('skipped'), bytes: all.reduce((n, f) => n + (f.status === 'completed' ? f.size || 0 : 0), 0), pages: job.preview.routes.length, stoppedByUser: !!job.cancelled };
        bus.emit('extraction_completed', { id: 'extraction', ...bus.summary });
        await makeZip(job).catch(e => bus.emit('zip_generation_failed', { id: 'zip', error: e.message.split('\n')[0] }));
      })
      .catch(e => { Object.assign(job, { state: 'error', error: e.message.split('\n')[0] }); bus.emit('extraction_failed', { id: 'extraction', error: job.error }); })
      .finally(() => { running--; bus.close(); });
    res.json({ id });
  } catch (e) { res.status(400).json({ error: e.message.split('\n')[0] }); }
});
app.post('/api/jobs/:id/cancel', (req, res) => {
  const j = jobs.get(req.params.id);
  if (!j) return res.sendStatus(404);
  j.cancelled = true; res.sendStatus(204);
});
app.get('/api/jobs/:id/status', (req, res) => {
  const j = jobs.get(req.params.id);
  if (!j) return res.sendStatus(404);
  const { files, servers, bus, zip, screenshot, ...s } = j;
  const info = files ? Object.fromEntries(JSON.parse(files['metadata/manifest.json']).files.map(f => [f.path, f])) : {};
  let budget = 40e6; // large crawls: send small files inline, the rest on demand via /text
  res.json({ ...s, files: files && Object.entries(files).map(([p, c]) => {
    const len = Buffer.byteLength(c), inline = isText(p) && len < 300e3 && (budget -= len) > 0;
    return { ...info[p], missing: undefined, path: p, size: len, text: inline ? String(c) : null, lazy: isText(p) && !inline };
  }) });
});

// Same-origin website preview. Unlike the old 127.0.0.1 preview servers,
// this route is reachable from Render and other hosted deployments.
app.get('/api/jobs/:id/preview/:mode/*', (req, res) => {
  const job = jobs.get(req.params.id);
  const mode = req.params.mode;
  if (!job?.files || !['original', 'reconstructed'].includes(mode)) return res.sendStatus(404);
  let meta;
  try { meta = JSON.parse(job.files['metadata/routes.json']); }
  catch { return res.status(500).send('Preview route metadata is unavailable.'); }

  const prefix = `/api/jobs/${req.params.id}/preview/${mode}`;
  const tail = req.params[0] || '';
  const key = '/' + tail.replace(/^\/+/, '') + (req.url.includes('?') ? '?' + req.url.split('?').slice(1).join('?') : '');
  if (meta.redirects?.[key]) return res.redirect(302, prefix + meta.redirects[key]);

  const page = meta.routes?.[key];
  const hit = page || meta.assets?.[key] || meta.assets?.[key.split('?')[0]];
  if (!hit) {
    const [pathname, query] = key.split('?');
    const altPath = pathname.endsWith('/') ? pathname.slice(0, -1) : pathname + '/';
    const alt = altPath + (query ? '?' + query : '');
    if (meta.routes?.[alt]) return res.redirect(302, prefix + alt);
    return res.status(404).type('html').send(`<!doctype html><h1>Page unavailable</h1><p>This route was not captured: ${pathname.replace(/[<>&"]/g, '')}</p>`);
  }

  const storedPath = (page ? mode + '/' : 'original/') + hit.file;
  let body = job.files[storedPath];
  if (body == null) return res.sendStatus(404);

  if (/html|css/i.test(hit.type || '')) {
    let content = String(body);
    for (const [absolute, local] of (meta.external || [])) content = content.split(absolute).join(prefix + local);
    for (const host of (meta.hosts || [])) {
      const escaped = host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      content = content.replace(new RegExp(`(?:https?:)?//${escaped}(?:/|(?=["'?#)\\s]))`, 'g'), prefix + '/');
    }
    // Rebase root-relative page and asset references into this job's preview namespace.
    content = content.replace(/(\b(?:href|src|action|poster|data|xlink:href)\s*=\s*)(["'])\/(?!\/)/gi, `$1$2${prefix}/`);
    content = content.replace(/url\(\s*(["']?)\/(?!\/)/gi, `url($1${prefix}/`);
    content = content.replace(/\s(integrity|crossorigin)(=("[^"]*"|'[^']*'))?(?=[\s/>])/g, '');
    if (mode === 'reconstructed') content = content.replace(/href=(["'])\/?#!?\//g, `href=$1${prefix}/__hash/`);
    body = content;
  }
  res.set({
    'Content-Security-Policy': "default-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval'; connect-src 'self'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store'
  });
  res.type(hit.type || 'application/octet-stream').send(body);
});

app.get('/api/jobs/:id/text/*', (req, res) => {
  const files = jobs.get(req.params.id)?.files, p = req.params[0];
  if (!files || !Object.hasOwn(files, p) || !isText(p)) return res.sendStatus(404);
  res.type('text/plain').send(String(files[p]));
});
app.put('/api/jobs/:id/file', express.json({ limit: '15mb' }), (req, res) => {
  const files = jobs.get(req.params.id)?.files, { path: p, text } = req.body;
  if (!files || !Object.hasOwn(files, p) || typeof text !== 'string') return res.sendStatus(404);
  files[p] = text; jobs.get(req.params.id).zip = null; res.sendStatus(204); // the cached ZIP no longer matches
});
app.get('/api/jobs/:id/files/*', (req, res) => {
  const files = jobs.get(req.params.id)?.files, p = req.params[0];
  if (!files || !Object.hasOwn(files, p)) return res.sendStatus(404);
  res.set({ 'Content-Security-Policy': "sandbox; script-src 'none'", 'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff' });
  res.type(path.extname(p) || 'bin').send(files[p]);
});
// ---- live inspection (SSE + incremental content) ----
const liveJob = (req, res) => { const j = jobs.get(req.params.id); if (!j) res.sendStatus(404); return j; };
app.get('/api/jobs/:id/events', (req, res) => { const j = liveJob(req, res); if (j) sse(j, req, res); });
app.get('/api/jobs/:id/live/:fid', (req, res) => { const j = liveJob(req, res); if (j) liveContent(j, req.params.fid, req.query, res); });
app.get('/api/jobs/:id/live/:fid/raw', (req, res) => { const j = liveJob(req, res); if (j) liveRaw(j, req.params.fid, req.query, req, res); });
app.get('/api/jobs/:id/snapshot', (req, res) => { const j = liveJob(req, res); if (j) res.json({ ...j.bus.snapshot(), state: j.state, zip: j.zipInfo ?? null }); });
app.get('/api/jobs/:id/screenshot', (req, res) => {
  const j = jobs.get(req.params.id);
  if (!j?.screenshot) return res.sendStatus(404);
  res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).send(j.screenshot);
});
// Bulk export of every catalogued asset (images, fonts, media, documents), organised by kind
app.get('/api/jobs/:id/assets.zip', async (req, res) => {
  const files = jobs.get(req.params.id)?.files;
  if (!files?.['metadata/intel/assets.json']) return res.sendStatus(404);
  try {
    const zip = new JSZip(), seen = new Set();
    for (const a of JSON.parse(files['metadata/intel/assets.json']).assets || []) {
      if (!a.file || !Object.hasOwn(files, a.file)) continue;
      let name = `${a.kind}s/${a.file.split('/').pop()}`;
      for (let n = 1; seen.has(name); n++) name = `${a.kind}s/${n}-${a.file.split('/').pop()}`;
      seen.add(name); zip.file(`assets/${name}`, files[a.file]);
    }
    res.attachment('assets.zip').send(await zip.generateAsync({ type: 'nodebuffer' }));
  } catch { res.status(500).send('ZIP creation failed'); }
});
app.get('/api/jobs/:id/zip', async (req, res) => {
  const job = jobs.get(req.params.id), files = job?.files;
  if (!files) return res.sendStatus(404);
  try {
    const prefix = typeof req.query.prefix === 'string' ? req.query.prefix : '';
    if (!prefix) { // the full export: serve the validated archive built after extraction, rebuild it if edits invalidated it
      const buf = job.zip ?? (await makeZip(job)).buf;
      return void res.attachment('extracted-website.zip').send(buf);
    }
    const z = await buildZip(files, { prefix, emit: () => {} });
    res.attachment('extracted-website.zip').send(z.buf);
  } catch { res.status(500).send('ZIP creation failed'); }
});
app.post('/api/source', rateLimit({ windowMs: 60000, limit: 6 }), express.raw({ type: 'application/zip', limit: '50mb' }), async (req, res) => {
  if (inspecting) return res.status(429).json({ error: 'Another project is being inspected. Try again shortly.' });
  inspecting = true;
  try {
    if (!Buffer.isBuffer(req.body)) throw new Error('Upload a ZIP file');
    const { report, zip } = await inspectSource(req.body), id = randomUUID();
    sources.set(id, zip);
    if (sources.size > 3) sources.delete(sources.keys().next().value);
    res.json({ id, report });
  } catch (e) { res.status(400).json({ error: e.message.split('\n')[0] }); }
  finally { inspecting = false; }
});
app.get('/api/source/:id/zip', (req, res) => {
  const zip = sources.get(req.params.id);
  if (!zip) return res.status(404).send('This export has expired. Upload the project again.');
  res.attachment('inspected-project.zip').send(zip);
});
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../frontend/dist');
app.use(express.static(dist));
app.get('*', (req, res) => res.sendFile(path.join(dist, 'index.html'), e => e && res.status(404).send('Build the frontend first: npm --prefix frontend run build')));
const port = process.env.PORT || 4000;
app.listen(port, process.env.PORT ? '0.0.0.0' : '127.0.0.1', () => console.log(`Web2Code Studio running on http://localhost:${port}`));
