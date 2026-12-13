// Phase 2: JavaScript inspection. Static only: scripts are parsed with acorn, never executed.
import * as acorn from 'acorn';
import * as walk from 'acorn-walk';
import * as cheerio from 'cheerio';
import { abs, clip, tally, top, text } from './util.js';

const MAX_PARSE = 3e6; // skip AST for files larger than this (reported as 'too large')
const HTTP = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'request']);
const looksUrl = s => typeof s === 'string' && /^(\/(?!\/)|https?:\/\/|wss?:\/\/|\.\/|\.\.\/)[^\s]{1,300}$/.test(s);

/** Parse as module first, then as classic script. Returns {ast, error}. */
export function parseJs(code) {
  for (const sourceType of ['module', 'script']) {
    try { return { ast: acorn.parse(code, { ecmaVersion: 'latest', sourceType, allowHashBang: true, allowReturnOutsideFunction: true, locations: false }) }; }
    catch (e) { if (sourceType === 'script') return { error: e.message }; }
  }
}
const strOf = n => n?.type === 'Literal' && typeof n.value === 'string' ? n.value : n?.type === 'TemplateLiteral' && n.expressions.length === 0 ? n.quasis[0].value.cooked : n?.type === 'TemplateLiteral' ? n.quasis.map(q => q.value.cooked).join('{…}') : null;

/** AST analysis of a single script. */
export function analyzeScript(code) {
  const out = { endpoints: [], listeners: [], imports: [], dynamicImports: [], domQueries: 0, domMutations: 0, storage: [], parsed: false, error: null };
  if (code.length > MAX_PARSE) return { ...out, error: 'too large to parse' };
  const { ast, error } = parseJs(code);
  if (!ast) return { ...out, error };
  out.parsed = true;
  const add = (kind, url, method) => url && out.endpoints.push({ kind, url: clip(url, 300), method: method || null });
  walk.simple(ast, {
    CallExpression(n) {
      const c = n.callee;
      if (c.type === 'Identifier' && c.name === 'fetch') { const u = strOf(n.arguments[0]); const o = n.arguments[1]; let m = 'GET'; if (o?.type === 'ObjectExpression') for (const p of o.properties) if (p.key?.name === 'method' && strOf(p.value)) m = strOf(p.value).toUpperCase(); add('fetch', u, m); }
      else if (c.type === 'MemberExpression' && c.property.type === 'Identifier') {
        const name = c.property.name, obj = c.object.type === 'Identifier' ? c.object.name : '';
        if (name === 'open' && n.arguments.length >= 2 && /^(GET|POST|PUT|PATCH|DELETE|HEAD)$/i.test(strOf(n.arguments[0]) || '')) add('xhr', strOf(n.arguments[1]), strOf(n.arguments[0]).toUpperCase());
        else if (/^(axios|http|\$http|api|client|request|superagent|ky|got)$/i.test(obj) && HTTP.has(name)) add(obj, strOf(n.arguments[0]), name.toUpperCase());
        else if (obj === '$' || obj === 'jQuery') { if (/^(ajax|get|post|getJSON)$/.test(name)) add('jquery', strOf(n.arguments[0]), name === 'post' ? 'POST' : 'GET'); }
        else if (name === 'addEventListener') { const t = strOf(n.arguments[0]); if (t) out.listeners.push(t); }
        else if (/^(querySelector|querySelectorAll|getElementById|getElementsByClassName|getElementsByTagName)$/.test(name)) out.domQueries++;
        else if (/^(appendChild|removeChild|insertBefore|replaceChild|insertAdjacentHTML|append|prepend|remove|setAttribute|createElement)$/.test(name)) out.domMutations++;
        else if ((obj === 'localStorage' || obj === 'sessionStorage') && /^(get|set|remove)Item$/.test(name)) out.storage.push(`${obj}.${name}(${strOf(n.arguments[0]) ?? '…'})`);
      } else if (c.type === 'Identifier' && /^(WebSocket)$/.test(c.name)) add('websocket', strOf(n.arguments[0]));
    },
    NewExpression(n) {
      if (n.callee.type === 'Identifier' && n.callee.name === 'WebSocket') add('websocket', strOf(n.arguments[0]));
      if (n.callee.type === 'Identifier' && n.callee.name === 'EventSource') add('sse', strOf(n.arguments[0]));
    },
    ImportDeclaration(n) { out.imports.push(n.source.value); },
    ExportAllDeclaration(n) { out.imports.push(n.source.value); },
    ImportExpression(n) { const s = strOf(n.source); if (s) out.dynamicImports.push(s); },
    AssignmentExpression(n) { if (n.left.type === 'MemberExpression' && n.left.object.type === 'Identifier' && /^on[a-z]+$/.test(n.left.property.name || '')) out.listeners.push(n.left.property.name.slice(2)); },
    Literal(n) { if (looksUrl(n.value) && /\/(api|v\d+|graphql|rest|trpc|wp-json|ajax)\b/i.test(n.value)) out.endpoints.push({ kind: 'literal', url: clip(n.value, 300), method: null }); },
  });
  const called = new Set(out.endpoints.filter(e => e.kind !== 'literal').map(e => e.url));
  out.endpoints = out.endpoints.filter(e => e.kind !== 'literal' || !called.has(e.url));
  return out;
}

