import { Component, useEffect, useMemo, useState } from 'react';
import { Archive, Copy, Download, ShieldCheck, ShieldAlert } from 'lucide-react';

const SECTIONS = ['Overview', 'Deep discovery', 'Technologies', 'Assets', 'CSS', 'JavaScript', 'HTML', 'SEO'];
const KB = n => n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : n > 1e3 ? (n / 1e3).toFixed(1) + ' KB' : n + ' B';
const LEVEL = { high: 'text-emerald-300 bg-emerald-400/15', medium: 'text-amber-300 bg-amber-400/15', low: 'text-slate-300 bg-white/10' };
const SEV = { high: 'text-red-300', medium: 'text-amber-300', low: 'text-slate-400', info: 'text-sky-300' };

/** Loads one metadata/intel/<name>.json report for the current job (empty / error / loading states handled by the caller). */
function useReport(jobId, name) {
  const [state, set] = useState({ key: '' }), key = `${jobId}/${name}`;
  useEffect(() => {
    let live = true;
    fetch(`/api/jobs/${jobId}/text/metadata/intel/${name}.json`).then(r => r.ok ? r.json() : Promise.reject(new Error('Report not available for this run'))).then(d => live && set({ key, data: d }), e => live && set({ key, error: e.message }));
    return () => { live = false; };
  }, [key]);
  // Never hand a view the previous section's data while the new report is still loading
  return state.key === key ? { ...state, loading: false } : { loading: true };
}
class Boundary extends Component {
  state = { err: null };
  static getDerivedStateFromError(err) { return { err }; }
  componentDidUpdate(prev) { if (prev.reset !== this.props.reset && this.state.err) this.setState({ err: null }); }
  render() { return this.state.err ? <p role="alert" className="text-red-300 p-6">This report could not be displayed: {String(this.state.err.message)}</p> : this.props.children; }
}
const Card = ({ title, children, right }) => <div className="glass p-4 mb-4"><div className="flex items-center mb-3"><h3 className="font-bold">{title}</h3><span className="ml-auto text-xs text-slate-400">{right}</span></div>{children}</div>;
const Table = ({ cols, rows, empty = 'Nothing found.' }) => rows.length ? <div className="overflow-auto max-h-96"><table className="w-full text-sm"><thead><tr>{cols.map(c => <th key={c[0]} className="text-left text-slate-400 font-medium py-1 pr-3">{c[0]}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={i} className="border-t border-white/10 align-top">{cols.map(c => <td key={c[0]} className="py-1.5 pr-3 break-all">{c[1](r)}</td>)}</tr>)}</tbody></table></div> : <p className="text-slate-500 text-sm">{empty}</p>;
const Stat = ({ n, label }) => <div className="glass p-4"><div className="text-3xl font-extrabold gradtext">{n}</div><div className="text-sm text-slate-400">{label}</div></div>;

function Technologies({ d }) {
  const [open, setOpen] = useState(null);
  return <>
    <Card title="Detected technologies" right="Reported only when the evidence reaches the threshold">
      <Table cols={[['Technology', t => <button className="font-bold text-left cursor-pointer" onClick={() => setOpen(open === t.name ? null : t.name)}>{t.name}{t.version && <span className="text-slate-400 font-normal"> v{t.version}</span>}</button>], ['Category', t => t.category],
        ['Confidence', t => <span className={`px-2 py-0.5 rounded-full text-xs ${LEVEL[t.level]}`}>{t.level} · {t.confidence}</span>],
        ['Evidence', t => open === t.name ? <ul className="space-y-1">{t.evidence.map((e, i) => <li key={i}><b>{e.signal}</b> <span className="text-slate-500">({e.source})</span><div className="font-mono text-xs text-slate-400">{e.resource}{e.excerpt ? ` — ${e.excerpt}` : ''}</div></li>)}</ul> : <span className="text-slate-400">{t.evidence.length} signal(s) — click the name</span>]]} rows={d.technologies} empty="No technology reached the evidence threshold." />
    </Card>
    {d.identifiers.length > 0 && <Card title="Public identifiers"><div className="flex gap-2 flex-wrap">{d.identifiers.map(i => <span key={i.id} className="chip font-mono">{i.kind}: {i.id}</span>)}</div></Card>}
    {d.possible.length > 0 && <Card title="Possible (insufficient evidence, not claimed)"><p className="text-sm text-slate-400">{d.possible.map(p => `${p.name} (${p.confidence})`).join(', ')}</p></Card>}
    <p className="text-xs text-slate-500">{d.method}</p>
  </>;
}

