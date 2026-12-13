// Phase 2/6: CSS extraction and design inspection using PostCSS (no code is executed).
import postcss from 'postcss';
import { tally, top } from './util.js';

const NAMED = { white: '#ffffff', black: '#000000', red: '#ff0000', blue: '#0000ff', green: '#008000', gray: '#808080', grey: '#808080', orange: '#ffa500', yellow: '#ffff00', purple: '#800080', pink: '#ffc0cb', transparent: null };
const COLOR_RE = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|rgba?\([^)]+\)|hsla?\([^)]+\)|\b(?:white|black|red|blue|green|gray|grey|orange|yellow|purple|pink)\b/gi;

/** Normalise a CSS colour to #rrggbb (alpha kept as separate suffix when < 1). Returns null when not parseable. */
export function normColor(c) {
  c = c.trim().toLowerCase();
  if (NAMED[c] !== undefined) return NAMED[c];
  let m = c.match(/^#([0-9a-f]{3,8})$/);
  if (m) {
    let h = m[1];
    if (h.length <= 4) h = [...h].map(x => x + x).join('');
    return h.length === 8 ? '#' + h.slice(0, 6) : h.length === 6 ? '#' + h : null;
  }
  m = c.match(/^rgba?\(\s*([\d.]+%?)[ ,]+([\d.]+%?)[ ,]+([\d.]+%?)/);
  if (m) return '#' + m.slice(1, 4).map(v => Math.max(0, Math.min(255, Math.round(v.endsWith('%') ? parseFloat(v) * 2.55 : parseFloat(v)))).toString(16).padStart(2, '0')).join('');
  m = c.match(/^hsla?\(\s*([\d.]+)(?:deg)?[ ,]+([\d.]+)%[ ,]+([\d.]+)%/);
  if (m) {
    const h = m[1] / 360, s = m[2] / 100, l = m[3] / 100, q = l < .5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
    const f = t => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < .5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
    return '#' + [f(h + 1 / 3), f(h), f(h - 1 / 3)].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
  }
  return null;
}
const toPx = (n, unit) => unit === 'em' || unit === 'rem' ? Math.round(n * 16) : Math.round(n);

/**
 * @param {{name:string, css:string, origin:'external'|'internal'|'inline'}[]} sheets
 */
export function analyzeCss(sheets) {
  const vars = new Map(), colors = new Map(), fonts = new Map(), sizes = new Map(), weights = new Map(), spacing = new Map(), radii = new Map(),
    shadows = new Map(), gradients = new Map(), bps = new Map(), media = new Map(), keyframes = new Set(), anims = new Map(), trans = new Map(), faces = [], urls = new Map();
  const layout = { flex: 0, grid: 0, gridTemplates: new Map(), position: new Map(), float: 0 };
  const perFile = [], errors = [];
  for (const sh of sheets) {
    let root, rules = 0, decls = 0;
    try { root = postcss.parse(sh.css, { from: sh.name }); } catch (e) { errors.push({ file: sh.name, error: e.reason || e.message }); continue; }
    root.walkAtRules(a => {
      if (a.name === 'media') {
        tally(media, a.params);
        for (const m of a.params.matchAll(/(min|max)-width\s*:\s*([\d.]+)(px|em|rem)/g)) tally(bps, toPx(parseFloat(m[2]), m[3]) + 'px');
      } else if (a.name === 'keyframes' || a.name.endsWith('-keyframes')) keyframes.add(a.params);
      else if (a.name === 'font-face') {
        const f = {}; a.walkDecls(d => { f[d.prop] = d.value; });
        faces.push({ family: (f['font-family'] || '').replace(/["']/g, ''), weight: f['font-weight'] || null, style: f['font-style'] || null, display: f['font-display'] || null, src: [...(f.src || '').matchAll(/url\(\s*["']?([^"')]+)/g)].map(m => m[1]), file: sh.name });
      }
    });
    root.walkRules(() => rules++);
    root.walkDecls(d => {
      decls++;
      const p = d.prop.toLowerCase(), v = d.value;
      if (p.startsWith('--')) { const e = vars.get(p) || { name: p, values: new Set(), files: new Set() }; e.values.add(v.trim()); e.files.add(sh.name); vars.set(p, e); }
      for (const m of v.matchAll(COLOR_RE)) { const c = normColor(m[0]); if (c) tally(colors, c); }
      for (const m of v.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) if (!/^data:/.test(m[1])) { const e = urls.get(m[1]) || new Set(); e.add(sh.name); urls.set(m[1], e); }
      if (v.includes('gradient(')) tally(gradients, v.slice(0, 160));
      if (p === 'font-family') tally(fonts, v.split(',')[0].replace(/["']/g, '').trim());
      else if (p === 'font-size') { const m = v.match(/^([\d.]+)(px|rem|em)$/); tally(sizes, m ? toPx(parseFloat(m[1]), m[2]) + 'px' : v); }
      else if (p === 'font-weight') tally(weights, v);
      else if (/^(margin|padding|gap|row-gap|column-gap)(-(top|right|bottom|left|inline|block)(-(start|end))?)?$/.test(p)) tally(spacing, v.replace(/\s+/g, ' '));
      else if (p.startsWith('border-radius') || /^border-.*-radius$/.test(p)) tally(radii, v);
      else if (p === 'box-shadow' || p === 'text-shadow') tally(shadows, v.slice(0, 160));
      else if (p === 'display') { if (/flex/.test(v)) layout.flex++; if (/grid/.test(v)) layout.grid++; }
      else if (p.startsWith('grid-template')) tally(layout.gridTemplates, `${p}: ${v}`.slice(0, 120));
      else if (p === 'position') tally(layout.position, v);
      else if (p === 'float' && v !== 'none') layout.float++;
      else if (p === 'animation' || p === 'animation-name') tally(anims, v.slice(0, 120));
      else if (p === 'transition' || p === 'transition-property') tally(trans, v.slice(0, 120));
    });
    perFile.push({ file: sh.name, origin: sh.origin, bytes: Buffer.byteLength(sh.css), rules, declarations: decls });
  }
  const palette = top(colors, 32).map(([hex, count]) => ({ hex, count }));
  return {
    files: perFile, errors,
    variables: [...vars.values()].map(v => ({ name: v.name, values: [...v.values].slice(0, 5), files: [...v.files] })).slice(0, 500),
    palette, typography: { families: top(fonts).map(([family, count]) => ({ family, count })), sizes: top(sizes, 30).map(([size, count]) => ({ size, count })), weights: top(weights).map(([weight, count]) => ({ weight })), fontFaces: faces },
    spacing: top(spacing, 40).map(([value, count]) => ({ value, count })), borderRadius: top(radii, 20).map(([value, count]) => ({ value, count })),
    shadows: top(shadows, 20).map(([value, count]) => ({ value, count })), gradients: top(gradients, 20).map(([value, count]) => ({ value, count })),
    layout: { flexDeclarations: layout.flex, gridDeclarations: layout.grid, floatDeclarations: layout.float, gridTemplates: top(layout.gridTemplates, 15).map(([v]) => v), positions: Object.fromEntries(layout.position) },
    animations: { keyframes: [...keyframes], animationDeclarations: top(anims, 20).map(([v]) => v), transitions: top(trans, 20).map(([v]) => v) },
    responsive: { breakpoints: top(bps, 20).map(([px, count]) => ({ px, count })).sort((a, b) => parseInt(a.px) - parseInt(b.px)), mediaQueries: top(media, 40).map(([query, count]) => ({ query, count })) },
    referencedUrls: [...urls].map(([url, f]) => ({ url, files: [...f] })).slice(0, 1000),
  };
}
