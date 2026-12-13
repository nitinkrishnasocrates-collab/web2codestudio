// Phase 5: SEO, link and security-header analysis (works on data the crawler already captured).
import * as cheerio from 'cheerio';
import { abs, clip, text, tally, top } from './util.js';

const SEC_HEADERS = [
  ['strict-transport-security', 'HSTS', 'high', 'Add Strict-Transport-Security to force HTTPS.'],
  ['content-security-policy', 'Content-Security-Policy', 'high', 'Add a CSP to limit where scripts and other resources load from.'],
  ['x-content-type-options', 'X-Content-Type-Options', 'medium', 'Send X-Content-Type-Options: nosniff.'],
  ['x-frame-options', 'X-Frame-Options / frame-ancestors', 'medium', 'Send X-Frame-Options or a CSP frame-ancestors directive to prevent clickjacking.'],
  ['referrer-policy', 'Referrer-Policy', 'low', 'Set a Referrer-Policy such as strict-origin-when-cross-origin.'],
  ['permissions-policy', 'Permissions-Policy', 'low', 'Restrict powerful browser features with Permissions-Policy.'],
];

/** Inspect one response's headers. */
export function securityHeaders(headers = {}) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const csp = String(h['content-security-policy'] || '');
  const results = SEC_HEADERS.map(([key, label, severity, fix]) => {
    const present = key === 'x-frame-options' ? !!(h[key] || /frame-ancestors/i.test(csp)) : !!h[key];
    return { header: label, present, value: present ? clip(h[key] || csp, 160) : null, severity, recommendation: present ? null : fix };
  });
  const leaks = ['server', 'x-powered-by', 'x-aspnet-version'].filter(k => h[k] && /\d/.test(h[k])).map(k => `${k}: ${h[k]}`);
  const missing = results.filter(r => !r.present);
  const score = Math.max(0, 100 - missing.reduce((n, r) => n + ({ high: 25, medium: 15, low: 8 })[r.severity], 0) - leaks.length * 5);
  return { score, results, versionDisclosure: leaks };
}

/** Per-page SEO audit from the rendered DOM. */
export function auditPage(p, sameSite) {
  const $ = cheerio.load(p.dom || text(p.raw)), meta = n => $(`meta[name="${n}"]`).attr('content')?.trim() || null, prop = n => $(`meta[property="${n}"]`).attr('content')?.trim() || null;
  const title = $('title').first().text().trim() || null, description = meta('description'), canonical = $('link[rel="canonical"]').attr('href') || null;
  const robots = meta('robots'), imgs = $('img'), missingAlt = imgs.filter((_, i) => $(i).attr('alt') === undefined).length, emptyAlt = imgs.filter((_, i) => $(i).attr('alt') === '').length;
  const og = Object.fromEntries($('meta[property^="og:"]').map((_, m) => [$(m).attr('property'), $(m).attr('content')]).get());
  const twitter = Object.fromEntries($('meta[name^="twitter:"]').map((_, m) => [$(m).attr('name'), $(m).attr('content')]).get());
  const h1 = $('h1').length, ldTypes = [];
  $('script[type="application/ld+json"]').each((_, s) => { try { const d = JSON.parse($(s).contents().text()); for (const x of Array.isArray(d) ? d : d['@graph'] || [d]) if (x?.['@type']) ldTypes.push(...[].concat(x['@type'])); } catch {} });
  const links = $('a[href]').map((_, a) => abs($(a).attr('href'), p.final)).get().filter(u => u && /^https?:/.test(u));
  const words = $('body').clone().find('script,style,noscript').remove().end().text().split(/\s+/).filter(Boolean).length;
  const issues = [], add = (severity, message) => issues.push({ severity, message });
  if (!title) add('high', 'Missing <title>'); else if (title.length < 15) add('low', `Title is short (${title.length} chars)`); else if (title.length > 60) add('low', `Title is long (${title.length} chars); search results usually cut it near 60`);
  if (!description) add('medium', 'Missing meta description'); else if (description.length < 50) add('low', `Meta description is short (${description.length} chars)`); else if (description.length > 160) add('low', `Meta description is long (${description.length} chars)`);
  if (h1 === 0) add('medium', 'No <h1> heading'); else if (h1 > 1) add('low', `${h1} <h1> headings`);
  if (!$('html').attr('lang')) add('medium', 'Missing lang attribute on <html>');
  if (!$('meta[name="viewport"]').length) add('medium', 'Missing viewport meta tag (not mobile-friendly)');
  if (!canonical) add('low', 'No canonical URL');
  if (missingAlt) add('medium', `${missingAlt} image(s) without an alt attribute`);
  if (/noindex/i.test(robots || '')) add('info', 'Page is marked noindex');
  if (!og['og:title'] || !og['og:image']) add('low', 'Incomplete Open Graph tags (og:title / og:image)');
  if (words < 150) add('low', `Thin content (${words} words)`);
  const skipped = []; let prev = 0;
  $('h1,h2,h3,h4,h5,h6').each((_, h) => { const l = Number(h.tagName[1]); if (prev && l > prev + 1) skipped.push(`h${prev}→h${l}`); prev = l; });
  if (skipped.length) add('low', `Skipped heading levels: ${[...new Set(skipped)].join(', ')}`);
  const mixed = p.final.startsWith('https:') ? $('[src^="http:"],link[href^="http:"]').length : 0;
  if (mixed) add('high', `${mixed} insecure http:// resource(s) on an https page`);
  const penalty = { high: 20, medium: 10, low: 4, info: 0 };
  return {
    url: p.final, status: p.status ?? null, title, titleLength: title?.length ?? 0, description, descriptionLength: description?.length ?? 0, keywords: meta('keywords'), canonical,
    canonicalMatchesUrl: canonical ? abs(canonical, p.final)?.replace(/\/$/, '') === p.final.replace(/\/$/, '') : null, robotsMeta: robots, lang: $('html').attr('lang') || null,
    hreflang: $('link[rel="alternate"][hreflang]').map((_, l) => ({ lang: $(l).attr('hreflang'), href: $(l).attr('href') })).get(),
    openGraph: og, twitterCard: twitter, h1Count: h1, wordCount: words, images: { total: imgs.length, missingAlt, emptyAlt }, structuredDataTypes: [...new Set(ldTypes)],
    links: { internal: links.filter(sameSite).length, external: links.filter(u => !sameSite(u)).length }, issues, score: Math.max(0, 100 - issues.reduce((n, i) => n + penalty[i.severity], 0)),
    redirectedFrom: p.url !== p.final ? p.url : null,
  };
}

