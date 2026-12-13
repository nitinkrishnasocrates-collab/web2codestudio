import { chromium } from 'playwright';
import beautify from 'js-beautify';
import * as cheerio from 'cheerio';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { startProxy } from './securityService.js';
import { analyzeSite } from './codeAnalyzer.js';
import { buildIntel } from './intel/index.js';

const SKIP = /\.(pdf|zip|rar|7z|exe|dmg|apk|mp[34]|avi|mov|docx?|xlsx?|pptx?|png|jpe?g|gif|webp|svg|ico|css|js|json|xml|txt)$/i;
const bare = h => h.replace(/^www\./, '');
const norm = (href, from) => {
  try { const u = new URL(href, from); if (!/^https?:$/.test(u.protocol)) return null; if (!/^#!?\//.test(u.hash)) u.hash = ''; return u.href; } catch { return null; }
};
// URL -> safe file path that mirrors the site's own layout
const mirror = (u, isPage) => {
  const x = new URL(u), seg = x.pathname.split('/').filter(Boolean).map(s => s.replace(/[^\w.@~-]/g, '_').replace(/^\.+$/, '_').slice(-100));
  if (isPage && /^#!?\//.test(x.hash)) seg.push('__hash', ...x.hash.replace(/^#!?\//, '').split('/').filter(Boolean).map(s => s.replace(/[^\w-]/g, '_')));
  if (!path.posix.extname(seg.at(-1) || '') || x.pathname.endsWith('/')) seg.push(isPage ? 'index.html' : '__file');
  let p = seg.join('/');
  if (isPage && !/\.html?$/i.test(p)) p += '/index.html';
  if (x.search) p = p.replace(/(\.\w+)?$/, e => '-' + createHash('md5').update(x.search).digest('hex').slice(0, 6) + e);
  return p;
};

async function robots(ctx, origin) {
  try {
    const r = await ctx.request.get(origin + '/robots.txt', { timeout: 8000 });
    if (!r.ok()) return [];
    const out = []; let on = false;
    for (const line of (await r.text()).split(/\r?\n/)) {
      const [k, ...v] = line.split('#')[0].split(':'), val = v.join(':').trim(), key = k.trim().toLowerCase();
      if (key === 'user-agent') on = val === '*';
      else if (on && key === 'disallow' && val) out.push(val.split('*')[0]);
    }
    return out;
  } catch { return []; }
}

export async function inspectSite(startUrl, { max = 100, depth = 50, staticSnapshot = false, cancelled = () => false, direct = false, onEvent = null } = {}, progress = () => {}) {
  const proxy = direct ? null : await startProxy(); // direct: tests only
  let browser;
  try {
    browser = await chromium.launch({
      ...(proxy && { proxy: { server: `http://127.0.0.1:${proxy.address().port}`, bypass: '<-loopback>' } }),
      executablePath: process.env.CHROMIUM_PATH || undefined,
      args: ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--disable-dev-shm-usage'],
    });
    const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1366, height: 768 } });
    const start = norm(startUrl), origin = new URL(start);
    const found = new Map(), failed = [], pages = [], seen = new Set([start]), queue = [start];
    const disallow = await robots(ctx, origin.origin);
    // budgets scale with the page limit (override with W2C_MAX_BYTES / W2C_MAX_MINUTES)
    const BYTES = Number(process.env.W2C_MAX_BYTES) || Math.min(150e6 + max * 4e6, 4e9), MINUTES = Number(process.env.W2C_MAX_MINUTES) || Math.min(20 + max * 0.05, 1200);
    const deadline = Date.now() + MINUTES * 60e3, WORKERS = max > 500 ? 8 : 3, SEEN = Math.max(5000, max * 10);
    const depths = new Map([[start, 0]]), parents = new Map(), uses = new Map(), claimed = new Set(), external = new Set(), broken = [], blocked = [];
    const allowed = u => !disallow.some(d => new URL(u).pathname.startsWith(d));
    const sameSite = u => bare(new URL(u).hostname) === bare(origin.hostname);
    // Live events: every one is emitted when the work actually happens (see services/live). Failures here never break a crawl.
    const ev = (type, d, body) => { try { onEvent?.(type, d, body); } catch { /* live reporting is best effort */ } };
    const localPath = u => 'original/' + (sameSite(u) ? mirror(u) : `_ext/${new URL(u).host.replace(':', '_')}/${mirror(u)}`);
    const announce = (u, item) => ev('file_extracted', { path: localPath(u), url: u, rtype: item.type, ct: item.ct, status: 'extracting' }, item.body);
    ev('inspection_started', { url: startUrl, max, depth, staticSnapshot });
    const add = (u, d, from) => {
      if (from) (parents.get(u) || parents.set(u, new Set()).get(u)).add(from);
      if (seen.has(u) || d > depth || seen.size >= SEEN || SKIP.test(new URL(u).pathname)) return;
      if (!allowed(u)) return void blocked.push(u);
      seen.add(u); depths.set(u, d); queue.push(u);
      ev('page_discovered', { url: u, depth: d, queued: true, from: from || null });
    };
    const fail = (url, reason, page, type, status) => failed.push({ url, reason, page, type, status: status ?? null, detectedAt: new Date().toISOString() });
    let total = 0, n = 0;

    const grab = async (res, from) => {
      const req = res.request(), type = req.resourceType(), status = res.status();
      if (type === 'document' || req.method() !== 'GET' || !/^https?:/.test(res.url()) || (status >= 300 && status < 400)) return;
      (uses.get(res.url()) || uses.set(res.url(), new Set()).get(res.url())).add(from);
      if (claimed.has(res.url())) return;
      claimed.add(res.url());
      let lp = null; try { lp = localPath(res.url()); } catch {}
      const note = (type2, d) => lp && ev(type2, { path: lp, url: res.url(), rtype: type, ct: res.headers()['content-type'], ...d });
      note('resource_discovered', { status: 'discovered' });
      try {
        if (!res.ok()) throw new Error(`HTTP ${status}`);
        if (Number(res.headers()['content-length']) > 10e6) throw new Error('File too large');
        note('file_fetch_started', { status: 'fetching', size: Number(res.headers()['content-length']) || null });
        const body = await res.body().catch(async () => { // body evicted: fetch again through the same safe proxy
          const r = await ctx.request.get(res.url(), { timeout: 15000 });
          if (!r.ok()) throw new Error(`HTTP ${r.status()}`);
          return r.body();
        });
        if (body.length > 10e6 || total + body.length > BYTES) throw new Error('Size limit reached');
        total += body.length;
        const item = { type, body, url: res.url(), ct: res.headers()['content-type'] || 'application/octet-stream', headers: res.headers() };
        if (type === 'script') // router tables inside bundles name pages that no visible link points to
          for (const [, route] of String(body).matchAll(/\b(?:path|to|href)\s*:\s*["'`](\/[\w\-/]*)["'`]/g)) {
            const u = norm(route, origin.origin);
            if (u) add(u, depths.get(from) + 1, from);
          }
        for (let r = req; r; r = r.redirectedFrom()) found.set(r.url(), item);
        note('file_extracted', { status: 'extracting', size: body.length }, body);
      } catch (e) { fail(res.url(), e.message, from, type, status); note('file_updated', { status: /Size limit|too large/i.test(e.message) ? 'skipped' : 'failed', error: e.message }); }
    };

    async function visit(url) {
      const page = await ctx.newPage(), pending = [];
      try {
        await page.addInitScript(() => { window.__routes = []; for (const k of ['pushState', 'replaceState']) { const f = history[k]; history[k] = function (...a) { const r = f.apply(this, a); window.__routes.push(location.href); return r; }; } });
        page.on('requestfailed', r => { const reason = r.failure()?.errorText || ''; if (!/ERR_ABORTED/.test(reason)) fail(r.url(), reason, url, r.resourceType()); });
        page.on('response', res => pending.push(grab(res, url)));
        const main = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
        { // the document itself is shown the moment the navigation answers, before scrolling and idle-waiting finish
          const at = page.url(), early = await main?.body().catch(() => null);
          if (early) ev('file_extracted', { path: 'original/' + mirror(at, true), url: at, rtype: 'document', ct: 'text/html', status: 'extracting', origin: 'original', kind: 'original response' }, early);
        }
        await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
        await page.evaluate(async () => { // trigger lazy loading
          for (let y = 0; y < Math.min(document.body?.scrollHeight || 0, 20000); y += 600) { scrollTo(0, y); await new Promise(r => setTimeout(r, 150)); }
          scrollTo(0, 0);
        });
        await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
        if (url === start) { const shot = await page.screenshot({ type: 'jpeg', quality: 60 }).catch(() => null); if (shot) ev('asset_preview_ready', { kind: 'screenshot', url, size: shot.length }, shot); }
        await Promise.allSettled(pending);
        await page.evaluate(() => { // keep CSS-in-JS rules that only exist in the CSSOM
          for (const s of document.querySelectorAll('style')) if (!s.textContent.trim() && s.sheet) try { s.textContent = [...s.sheet.cssRules].map(r => r.cssText).join('\n'); } catch {}
        });
        const dom = await page.content(), final = page.url(), raw = await main.body().catch(() => Buffer.from(dom));
        const info = await page.evaluate(() => ({ title: document.title, links: [...[...document.links].map(a => a.href), ...(window.__routes || [])] }));
        const out = new Set();
        for (const l of info.links) {
          const u = norm(l, final);
          if (!u) continue;
          if (!sameSite(u)) { external.add(u); out.add(u); continue; }
          out.add(u); add(u, depths.get(url) + 1, url);
        }
        return { url, final, raw, dom, title: info.title, links: [...out], depth: depths.get(url), status: main?.status(), headers: main?.headers() || {} };
      } finally { await page.close(); }
    }

    const finals = new Set();
    let active = 0;
    async function crawl(url) {
      progress({ done: pages.length, total: Math.min(max, seen.size), discovered: seen.size, current: url });
      let p, error;
      for (let attempt = 0; attempt < 2; attempt++) {
        try { p = await visit(url); error = null; if (p.status < 500 && p.status !== 429) break; } catch (e) { error = e; }
        await new Promise(r => setTimeout(r, 1500));
      }
      if (error && url === start) throw error;
      if (error || p.status >= 400) broken.push({ url, status: p?.status ?? null, reason: error ? error.message.split('\n')[0] : `HTTP ${p.status}` });
      if (!p || (p.status >= 400 && url !== start) || !sameSite(p.final) || finals.has(norm(p.final))) return;
      finals.add(norm(p.final));
      pages.push(p);
      { const pp = mirror(p.final, true); // rendered DOM is the reconstructed version of the page
        ev('page_discovered', { url: p.final, title: p.title, depth: p.depth, status: p.status, path: 'original/' + pp });
        ev('file_extracted', { path: 'reconstructed/' + pp, url: p.final, rtype: 'document', ct: 'text/html', status: 'extracting', origin: 'reconstructed', kind: 'rendered DOM (reconstructed)' }, p.dom);
        ev('file_extracted', { path: 'original/' + pp, url: p.final, rtype: 'document', ct: 'text/html', status: 'extracting', origin: 'original', kind: 'original response' }, p.raw); }
    }
    await crawl(queue.shift());

    // Sitemaps, including sitemap indexes and those listed in robots.txt
    const maps = [origin.origin + '/sitemap.xml'];
    try { const r = await ctx.request.get(origin.origin + '/robots.txt', { timeout: 8000 }); if (r.ok()) for (const m of (await r.text()).matchAll(/^sitemap:\s*(\S+)/gim)) maps.push(m[1]); } catch {}
    for (let i = 0; i < maps.length && i < 20 && depth > 0 && !cancelled(); i++) {
      try {
        if (!sameSite(maps[i])) continue;
        const r = await ctx.request.get(maps[i], { timeout: 10000 });
        if (!r.ok()) continue;
        const xml = await r.text();
        for (const m of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
          const u = norm(m[1].replace(/&amp;/g, '&'));
          if (!u) continue;
          if (xml.includes('<sitemapindex')) { if (!maps.includes(u)) maps.push(u); } else if (sameSite(u)) add(u, 1);
        }
      } catch {}
    }

    const running = new Set();
    for (;;) {
      while (running.size < WORKERS && queue.length && pages.length + active < max && !cancelled() && Date.now() < deadline) {
        active++;
        const job = crawl(queue.shift()).finally(() => { active--; running.delete(job); });
        running.add(job);
        await new Promise(r => setTimeout(r, 300));
      }
      if (!running.size) break;
      await Promise.race(running);
    }
    progress({ done: pages.length, total: pages.length, discovered: seen.size, current: 'Verifying failures and writing reports…' });

    // Re-request each failure once before calling it missing
    const bad = [...new Map(failed.map(f => [f.url, f])).values()].filter(f => !found.has(f.url));
    for (const [i, f] of bad.entries()) {
      f.verification = 'uncertain';
      if (i < Math.min(100 + max, 1000) && /^https?:/.test(f.url) && !/BLOCKED|File too large|Size limit/.test(f.reason)) try {
        const r = await ctx.request.get(f.url, { timeout: 8000 });
        f.status = r.status();
        f.verification = r.ok() ? 'loads on retry' : [404, 410].includes(r.status()) ? 'confirmed missing' : 'uncertain';
      } catch {}
      f.recommendation = f.verification === 'confirmed missing' ? 'Restore the file or fix the reference on the source page.'
        : f.verification === 'loads on retry' ? 'Temporary or browser-only failure. Inspect again.' : 'Check access rules, CORS or server logs; it may be blocked rather than missing.';
    }

    // Chunks that load only on interaction: follow literal import('…') references (Map iteration also visits new entries)
    for (const [u, item] of found) {
      if (item.type !== 'script' || found.size > 3000 + max * 5) continue;
      for (const [, spec] of String(item.body).matchAll(/\bimport\(\s*["'`]((?:\.{0,2}\/)[^"'`$]+)["'`]\s*\)/g)) {
        const next = norm(spec, u);
        if (!next || found.has(next) || !sameSite(next) || !allowed(next)) continue;
        try {
          const r = await ctx.request.get(next, { timeout: 10000 }), body = await r.body();
          if (!r.ok() || body.length > 10e6 || total + body.length > BYTES) continue;
          total += body.length;
          found.set(next, { type: 'script', body, url: next, ct: r.headers()['content-type'] || 'text/javascript' });
          announce(next, found.get(next));
        } catch (e) { fail(next, e.message, u, 'script'); }
      }
    }
    // Assets the browser never requests on its own: favicons, social images, every srcset candidate, video posters
    {
      const want = new Map();
      for (const p of pages) {
        const $ = cheerio.load(p.dom);
        const push = (href, type) => { const u = href && norm(href.trim(), p.final); if (u && !found.has(u) && !want.has(u)) want.set(u, type); };
        $('link[rel*="icon"],link[rel="apple-touch-icon"],link[rel="mask-icon"]').each((_, l) => push($(l).attr('href'), 'image'));
        $('meta[property="og:image"],meta[name="twitter:image"]').each((_, m) => push($(m).attr('content'), 'image'));
        $('img[srcset],source[srcset]').each((_, el) => $(el).attr('srcset').split(',').forEach(c => push(c.trim().split(/\s+/)[0], 'image')));
        $('video[poster]').each((_, v) => push($(v).attr('poster'), 'image'));
        if (want.size > 400) break;
      }
      for (const [u, type] of want) {
        if (cancelled() || !allowed(u) || total >= BYTES) break;
        try {
          const r = await ctx.request.get(u, { timeout: 10000 }), body = await r.body();
          if (!r.ok() || body.length > 10e6 || total + body.length > BYTES) continue;
          total += body.length;
          found.set(u, { type, body, url: u, ct: r.headers()['content-type'] || 'application/octet-stream', headers: r.headers() });
          announce(u, found.get(u));
        } catch (e) { fail(u, e.message, start, type); }
      }
    }
    if (!pages.length) throw new Error('No page captured. If the site redirects to another domain, inspect that address.');
    const files = {}, routes = {}, assets = {}, redirects = {}, extMap = [], info = {};
    const hosts = [...new Set([origin.host, ...pages.map(p => new URL(p.final).host)])];
    const keyOf = u => { const x = new URL(u); return (sameSite(u) ? '' : '/_ext/' + x.host) + x.pathname + x.search; };
    const save = (file, body, url, kind) => {
      files[file] = body; info[file] = { url, kind };
      if (/^(readable|sources|extracted)\//.test(file)) ev('file_extracted', { path: file, url, kind, status: 'extracting' }, body); // derived files appear as they are produced
    };
    for (const p of pages) {
      p.path = mirror(p.final, true);
      const hash = new URL(p.final).hash;
      const key = /^#!?\//.test(hash) ? '/__hash/' + hash.replace(/^#!?\//, '') : keyOf(p.final);
      routes[key] = { file: p.path, type: 'text/html; charset=utf-8' };
      if (norm(p.url) !== norm(p.final) && !hash && keyOf(p.url) !== key) redirects[keyOf(p.url)] = key;
      save('original/' + p.path, p.raw, p.final, 'original response');
      save('reconstructed/' + p.path, p.dom, p.final, 'rendered DOM (reconstructed)');
    }
    for (const [u, item] of found) {
      const file = sameSite(u) ? mirror(u) : `_ext/${new URL(u).host.replace(':', '_')}/${mirror(u)}`;
      assets[keyOf(u)] = { file, type: item.ct };
      if (!sameSite(u)) extMap.push([u, keyOf(u)]);
      if (!info['original/' + file]) save('original/' + file, item.body, u, 'original');
    }
    // Original source files, when the site publishes source maps; readable copies of minified code otherwise
    for (const [u, item] of found) {
      if (!['script', 'stylesheet'].includes(item.type) || !sameSite(u)) continue;
      ev('file_updated', { path: localPath(u), status: 'processing' }); // beautify + source-map recovery for this file
      const text = String(item.body), ref = [...text.matchAll(/[#@] sourceMappingURL=([^\s*]+)/g)].pop()?.[1];
      if (/\.(m?js|css)$/.test(mirror(u)) && text.split('\n').some(l => l.length > 500))
        save('readable/' + mirror(u), (item.type === 'script' ? beautify.js : beautify.css)(text, { indent_size: 2 }), u, 'reformatted copy');
      if (!ref) continue;
      try {
        let raw;
        if (ref.startsWith('data:')) raw = Buffer.from(ref.split(',')[1], 'base64').toString();
        else {
          const next = new URL(ref, u).href;
          if (!sameSite(next) || !allowed(next)) continue;
          const r = await ctx.request.get(next, { timeout: 10000 });
          if (!r.ok()) continue;
          raw = await r.text();
        }
        const map = JSON.parse(raw);
        map.sources.forEach((name, i) => {
          const body = map.sourcesContent?.[i];
          if (body == null || total + body.length > BYTES) return;
          total += body.length;
          const clean = name.replace(/^[a-z-]+:\/*/i, '').split(/[\\/]/).filter(s => s && !/^\.+$/.test(s)).map(s => s.replace(/[^\w.@~-]/g, '_')).join('/');
          if (clean) save('sources/' + clean, body, u, 'original source from source map');
        });
      } catch {}
    }
    // Inline <svg> elements become standalone .svg files (original markup; the page HTML itself is not rewritten)
    {
      const seenSvg = new Set(); let k = 0;
      for (const p of pages) {
        if (k >= 300) break;
        const $ = cheerio.load(p.dom);
        $('svg').each((_, el) => {
          if (k >= 300 || $(el).parents('svg').length) return;
          let markup = $.html(el);
          if (!/xmlns=/.test(markup.slice(0, 300))) markup = markup.replace(/^<svg/, '<svg xmlns="http://www.w3.org/2000/svg"');
          const h = createHash('sha1').update(markup).digest('hex').slice(0, 10);
          if (markup.length < 40 || seenSvg.has(h)) return;
          seenSvg.add(h);
          const name = ($(el).attr('id') || $(el).attr('aria-label') || ($(el).attr('class') || '').split(/\s+/)[0] || 'inline').replace(/[^\w-]/g, '_').slice(0, 40) || 'inline';
          save(`extracted/inline-svg/${name}-${h}.svg`, markup, p.final, 'extracted inline SVG'); k++;
        });
      }
    }
    extMap.sort((a, b) => b[0].length - a[0].length);
    let analysis = null;
    try { progress({ done: pages.length, total: pages.length, discovered: seen.size, current: 'Analysing code…' }); analysis = analyzeSite({ pages, found, files, sameSite, start }); } catch (e) { analysis = { error: String(e.message).split('\n')[0] }; }
    let intel = {};
    try {
      progress({ done: pages.length, total: pages.length, discovered: seen.size, current: 'Building HTML, CSS, JS, asset, technology and SEO reports…' });
      intel = buildIntel({ pages, found, info, uses, sameSite, broken, failed: bad, sitemaps: maps, disallowed: [...new Set(blocked)] });
    } catch (e) { intel = { 'metadata/intel/summary.json': JSON.stringify({ errors: [{ module: 'intel', error: String(e.message).split('\n')[0] }] }) }; }
    const meta = { start: Object.keys(routes)[0], hosts, routes, assets, redirects, external: extMap };
    const list = pages.map(p => ({ url: p.url, path: p.path, title: p.title, status: p.status, depth: p.depth,
      linkedFrom: [...(parents.get(p.url) || [])], linksTo: p.links.filter(sameSite), externalLinks: p.links.filter(u => !sameSite(u)) }));
    const report = { startUrl, generatedAt: new Date().toISOString(), maxPages: max, maxDepth: depth, staticSnapshot, stoppedByUser: cancelled(),
      pagesDiscovered: seen.size, pagesCrawled: pages.length, pagesFailed: broken.length, pagesRestricted: blocked.length, unvisited: queue, pagesNotCrawled: queue.length, externalLinks: external.size, pages: list,
      brokenPages: broken.map(b => ({ ...b, linkedFrom: [...(parents.get(b.url) || [])] })), disallowedByRobots: [...new Set(blocked)],
      sharedResources: [...uses].filter(([, s]) => s.size > 1).map(([url, s]) => ({ url, pages: s.size })),
      warnings: pages.some(p => [401, 403, 429].includes(p.status)) ? ['Some pages require a login or restrict automated visits.'] : [] };
    const esc = v => String(v ?? '').replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
    const table = (title, cols, rows) => `<h2>${title} (${rows.length})</h2><table><tr>${cols.map(c => `<th>${c}</th>`).join('')}</tr>${rows.map(r => `<tr>${cols.map(c => `<td>${esc(Array.isArray(r[c]) ? r[c].join(' ') : r[c])}</td>`).join('')}</tr>`).join('')}</table>`;
    const html = `<!doctype html><meta charset="utf-8"><title>Inspection report</title><style>body{font:13px sans-serif;margin:24px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:4px;text-align:left;word-break:break-all}</style><h1>${esc(startUrl)}</h1><p>${pages.length} crawled of ${seen.size} discovered; ${queue.length} not crawled; ${external.size} external links.</p>`
      + table('Pages', ['url', 'status', 'depth', 'title', 'linkedFrom'], list) + table('Broken pages', ['url', 'reason', 'linkedFrom'], report.brokenPages)
      + table('Failed resources', ['url', 'type', 'status', 'reason', 'page', 'verification', 'recommendation', 'detectedAt'], bad);
    const csv = v => `"${String(v ?? '').replace(/^[=+@-]/, "'$&").replace(/"/g, '""')}"`;
    Object.assign(files, {
      'metadata/inspection-report.json': JSON.stringify(report, null, 2),
      'metadata/resource-report.json': JSON.stringify({ retrieved: Object.entries(info).map(([path, i]) => ({ path, ...i })), failed: bad }, null, 2),
      'metadata/pages.csv': ['url,status,depth,title,file', ...list.map(p => [p.url, p.status, p.depth, p.title, p.path].map(csv).join(','))].join('\n'),
      'metadata/sitemap.xml': `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${list.map(p => `<url><loc>${esc(p.url)}</loc></url>`).join('')}</urlset>`,
      'metadata/report.html': html,
      'metadata/routes.json': JSON.stringify(meta, null, 2),
      ...intel,
      ...(analysis && { 'metadata/code-analysis.json': JSON.stringify(analysis, null, 2), 'metadata/code-analysis.md': analysis.markdown || '' }),
      'preview.js': readFileSync(new URL('./preview.js', import.meta.url), 'utf8'),
      'serve.mjs': "import fs from 'node:fs';\nimport { startPreview } from './preview.js';\nconst meta = JSON.parse(fs.readFileSync('metadata/routes.json'));\nconst p = await startPreview(meta, f => fs.existsSync(f) ? fs.readFileSync(f) : null, process.argv[2] || 'original', 3000);\nconsole.log(p.url + meta.start);\n",
      'package.json': '{"type":"module"}',
      'README.md': 'Run `node serve.mjs` (or `node serve.mjs reconstructed`) in this folder. original/ holds captured bytes; reconstructed/ holds rendered DOM. Server source code cannot be captured.\n',
      'run.bat': '@echo off\r\ncd /d "%~dp0"\r\nnode serve.mjs\r\n',
    });
    try { const pg = await ctx.newPage(); await pg.setContent(html); files['metadata/report.pdf'] = await pg.pdf({ format: 'A4', landscape: true }); await pg.close(); } catch {}
    files['metadata/manifest.json'] = JSON.stringify({ files: Object.entries(files).map(([path, c]) => ({ path, size: Buffer.byteLength(c), url: null, kind: 'generated', ...info[path] })), unavailable: bad.map(f => f.url) }, null, 2);
    return files;
  } finally {
    await browser?.close();
    proxy?.closeAllConnections(); proxy?.close();
  }
}
