import { useState } from 'react';

const SECTIONS = [['Routes', 'routes'], ['Frontend to backend', 'apiLinks'], ['Data models', 'models'], ['Syntax errors', 'syntaxErrors'], ['Missing dependencies', 'missingDependencies'], ['Security findings', 'securityFindings'], ['Excluded files', 'excluded']];

export default function SourcePanel() {
  const [data, setData] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function upload(e) {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    setBusy(true); setError(''); setData(null);
    try {
      const r = await fetch('/api/source', { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: file });
      const j = await r.json().catch(() => ({ error: r.status === 413 ? 'ZIP is larger than 50 MB.' : 'Inspection failed. Try again.' }));
      if (!r.ok) throw new Error(j.error);
      setData(j);
    } catch (err) { setError(err.message); }
    setBusy(false);
  }
  return <section className="glass p-6 max-w-4xl mx-auto mt-10 text-left">
    <h2 className="text-xl font-bold">Inspect your source code             😎 Trust  Me  ( THIS IS BUTTON ONLY )</h2>
    <p className="text-sm text-slate-400 mt-1 mb-3">Upload a project ZIP you're allowed to inspect (up to 50 MB). It is read, not run.</p>
    <input type="file" accept=".zip" onChange={upload} disabled={busy} aria-label="Project ZIP" className="text-sm max-w-full" />
    {busy && <p role="status" className="mt-3">Inspecting…</p>}
    {error && <p role="alert" className="mt-3 text-red-300">{error}</p>}
    {data && <div className="mt-4">
      <p>{data.report.stack.join(', ') || 'Framework not identified'} · {data.report.totals.files} files · {data.report.totals.syntaxChecked} syntax-checked</p>
      <p className="text-sm text-slate-400">{data.report.backend} Databases: {data.report.databases.join(', ') || 'none detected'}.</p>
      {SECTIONS.map(([title, key]) => <details key={key} className="border-t border-white/10 py-2">
        <summary className="cursor-pointer">{title} ({data.report[key].length})</summary>
        <ul className="font-mono text-xs mt-2 max-h-72 overflow-auto space-y-1 break-all">
          {data.report[key].map((row, i) => <li key={i}>{Object.entries(row).map(([k, v]) => `${k}: ${v ?? 'none'}`).join('  |  ')}</li>)}
          {!data.report[key].length && <li>None found by static checks.</li>}
        </ul>
      </details>)}
      <a className="chip mt-3" href={`/api/source/${data.id}/zip`}>Download project and reports</a>
    </div>}
  </section>;
}