function Assets({ d, jobId }) {
  const [kind, setKind] = useState('all'), [q, setQ] = useState(''), dupUrls = useMemo(() => new Set(d.duplicates.flatMap(x => x.urls)), [d]);
  const list = d.assets.filter(a => (kind === 'all' || a.kind === kind) && a.url.toLowerCase().includes(q.toLowerCase()));
  return <>
    <div className="flex gap-2 flex-wrap items-center mb-3">
      {['all', ...Object.keys(d.totals)].map(k => <button key={k} className={`chip cursor-pointer ${k === kind ? 'on' : ''}`} onClick={() => setKind(k)}>{k}{k !== 'all' && ` (${d.totals[k].count})`}</button>)}
      <input className="bg-transparent border border-white/15 rounded px-2 py-1 text-sm" placeholder="Filter by URL" value={q} onChange={e => setQ(e.target.value)} aria-label="Filter assets" />
      <a className="chip cursor-pointer ml-auto" href={`/api/jobs/${jobId}/assets.zip`}><Archive size={14} /> Download all (ZIP)</a>
    </div>
    <p className="text-sm text-slate-400 mb-3">{d.count} assets · {KB(d.totalBytes)} · {d.duplicates.length} duplicate group(s) wasting {KB(d.duplicateWastedBytes)}</p>
    {list.length === 0 ? <p className="text-slate-500">No assets match.</p> : <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-3 mb-4">{list.slice(0, 300).map(a => <div key={a.url} className="glass p-2 text-xs">
      <div className="h-24 grid place-items-center bg-black/30 rounded-lg overflow-hidden mb-2">{a.kind === 'image' && a.file ? <img loading="lazy" className="max-h-24 max-w-full object-contain" src={`/api/jobs/${jobId}/files/${a.file}`} alt="" /> : <span className="text-slate-500 uppercase">{a.ext || a.kind}</span>}</div>
      <div className="font-mono truncate" title={a.url}>{a.url.split('/').pop() || a.url}</div>
      <div className="text-slate-400">{a.kind}{a.width ? ` · ${a.width}×${a.height}` : ''} · {KB(a.bytes)}</div>
      <div className="flex gap-1 flex-wrap mt-1">{dupUrls.has(a.url) && <span className="px-1.5 rounded bg-amber-400/20 text-amber-300">duplicate</span>}{a.external && <span className="px-1.5 rounded bg-white/10">{a.host}</span>}{a.roles.map(r => <span key={r} className="px-1.5 rounded bg-violet-400/20 text-violet-200">{r}</span>)}</div>
      <div className="flex gap-2 mt-1.5">{a.file && <a className="underline" href={`/api/jobs/${jobId}/files/${a.file}`} download={a.file.split('/').pop()}>Download</a>}<a className="underline" href={a.url} target="_blank" rel="noreferrer">Original</a></div>
    </div>)}</div>}
    {d.duplicates.length > 0 && <Card title="Duplicate assets (identical content)"><Table cols={[['Copies', x => x.copies], ['Size', x => KB(x.bytes)], ['URLs', x => x.urls.map(u => <div key={u} className="font-mono text-xs">{u}</div>)]]} rows={d.duplicates} /></Card>}
    {d.referencedButNotRetrieved.length > 0 && <Card title="Referenced but not retrieved"><Table cols={[['URL', x => x.url], ['Used as', x => x.roles.join(', ')]]} rows={d.referencedButNotRetrieved} /></Card>}
  </>;
}

