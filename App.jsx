import { useEffect, useState } from 'react';
import SourcePanel from './SourcePanel.jsx';
import IntelPanel from './IntelPanel.jsx';
import LiveInspector, { LiveCounters } from './LiveInspector.jsx';
import { useLiveJob } from './live/useLiveJob.js';
import Editor from '@monaco-editor/react';
import { Archive, ArrowRight, Copy, Download, ExternalLink, FileCode2, Globe, Layers, Monitor, RefreshCw, RotateCcw, Search, Smartphone, Sparkles, Tablet, X } from 'lucide-react';

const TABS = {
  HTML: p => p.endsWith('.html') && !p.startsWith('metadata/'), CSS: p => p.endsWith('.css'), JavaScript: p => /\.(m?js|jsx|tsx?)$/.test(p),
  Assets: p => !/\.(html|css|m?js)$/.test(p) && !p.startsWith('metadata/'), Metadata: p => p.startsWith('metadata/'),
};
const LANG = { html: 'html', css: 'css', js: 'javascript', json: 'json', md: 'markdown', svg: 'xml' };
const EXAMPLES = ['https://example.com', 'https://news.ycombinator.com', 'https://react.dev'];
const FEATS = [[Globe, 'Real browser', 'Playwright renders the page, scripts and all.        BE CAREFUL 😊 This also not a Button'], [Layers, 'Full extraction', 'HTML, CSS, JavaScript, fonts and images.       Not a Button'], [Archive, 'Edit and export', 'Tweak in Monaco, preview, download a ZIP.     ⚠️ No Button']];
const VIEWS = [[Monitor, 'Desktop', '100%'], [Tablet, 'Tablet', 768], [Smartphone, 'Mobile', 390]];

const Logo = ({ s = 36 }) => (
  <svg width={s} height={s} viewBox="0 0 64 64" aria-hidden="true">
    <defs><linearGradient id="lg" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#7c5cff" /><stop offset="1" stopColor="#22e3c4" /></linearGradient></defs>
    <rect width="64" height="64" rx="16" fill="url(#lg)" />
    <path className="draw" d="M25 20 13 32l12 12M39 20l12 12-12 12" fill="none" stroke="#fff" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M35 17 29 47" stroke="#06080e" strokeWidth="4.5" strokeLinecap="round" />
  </svg>
);
const Tool = ({ icon: I, label, on, ...p }) => <button className={`tool ${on ? 'on' : ''}`} aria-label={label} title={label} {...p}><I size={17} /></button>;
const Dots = () => <div className="flex gap-1.5 mr-2">{['#ff5f57', '#febc2e', '#28c840'].map(c => <i key={c} className="w-3 h-3 rounded-full" style={{ background: c }} />)}</div>;

function useMedia(q) {
  const [m, setM] = useState(() => matchMedia(q).matches);
  useEffect(() => { const l = matchMedia(q), f = () => setM(l.matches); l.addEventListener('change', f); return () => l.removeEventListener('change', f); }, [q]);
  return m;
}

function Count({ to }) {
  const [v, setV] = useState(0);
  useEffect(() => {
    let f, t0;
    const step = t => { t0 ??= t; const p = Math.min((t - t0) / 900, 1); setV(Math.round(to * (1 - (1 - p) ** 3))); if (p < 1) f = requestAnimationFrame(step); };
    f = requestAnimationFrame(step);
    return () => cancelAnimationFrame(f);
  }, [to]);
  return <>{v}</>;
}