/**
 * @param {object} c
 * @param c.broken  crawler's broken page list; c.failed verified failed resources
 */
export function analyzeSeo({ pages, broken = [], failed = [], sameSite, sitemaps = [], disallowed = [] }) {
  const audits = pages.map(p => auditPage(p, sameSite));
  const dupe = key => { const m = new Map(); for (const a of audits) if (a[key]) (m.get(a[key]) || m.set(a[key], []).get(a[key])).push(a.url); return [...m].filter(([, u]) => u.length > 1).map(([value, urls]) => ({ value: clip(value, 120), urls })); };
  const issueCount = new Map();
  for (const a of audits) for (const i of a.issues) tally(issueCount, `${i.severity}: ${i.message.replace(/\d+/g, 'N')}`);
  const redirects = pages.filter(p => p.url !== p.final).map(p => ({ from: p.url, to: p.final, status: p.status }));
  const ext = new Map();
  for (const p of pages) for (const l of p.links || []) if (!sameSite(l)) { try { tally(ext, new URL(l).host); } catch {} }
  const first = pages[0];
  return {
    summary: { pages: audits.length, averageScore: audits.length ? Math.round(audits.reduce((n, a) => n + a.score, 0) / audits.length) : 0, missingTitle: audits.filter(a => !a.title).length, missingDescription: audits.filter(a => !a.description).length, missingH1: audits.filter(a => !a.h1Count).length, imagesMissingAlt: audits.reduce((n, a) => n + a.images.missingAlt, 0), noindex: audits.filter(a => /noindex/i.test(a.robotsMeta || '')).length, brokenPages: broken.length, brokenResources: failed.filter(f => f.verification === 'confirmed missing').length, redirects: redirects.length },
    pages: audits, commonIssues: top(issueCount, 30).map(([issue, pagesAffected]) => ({ issue, pagesAffected })),
    duplicateTitles: dupe('title'), duplicateDescriptions: dupe('description'),
    broken: { pages: broken.map(b => ({ url: b.url, status: b.status, reason: b.reason })), resources: failed.filter(f => f.verification === 'confirmed missing').map(f => ({ url: f.url, status: f.status, foundOn: f.page, type: f.type })) },
    redirects, sitemaps, disallowedByRobots: disallowed.slice(0, 500), externalDomains: top(ext, 50).map(([domain, links]) => ({ domain, links })),
    securityHeaders: first ? { checkedUrl: first.final, ...securityHeaders(first.headers) } : null,
  };
}
