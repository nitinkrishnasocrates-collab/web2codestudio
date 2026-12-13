// Plain Node (req, res) handlers, so they work under Express and under a bare http server (tests).
import { chunk, isFileId, safeMime } from './classify.js';

const bodyOf = (job, f) => (job.files && Object.hasOwn(job.files, f.path) ? job.files[f.path] : job.bus.body(f.id)); // edits made in the editor win
const send = (res, code, text) => { res.statusCode = code; res.end(text); };

export function sse(job, req, res) {
  const { bus } = job;
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  const write = e => res.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`);
  const last = Number(req.headers['last-event-id'] ?? new URL(req.url, 'http://x').searchParams.get('since') ?? 0) || 0;
  res.write('retry: 1500\n\n');
  // Replay and subscribe happen in the same synchronous turn, so no event can fall between them.
  const past = bus.since(last);
  if (past === null) { const snap = bus.snapshot(); write({ type: 'snapshot', seq: snap.seq, files: snap.files, summary: snap.summary }); } // too far behind: send the file table, not a partial history
  else past.forEach(write);
  if (bus.closed) { if (!past?.some(e => e.type === 'stream_end')) write({ type: 'stream_end', seq: bus.seq }); return res.end(); }
  const unsub = bus.subscribe(e => { write(e); if (e.type === 'stream_end') res.end(); });
  const beat = setInterval(() => res.write(': keep-alive\n\n'), 15000);
  req.on('close', () => { clearInterval(beat); unsub(); });
}

// GET /live/:fid?offset=&limit=  -> one UTF-8-safe slice of a file, so large files stream into the editor piece by piece
export function content(job, fid, query, res) {
  const f = isFileId(fid) && job.bus.files.get(fid), body = f && bodyOf(job, f);
  if (!f || body == null) return send(res, 404, 'No content yet');
  const c = chunk(body, Number(query.offset), Math.min(Number(query.limit) || 262144, 2e6));
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Total-Size': c.total, 'X-Next-Offset': c.next, 'X-Done': c.done ? '1' : '0', 'X-Rev': f.rev, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
  res.end(c.data);
}

// GET /live/:fid/raw  -> whole file with a safe MIME type and Range support (video seeking)
export function raw(job, fid, query, req, res) {
  const f = isFileId(fid) && job.bus.files.get(fid), body = f && bodyOf(job, f);
  if (!f || body == null) return send(res, 404, 'No content yet');
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body)), headers = {
    'Content-Type': safeMime(f.category, f.path, f.ct), 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "sandbox; script-src 'none'", 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store',
  };
  if (query.download) headers['Content-Disposition'] = `attachment; filename="${f.name.replace(/[^\w.@~-]/g, '_')}"`;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    let a = m[1] ? Number(m[1]) : Math.max(buf.length - Number(m[2]), 0), b = m[1] && m[2] ? Number(m[2]) : buf.length - 1;
    b = Math.min(b, buf.length - 1);
    if (a > b || a >= buf.length) { res.writeHead(416, { 'Content-Range': `bytes */${buf.length}` }); return res.end(); }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${a}-${b}/${buf.length}`, 'Content-Length': b - a + 1 });
    return res.end(buf.subarray(a, b + 1));
  }
  res.writeHead(200, { ...headers, 'Content-Length': buf.length });
  res.end(buf);
}