/**
 * Collect scripts per page in document order (this is the real loading order), then analyse each unique script once.
 * @param pages  crawled pages ({final, raw, dom})
 * @param found  Map url -> {type, body, url}
 * @param libs   (code, url) => [{name, version}] fingerprint callback
 */
export function inspectJs({ pages, found, libs = () => [] }) {
  const byUrl = new Map(), inline = [], order = [];
  for (const p of pages) {
    const $ = cheerio.load(text(p.raw)), seq = [];
    $('script').each((i, el) => {
      const src = $(el).attr('src'), type = $(el).attr('type') || 'classic', attrs = { async: $(el).is('[async]'), defer: $(el).is('[defer]'), module: type === 'module', integrity: $(el).attr('integrity') || null, crossorigin: $(el).attr('crossorigin') ?? null, inHead: $(el).parents('head').length > 0 };
      if (/ld\+json|json|template|x-/.test(type) && !src) return;
      if (src) { const u = abs(src, p.final); if (u) { seq.push({ kind: 'external', url: u, ...attrs }); if (!byUrl.has(u)) byUrl.set(u, { url: u, pages: new Set() }); byUrl.get(u).pages.add(p.final); } }
      else { const code = $(el).contents().text(); if (code.trim()) { const id = inline.length; inline.push({ id, page: p.final, bytes: Buffer.byteLength(code), code, ...attrs }); seq.push({ kind: 'inline', inlineId: id, bytes: Buffer.byteLength(code), ...attrs }); } }
    });
    order.push({ page: p.final, scripts: seq });
  }
  const libCount = new Map(), endpoints = new Map(), listeners = new Map(), deps = [];
  const files = [];
  const handle = (label, code, url, pagesSet) => {
    const a = analyzeScript(code), l = libs(code, url);
    for (const x of l) tally(libCount, x.name + (x.version ? '@' + x.version : ''));
    for (const e of a.endpoints) { const k = `${e.method || '-'} ${e.url}`; const v = endpoints.get(k) || { ...e, sources: new Set() }; v.sources.add(label); endpoints.set(k, v); }
    for (const t of a.listeners) tally(listeners, t);
    for (const s of [...a.imports, ...a.dynamicImports]) deps.push({ from: label, spec: s, dynamic: a.dynamicImports.includes(s) });
    const mapRef = [...code.matchAll(/[#@] sourceMappingURL=([^\s*]+)/g)].pop()?.[1] || null;
    return { label, bytes: Buffer.byteLength(code), minified: code.split('\n').some(x => x.length > 500), parsed: a.parsed, parseError: a.error, libraries: l, endpointCount: a.endpoints.length, listenerTypes: [...new Set(a.listeners)], domQueries: a.domQueries, domMutations: a.domMutations, storageAccess: [...new Set(a.storage)].slice(0, 10), sourceMap: mapRef && !mapRef.startsWith('data:') ? abs(mapRef, url || '') : mapRef ? 'inline (data URI)' : null, pagesUsing: pagesSet ? pagesSet.size : null };
  };
  for (const { url, pages: ps } of byUrl.values()) {
    const item = found.get(url);
    if (!item) { files.push({ label: url, url, retrieved: false, pagesUsing: ps.size }); continue; }
    files.push({ url, retrieved: true, ...handle(url, text(item.body), url, ps) });
  }
  for (const s of inline) files.push({ inline: true, inlineId: s.id, page: s.page, ...handle(`inline#${s.id} (${s.page})`, s.code, s.page) });
  return {
    summary: { externalScripts: byUrl.size, inlineScripts: inline.length, totalBytes: files.reduce((n, f) => n + (f.bytes || 0), 0), unparsed: files.filter(f => f.retrieved !== false && !f.parsed).length, sourceMaps: files.filter(f => f.sourceMap).length },
    loadOrder: order, files, libraries: top(libCount).map(([lib, files]) => ({ library: lib, files })),
    endpoints: [...endpoints.values()].map(e => ({ ...e, sources: [...e.sources].slice(0, 5) })).slice(0, 1000),
    eventListeners: top(listeners, 40).map(([event, count]) => ({ event, count })),
    dependencies: deps.slice(0, 2000), inline: inline.map(({ code, ...rest }) => ({ ...rest, preview: clip(code, 160) })),
    inlineSources: inline,
  };
}