function Css({ d }) {
  const [copied, setCopied] = useState('');
  const copy = h => { navigator.clipboard?.writeText(h); setCopied(h); setTimeout(() => setCopied(''), 1200); };
  return <>
    <Card title="Colour palette" right={copied ? `Copied ${copied}` : 'Click a swatch to copy'}><div className="flex flex-wrap gap-2">{d.palette.map(c => <button key={c.hex} onClick={() => copy(c.hex)} className="text-xs text-left cursor-pointer" title={`${c.hex} used ${c.count}×`}><div className="w-16 h-12 rounded-lg border border-white/20" style={{ background: c.hex }} /><div className="font-mono mt-1">{c.hex}</div><div className="text-slate-500">{c.count}×</div></button>)}</div>{d.palette.length === 0 && <p className="text-slate-500 text-sm">No colours found.</p>}</Card>
    <Card title="Typography"><Table cols={[['Family', f => <span style={{ fontFamily: f.family }}>{f.family}</span>], ['Uses', f => f.count]]} rows={d.typography.families} /><p className="text-sm mt-3 text-slate-400">Sizes: {d.typography.sizes.map(s => `${s.size} (${s.count})`).join(', ') || '—'}</p><p className="text-sm text-slate-400">Weights: {d.typography.weights.map(w => w.weight).join(', ') || '—'}</p>
      {d.typography.fontFaces.length > 0 && <Table cols={[['@font-face', f => f.family], ['Weight', f => f.weight], ['Source', f => f.src.join(', ')]]} rows={d.typography.fontFaces} />}</Card>
    <Card title="Responsive breakpoints"><div className="flex gap-2 flex-wrap">{d.responsive.breakpoints.map(b => <span key={b.px} className="chip font-mono">{b.px} ×{b.count}</span>)}{d.responsive.breakpoints.length === 0 && <span className="text-slate-500 text-sm">No width-based media queries.</span>}</div></Card>
    <Card title={`CSS variables (${d.variables.length})`}><Table cols={[['Name', v => <code>{v.name}</code>], ['Value', v => v.values.join(' | ')]]} rows={d.variables} /></Card>
    <Card title="Layout, effects and motion"><p className="text-sm text-slate-300">Flexbox declarations: {d.layout.flexDeclarations} · Grid declarations: {d.layout.gridDeclarations} · Floats: {d.layout.floatDeclarations}</p>
      <p className="text-sm text-slate-400 mt-2">Keyframes: {d.animations.keyframes.join(', ') || 'none'} · Transitions: {d.animations.transitions.length} · Shadows: {d.shadows.length} · Gradients: {d.gradients.length} · Radii: {d.borderRadius.map(r => r.value).slice(0, 6).join(', ') || '—'}</p>
      <p className="text-sm text-slate-400 mt-2">Common spacing: {d.spacing.slice(0, 10).map(s => s.value).join(' · ') || '—'}</p></Card>
    <Card title={`Stylesheets (${d.files.length})`}><Table cols={[['File', f => f.file], ['Origin', f => f.origin], ['Size', f => KB(f.bytes)], ['Rules', f => f.rules]]} rows={d.files} />{d.errors.length > 0 && <p className="text-amber-300 text-sm mt-2">{d.errors.length} file(s) could not be parsed: {d.errors.map(e => e.file).join(', ')}</p>}</Card>
  </>;
}

