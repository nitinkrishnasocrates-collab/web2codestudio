// Phase 3: asset discovery. Classifies every captured non-code resource, measures it, and finds duplicates.
import * as cheerio from 'cheerio';
import { imageSize } from 'image-size';
import { abs, sha256, text, host } from './util.js';

const KIND_BY_EXT = { image: 'png jpg jpeg gif webp avif svg bmp ico tif tiff apng', font: 'woff woff2 ttf otf eot', video: 'mp4 webm ogv mov m4v', audio: 'mp3 wav ogg oga m4a aac flac', document: 'pdf doc docx xls xlsx ppt pptx csv txt rtf' };
const extKind = Object.fromEntries(Object.entries(KIND_BY_EXT).flatMap(([k, v]) => v.split(' ').map(e => [e, k])));
const extOf = u => { try { return new URL(u).pathname.split('.').pop().toLowerCase(); } catch { return ''; } };

/** Classify by content-type first, then extension. */
export function classify(url, ct = '') {
  const t = ct.split(';')[0].trim().toLowerCase(), e = extOf(url);
  if (t.startsWith('image/')) return 'image';
  if (t.startsWith('font/') || /font|woff/.test(t)) return 'font';
  if (t.startsWith('video/')) return 'video';
  if (t.startsWith('audio/')) return 'audio';
  if (t === 'application/pdf') return 'document';
  return extKind[e] || null;
}

/** Look at HTML (and CSS references) to learn each asset's role: favicon, logo, background, responsive variant, social image. */
function roles(pages, cssRefs) {
  const r = new Map(), add = (u, role) => u && r.set(u, new Set([...(r.get(u) || []), role]));
  for (const p of pages) {
    const $ = cheerio.load(text(p.dom || p.raw)), base = p.final;
    $('link[rel*="icon"],link[rel="apple-touch-icon"],link[rel="mask-icon"]').each((_, l) => add(abs($(l).attr('href'), base), 'favicon'));
    $('meta[property="og:image"],meta[name="twitter:image"]').each((_, m) => add(abs($(m).attr('content'), base), 'social-image'));
    $('img,source').each((_, el) => {
      const srcset = $(el).attr('srcset') || $(el).attr('data-srcset');
      if (srcset) for (const part of srcset.split(',')) add(abs(part.trim().split(/\s+/)[0], base), 'responsive-variant');
    });
    $('img').each((_, el) => {
      const src = abs($(el).attr('src') || $(el).attr('data-src'), base), hint = [$(el).attr('alt'), $(el).attr('class'), $(el).attr('id'), src].join(' ');
      if (src && /logo|brand/i.test(hint)) add(src, 'logo');
    });
    $('[style*="url("]').each((_, el) => { for (const m of ($(el).attr('style') || '').matchAll(/url\(\s*["']?([^"')]+)/g)) add(abs(m[1], base), 'background'); });
    $('video[poster]').each((_, v) => add(abs($(v).attr('poster'), base), 'video-poster'));
  }
  for (const [u, files] of cssRefs) add(u, 'css-reference');
  return r;
}

/**
 * @param found    Map url -> {type, body, ct}
 * @param fileOf   url -> saved path in the export
 * @param uses     Map url -> Set(pages)
 * @param cssRefs  Map absolute-url -> css files that reference it
 */
export function catalogAssets({ found, pages, fileOf, uses = new Map(), cssRefs = new Map(), sameSite }) {
  const rl = roles(pages, cssRefs), byHash = new Map(), assets = [];
  for (const [url, item] of found) {
    if (['script', 'stylesheet', 'xhr', 'fetch', 'document'].includes(item.type) && !classify(url, item.ct)) continue;
    const kind = classify(url, item.ct) || (item.type === 'image' ? 'image' : item.type === 'font' ? 'font' : item.type === 'media' ? 'video' : null);
    if (!kind) continue;
    const body = Buffer.isBuffer(item.body) ? item.body : Buffer.from(item.body), hash = sha256(body), a = { url, file: fileOf(url), kind, ext: extOf(url), contentType: item.ct, bytes: body.length, sha256: hash, external: !sameSite(url), host: host(url), pagesUsing: uses.get(url)?.size ?? 0, roles: [...(rl.get(url) || [])], width: null, height: null };
    if (kind === 'image') try { const d = imageSize(body); a.width = d.width ?? null; a.height = d.height ?? null; a.format = d.type; } catch { a.dimensionsUnavailable = true; }
    assets.push(a);
    (byHash.get(hash) || byHash.set(hash, []).get(hash)).push(a);
  }
  // Assets referenced from HTML/CSS but never retrieved still deserve a row
  const have = new Set(assets.map(a => a.url)), missing = [];
  for (const [u, roleSet] of rl) if (!have.has(u) && classify(u)) missing.push({ url: u, roles: [...roleSet], retrieved: false });
  const duplicates = [...byHash.values()].filter(g => g.length > 1).map(g => ({ sha256: g[0].sha256, bytes: g[0].bytes, copies: g.length, wastedBytes: g[0].bytes * (g.length - 1), urls: g.map(x => x.url) }));
  const totals = {};
  for (const a of assets) { const t = totals[a.kind] ||= { count: 0, bytes: 0 }; t.count++; t.bytes += a.bytes; }
  return { totals, totalBytes: assets.reduce((n, a) => n + a.bytes, 0), count: assets.length, assets, duplicates, duplicateWastedBytes: duplicates.reduce((n, d) => n + d.wastedBytes, 0), referencedButNotRetrieved: missing.slice(0, 500) };
}
