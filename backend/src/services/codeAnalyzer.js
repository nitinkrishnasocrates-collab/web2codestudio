// Deep static analysis of everything the crawler captured. Nothing here executes site code.
import * as cheerio from 'cheerio';
import { createHash } from 'node:crypto';

const CAP = 2000; // per-category cap in the written report (true counts are always kept)
const LIBS = [ // [name, regex on code (group 1 = version when present)]
  ['React', /\breact(?:-dom)?(?:\.production|\.development)?[\w.-]*?(?:@|\/|v)(\d+\.\d+\.\d+)|"version"\s*:\s*"(\d+\.\d+\.\d+)"[^}]{0,80}react/i], ['React', /__REACT_DEVTOOLS_GLOBAL_HOOK__|react\.element|reactFiber/],
  ['Vue', /\bVue\.version\s*=\s*["'](\d+\.\d+\.\d+)|vue@(\d+\.\d+\.\d+)/], ['Vue', /__VUE__|__vue_app__|data-v-[0-9a-f]{6,8}/],
  ['Angular', /ng-version="(\d+\.\d+\.\d+)"/], ['Angular', /\bng-app\b|angular\.module|@angular\/core/],
  ['Svelte', /\bsvelte-[a-z0-9]{4,8}\b|__svelte/], ['Next.js', /__NEXT_DATA__|\/_next\/static/], ['Nuxt', /__NUXT__|\/_nuxt\//],
  ['Gatsby', /___gatsby|\/page-data\//], ['Remix', /__remixContext/], ['Astro', /astro-island|data-astro-/],
  ['jQuery', /jQuery(?:\s+JavaScript Library)?\s+v?(\d+\.\d+\.\d+)|jquery[-.](\d+\.\d+\.\d+)/i], ['jQuery', /\bjQuery\b.{0,40}fn\.jquery/],
  ['Bootstrap', /Bootstrap\s+v?(\d+\.\d+\.\d+)|bootstrap[@/-](\d+\.\d+\.\d+)/i], ['Tailwind CSS', /tailwindcss\s+v?(\d+\.\d+\.\d+)|--tw-[a-z-]+:/],
  ['Lodash', /lodash(?:\.min)?\.js|_\.VERSION\s*=\s*["'](\d+\.\d+\.\d+)/], ['Moment.js', /moment(?:\.min)?\.js|moment\.version\s*=\s*["'](\d+\.\d+\.\d+)/],
  ['Axios', /axios\/(\d+\.\d+\.\d+)|axios\.create/], ['Three.js', /THREE\.REVISION|three\.js r(\d+)/], ['D3', /d3-array|d3\.version\s*=\s*["'](\d+\.\d+\.\d+)/],
  ['GSAP', /gsap[@/-](\d+\.\d+\.\d+)|GreenSock/i], ['Socket.IO', /socket\.io-client|io\.connect\(/], ['Redux', /__REDUX_DEVTOOLS_EXTENSION__|createStore\(/],
  ['GraphQL / Apollo', /__APOLLO_STATE__|ApolloClient|\/graphql\b/], ['Firebase', /firebase(?:app|\.js)|firebaseio\.com|firebaseConfig/], ['Supabase', /supabase\.co|createClient\([^)]*supabase/i],
  ['WordPress', /\/wp-content\/|\/wp-includes\/|wp-json/], ['Shopify', /cdn\.shopify\.com|Shopify\.theme/], ['Webflow', /webflow\.com|data-wf-page/], ['Wix', /wixstatic\.com|X-Wix/], ['Squarespace', /squarespace\.com|static1\.squarespace/],
  ['Google Analytics', /google-analytics\.com|googletagmanager\.com|gtag\(/], ['Sentry', /sentry\.io|Sentry\.init/], ['Stripe', /js\.stripe\.com|Stripe\(/], ['reCAPTCHA', /recaptcha/i], ['Cloudflare', /cdn-cgi\/|cloudflare/i],
];
const SECRETS = [
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/g, 'high'], ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g, 'high'], ['Google API key', /\bAIza[\w-]{35}\b/g, 'medium'],
  ['Stripe live key', /\b[sr]k_live_[0-9a-zA-Z]{20,}\b/g, 'high'], ['Slack token', /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g, 'high'], ['Private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/g, 'high'],
  ['JWT', /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}\b/g, 'medium'], ['Hardcoded credential', /(?:password|passwd|secret|api_?key|access_?token|client_?secret)["']?\s*[:=]\s*["']([^"'\s]{8,})["']/gi, 'medium'],
  ['Credentials in URL', /\b[a-z+]+:\/\/[^/\s:'"]+:[^@\s'"]{3,}@[\w.-]+/gi, 'high'],
];
const SINKS = [
  ['eval / new Function', /\b(?:eval|new Function)\s*\(/g, 'high'], ['document.write', /\bdocument\.write(?:ln)?\s*\(/g, 'medium'], ['innerHTML assignment', /\.(?:inner|outer)HTML\s*=(?!=)/g, 'medium'],
  ['dangerouslySetInnerHTML', /dangerouslySetInnerHTML/g, 'medium'], ['postMessage with "*" origin', /postMessage\([^)]*,\s*["']\*["']\)/g, 'medium'], ['setTimeout with string', /setTimeout\(\s*["'`]/g, 'low'],
  ['localStorage holds token', /localStorage\.setItem\(\s*["'][^"']*(?:token|jwt|auth|session)[^"']*["']/gi, 'medium'], ['Insecure http:// request', /(?:fetch|axios\.\w+|\.open)\(\s*["']http:\/\/(?!localhost|127\.)/g, 'low'],
];
const API = [
  /\bfetch\(\s*([`"'])((?:\/|https?:\/\/)[^`"'\s]{2,})\1(?:\s*,\s*\{[^}]*?method\s*:\s*["'](\w+)["'])?/g,
  /\baxios(?:\.(get|post|put|patch|delete))?\(\s*([`"'])((?:\/|https?:\/\/)[^`"'\s]{2,})\2/g,
  /\.open\(\s*["'](GET|POST|PUT|PATCH|DELETE)["']\s*,\s*([`"'])((?:\/|https?:\/\/)[^`"'\s]{2,})\2/g,
  /["'`]((?:https?:\/\/[\w.-]+)?\/(?:api|v\d|rest|graphql|trpc|_next\/data|wp-json)\/[\w\-./{}$:?=&%]*)["'`]/g,
  /\bnew WebSocket\(\s*([`"'])(wss?:\/\/[^`"'\s]+)\1/g, /\bnew EventSource\(\s*([`"'])([^`"'\s]+)\1/g,
];
const bump = (m, k, extra) => { const v = m.get(k) || { count: 0, ...extra }; v.count++; m.set(k, v); return v; };
const lineOf = (t, i) => { let n = 1; for (let k = 0; k < i; k++) if (t.charCodeAt(k) === 10) n++; return n; };
const take = (arr, n = CAP) => ({ total: arr.length, shown: Math.min(arr.length, n), items: arr.slice(0, n) });
const host = u => { try { return new URL(u).host; } catch { return null; } };
const sev = { high: 0, medium: 1, low: 2 };

export function analyzeSite({ pages, found, files, sameSite, start }) {
  const t0 = Date.now(), libs = new Map(), apis = new Map(), secrets = [], sinks = new Map(), third = new Map(), forms = [], seo = [], comments = [], states = [], maps = [];
  const hashes = new Map(), inbound = new Map(), codeFiles = [];
  const addLib = (name, ver, where) => { const v = bump(libs, name, { versions: new Set(), where: new Set() }); if (ver) v.versions.add(ver); if (v.where.size < 5) v.where.add(where); };

  // ---- scripts and stylesheets: libraries, endpoints, secrets, risky sinks, size metrics
  for (const [url, item] of found) {
    if (!['script', 'stylesheet'].includes(item.type)) { if (!sameSite(url)) bump(third, host(url), { kind: new Set() }).kind.add(item.type); continue; }
    const text = String(item.body), first = sameSite(url);
    if (!first) bump(third, host(url), { kind: new Set() }).kind.add(item.type);
    const lines = text.split('\n'), longest = lines.reduce((m, l) => Math.max(m, l.length), 0);
    codeFiles.push({ url, type: item.type, bytes: item.body.length, lines: lines.length, minified: longest > 500, firstParty: first, sha1: createHash('sha1').update(item.body).digest('hex').slice(0, 10) });
    if (/\/\/[#@] sourceMappingURL=/.test(text.slice(-400))) maps.push(url);
    if (item.type !== 'script') continue;
    const head = text.length > 4e6 ? text.slice(0, 4e6) : text;
    for (const [name, re] of LIBS) { const m = re.exec(head); if (m) addLib(name, m.slice(1).find(Boolean), url); }
    for (const re of API) for (const m of head.matchAll(re)) {
      const raw = m.find((x, i) => i > 0 && typeof x === 'string' && /^(?:\/|https?:|wss?:)/.test(x)) || '';
      if (!raw || /\.(?:png|jpe?g|svg|css|js|woff2?)(?:\?|$)/i.test(raw)) continue;
      const method = (m.slice(1).find(x => /^(GET|POST|PUT|PATCH|DELETE|get|post|put|patch|delete)$/.test(x || '')) || (/^wss?:/.test(raw) ? 'WS' : 'GET')).toUpperCase();
      const e = bump(apis, method + ' ' + raw.replace(/\$\{[^}]*\}/g, '{var}'), { method, endpoint: raw.replace(/\$\{[^}]*\}/g, '{var}'), files: new Set() }); if (e.files.size < 3) e.files.add(url);
    }
    if (first || !/\.min\.js|cdn|googleapis|gstatic/.test(url)) for (const [title, re, severity] of SECRETS) for (const m of head.matchAll(re)) {
      if (secrets.length > 500) break;
      const v = m[1] || m[0]; if (/^(?:x+|\*+|your|example|changeme|placeholder|process\.env)/i.test(v)) continue;
      secrets.push({ severity, title, file: url, line: lineOf(head, m.index), preview: v.slice(0, 4) + '…[' + v.length + ' chars]' });
    }
    if (first) for (const [title, re, severity] of SINKS) { const n = (head.match(re) || []).length; if (n) bump(sinks, title, { severity, files: new Set() }).count += n - 1, sinks.get(title).files.add(url); }
  }

  // ---- pages: DOM-level checks
  for (const p of pages) {
    const html = p.dom.length > 3e6 ? p.dom.slice(0, 3e6) : p.dom;
    const hk = createHash('md5').update(html.replace(/\s+/g, ' ')).digest('hex');
    hashes.set(hk, [...(hashes.get(hk) || []), p.final]);
    const $ = cheerio.load(html), issues = [];
    if (!$('html').attr('lang')) issues.push('missing <html lang>');
    if (!p.title?.trim()) issues.push('missing <title>'); else if (p.title.length > 70) issues.push('title over 70 chars');
    if (!$('meta[name=description]').attr('content')) issues.push('missing meta description');
    if ($('h1').length !== 1) issues.push(`${$('h1').length} <h1> elements`);
    if (!$('link[rel=canonical]').length) issues.push('missing canonical link');
    if (!$('meta[name=viewport]').length) issues.push('missing viewport meta');
    const noAlt = $('img:not([alt])').length; if (noAlt) issues.push(`${noAlt} images without alt`);
    const unlabeled = $('input:not([type=hidden]):not([type=submit]):not([aria-label]):not([id])').length; if (unlabeled) issues.push(`${unlabeled} unlabeled inputs`);
    const inl = $('[onclick],[onload],[onerror],[onmouseover],[onsubmit]').length; if (inl) issues.push(`${inl} inline event handlers`);
    if ($('script:not([src])').length > 10) issues.push(`${$('script:not([src])').length} inline scripts`);
    if (html.length > 0 && /^https:/.test(p.final) && /\b(?:src|href|action)=["']http:\/\//.test(html)) issues.push('mixed content (http:// reference on https page)');
    if (issues.length) seo.push({ page: p.final, issues });
    const gen = $('meta[name=generator]').attr('content'); if (gen) addLib(gen.split(/\s+/)[0], gen.match(/\d+(?:\.\d+)+/)?.[0], p.final);
    for (const [name, re] of LIBS) { const m = re.exec(html); if (m) addLib(name, m.slice(1).find(Boolean), p.final); }
    $('form').each((_, f) => { if (forms.length < 3000) forms.push({ page: p.final, action: $(f).attr('action') || '(same page)', method: ($(f).attr('method') || 'GET').toUpperCase(), fields: $(f).find('input,select,textarea').map((__, i) => $(i).attr('name') || $(i).attr('type')).get().filter(Boolean).slice(0, 25),
      hasPassword: !!$(f).find('input[type=password]').length, csrfToken: !!$(f).find('input[name*=csrf i],input[name*=token i],input[name=_token]').length, autocompleteOff: $(f).attr('autocomplete') === 'off' }); });
    $('script[src],link[href][rel=stylesheet],img[src],iframe[src]').each((_, e) => { const u = $(e).attr('src') || $(e).attr('href'); try { const a = new URL(u, p.final); if (!sameSite(a.href)) { const t = bump(third, a.host, { kind: new Set() }); t.kind.add(e.tagName); if (e.tagName === 'script' && !$(e).attr('integrity')) t.noSri = (t.noSri || 0) + 1; } } catch {} });
    for (const m of html.matchAll(/<!--([\s\S]{8,400}?)-->/g)) if (/TODO|FIXME|HACK|password|secret|internal|staging|dev\.|localhost|\b10\.\d+\.\d+\.\d+|192\.168\./i.test(m[1]) && comments.length < 500) comments.push({ page: p.final, comment: m[1].trim().replace(/\s+/g, ' ').slice(0, 160) });
    for (const m of html.matchAll(/window\.(__[A-Z_]+__|[A-Z_]{4,}_STATE|initialState|__INITIAL_STATE__)\s*=\s*/g)) if (states.length < 300) states.push({ page: p.final, variable: m[1] });
    if ($('script#__NEXT_DATA__').length) states.push({ page: p.final, variable: '__NEXT_DATA__ (JSON)' });
    for (const l of p.links || []) if (sameSite(l)) inbound.set(l, (inbound.get(l) || 0) + 1);
  }

  const dup = [...hashes.values()].filter(v => v.length > 1);
  const orphans = pages.filter(p => p.url !== start && !inbound.has(p.url) && !inbound.has(p.final)).map(p => p.final);
  const all = [...apis.values()], apiList = all.filter(a => !(a.method === 'GET' && all.some(b => b !== a && b.endpoint === a.endpoint && b.method !== 'GET'))).sort((a, b) => b.count - a.count).map(a => ({ ...a, files: [...a.files] }));
  const libList = [...libs].map(([name, v]) => ({ name, hits: v.count, versions: [...v.versions], seenIn: [...v.where] })).sort((a, b) => b.hits - a.hits);
  const thirdList = [...third].map(([h, v]) => ({ host: h, uses: v.count, kinds: [...v.kind], scriptsWithoutIntegrity: v.noSri || 0 })).sort((a, b) => b.uses - a.uses);
  const sinkList = [...sinks].map(([title, v]) => ({ title, severity: v.severity, occurrences: v.count, files: [...v.files].slice(0, 5) })).sort((a, b) => sev[a.severity] - sev[b.severity]);
  secrets.sort((a, b) => sev[a.severity] - sev[b.severity]);
  const jsBytes = codeFiles.filter(c => c.type === 'script').reduce((s, c) => s + c.bytes, 0), cssBytes = codeFiles.filter(c => c.type === 'stylesheet').reduce((s, c) => s + c.bytes, 0);
  const summary = {
    pagesAnalysed: pages.length, scriptFiles: codeFiles.filter(c => c.type === 'script').length, stylesheets: codeFiles.filter(c => c.type === 'stylesheet').length, jsBytes, cssBytes,
    technologies: libList.length, apiEndpoints: apiList.length, forms: forms.length, thirdPartyHosts: thirdList.length, possibleSecrets: secrets.length, riskyCodePatterns: sinkList.reduce((s, x) => s + x.occurrences, 0),
    pagesWithIssues: seo.length, duplicatePageGroups: dup.length, orphanPages: orphans.length, exposedSourceMaps: maps.length, seconds: Math.round((Date.now() - t0) / 100) / 10,
  };
  const out = {
    method: 'Static analysis of captured HTML, CSS and JavaScript. Pattern-based: results are leads to verify, not proof. No site code was executed and no requests beyond the crawl were made for analysis.',
    summary, technologies: libList, apiEndpoints: take(apiList), possibleSecrets: take(secrets, 500), riskyCodePatterns: sinkList, forms: take(forms), thirdParties: take(thirdList),
    pageIssues: take(seo), sourceMapsPublished: take(maps), hiddenComments: take(comments, 500), embeddedState: take(states, 300), duplicatePages: take(dup, 500), orphanPages: take(orphans, 500),
    largestCodeFiles: codeFiles.sort((a, b) => b.bytes - a.bytes).slice(0, 50),
    formsWithoutCsrfHint: forms.filter(f => f.method !== 'GET' && !f.csrfToken).length, passwordFormsOverHttp: forms.filter(f => f.hasPassword && /^http:/.test(f.page)).length,
  };
  const L = (title, rows, fmt) => `\n## ${title} (${rows.total ?? rows.length})\n` + ((rows.items || rows).slice(0, 200).map(r => '- ' + fmt(r)).join('\n') || '_none found_');
  out.markdown = `# Code analysis\n${out.method}\n\n` + Object.entries(summary).map(([k, v]) => `- ${k}: ${v}`).join('\n')
    + L('Technologies', libList, x => `${x.name}${x.versions.length ? ' ' + x.versions.join('/') : ''} (${x.hits} hits)`)
    + L('API endpoints', out.apiEndpoints, x => `${x.method} ${x.endpoint} ×${x.count}`)
    + L('Possible secrets', out.possibleSecrets, x => `[${x.severity}] ${x.title} — ${x.file}:${x.line} ${x.preview}`)
    + L('Risky code patterns', sinkList, x => `[${x.severity}] ${x.title} ×${x.occurrences}`)
    + L('Forms', out.forms, x => `${x.method} ${x.action} on ${x.page}${x.hasPassword ? ' (password)' : ''}${x.method !== 'GET' && !x.csrfToken ? ' (no CSRF token seen)' : ''}`)
    + L('Third parties', out.thirdParties, x => `${x.host} ×${x.uses}${x.scriptsWithoutIntegrity ? ` (${x.scriptsWithoutIntegrity} scripts without SRI)` : ''}`)
    + L('Page issues', out.pageIssues, x => `${x.page}: ${x.issues.join('; ')}`)
    + L('Published source maps', out.sourceMapsPublished, x => x) + L('Hidden comments', out.hiddenComments, x => `${x.page}: ${x.comment}`);
  return out;
}