function Js({ d, jobId }) {
  return <>
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4"><Stat n={d.summary.externalScripts} label="External scripts" /><Stat n={d.summary.inlineScripts} label="Inline scripts" /><Stat n={KB(d.summary.totalBytes)} label="Total code" /><Stat n={d.summary.sourceMaps} label="Source map references" /></div>
    <Card title="Libraries identified"><div className="flex gap-2 flex-wrap">{d.libraries.map(l => <span key={l.library} className="chip">{l.library} <span className="text-slate-500">×{l.files}</span></span>)}{d.libraries.length === 0 && <span className="text-slate-500 text-sm">None identified.</span>}</div></Card>
    <Card title={`API endpoints referenced (${d.endpoints.length})`} right="From the AST: fetch, XHR, axios, jQuery, WebSocket"><Table cols={[['Method', e => e.method || '—'], ['URL', e => <code>{e.url}</code>], ['Via', e => e.kind]]} rows={d.endpoints} /></Card>
    <Card title="Script loading order (first page)">{d.loadOrder[0]?.scripts.length ? <ol className="list-decimal pl-5 text-sm space-y-1">{d.loadOrder[0].scripts.map((s, i) => <li key={i} className="break-all">{s.kind === 'external' ? <code>{s.url}</code> : `Inline script (${KB(s.bytes)})`} <span className="text-slate-500">{[s.module && 'module', s.async && 'async', s.defer && 'defer', s.inHead ? 'head' : 'body'].filter(Boolean).join(' · ')}</span></li>)}</ol> : <p className="text-slate-500 text-sm">No scripts.</p>}</Card>
    <Card title="Event listeners"><div className="flex gap-2 flex-wrap">{d.eventListeners.map(e => <span key={e.event} className="chip">{e.event} ×{e.count}</span>)}{d.eventListeners.length === 0 && <span className="text-slate-500 text-sm">None found by static analysis.</span>}</div></Card>
    <Card title="Scripts"><Table cols={[['Script', f => f.inline ? `inline #${f.inlineId}` : <code>{f.url}</code>], ['Size', f => f.bytes != null ? KB(f.bytes) : '—'], ['Status', f => f.retrieved === false ? 'not retrieved' : f.parsed ? (f.minified ? 'parsed · minified' : 'parsed') : `not parsed: ${f.parseError}`], ['Source map', f => f.sourceMap || '—']]} rows={d.files} /></Card>
    <a className="chip cursor-pointer" href={`/api/jobs/${jobId}/zip?prefix=extracted/inline-scripts/`}><Download size={14} /> Download inline scripts</a>
  </>;
}

function Html({ d }) {
  const [i, setI] = useState(0), p = d.pages[i];
  if (!p) return <p className="text-slate-500">No pages.</p>;
  return <>
    <select aria-label="Page" className="bg-slate-900 border border-white/15 rounded px-2 py-1 mb-4 w-full" value={i} onChange={e => setI(Number(e.target.value))}>{d.pages.map((x, k) => <option key={k} value={k}>{x.url}</option>)}</select>
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4"><Stat n={p.elementCount} label="Elements" /><Stat n={p.forms.length} label="Forms" /><Stat n={p.buttons.length} label="Buttons" /><Stat n={p.links.internalCount + p.links.externalCount} label="Links" /></div>
    <Card title="Heading outline">{p.headings.length ? p.headings.map((h, k) => <div key={k} style={{ paddingLeft: (h.level - 1) * 16 }} className="text-sm"><span className="text-violet-300 font-mono mr-2">h{h.level}</span>{h.text}</div>) : <p className="text-slate-500 text-sm">No headings.</p>}</Card>
    <Card title="Semantic elements"><div className="flex gap-2 flex-wrap">{Object.entries(p.semanticElements).map(([k, n]) => <span key={k} className="chip font-mono">&lt;{k}&gt; ×{n}</span>)}{!Object.keys(p.semanticElements).length && <span className="text-slate-500 text-sm">None. The page uses generic containers only.</span>}</div></Card>
    <Card title="Forms">{p.forms.length ? p.forms.map((f, k) => <div key={k} className="mb-3 text-sm"><b>{f.method}</b> <code>{f.action}</code> {f.hasCsrfField ? '· CSRF token field present' : '· no CSRF-like hidden field'}<Table cols={[['Field', x => x.name || x.id || x.tag], ['Type', x => x.type || x.tag], ['Required', x => x.required ? 'yes' : ''], ['Label', x => x.labelled ? 'yes' : 'missing']]} rows={f.fields} /></div>) : <p className="text-slate-500 text-sm">No forms.</p>}</Card>
    <Card title="Navigation">{p.navigation.length ? p.navigation.map((n, k) => <div key={k} className="text-sm mb-2"><b>{n.label || 'nav'}</b>: {n.links.map(l => l.text).filter(Boolean).join(' · ')}</div>) : <p className="text-slate-500 text-sm">No &lt;nav&gt; elements.</p>}</Card>
    <Card title="Tables and lists"><p className="text-sm text-slate-300">{p.tables.length} table(s){p.tables.map((t, k) => ` · #${k + 1}: ${t.rows} rows, headers: ${t.headers.join(', ') || 'none'}`).join('')}</p><p className="text-sm text-slate-400">Lists: {p.lists.ul} unordered, {p.lists.ol} ordered, {p.lists.dl} definition ({p.lists.items} items)</p></Card>
    <Card title="Structured data"><p className="text-sm text-slate-300">JSON-LD: {p.structuredData.jsonld.map(x => [].concat(x['@type'] || 'untyped').join('/')).join(', ') || 'none'} · Microdata items: {p.structuredData.microdataItems} · RDFa: {p.structuredData.rdfa}</p></Card>
  </>;
}

