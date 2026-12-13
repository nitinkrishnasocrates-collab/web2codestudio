// Phase 2: structured extraction from one page's rendered DOM.
import * as cheerio from 'cheerio';
import { clip, abs } from './util.js';

const SEMANTIC = ['header', 'nav', 'main', 'section', 'article', 'aside', 'footer', 'figure', 'figcaption', 'details', 'summary', 'dialog', 'time', 'mark', 'address'];

/**
 * @param {string} html  rendered DOM
 * @param {string} pageUrl final URL, used to resolve relative links
 * @param {(u:string)=>boolean} sameSite
 */
export function extractHtml(html, pageUrl, sameSite) {
  const $ = cheerio.load(html);
  const links = { internal: [], external: [] };
  $('a[href]').each((_, a) => {
    const href = $(a).attr('href'), u = abs(href, pageUrl);
    if (!u || !/^https?:/.test(u)) return;
    const item = { url: u, text: clip($(a).text(), 80), rel: $(a).attr('rel') || null };
    (sameSite(u) ? links.internal : links.external).push(item);
  });
  const nav = $('nav').map((_, n) => ({
    label: $(n).attr('aria-label') || null,
    links: $(n).find('a[href]').map((_, a) => ({ text: clip($(a).text(), 60), href: $(a).attr('href') })).get(),
  })).get();
  const forms = $('form').map((_, f) => ({
    action: abs($(f).attr('action') || '', pageUrl), method: ($(f).attr('method') || 'get').toUpperCase(), id: $(f).attr('id') || null,
    hasCsrfField: $(f).find('input[type=hidden]').filter((_, i) => /csrf|token|nonce/i.test($(i).attr('name') || '')).length > 0,
    fields: $(f).find('input,select,textarea,button').map((_, i) => ({
      tag: i.tagName, type: $(i).attr('type') || null, name: $(i).attr('name') || null, id: $(i).attr('id') || null,
      required: $(i).is('[required]'), placeholder: $(i).attr('placeholder') || null,
      labelled: !!($(i).attr('aria-label') || ($(i).attr('id') && $(`label[for="${$(i).attr('id')}"]`).length) || $(i).closest('label').length),
    })).get(),
  })).get();
  const inputs = $('input,select,textarea').length;
  const tables = $('table').map((_, t) => ({
    rows: $(t).find('tr').length, headers: $(t).find('th').map((_, h) => clip($(h).text(), 40)).get().slice(0, 20), caption: clip($(t).find('caption').text(), 80) || null,
  })).get();
  const semantic = Object.fromEntries(SEMANTIC.map(t => [t, $(t).length]).filter(([, n]) => n));
  const jsonld = [], jsonldErrors = [];
  $('script[type="application/ld+json"]').each((_, s) => {
    try { const d = JSON.parse($(s).contents().text()); jsonld.push(...(Array.isArray(d) ? d : d['@graph'] || [d])); } catch (e) { jsonldErrors.push(e.message); }
  });
  return {
    url: pageUrl, lang: $('html').attr('lang') || null,
    headings: $('h1,h2,h3,h4,h5,h6').map((_, h) => ({ level: Number(h.tagName[1]), text: clip($(h).text(), 120) })).get(),
    paragraphs: { count: $('p').length, words: $('p').text().split(/\s+/).filter(Boolean).length },
    navigation: nav,
    buttons: $('button,[role=button],input[type=button],input[type=submit]').map((_, b) => clip($(b).text() || $(b).attr('value') || $(b).attr('aria-label'), 60)).get(),
    forms, inputFields: inputs, tables,
    lists: { ul: $('ul').length, ol: $('ol').length, dl: $('dl').length, items: $('li').length },
    links: { internalCount: links.internal.length, externalCount: links.external.length, internal: links.internal.slice(0, 500), external: links.external.slice(0, 500) },
    semanticElements: semantic,
    elementCount: $('*').length, domDepth: Math.max(0, ...$('*').map((_, e) => $(e).parents().length).get().slice(0, 5000)),
    structuredData: { jsonld, jsonldErrors, microdataItems: $('[itemscope]').length, rdfa: $('[typeof]').length },
    iframes: $('iframe[src]').map((_, i) => $(i).attr('src')).get(),
  };
}
