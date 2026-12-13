// Pure helpers: file category, preview kind, Monaco language, stable ids, font-face parsing, chunk slicing.
import { createHash } from 'node:crypto';

export const CATEGORIES = ['HTML', 'CSS', 'JavaScript', 'Images', 'Videos', 'SVG', 'Fonts', 'JSON', 'Other'];
const EXT = {
  HTML: 'html htm xhtml', CSS: 'css', JavaScript: 'js mjs cjs jsx ts tsx vue svelte', SVG: 'svg',
  Images: 'png jpg jpeg webp avif gif bmp ico apng tif tiff', Videos: 'mp4 webm ogv ogg mov m4v m3u8 mpd',
  Fonts: 'woff woff2 ttf otf eot', JSON: 'json map webmanifest jsonld',
};
const byExt = Object.fromEntries(Object.entries(EXT).flatMap(([c, s]) => s.split(' ').map(e => [e, c])));
export const extOf = p => (String(p).split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();

export function categoryOf(path, ct = '') {
  const e = extOf(path), c = String(ct).split(';')[0].trim().toLowerCase();
  if (e === 'svg' || c === 'image/svg+xml') return 'SVG';
  if (byExt[e]) return byExt[e];
  if (c.includes('html')) return 'HTML';
  if (c.includes('css')) return 'CSS';
  if (c.includes('javascript') || c.includes('ecmascript')) return 'JavaScript';
  if (c.includes('json')) return 'JSON';
  if (c.startsWith('image/')) return 'Images';
  if (c.startsWith('video/') || c.includes('mpegurl') || c.includes('dash+xml')) return 'Videos';
  if (c.startsWith('font/') || c.includes('font')) return 'Fonts';
  return 'Other';
}
// how the sidebar shows a file: code in Monaco, or a media preview
export const previewOf = (cat, path) => ({ HTML: 'code', CSS: 'code', JavaScript: 'code', JSON: 'code', SVG: 'svg', Images: /\.ico$/i.test(path) ? 'image' : 'image', Videos: /\.(m3u8|mpd)$/i.test(path) ? 'code' : 'video', Fonts: 'font' })[cat] || (/\.(txt|md|xml|csv|bat|mjs|map)$/i.test(path) || /(^|\/)(README|LICENSE)/i.test(path) ? 'code' : 'binary');
export const languageOf = path => ({ html: 'html', htm: 'html', css: 'css', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', json: 'json', map: 'json', webmanifest: 'json', svg: 'xml', xml: 'xml', md: 'markdown', mpd: 'xml' })[extOf(path)] || 'plaintext';
export const fileId = path => 'f_' + createHash('sha1').update(String(path)).digest('hex').slice(0, 12);
export const isFileId = s => /^f_[0-9a-f]{12}$/.test(s);
export const MIME = { html: 'text/plain', css: 'text/plain', js: 'text/plain', mjs: 'text/plain', json: 'text/plain', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon', bmp: 'image/bmp', mp4: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf' };

// Source-code categories are always served as text/plain so opening the raw URL can never execute them.
export function safeMime(cat, path, ct) {
  if (['HTML', 'CSS', 'JavaScript', 'JSON'].includes(cat)) return 'text/plain; charset=utf-8';
  const m = MIME[extOf(path)], c = String(ct || '').split(';')[0].trim().toLowerCase();
  if (cat === 'SVG') return 'image/svg+xml';
  if (m) return m;
  return /^(image|video|font|audio)\//.test(c) ? c : 'application/octet-stream';
}

// Slice [offset, offset+limit) from a Buffer/string without cutting a UTF-8 character in half.
export function chunk(body, offset = 0, limit = 262144) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body)), total = buf.length;
  offset = Math.min(Math.max(offset | 0, 0), total);
  let end = Math.min(offset + Math.max(limit | 0, 1), total);
  if (end < total) while (end > offset && (buf[end] & 0xC0) === 0x80) end--;
  if (end === offset && end < total) end = Math.min(offset + 4, total); // pathological limit smaller than one character
  return { data: buf.subarray(offset, end), offset, next: end, total, done: end >= total };
}

// @font-face blocks -> Map(absolute font URL -> { family, weight, style, format })
export function parseFontFaces(css, base) {
  const out = new Map();
  for (const [, block] of String(css).matchAll(/@font-face\s*{([^}]*)}/gi)) {
    const family = block.match(/font-family\s*:\s*([^;]+)/i)?.[1]?.trim().replace(/^["']|["']$/g, '');
    const weight = block.match(/font-weight\s*:\s*([^;]+)/i)?.[1]?.trim(), style = block.match(/font-style\s*:\s*([^;]+)/i)?.[1]?.trim();
    const src = block.match(/src\s*:[^;]+/i)?.[0] || '';
    for (const m of src.matchAll(/url\(\s*(["']?)([^)"']+)\1\s*\)(?:\s*format\(\s*["']?([^)"']+)["']?\s*\))?/gi)) {
      const [, , u, format] = m;
      if (!family || /^data:/i.test(u)) continue;
      try { out.set(new URL(u, base).href, { family, weight, style, format }); } catch {}
    }
  }
  return out;
}

// Real image dimensions for SVG markup (width/height attributes, else viewBox)
export function svgSize(text) {
  const tag = String(text).match(/<svg\b[^>]*>/i)?.[0] || '', n = k => parseFloat(tag.match(new RegExp(`\\s${k}\\s*=\\s*["']([\\d.]+)(?:px)?["']`, 'i'))?.[1]);
  let w = n('width'), h = n('height');
  const vb = tag.match(/viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
  if ((!w || !h) && vb) { w = w || parseFloat(vb[1]); h = h || parseFloat(vb[2]); }
  return w && h ? { width: Math.round(w), height: Math.round(h) } : null;
}