function Seo({ d }) {
  const sh = d.securityHeaders;
  return <>
    <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-3 mb-4"><Stat n={d.summary.averageScore} label="Avg. SEO score" /><Stat n={d.summary.missingTitle} label="Missing titles" /><Stat n={d.summary.missingDescription} label="Missing descriptions" /><Stat n={d.summary.imagesMissingAlt} label="Images without alt" /><Stat n={d.summary.brokenPages + d.summary.brokenResources} label="Broken pages/resources" /><Stat n={d.summary.redirects} label="Redirects" /></div>
    <Card title="Most common issues"><Table cols={[['Issue', x => <span className={SEV[x.issue.split(':')[0]]}>{x.issue}</span>], ['Pages', x => x.pagesAffected]]} rows={d.commonIssues} empty="No issues found." /></Card>
    <Card title="Pages"><Table cols={[['Page', p => <code>{p.url}</code>], ['Score', p => p.score], ['Title', p => p.title || <i className="text-red-300">missing</i>], ['Description', p => p.descriptionLength || <i className="text-amber-300">missing</i>], ['Canonical', p => p.canonical ? (p.canonicalMatchesUrl ? 'self' : 'other') : '—'], ['Words', p => p.wordCount], ['Issues', p => p.issues.length]]} rows={d.pages} /></Card>
    {(d.duplicateTitles.length > 0 || d.duplicateDescriptions.length > 0) && <Card title="Duplicates">{[...d.duplicateTitles.map(x => ['Title', x]), ...d.duplicateDescriptions.map(x => ['Description', x])].map(([k, x], i) => <div key={i} className="text-sm mb-2"><b>{k}:</b> “{x.value}” on {x.urls.length} pages</div>)}</Card>}
    {sh && <Card title={<span className="flex items-center gap-2">{sh.score >= 70 ? <ShieldCheck size={18} /> : <ShieldAlert size={18} />} Security headers: {sh.score}/100</span>} right={sh.checkedUrl}><Table cols={[['Header', r => r.header], ['Status', r => r.present ? <span className="text-emerald-300">present</span> : <span className={SEV[r.severity]}>missing ({r.severity})</span>], ['Value / fix', r => <span className="text-slate-400">{r.value || r.recommendation}</span>]]} rows={sh.results} />{sh.versionDisclosure.length > 0 && <p className="text-amber-300 text-sm mt-2">Discloses versions: {sh.versionDisclosure.join(', ')}</p>}</Card>}
    <Card title="Broken links and resources"><Table cols={[['URL', x => <code>{x.url}</code>], ['Status', x => x.status ?? '—'], ['Detail', x => x.reason || x.foundOn || '']]} rows={[...d.broken.pages, ...d.broken.resources]} empty="No broken pages or confirmed-missing resources." /></Card>
    <Card title="External domains linked"><div className="flex gap-2 flex-wrap">{d.externalDomains.map(x => <span key={x.domain} className="chip">{x.domain} ×{x.links}</span>)}{!d.externalDomains.length && <span className="text-slate-500 text-sm">None.</span>}</div></Card>
  </>;
}

