# Web2Code Studio
Paste a URL, inspect the website, extract the code.

## One click (Windows)
Double-click `start.bat`. First run installs everything (a few minutes), then your browser opens at http://localhost:4000. Needs Node.js 20+.

## Host online (any Docker host: Render, Railway, Fly.io)
Push this folder to GitHub and create a Web Service using the included `Dockerfile`. The Dockerfile installs the browser and the Linux libraries it needs. Your link opens the app directly. The host supplies the port.

## Developer mode
Run `npm start` in `backend` and `npm run dev` in `frontend`, then open http://localhost:5173.

## Troubleshooting
- "Host system is missing dependencies": on Linux, use the Dockerfile, or run `npx playwright install --with-deps chromium`.
- "Executable doesn't exist": run `npm --prefix backend exec playwright install chromium`.
- "Not retrieved" items: sites block automation, require a login, or served a file over 10 MB. See `metadata/resource-report.json` in the ZIP.
- Exported site: run `run.bat` inside the unzipped folder. Opening `index.html` directly will not work.

## Source inspection
Upload a project ZIP on the start screen. It lists routes, frontend API calls, data models, syntax errors (JS and JSON), missing npm packages and likely security problems. Matching is pattern-based, so treat results as leads. Nothing in the upload is run. `.env` files, keys and database files are left out of the export.

## Crawling
Pick a page limit (up to 20,000) and link depth (up to 1,000). Time and size budgets grow with the page limit (override with `W2C_MAX_MINUTES` and `W2C_MAX_BYTES`); very large runs need a machine with plenty of RAM because results are held in memory. Sitemaps are read too, and you can stop early and keep the results. Reports (JSON, CSV, HTML, PDF, sitemap, manifest) are in the Metadata tab and ZIP. It follows same-site links from your start page, skips files listed as disallowed in robots.txt, and saves each page as its own HTML file with local links between pages. Shared CSS, JavaScript and assets are saved once. Tick "Static snapshot" to remove scripts for single-page apps whose routing breaks offline. Pages behind a login are not crawled.


## Code analysis
Every crawl also writes `metadata/code-analysis.json` and `.md`: technologies and versions, API endpoints found in bundles, possible exposed secrets, risky code patterns (eval, innerHTML, postMessage *), forms and CSRF hints, third-party hosts without integrity checks, SEO/accessibility issues per page, hidden HTML comments, embedded app state, duplicate and orphan pages, and published source maps. It is pattern-based static analysis: treat results as leads.

## Intelligence reports (v4)
After every crawl, open the **Intelligence reports** tab. Each section is backed by a JSON file in `metadata/intel/` (also in the ZIP):
- **Technologies** (`technologies.json`): 62 fingerprints (frameworks, CSS frameworks, CMS, analytics, CDN, hosting, servers). Each detection lists its evidence (source, resource, excerpt) and a confidence score. Anything below the evidence threshold is shown as "possible", never claimed. Public analytics IDs (GA4, GTM, Meta Pixel…) are listed separately.
- **Assets** (`assets.json`): every image, font, video, audio and document with type, dimensions, size, SHA-256, role (favicon, logo, background, responsive variant, social image), duplicate groups and a gallery. Favicons, `srcset` variants, `og:image` and video posters are fetched even though the browser never requests them itself. Bulk export: `/api/jobs/:id/assets.zip`.
- **CSS** (`css.json`, PostCSS): colour palette, variables, font families/sizes/weights, @font-face, spacing, radii, shadows, gradients, flex/grid usage, keyframes, transitions, breakpoints.
- **JavaScript** (`javascript.json`, acorn AST): scripts in real load order (async/defer/module), inline scripts (also exported to `extracted/inline-scripts/`), libraries, `fetch`/XHR/axios/jQuery/WebSocket endpoints with methods, event listeners, imports, source-map references. Nothing is executed.
- **HTML** (`html.json`): heading outline, semantic elements, navigation, forms and fields (labels, CSRF-like fields), tables, lists, structured data.
- **SEO** (`seo.json`): per-page score and issues, title/description/canonical/OG/Twitter, alt text, duplicates, broken links, redirects, external domains, security-header audit.

Tests: `npm --prefix backend test` runs the crawl suite and the intelligence suite (needs Chromium; set `CHROMIUM_PATH` if Playwright's browser is elsewhere).

## Hosted preview
The interactive preview is served through the same Express origin at `/api/jobs/:id/preview/:mode/*`. It does not bind extra localhost ports, so the preview route is reachable on Render and other Docker hosts. Only captured pages and assets are available; original server APIs, authenticated sessions and WebSockets are not recreated.

## Live inspector (v5)
While an inspection runs, a **right-side dock** shows every file the moment it is found, with no refresh. It is resizable (drag its left edge) and collapsible.
- **Tree**: HTML, CSS, JavaScript, Images, Videos, SVG, Fonts, JSON, Other. Virtualised, so thousands of files stay responsive. Each row has a status dot (Discovered, Fetching, Extracting, Processing, Completed, Failed, Skipped) and a stage bar. Filter by name or URL, or show only active files or only problems.
- **Viewer**: code opens in one Monaco editor (one model per tab, view state kept when you switch tabs, large files streamed in 256 KB chunks). Images, video, SVG (rendered preview plus source) and fonts (family, weight, live sample) have their own previews. Each file shows its source URL and its path inside the ZIP, and a badge says whether it is original source, a reconstructed rendered DOM, a source-map recovery or generated. For pages, the compare button shows the original response next to the rendered DOM.
- **Transport**: Server-Sent Events at `/api/jobs/:id/events`. Events carry an increasing id; the browser reconnects with `Last-Event-ID` and the server replays what was missed (or sends a snapshot). Duplicate events are dropped on both sides.
- **ZIP**: packaged and validated when extraction finishes (archive is read back and compared with the file table, manifest and sidebar). The download button appears with the validation result.
- Inline `<svg>` elements are also written out as standalone files in `extracted/inline-svg/`.

Tests: `npm --prefix backend test` now starts with `test-live.mjs` (no browser needed). `npm --prefix frontend test` checks the sidebar state logic.
