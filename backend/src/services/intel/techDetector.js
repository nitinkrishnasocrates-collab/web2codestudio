// Phase 4: technology fingerprinting. Every detection carries the evidence that triggered it.
// Confidence = sum of the weights of distinct matching signals (capped at 100).
// Detections under REPORT_MIN are listed as "possible", never asserted.
import { text, clip, uniq } from './util.js';

const REPORT_MIN = 40, HIGH = 80, MEDIUM = 55;
// Signal sources: html, js, css, script-url, css-url, any-url, header:<name>, cookie, meta-generator
const R = (src, re, w, note) => ({ src, re, w, note });
const TECH = [
  // JavaScript frameworks
  ['React', 'JavaScript framework', [R('js', /react(?:-dom)?(?:\.production\.min|\.development)?\.js|__REACT_DEVTOOLS_GLOBAL_HOOK__|react\.element|react\.transitional\.element/, 50, 'React runtime marker in script'), R('html', /\bdata-reactroot\b|\bdata-reactid\b/, 60, 'React root attribute in HTML'), R('script-url', /react(?:-dom)?(?:\.min)?\.js|react@\d/, 45, 'React script URL'), R('js', /"version"\s*:\s*"(\d+\.\d+\.\d+)"[^}]{0,40}react|ReactDOM\.version\s*=\s*["'](\d+\.\d+\.\d+)/, 30, 'React version string')]],
  ['Next.js', 'JavaScript framework', [R('html', /id="__NEXT_DATA__"|\bself\.__next_f\b/, 70, '__NEXT_DATA__ payload'), R('any-url', /\/_next\/static\//, 55, '/_next/static/ resource'), R('header:x-powered-by', /next\.js/i, 60, 'X-Powered-By: Next.js')]],
  ['Vue.js', 'JavaScript framework', [R('js', /__VUE__|__vue_app__|Vue\.version\s*=\s*["'](\d+\.\d+\.\d+)|createApp\(/, 40, 'Vue runtime marker'), R('html', /\bdata-v-[0-9a-f]{6,8}\b|\bdata-v-app\b/, 45, 'Scoped-style attribute data-v-*'), R('script-url', /vue(?:\.runtime)?(?:\.global)?(?:\.prod)?(?:\.min)?\.js|vue@\d/, 45, 'Vue script URL')]],
  ['Nuxt', 'JavaScript framework', [R('html', /window\.__NUXT__|id="__NUXT_DATA__"/, 70, '__NUXT__ payload'), R('any-url', /\/_nuxt\//, 55, '/_nuxt/ resource')]],
  ['Angular', 'JavaScript framework', [R('html', /\bng-version="(\d+\.\d+\.\d+)"/, 80, 'ng-version attribute'), R('html', /<app-root\b|\bng-app\b|\b_nghost-|\b_ngcontent-/, 45, 'Angular host/content attribute'), R('js', /@angular\/core|angular\.module\(/, 40, 'Angular module reference')]],
  ['AngularJS', 'JavaScript framework', [R('html', /\bng-app=|\bng-controller=/, 60, 'ng-app / ng-controller'), R('script-url', /angular(?:\.min)?\.js|angularjs/, 50, 'AngularJS script')]],
  ['Svelte', 'JavaScript framework', [R('html', /\bsvelte-[a-z0-9]{5,8}\b/, 55, 'svelte-<hash> class'), R('css', /\.svelte-[a-z0-9]{5,8}\b/, 50, 'svelte-<hash> selector'), R('js', /__svelte|svelte\/internal/, 40, 'Svelte runtime reference')]],
  ['SvelteKit', 'JavaScript framework', [R('html', /__sveltekit_|data-sveltekit-/, 80, 'SvelteKit marker')]],
  ['Astro', 'JavaScript framework', [R('html', /<astro-island|\bdata-astro-cid-/, 80, 'Astro island / cid attribute'), R('meta-generator', /astro/i, 80, 'generator meta')]],
  ['Gatsby', 'JavaScript framework', [R('html', /id="___gatsby"|gatsby-focus-wrapper/, 80, 'Gatsby root element'), R('meta-generator', /gatsby/i, 70, 'generator meta')]],
  ['Remix', 'JavaScript framework', [R('js', /__remixContext|window\.__remix/, 75, 'Remix context')]],
  ['Alpine.js', 'JavaScript framework', [R('html', /\bx-data=|\b@click=|\bx-on:/, 55, 'x-data attribute'), R('script-url', /alpinejs|alpine(?:\.min)?\.js/, 50, 'Alpine script URL')]],
  ['htmx', 'JavaScript framework', [R('html', /\bhx-(?:get|post|swap|trigger|target)=/, 70, 'hx-* attributes'), R('script-url', /htmx(?:\.min)?\.js|htmx\.org/, 50, 'htmx script URL')]],
  ['jQuery', 'JavaScript library', [R('script-url', /jquery(?:[-.]\d[\d.]*)?(?:\.min)?\.js/i, 55, 'jQuery script URL'), R('js', /jQuery(?: JavaScript Library)? v(\d+\.\d+\.\d+)|jquery:\s*["'](\d+\.\d+\.\d+)["']/i, 55, 'jQuery banner/version'), R('js', /\.fn\.jquery\b|jQuery\.fn\b/, 35, 'jQuery.fn reference')]],
  ['Lodash', 'JavaScript library', [R('script-url', /lodash(?:\.min)?\.js/, 55, 'Lodash script URL'), R('js', /lodash\s+(\d+\.\d+\.\d+)|_\.VERSION\s*=\s*["'](\d+\.\d+\.\d+)/, 60, 'Lodash version string')]],
  ['Axios', 'JavaScript library', [R('js', /axios\/(\d+\.\d+\.\d+)|isAxiosError/, 55, 'Axios marker')]],
  ['GSAP', 'JavaScript library', [R('js', /gsap[@/-](\d+\.\d+\.\d+)|GreenSock/i, 55, 'GSAP banner'), R('script-url', /gsap(?:\.min)?\.js|TweenMax/, 50, 'GSAP script URL')]],
  ['Three.js', 'JavaScript library', [R('js', /THREE\.REVISION|three\.js r(\d+)|REVISION\s*=\s*["'](\d+)["']/, 55, 'Three.js revision')]],
  ['Webpack', 'Build tool', [R('js', /webpackChunk|__webpack_require__|webpackJsonp/, 75, 'webpack runtime')]],
  ['Vite', 'Build tool', [R('html', /type="module"[^>]*src="[^"]*\/assets\/[^"]*-[A-Za-z0-9_-]{8}\.js"|\/@vite\/client/, 55, 'Vite hashed module entry'), R('js', /__vite__|vite\/modulepreload-polyfill|import\.meta\.env/, 50, 'Vite runtime marker')]],
  // CSS frameworks
  ['Bootstrap', 'CSS framework', [R('css', /Bootstrap\s+v?(\d+\.\d+\.\d+)/i, 85, 'Bootstrap banner comment'), R('css-url', /bootstrap(?:\.min)?\.css|bootstrap@\d/, 60, 'Bootstrap stylesheet URL'), R('html', /class="[^"]*\bbtn btn-(?:primary|secondary|outline-\w+)\b/, 35, 'btn btn-* classes'), R('html', /class="[^"]*\bcol-(?:sm|md|lg|xl)-\d+\b/, 30, 'grid col-* classes'), R('script-url', /bootstrap(?:\.bundle)?(?:\.min)?\.js/, 45, 'Bootstrap script URL')]],
  ['Tailwind CSS', 'CSS framework', [R('css', /--tw-[a-z-]+\s*:/, 70, '--tw-* custom properties in CSS'), R('css', /tailwindcss\s+v?(\d+\.\d+\.\d+)/i, 85, 'Tailwind banner'), R('html', /class="[^"]*\b(?:flex|grid)\b[^"]*\b(?:px|py|mt|mb|gap|text|bg)-\d/, 30, 'utility class pattern'), R('script-url', /cdn\.tailwindcss\.com/, 80, 'Tailwind CDN')]],
  ['Bulma', 'CSS framework', [R('css-url', /bulma(?:\.min)?\.css/, 70, 'Bulma stylesheet'), R('html', /class="[^"]*\bis-(?:primary|link|info)\b[^"]*\bbutton\b/, 40, 'Bulma button classes')]],
  ['Font Awesome', 'Icon / font', [R('css-url', /font-?awesome|fontawesome|\/fa-(?:solid|brands|regular)-/i, 65, 'Font Awesome resource'), R('html', /class="[^"]*\bfa[srb]? fa-[\w-]+/, 55, 'fa-* icon classes')]],
  ['Google Fonts', 'Icon / font', [R('css-url', /fonts\.googleapis\.com/, 75, 'fonts.googleapis.com stylesheet'), R('any-url', /fonts\.gstatic\.com/, 55, 'fonts.gstatic.com file')]],
  ['Adobe Fonts', 'Icon / font', [R('css-url', /use\.typekit\.net/, 80, 'Typekit stylesheet')]],
  // CMS / e-commerce / site builders
  ['WordPress', 'CMS', [R('meta-generator', /wordpress\s*([\d.]+)?/i, 85, 'generator meta'), R('any-url', /\/wp-content\/|\/wp-includes\//, 65, 'wp-content / wp-includes path'), R('html', /<link[^>]+rel=["']https:\/\/api\.w\.org\/|\/wp-json\//, 55, 'WP REST API link')]],
  ['WooCommerce', 'E-commerce', [R('html', /woocommerce|wc-block|\bwp-block-woocommerce/i, 55, 'WooCommerce class/marker'), R('any-url', /\/plugins\/woocommerce\//, 75, 'WooCommerce plugin path')]],
  ['Shopify', 'E-commerce', [R('any-url', /cdn\.shopify\.com/, 70, 'cdn.shopify.com resource'), R('js', /Shopify\.theme|window\.Shopify\b/, 65, 'Shopify global'), R('header:x-shopid', /\d+/, 80, 'X-ShopId header')]],
  ['Magento', 'E-commerce', [R('any-url', /\/static\/version\d+\/frontend\//, 70, 'Magento static path'), R('html', /Mage\.Cookies|mage\/cookies|data-mage-init/, 60, 'Magento init marker')]],
  ['Drupal', 'CMS', [R('meta-generator', /drupal\s*([\d.]+)?/i, 85, 'generator meta'), R('html', /\bdrupalSettings\b|data-drupal-/, 65, 'Drupal settings'), R('header:x-generator', /drupal/i, 85, 'X-Generator header')]],
  ['Joomla', 'CMS', [R('meta-generator', /joomla/i, 85, 'generator meta'), R('any-url', /\/media\/jui\/|\/components\/com_/, 55, 'Joomla path')]],
  ['Ghost', 'CMS', [R('meta-generator', /ghost\s*([\d.]+)?/i, 85, 'generator meta')]],
  ['Wix', 'Site builder', [R('any-url', /static\.wixstatic\.com|parastorage\.com/, 75, 'Wix static host'), R('meta-generator', /wix\.com/i, 85, 'generator meta')]],
  ['Squarespace', 'Site builder', [R('any-url', /static1\.squarespace\.com|sqspcdn\.com/, 75, 'Squarespace static host'), R('meta-generator', /squarespace/i, 85, 'generator meta')]],
  ['Webflow', 'Site builder', [R('html', /\bdata-wf-(?:page|site)=/, 80, 'data-wf-* attribute'), R('meta-generator', /webflow/i, 85, 'generator meta')]],
  // Analytics / tags / marketing
  ['Google Analytics', 'Analytics', [R('any-url', /google-analytics\.com\/(?:analytics|ga)\.js|googletagmanager\.com\/gtag\/js\?id=(?:G|UA)-/, 80, 'gtag/analytics script'), R('js', /gtag\(\s*["']config["']\s*,\s*["'](?:G|UA)-/, 70, 'gtag config call'), R('html', /gtag\(\s*["']config["']\s*,\s*["'](?:G|UA)-|GoogleAnalyticsObject/, 70, 'inline gtag config')]],
  ['Google Tag Manager', 'Tag manager', [R('any-url', /googletagmanager\.com\/gtm\.js\?id=GTM-/, 85, 'gtm.js loader'), R('html', /googletagmanager\.com\/ns\.html\?id=GTM-|dataLayer\s*=/, 55, 'GTM noscript / dataLayer')]],
  ['Meta Pixel', 'Analytics', [R('any-url', /connect\.facebook\.net\/[^/]+\/fbevents\.js/, 85, 'fbevents.js'), R('html', /fbq\(\s*["']init["']/, 70, 'fbq init call')]],
  ['Hotjar', 'Analytics', [R('any-url', /static\.hotjar\.com|script\.hotjar\.com/, 85, 'Hotjar script')]],
  ['Matomo', 'Analytics', [R('any-url', /matomo\.js|piwik\.js/, 70, 'Matomo script'), R('html', /_paq\.push/, 60, '_paq queue')]],
  ['Plausible', 'Analytics', [R('any-url', /plausible\.io\/js\//, 85, 'Plausible script')]],
  ['Segment', 'Analytics', [R('any-url', /cdn\.segment\.com\/analytics\.js/, 85, 'Segment script')]],
  ['Sentry', 'Monitoring', [R('any-url', /browser\.sentry-cdn\.com|js\.sentry-cdn\.com/, 85, 'Sentry CDN script'), R('js', /Sentry\.init\(|__SENTRY__/, 60, 'Sentry init')]],
  ['Stripe', 'Payments', [R('any-url', /js\.stripe\.com/, 85, 'Stripe.js')]],
  ['reCAPTCHA', 'Security', [R('any-url', /google\.com\/recaptcha\/|gstatic\.com\/recaptcha\//, 85, 'reCAPTCHA resource')]],
  ['Intercom', 'Customer support', [R('any-url', /widget\.intercom\.io|js\.intercomcdn\.com/, 85, 'Intercom widget')]],
  // CDN / hosting / server
  ['Cloudflare', 'CDN', [R('header:server', /cloudflare/i, 70, 'Server: cloudflare'), R('header:cf-ray', /.+/, 80, 'CF-Ray header'), R('any-url', /cdnjs\.cloudflare\.com/, 35, 'cdnjs.cloudflare.com resource (library CDN)')]],
  ['Amazon CloudFront', 'CDN', [R('header:via', /cloudfront/i, 80, 'Via: CloudFront'), R('header:x-amz-cf-id', /.+/, 85, 'X-Amz-Cf-Id header')]],
  ['Fastly', 'CDN', [R('header:x-served-by', /cache-/, 60, 'X-Served-By cache node'), R('header:x-fastly-request-id', /.+/, 85, 'Fastly request id'), R('header:via', /varnish/i, 25, 'Via: varnish')]],
  ['Akamai', 'CDN', [R('header:server', /akamai/i, 80, 'Server: Akamai'), R('header:x-akamai-transformed', /.+/, 85, 'X-Akamai header')]],
  ['jsDelivr', 'CDN', [R('any-url', /cdn\.jsdelivr\.net/, 70, 'cdn.jsdelivr.net resource')]],
  ['unpkg', 'CDN', [R('any-url', /unpkg\.com/, 70, 'unpkg.com resource')]],
  ['Vercel', 'Hosting', [R('header:server', /vercel/i, 85, 'Server: Vercel'), R('header:x-vercel-id', /.+/, 85, 'X-Vercel-Id header')]],
  ['Netlify', 'Hosting', [R('header:server', /netlify/i, 85, 'Server: Netlify'), R('header:x-nf-request-id', /.+/, 85, 'X-Nf-Request-Id header')]],
  ['GitHub Pages', 'Hosting', [R('header:server', /github\.com/i, 85, 'Server: GitHub.com'), R('header:x-github-request-id', /.+/, 85, 'X-GitHub-Request-Id header')]],
  ['Nginx', 'Web server', [R('header:server', /nginx(?:\/([\d.]+))?/i, 85, 'Server: nginx')]],
  ['Apache', 'Web server', [R('header:server', /apache(?:\/([\d.]+))?/i, 85, 'Server: Apache')]],
  ['Express', 'Web framework (server)', [R('header:x-powered-by', /express/i, 85, 'X-Powered-By: Express')]],
  ['PHP', 'Language (server)', [R('header:x-powered-by', /php(?:\/([\d.]+))?/i, 85, 'X-Powered-By: PHP'), R('cookie', /\bPHPSESSID\b/, 70, 'PHPSESSID cookie')]],
  ['ASP.NET', 'Web framework (server)', [R('header:x-powered-by', /asp\.net/i, 85, 'X-Powered-By: ASP.NET'), R('header:x-aspnet-version', /.+/, 85, 'X-AspNet-Version header'), R('cookie', /ASP\.NET_SessionId/, 75, 'ASP.NET session cookie')]],
  ['Node.js (frontend indicators)', 'Runtime', [R('header:x-powered-by', /express|next\.js|koa|hapi/i, 55, 'Node-based framework header'), R('html', /id="__NEXT_DATA__"|window\.__NUXT__/, 40, 'SSR payload typical of Node frameworks')]],
];

/**
 * @param {object} c
 * @param {{final:string, raw:any, dom:string, headers:Object}[]} c.pages
 * @param {Map<string,{type:string, body:any, ct?:string, headers?:Object}>} c.found
 */
export function detectTech({ pages, found }) {
  const CAP = 600e3;
  const htmls = pages.map(p => ({ where: p.final, body: (text(p.raw) + '\n' + (p.dom || '')).slice(0, CAP * 2) }));
  const scripts = [], styles = [];
  for (const [url, it] of found) {
    if (it.type === 'script') scripts.push({ where: url, body: text(it.body).slice(0, CAP) });
    else if (it.type === 'stylesheet') styles.push({ where: url, body: text(it.body).slice(0, CAP) });
  }
  const scriptUrls = [], cssUrls = [], anyUrls = [...found.keys()];
  for (const h of htmls) for (const m of h.body.matchAll(/<script[^>]*\ssrc=["']?([^"'\s>]+)/gi)) scriptUrls.push(m[1]);
  for (const h of htmls) for (const m of h.body.matchAll(/<link[^>]*\shref=["']?([^"'\s>]+)/gi)) cssUrls.push(m[1]);
  for (const [u, it] of found) { if (it.type === 'script') scriptUrls.push(u); if (it.type === 'stylesheet') cssUrls.push(u); }
  anyUrls.push(...scriptUrls, ...cssUrls);
  const headerSets = [...pages.map(p => ({ where: p.final, h: p.headers || {} })), ...[...found].filter(([, it]) => it.headers).slice(0, 400).map(([u, it]) => ({ where: u, h: it.headers }))];
  const gens = htmls.flatMap(h => [...h.body.matchAll(/<meta[^>]+name=["']?generator["']?[^>]+content=["']?([^"'>]+)/gi)].map(m => ({ where: h.where, v: m[1] })));
  const cookies = headerSets.flatMap(({ where, h }) => String(h['set-cookie'] || '').split('\n').filter(Boolean).map(c => ({ where, name: c.split('=')[0].trim() })));

  const first = (list, re) => { for (const x of list) { const m = re.exec(x.body); if (m) return { where: x.where, m }; } return null; };
  const firstUrl = (list, re) => { const u = list.find(x => re.test(x)); return u ? { where: u, m: re.exec(u) } : null; };

  const detections = [], possible = [];
  for (const [name, category, rules] of TECH) {
    const evidence = []; let score = 0, version = null;
    for (const r of rules) {
      let hit = null;
      if (r.src === 'html') hit = first(htmls, r.re);
      else if (r.src === 'js') hit = first(scripts, r.re) || first(htmls.map(h => ({ where: h.where, body: [...h.body.matchAll(/<script(?![^>]+src)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n') })), r.re);
      else if (r.src === 'css') hit = first(styles, r.re) || first(htmls.map(h => ({ where: h.where, body: [...h.body.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]).join('\n') })), r.re);
      else if (r.src === 'script-url') hit = firstUrl(scriptUrls, r.re);
      else if (r.src === 'css-url') hit = firstUrl(cssUrls, r.re);
      else if (r.src === 'any-url') hit = firstUrl(anyUrls, r.re);
      else if (r.src === 'meta-generator') { const g = gens.find(g => r.re.test(g.v)); if (g) hit = { where: g.where, m: r.re.exec(g.v), excerpt: g.v }; }
      else if (r.src === 'cookie') { const c = cookies.find(c => r.re.test(c.name)); if (c) hit = { where: c.where, m: r.re.exec(c.name), excerpt: c.name }; }
      else if (r.src.startsWith('header:')) { const k = r.src.slice(7), s = headerSets.find(({ h }) => r.re.test(String(h[k] ?? ''))); if (s) hit = { where: s.where, m: r.re.exec(String(s.h[k])), excerpt: `${k}: ${clip(s.h[k], 80)}` }; }
      if (!hit) continue;
      score += r.w;
      version ||= hit.m?.slice(1).find(Boolean) || null;
      evidence.push({ signal: r.note, source: r.src, resource: clip(hit.where, 200), excerpt: hit.excerpt || (hit.m?.[0] ? clip(hit.m[0], 100) : null), weight: r.w });
    }
    if (!evidence.length) continue;
    const confidence = Math.min(100, score), item = { name, category, version, confidence, level: confidence >= HIGH ? 'high' : confidence >= MEDIUM ? 'medium' : 'low', evidence, resources: uniq(evidence.map(e => e.resource)) };
    (confidence >= REPORT_MIN ? detections : possible).push(item);
  }
  detections.sort((a, b) => b.confidence - a.confidence);
  // Identifiers observable in public markup (analytics / tag IDs)
  const idsRaw = htmls.map(h => h.body).join('\n') + '\n' + scripts.map(s => s.body).join('\n').slice(0, 3e6) + '\n' + anyUrls.join('\n');
  const identifiers = [];
  for (const [kind, re] of [['Google Analytics 4', /\bG-[A-Z0-9]{8,12}\b/g], ['Universal Analytics', /\bUA-\d{4,10}-\d{1,3}\b/g], ['Google Tag Manager', /\bGTM-[A-Z0-9]{5,8}\b/g], ['Google Ads', /\bAW-\d{8,12}\b/g], ['Meta Pixel', /fbq\(\s*['"]init['"]\s*,\s*['"](\d{8,20})['"]/g], ['Hotjar site id', /hjid\s*[:=]\s*(\d{5,9})/g]])
    for (const id of uniq([...idsRaw.matchAll(re)].map(m => m[1] || m[0]))) identifiers.push({ kind, id });
  const categories = {};
  for (const d of detections) (categories[d.category] ||= []).push(d.name);
  return { summary: { detected: detections.length, possible: possible.length, byCategory: categories }, technologies: detections, possible, identifiers, method: `A technology is reported only when its signals reach a combined weight of ${REPORT_MIN}. Levels: high ≥ ${HIGH}, medium ≥ ${MEDIUM}. Lower scores are listed under "possible" and are not claims.` };
}