function Deep({ d }) {
  const by = Object.entries(d.summary?.byReason || {}).sort((a, b) => b[1] - a[1]), p = d.probes || [];
  return <>
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4"><Stat n={d.summary?.total ?? 0} label="Decisions logged" /><Stat n={p.length} label="Endpoints probed" /><Stat n={(d.forms || []).length} label="Forms found" /><Stat n={(d.redirects || []).length} label="Redirects mapped" /></div>
    {!d.enabled && <p className="text-amber-300 text-sm mb-3">Deep discovery was switched off for this run.</p>}
    <Card title="Why URLs were followed"><div className="flex gap-2 flex-wrap">{by.map(([k, n]) => <span key={k} className="chip">{k} ×{n}</span>)}{!by.length && <span className="text-slate-500 text-sm">Nothing logged.</span>}</div></Card>
    <Card title="Endpoints asked before crawling (.php, script strings, form results)"><Table cols={[['URL', x => <code>{x.url}</code>], ['Found via', x => x.why], ['Status', x => x.status ?? '—'], ['Redirects to', x => x.redirectsTo ? <code>{x.redirectsTo}</code> : ''], ['Verdict', x => x.verdict]]} rows={p} empty="No dynamic endpoints were found." /></Card>
    <Card title="Forms"><Table cols={[['Page', x => <code>{x.page}</code>], ['Method', x => x.method.toUpperCase()], ['Action', x => <code>{x.action}</code>], ['Fields', x => x.fields.join(', ')], ['What happened', x => x.submitted ? `${x.submitted} → ${x.resultUrl}` : x.note]]} rows={d.forms || []} empty="No forms found." /></Card>
    <Card title="Redirect chains"><Table cols={[['From', x => <code>{x.from}</code>], ['To', x => <code>{x.to}</code>]]} rows={d.redirects || []} empty="No redirects seen." /></Card>
  </>;
}

function Overview({ d, setSection, jobId }) {
  const e = d.errors || [];
  return <>
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4"><Stat n={d.technologies?.detected ?? '—'} label="Technologies" /><Stat n={d.assets?.count ?? '—'} label="Assets" /><Stat n={d.javascript ? d.javascript.externalScripts + d.javascript.inlineScripts : '—'} label="Scripts" /><Stat n={d.seo?.averageScore ?? '—'} label="Avg. SEO score" /></div>
    {e.length > 0 && <Card title="Modules that failed"><ul className="text-red-300 text-sm">{e.map((x, i) => <li key={i}>{x.module}: {x.error}</li>)}</ul></Card>}
    <Card title="Reports"><div className="flex gap-2 flex-wrap">{SECTIONS.slice(1).map(s => <button key={s} className="chip cursor-pointer" onClick={() => setSection(s)}>{s}</button>)}<a className="chip" href={`/api/jobs/${jobId}/zip?prefix=metadata/intel/`}><Download size={14} /> All reports (ZIP)</a></div></Card>
  </>;
}

const FILE = { Technologies: 'technologies', Assets: 'assets', CSS: 'css', JavaScript: 'javascript', HTML: 'html', SEO: 'seo', Overview: 'summary', 'Deep discovery': 'deep-discovery' };
const VIEW = { Technologies, Assets, CSS: Css, JavaScript: Js, HTML: Html, SEO: Seo, 'Deep discovery': Deep };

export default function IntelPanel({ jobId }) {
  const [section, setSection] = useState('Overview'), { data, error, loading } = useReport(jobId, FILE[section]);
  const View = VIEW[section];
  return <section className="glass rise p-4">
    <div className="flex gap-1 flex-wrap mb-4 border-b border-white/10 pb-3">{SECTIONS.map(s => <button key={s} onClick={() => setSection(s)} className={`chip cursor-pointer ${s === section ? 'on' : ''}`}>{s}</button>)}</div>
    {loading ? <p role="status" className="text-slate-400 p-6">Loading report…</p> : error ? <p role="alert" className="text-amber-300 p-6">{error}. Run a new inspection to generate the reports.</p> : data?.error ? <p role="alert" className="text-red-300 p-6">This report could not be built: {data.error}</p>
      : <Boundary reset={section}>{section === 'Overview' ? <Overview d={data} setSection={setSection} jobId={jobId} /> : <View d={data} jobId={jobId} />}</Boundary>}
  </section>;
}
