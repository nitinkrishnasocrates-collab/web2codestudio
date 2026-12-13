// Pure state logic for the live inspector (no React, no DOM) so it can be unit-tested in plain Node.
export const CATS = ['HTML', 'CSS', 'JavaScript', 'Images', 'Videos', 'SVG', 'Fonts', 'JSON', 'Other'];
export const TERMINAL = new Set(['completed', 'failed', 'skipped']);
export const STATUS_LABEL = { discovered: 'Discovered', fetching: 'Fetching', extracting: 'Extracting', processing: 'Processing', completed: 'Completed', failed: 'Failed', skipped: 'Skipped' };

export const createState = () => ({ lastSeq: 0, files: new Map(), connected: false, ended: false, progress: null, summary: null, zip: null, error: null, screenshot: 0, pagesQueued: 0, pagesDone: 0, started: null, log: [] });

// Apply one server event. Returns true (changed), false (duplicate/old, ignored) or 'gap' (events were missed: resync from a snapshot).
export function applyEvent(st, ev) {
  if (ev.type === 'snapshot') {
    st.files = new Map(ev.files.map(f => [f.id, f])); st.lastSeq = ev.seq; if (ev.summary && Object.keys(ev.summary).length) st.summary = ev.summary;
    return true;
  }
  if (typeof ev.seq !== 'number' || ev.seq <= st.lastSeq) return false; // duplicate or replayed event
  if (ev.seq > st.lastSeq + 1) { st.lastSeq = ev.seq; applyBody(st, ev); return 'gap'; }
  st.lastSeq = ev.seq; applyBody(st, ev);
  return true;
}
function applyBody(st, ev) {
  if (ev.path != null && ev.id) {
    const prev = st.files.get(ev.id);
    if (!prev || ev.rev >= (prev.rev ?? 0)) st.files.set(ev.id, { ...prev, ...strip(ev) });
  }
  switch (ev.type) {
    case 'inspection_started': st.started = { url: ev.url, max: ev.max, depth: ev.depth }; break;
    case 'page_discovered': ev.queued ? st.pagesQueued++ : st.pagesDone++; break;
    case 'progress': st.progress = { done: ev.done, total: ev.total, discovered: ev.discovered, current: ev.current }; break;
    case 'asset_preview_ready': if (ev.kind === 'screenshot') st.screenshot = ev.seq; break;
    case 'extraction_completed': st.summary = { files: ev.files, failed: ev.failed, skipped: ev.skipped, bytes: ev.bytes, pages: ev.pages, stoppedByUser: ev.stoppedByUser }; break;
    case 'extraction_failed': st.error = ev.error; break;
    case 'zip_generation_started': st.zip = { phase: 'building', files: ev.files }; break;
    case 'zip_generation_completed': st.zip = { phase: 'ready', size: ev.size, files: ev.files, validated: ev.validated, checks: ev.checks || [], problems: ev.problems || [] }; break;
    case 'zip_generation_failed': st.zip = { phase: 'failed', error: ev.error }; break;
    case 'stream_end': st.ended = true; break;
  }
}
const strip = ({ type, ts, seq, ...f }) => f;

// Counters for the dashboard: per category, per status, total bytes
export function summarize(files) {
  const cat = Object.fromEntries(CATS.map(c => [c, 0])), status = { discovered: 0, fetching: 0, extracting: 0, processing: 0, completed: 0, failed: 0, skipped: 0 };
  let bytes = 0, active = 0;
  for (const f of files.values()) {
    if (f.status !== 'skipped' && f.status !== 'failed') cat[f.category] = (cat[f.category] || 0) + 1;
    status[f.status] = (status[f.status] || 0) + 1;
    if (f.status !== 'failed' && f.status !== 'skipped') bytes += f.size || 0;
    if (!TERMINAL.has(f.status)) active++;
  }
  return { cat, status, bytes, active, total: files.size };
}

// Tree rows: category headers followed by their (filtered, sorted) files unless the category is collapsed.
export function buildRows(files, { query = '', only = 'all', collapsed = new Set() } = {}) {
  const q = query.trim().toLowerCase(), groups = Object.fromEntries(CATS.map(c => [c, []]));
  for (const f of files.values()) {
    if (only === 'problems' && f.status !== 'failed' && f.status !== 'skipped') continue;
    if (only === 'active' && TERMINAL.has(f.status)) continue;
    if (q && !f.path.toLowerCase().includes(q) && !(f.url || '').toLowerCase().includes(q)) continue;
    (groups[f.category] || groups.Other).push(f);
  }
  const rows = [];
  for (const c of CATS) {
    const list = groups[c]; if (!list.length) continue;
    list.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
    rows.push({ kind: 'cat', key: 'c:' + c, cat: c, count: list.length, open: !collapsed.has(c) });
    if (!collapsed.has(c)) for (const f of list) rows.push({ kind: 'file', key: f.id, file: f });
  }
  return rows;
}

// Which slice of `rows` to render for a scroll position (virtualisation)
export function windowRows(count, scrollTop, height, rowH = 28, overscan = 8) {
  const start = Math.max(0, Math.floor(scrollTop / rowH) - overscan), end = Math.min(count, Math.ceil((scrollTop + height) / rowH) + overscan);
  return { start, end, padTop: start * rowH, padBottom: Math.max(0, (count - end) * rowH) };
}

export const fmtBytes = n => n == null ? '–' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;
export const counterpartPath = p => p.startsWith('original/') ? 'reconstructed/' + p.slice(9) : p.startsWith('reconstructed/') ? 'original/' + p.slice(14) : null;
