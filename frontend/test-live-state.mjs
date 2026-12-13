import assert from 'node:assert/strict';
import { createState, applyEvent, summarize, buildRows, windowRows, counterpartPath } from './src/live/liveState.js';
const f = (seq, extra) => ({ type: 'file_extracted', seq, id: 'f_' + extra.path, name: extra.path.split('/').pop(), category: 'CSS', status: 'extracting', rev: 1, ...extra });
let n = 0; const t = (name, fn) => { fn(); console.log('PASS', name); n++; };
t('events apply in order, replays and duplicates are ignored', () => {
  const st = createState();
  assert.equal(applyEvent(st, f(1, { path: 'original/a.css' })), true);
  assert.equal(applyEvent(st, f(1, { path: 'original/a.css', status: 'failed' })), false);
  assert.equal(applyEvent(st, f(2, { path: 'original/a.css', status: 'completed' })), true);
  assert.equal(st.files.size, 1); assert.equal([...st.files.values()][0].status, 'completed');
});
t('a missed event is detected as a gap', () => { const st = createState(); applyEvent(st, f(1, { path: 'a.css' })); assert.equal(applyEvent(st, f(4, { path: 'b.css' })), 'gap'); });
t('snapshot replaces the table and resets the sequence', () => {
  const st = createState(); applyEvent(st, { type: 'snapshot', seq: 40, files: [f(0, { path: 'x/a.js', category: 'JavaScript' })] });
  assert.equal(st.lastSeq, 40); assert.equal(applyEvent(st, f(41, { path: 'x/b.js', category: 'JavaScript' })), true); assert.equal(st.files.size, 2);
});
t('older revision never overwrites newer content metadata', () => {
  const st = createState(); applyEvent(st, f(1, { path: 'p/i.html', rev: 3, size: 30 })); applyEvent(st, f(2, { path: 'p/i.html', rev: 2, size: 20 }));
  assert.equal([...st.files.values()][0].size, 30);
});
t('zip and summary events update state', () => {
  const st = createState();
  applyEvent(st, { type: 'zip_generation_started', seq: 1, files: 9 }); assert.equal(st.zip.phase, 'building');
  applyEvent(st, { type: 'zip_generation_completed', seq: 2, size: 5, files: 9, validated: true, checks: [] }); assert.equal(st.zip.validated, true);
  applyEvent(st, { type: 'extraction_failed', seq: 3, error: 'boom' }); assert.equal(st.error, 'boom');
});
t('summarize counts only files that were actually retrieved', () => {
  const st = createState();
  applyEvent(st, f(1, { path: 'a/a.css', size: 100, status: 'completed' })); applyEvent(st, f(2, { path: 'a/b.css', status: 'failed' })); applyEvent(st, f(3, { path: 'a/c.png', category: 'Images', size: 50, status: 'fetching' }));
  const s = summarize(st.files); assert.equal(s.cat.CSS, 1); assert.equal(s.cat.Images, 1); assert.equal(s.bytes, 150); assert.equal(s.active, 1); assert.equal(s.status.failed, 1);
});
t('rows group by category, filter, collapse and problems-only', () => {
  const st = createState();
  applyEvent(st, f(1, { path: 'original/s.css', status: 'completed' })); applyEvent(st, f(2, { path: 'original/h.png', category: 'Images', status: 'failed' }));
  assert.deepEqual(buildRows(st.files).map(r => r.kind + ':' + (r.cat || r.file.name)), ['cat:CSS', 'file:s.css', 'cat:Images', 'file:h.png']);
  assert.equal(buildRows(st.files, { collapsed: new Set(['CSS']) }).length, 3); assert.equal(buildRows(st.files, { only: 'problems' }).length, 2); assert.equal(buildRows(st.files, { query: 'nomatch' }).length, 0);
});
t('virtual window renders only the visible slice of a huge tree', () => {
  const w = windowRows(50000, 28 * 20000, 560, 28, 8); assert.ok(w.end - w.start < 60); assert.equal(w.padTop + (w.end - w.start) * 28 + w.padBottom, 50000 * 28);
  assert.deepEqual(windowRows(5, 0, 560), { start: 0, end: 5, padTop: 0, padBottom: 0 });
});
t('original/reconstructed counterpart', () => { assert.equal(counterpartPath('original/a/index.html'), 'reconstructed/a/index.html'); assert.equal(counterpartPath('readable/a.js'), null); });
const big = createState(), t0 = performance.now(); for (let i = 1; i <= 20000; i++) applyEvent(big, f(i, { path: `original/f${i}.js`, category: 'JavaScript', status: 'completed', size: 10 })); const rows = buildRows(big.files);
console.log(`20,000 files: apply+group in ${Math.round(performance.now() - t0)} ms`);
console.log(`all ${n} state tests passed`);
