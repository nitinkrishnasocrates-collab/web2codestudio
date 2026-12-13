// Orchestrates the intelligence modules and returns the files to add to the export.
import * as cheerio from 'cheerio';
import { extractHtml } from './htmlExtractor.js';
import { analyzeCss } from './cssAnalyzer.js';
import { inspectJs } from './jsInspector.js';
import { catalogAssets } from './assetCatalog.js';
import { detectTech } from './techDetector.js';
import { analyzeSeo } from './seoAnalyzer.js';
import { abs, text } from './util.js';

/** Run one module; a failure in one must never lose the others. */
const guard = (name, fn, errors) => { try { return fn(); } catch (e) { errors.push({ module: name, error: String(e.message).split('\n')[0] }); return { error: String(e.message).split('\n')[0] }; } };

/**
 * @param {object} c
 * @param c.pages   crawled pages  c.found Map(url -> resource)   c.info  file -> {url}   c.uses Map(url -> Set(pages))
 * @returns {Object<string,string|Buffer>} files keyed by export path
 */
export function buildIntel({ pages, found, info = {}, uses = new Map(), sameSite, broken = [], failed = [], sitemaps = [], disallowed = [] }) {
  const errors = [], t0 = Date.now(), fileByUrl = new Map(Object.entries(info).map(([f, i]) => [i.url, f]));
  const fileOf = u => fileByUrl.get(u) || null;

  const html = guard('html', () => ({ pages: pages.map(p => extractHtml(p.dom, p.final, sameSite)) }), errors);

  const sheets = [];
  for (const [url, it] of found) if (it.type === 'stylesheet') sheets.push({ name: url, origin: 'external', css: text(it.body) });
  for (const p of pages) {
    const $ = cheerio.load(text(p.raw));
    $('style').each((i, el) => { const css = $(el).contents().text(); if (css.trim()) sheets.push({ name: `${p.final}#style-${i}`, origin: 'internal', css }); });
    const inline = $('[style]').map((_, e) => `x{${$(e).attr('style')}}`).get().join('\n');
    if (inline) sheets.push({ name: `${p.final}#inline-styles`, origin: 'inline', css: inline });
  }
  const css = guard('css', () => analyzeCss(sheets), errors);

  const js = guard('js', () => inspectJs({ pages, found, libs: (code, url) => detectTech({ pages: [], found: new Map([[url || 'x', { type: 'script', body: code }]]) }).technologies.filter(t => /framework|library|Build/.test(t.category)).map(t => ({ name: t.name, version: t.version })) }), errors);

  const cssRefs = new Map();
  if (css.referencedUrls) for (const r of css.referencedUrls) for (const f of r.files) { const u = abs(r.url, f.split('#')[0]); if (u) cssRefs.set(u, [...(cssRefs.get(u) || []), f]); }
  const assets = guard('assets', () => catalogAssets({ found, pages, fileOf, uses, cssRefs, sameSite }), errors);
  const technologies = guard('technologies', () => detectTech({ pages, found }), errors);
  const seo = guard('seo', () => analyzeSeo({ pages, broken, failed, sameSite, sitemaps, disallowed }), errors);

  const out = {}, put = (n, v) => { out[`metadata/intel/${n}.json`] = JSON.stringify(v, null, 2); };
  const inlineSources = js.inlineSources;
  if (js.inlineSources) delete js.inlineSources;
  put('html', html); put('css', css); put('javascript', js); put('assets', assets); put('technologies', technologies); put('seo', seo);
  // Inline scripts become real files so they can be viewed and downloaded like any other source
  for (const s of inlineSources || []) out[`extracted/inline-scripts/script-${s.id}.js`] = `// Inline script from ${s.page}\n${s.code}`;
  put('summary', {
    generatedAt: new Date().toISOString(), seconds: (Date.now() - t0) / 1000, errors,
    pages: pages.length, technologies: technologies.summary, assets: assets.count ? { count: assets.count, bytes: assets.totalBytes, duplicateGroups: assets.duplicates?.length } : null,
    css: css.files ? { files: css.files.length, colors: css.palette?.length, breakpoints: css.responsive?.breakpoints?.map(b => b.px) } : null, javascript: js.summary, seo: seo.summary,
  });
  return out;
}
