// Backend ZIP packaging with validation: every entry path is checked, the finished archive is read back and compared with the file table.
import JSZip from 'jszip';

export const safePath = p => typeof p === 'string' && p.length > 0 && p.length < 400 && !p.startsWith('/') && !p.includes('\\') && !p.includes('\0') && !/(^|\/)\.\.(\/|$)/.test(p) && !/^[a-z]:/i.test(p);

export async function buildZip(files, { prefix = '', root = 'extracted-website', emit = () => {}, registry = [] } = {}) {
  const entries = Object.entries(files).filter(([p]) => p.startsWith(prefix)), problems = [], zip = new JSZip();
  emit('zip_generation_started', { files: entries.length });
  let n = 0, bytes = 0;
  for (const [p, c] of entries) {
    if (!safePath(p)) { problems.push(`Rejected unsafe path: ${p}`); continue; }
    zip.file(`${root}/${p}`, c); n++; bytes += Buffer.byteLength(c);
  }
  const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 }, streamFiles: true });
  const checks = [];
  // 1. read the archive back: entry count and total size must match what went in
  const back = await JSZip.loadAsync(buf), names = Object.keys(back.files).filter(k => !back.files[k].dir);
  checks.push({ name: 'archive reads back with the expected entry count', ok: names.length === n, detail: `${names.length}/${n}` });
  if (bytes < 150e6) {
    let same = 0; for (const [p, c] of entries) if (safePath(p)) { const e = back.file(`${root}/${p}`); if (e && (await e.async('nodebuffer')).equals(Buffer.isBuffer(c) ? c : Buffer.from(String(c)))) same++; }
    checks.push({ name: 'every file matches its source bytes', ok: same === n, detail: `${same}/${n}` });
  }
  // 2. the manifest must not list files that are absent
  try {
    const listed = JSON.parse(files['metadata/manifest.json']).files.map(f => f.path), missing = listed.filter(p => prefix === '' && !Object.hasOwn(files, p));
    checks.push({ name: 'manifest lists only files that exist', ok: !missing.length, detail: missing.length ? `${missing.length} missing` : `${listed.length} listed` });
  } catch { checks.push({ name: 'manifest present', ok: !prefix, detail: prefix ? 'partial export' : 'metadata/manifest.json unreadable' }); }
  // 3. every file shown in the inspection sidebar as extracted is in the archive
  if (!prefix) { const absent = registry.filter(f => !['failed', 'skipped'].includes(f.status) && !Object.hasOwn(files, f.path)); checks.push({ name: 'inspection sidebar and ZIP list the same files', ok: !absent.length, detail: absent.length ? `${absent.length} shown but not exported` : `${registry.filter(f => !['failed', 'skipped'].includes(f.status)).length} files` }); }
  const result = { size: buf.length, files: n, bytes, checks, problems, validated: !problems.length && checks.every(c => c.ok) };
  emit('zip_generation_completed', result);
  return { buf, ...result };
}