export default function App() {
  const [url, setUrl] = useState(''), [job, setJob] = useState(null), [busy, setBusy] = useState(false);
  const [error, setError] = useState(''), [tab, setTab] = useState('HTML'), [sel, setSel] = useState('index.html');
  const [edits, setEdits] = useState({}), [width, setWidth] = useState('100%'), [version, setVersion] = useState(0);
  const [editor, setEditor] = useState(null), [toast, setToast] = useState('');
  const [depth, setDepth] = useState(50), [jobId, setJobId] = useState(''), [page, setPage] = useState('index.html');
  const [mode, setMode] = useState('original'), [filter, setFilter] = useState(''), [view, setView] = useState('code');
  const [max, setMax] = useState(100), [stat, setStat] = useState(false), [prog, setProg] = useState({ done: 0, total: 1, current: '' });
  const live = useLiveJob(jobId), [dockOff, setDockOff] = useState(false), [dockW, setDockW] = useState(() => { try { return Number(localStorage.getItem('w2c.dock')) || 460; } catch { return 460; } });
  const wide = useMedia('(min-width: 1024px)');
  useEffect(() => { try { localStorage.setItem('w2c.dock', String(dockW)); } catch { /* private mode */ } }, [dockW]);
  const dock = jobId && wide ? (dockOff ? 44 : dockW) : 0; // the page makes room for the inspector on the right
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), 1700); return () => clearTimeout(t); }, [toast]);

  async function run(e) {
    e.preventDefault(); setBusy(true); setError(''); setJob(null); setJobId(''); setProg({ done: 0, total: 1, current: url });
    try {
      const r = await fetch('/api/inspect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url, max, depth, staticSnapshot: stat }) });
      const data = await r.json().catch(() => ({ error: 'Is the backend running?' }));
      if (!r.ok) throw new Error(data.error || 'Too many requests. Wait a minute.');
      setJobId(data.id);
      for (;;) {
        await new Promise(t => setTimeout(t, 1000));
        const s = await fetch(`/api/jobs/${data.id}/status`).then(x => x.ok ? x.json() : { state: 'error', error: 'The server restarted. Please try again.' });
        if (s.state === 'error') throw new Error(s.error);
        if (s.state === 'done') { setJob({ id: data.id, files: s.files, preview: s.preview }); setView('code'); setPage(s.preview.start); setEdits({}); setTab('HTML'); setSel(''); break; }
        setProg(s);
      }
    } catch (err) { setError(err.message); }
    setBusy(false);
  }
  const copy = async t => { await navigator.clipboard.writeText(t); setToast('Copied to clipboard'); };
  const list = job?.files.filter(f => TABS[tab](f.path) && f.path.includes(filter)).sort((a, b) => a.path.localeCompare(b.path)) ?? [];
  const file = list.find(f => f.path === sel) ?? list[0];
  const [lazy, setLazy] = useState({});
  useEffect(() => {
    if (!job || !file?.lazy || lazy[job.id + file.path] != null) return;
    fetch(`/api/jobs/${job.id}/text/${file.path}`).then(r => r.text()).then(t => setLazy(x => ({ ...x, [job.id + file.path]: t })));
  }, [job, file?.path]);
  const text = file && (edits[file.path] ?? (file.lazy ? lazy[job.id + file.path] ?? 'Loading…' : file.text));
  const base = job && `/api/jobs/${job.id}/files/`;
  async function save(path, value) {
    setEdits(x => ({ ...x, [path]: value }));
    await fetch(`/api/jobs/${job.id}/file`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path, text: value }) });
  }
  const src = job && job.preview[mode] + page;
  let stats = [];
  if (job) {
    const n = d => job.files.filter(f => TABS[d](f.path)).length;
    let failed = 0; try { failed = JSON.parse(job.files.find(f => f.path === 'metadata/resource-report.json').text).failed.length; } catch {}
    let an = null; try { an = JSON.parse(job.files.find(f => f.path === 'metadata/code-analysis.json').text).summary; } catch {}
    stats = [['Pages', job.preview.routes.length], ...(an ? [['API endpoints', an.apiEndpoints], ['Possible secrets', an.possibleSecrets]] : []), ['CSS files', n('CSS')], ['JS files', n('JavaScript')], ['Assets', n('Assets')], ['Not retrieved', failed]];
  }

  return (<>
    <div className="aurora" aria-hidden="true"><i /><i /><i /></div>
    <header className="flex items-center justify-between px-6 py-4 max-w-[1500px] mx-auto rise">
      <div className="flex items-center gap-3"><Logo /><span className="text-lg font-bold tracking-tight">Web2Code <span className="opacity-60 font-medium">Studio</span></span></div>
      <span className="chip hidden sm:inline-flex"><i className="dot" /> Deep crawl Here --dont click ⚠️ this is not button </span>
    </header>
    <main className="px-6 pb-16 max-w-[1500px] mx-auto transition-[padding] duration-300" style={{ paddingRight: dock ? dock + 24 : undefined }}>
      <section className={`text-center ${job ? 'pt-2 pb-5' : 'pt-14 pb-8'}`}>
        {!job && <div className="rise" style={{ '--i': 1 }}>
          <div className="float inline-block mb-6"><Logo s={88} /></div>
          <h1 className="gradtext text-5xl md:text-7xl font-extrabold tracking-tight leading-[1.05]">Paste a URL.<br />Extract the code.</h1>
          <p className="mt-5 text-lg text-slate-400 max-w-xl mx-auto">Crawl up to 20,000 pages (link depth up to 1,000) in a real browser, then get the code plus a deep analysis: technologies, API endpoints, secrets, risky patterns, forms and third parties.</p>
        </div>}
        <form onSubmit={run} className="rise mt-8 max-w-3xl mx-auto" style={{ '--i': 2 }}>
          <div className="bar"><div className="flex items-center gap-2 p-2">
            <Globe className="ml-3 text-slate-500 shrink-0" size={20} />
            <input className="flex-1 min-w-0 bg-transparent outline-none px-2 py-3 text-lg font-mono placeholder:text-slate-600" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://example.com" required type="url" aria-label="Website URL" />
            {(url || job) && <Tool icon={X} label="Clear" type="button" onClick={() => { setUrl(''); setJob(null); setJobId(''); setError(''); }} />}
            <button className="btn-go px-6 py-3 flex items-center gap-2 cursor-pointer" disabled={busy}>{busy ? 'Inspecting…' : <>Inspect <ArrowRight size={18} /></>}</button>
          </div></div>
          {!busy && <div className="flex gap-5 justify-center flex-wrap mt-4 text-sm text-slate-300">
            <label>Pages to crawl <select className="bg-slate-900 border border-white/15 rounded px-2 py-1 ml-1" value={max} onChange={e => setMax(Number(e.target.value))}>{[1, 25, 50, 100, 200, 500, 1000, 2500, 5000, 10000, 20000].map(v => <option key={v}>{v}</option>)}</select></label>
            <label>Link depth <select className="bg-slate-900 border border-white/15 rounded px-2 py-1 ml-1" value={depth} onChange={e => setDepth(Number(e.target.value))}>{[1, 3, 5, 10, 50, 100, 250, 500, 1000].map(v => <option key={v}>{v}</option>)}</select></label>
            <label className="cursor-pointer"><input type="checkbox" className="mr-2" checked={stat} onChange={e => setStat(e.target.checked)} />Static snapshot (remove scripts)</label>
          </div>}
          {!job && !busy && <div className="flex gap-2 justify-center flex-wrap mt-4">{EXAMPLES.map(u => <button key={u} type="button" className="chip font-mono cursor-pointer" onClick={() => setUrl(u)}>{u.replace('https://', '')}</button>)}</div>}
        </form>
        {error && <p role="alert" className="glass rise px-4 py-3 mt-5 text-red-300 max-w-3xl mx-auto">{error}</p>}
        {busy && <div role="status" className="glass rise relative overflow-hidden max-w-3xl mx-auto mt-8 p-6 text-left">
          <div className="scan" /><div className="flex mb-4"><Dots /></div>
          {live.st?.screenshot > 0 && <img className="w-full max-h-64 object-cover object-top rounded-lg border border-white/10 mb-4" alt="Live view of the page being inspected" src={`/api/jobs/${jobId}/screenshot?v=${live.st.screenshot}`} />}
          <div className="space-y-2.5">{[90, 70, 82, 48].map((w, i) => <div key={i} className="shimmer h-3 rounded" style={{ width: w + '%', animationDelay: i * 0.15 + 's' }} />)}</div>
          <p className="mt-5 text-slate-300">{prog.done} pages crawled, {prog.discovered || 1} discovered (limit {max})</p>
          <p className="font-mono text-xs text-slate-500 truncate">{prog.current}</p>
          <LiveCounters st={live.st} />
          <div className="h-1.5 rounded bg-white/10 mt-3 overflow-hidden"><div className="h-full rounded bg-gradient-to-r from-violet-500 to-teal-300 transition-all duration-500" style={{ width: Math.max(4, Math.min(100, prog.done / Math.max(prog.total, 1) * 100)) + '%' }} /></div>
          <button type="button" className="chip cursor-pointer mt-4" onClick={() => fetch(`/api/jobs/${jobId}/cancel`, { method: 'POST' })}>Stop and keep results</button>
        </div>}
        {!job && !busy && <div className="grid md:grid-cols-3 gap-4 max-w-4xl mx-auto mt-14">
          {FEATS.map(([I, t, d], k) => <div key={t} className="glass rise p-5 text-left transition hover:-translate-y-1.5 hover:border-violet-400/50" style={{ '--i': k + 3 }}>
            <div className="w-10 h-10 rounded-xl grid place-items-center mb-3 bg-gradient-to-br from-violet-500 to-teal-400 text-slate-950"><I size={20} /></div>
            <h3 className="font-bold">{t}</h3><p className="text-sm text-slate-400 mt-1">{d}</p></div>)}
        </div>}
      </section>

      {job && <>
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-3 mb-4">{stats.map(([l, n], k) =>
          <div key={l} className="glass rise p-4" style={{ '--i': k }}><div className="text-3xl font-extrabold gradtext"><Count to={n} /></div><div className="text-sm text-slate-400">{l}</div></div>)}
        </div>
        <div className="flex gap-2 mb-4" role="tablist">{[['code', 'Code & preview'], ['intel', 'Intelligence reports']].map(([k, l]) => <button key={k} role="tab" aria-selected={view === k} className={`chip cursor-pointer ${view === k ? 'on' : ''}`} onClick={() => setView(k)}>{l}</button>)}</div>
        {view === 'intel' && <IntelPanel jobId={job.id} />}
        <div className={`grid xl:grid-cols-2 gap-4 ${view === 'intel' ? 'hidden' : ''}`}>
          <section className="glass rise overflow-hidden" style={{ '--i': 5 }}>
            <div className="relative grid grid-cols-5 border-b border-white/10 text-sm">
              {Object.keys(TABS).map(t => <button key={t} onClick={() => setTab(t)} className={`py-3.5 cursor-pointer transition ${t === tab ? 'text-white font-bold' : 'text-slate-400 hover:text-white'}`}>{t}</button>)}
              <i className="absolute bottom-0 left-0 h-0.5 w-1/5 bg-gradient-to-r from-violet-400 to-teal-300 transition-transform duration-500" style={{ transform: `translateX(${Object.keys(TABS).indexOf(tab) * 100}%)` }} />
            </div>
            {file ? <>
              <input className="bg-transparent px-3 py-2 text-xs font-mono w-full" placeholder="Filter by path" value={filter} onChange={e => setFilter(e.target.value)} />
              <div className="flex flex-col items-start gap-1 max-h-48 overflow-auto p-3 border-b border-white/10">{list.map(f =>
                <button key={f.path} onClick={() => setSel(f.path)} className={`chip font-mono whitespace-nowrap cursor-pointer ${f.path === file.path ? 'on' : ''}`}><FileCode2 size={14} />{f.path}</button>)}</div>
              <div className="flex items-center gap-1 px-3 py-2">
                <span className="font-mono text-xs text-slate-500 truncate mr-auto">{file.path} · {file.kind} · {file.size} bytes · {file.url}</span>
                {text != null && <>
                  <Tool icon={Copy} label="Copy file" onClick={() => copy(text)} />
                  <Tool icon={Layers} label="Copy all files in tab" onClick={() => copy(list.map(f => edits[f.path] ?? f.text ?? '').join('\n'))} />
                  <Tool icon={Sparkles} label="Format" onClick={() => editor?.getAction('editor.action.formatDocument').run()} />
                  <Tool icon={Search} label="Search" onClick={() => editor?.getAction('actions.find').run()} />
                  <Tool icon={RotateCcw} label="Reset to extracted" onClick={() => save(file.path, file.text)} />
                </>}
                <a className="tool" aria-label="Download file" title="Download file" href={base + file.path} download={file.path.split('/').pop()}><Download size={17} /></a>
                <a className="tool" aria-label="Download ZIP" title="Download ZIP" href={`/api/jobs/${job.id}/zip`}><Archive size={17} /></a>
              </div>
              {file.path.endsWith('.pdf') ? <p className="p-8 text-slate-400">Use the download button above to get the PDF.</p> : text != null
                ? <Editor height="58vh" theme="w2c" beforeMount={m => m.editor.defineTheme('w2c', { base: 'vs-dark', inherit: true, rules: [], colors: { 'editor.background': '#0a0d17' } })} path={`${job.id}/${file.path}`} language={LANG[file.path.split('.').pop()]} value={text} onMount={setEditor} onChange={v => save(file.path, v)} options={{ minimap: { enabled: false }, fontFamily: 'JetBrains Mono, monospace', fontSize: 13, padding: { top: 12 } }} />
                : <div className="p-6 grid place-items-center h-[58vh] bg-[#0a0d17]"><img className="max-h-full max-w-full" src={base + file.path} alt={file.path} /></div>}
            </> : <p className="p-8 text-slate-400">Nothing was retrieved for this tab. Check Metadata for failed requests.</p>}
          </section>
          <section className="glass rise overflow-hidden" style={{ '--i': 6 }}>
            <div className="flex items-center gap-1 p-3 border-b border-white/10"><Dots />
              {VIEWS.map(([I, n, w]) => <Tool key={n} icon={I} label={n} on={width === w} onClick={() => setWidth(w)} />)}
              <select aria-label="Preview page" className="bg-slate-900 border border-white/15 rounded px-2 py-1 text-xs min-w-0 flex-1 ml-2" value={page} onChange={e => setPage(e.target.value)}>{job.preview.routes.map(r => <option key={r}>{r}</option>)}</select>
              <select aria-label="Preview version" className="bg-slate-900 text-xs" value={mode} onChange={e => setMode(e.target.value)}><option value="original">Original (scripts)</option><option value="reconstructed">Reconstructed (static)</option></select>
              <span className="ml-auto flex gap-1">
                <Tool icon={RefreshCw} label="Refresh preview" onClick={() => setVersion(v => v + 1)} />
                <a className="tool" aria-label="Open preview in new tab" title="Open preview in new tab" href={src} target="_blank" rel="noreferrer"><ExternalLink size={17} /></a>
              </span>
            </div>
            <div className="p-4 min-h-[64vh] bg-black/30">
              <iframe key={job.id + version + src} title="Preview" sandbox="allow-scripts allow-same-origin allow-forms" src={src} style={{ width, transition: 'width .6s cubic-bezier(.2,.8,.2,1)' }} className="h-[62vh] max-w-full bg-white rounded-xl mx-auto block shadow-2xl" />
            </div>
          </section>
        </div>
      </>}
      {!job && !busy && <SourcePanel />}
    </main>
    {jobId && <LiveInspector jobId={jobId} live={live} collapsed={dockOff} setCollapsed={setDockOff} width={dockW} setWidth={setDockW} />}
    {toast && <div role="status" className="rise glass fixed bottom-6 left-1/2 -translate-x-1/2 px-5 py-3 text-sm">{toast}</div>}
  </>);
}
