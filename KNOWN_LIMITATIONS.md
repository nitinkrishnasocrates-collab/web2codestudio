# Known limitations
- Tested only against a local 53-page fixture with the network safety proxy switched off (test mode). No public website and no click-through of the Studio UI was tested.
- Not covered by tests: hash routes, pushState routes, reconstructed (static) preview, redirects, query-string pages, external-domain assets, serve.mjs from an unzipped export.
- Multi-domain projects are not implemented: inspect each authorised domain as its own run.
- Nothing is clicked. Routes are found from links, pushState and literal path strings in bundles. Original source files are recovered only if the site publishes source maps.
- Logins, POST APIs, WebSockets, streaming and server code cannot be reproduced.
- Interactive preview is proxied through same-origin `/api/jobs/:id/preview/:mode/*` routes, so it can load on hosted deployments. Captured routes/assets are served; backend APIs, login sessions, WebSockets and runtime-generated routes are not recreated.
- robots.txt handling covers Disallow prefixes for `*` only. Only inspect sites you own or are authorised to inspect.
- Limits: 20,000 pages, link depth 1,000, 10 MB per file. Per-run size and time budgets scale with the page limit (150 MB + 4 MB per page up to 4 GB; 20 min + 3 s per page up to 20 h). 20,000-page runs have not been tested here and will need several GB of RAM. Jobs are held in memory and lost on restart.

# Running tests
`npm --prefix backend test` (set CHROMIUM_PATH if Playwright's browser is elsewhere). Latest output: TEST_RESULTS.txt.
- v4 (Phases 2-5): the full suite (14 crawl checks + 13 intelligence checks) passes against a local fixture with the network safety proxy off. The Intelligence UI was exercised in Chromium against real report output (all 7 sections, no console errors), but that UI test is not part of the repo. No public website was tested.
- Not built yet: element-click inspector and computed-style view (Phase 6), editable reconstruction and React export (7), searchable multi-site code index (8), site comparison, Lighthouse and accessibility audit (9), persistent database, malware scanning, fuller robots.txt rules, DNS-rebinding review (10).
- Technology detection is signature-based: a site can use something with no public marker, and heavy minification can hide version strings. Confidence is a rule-weight sum, not a probability.
- JavaScript endpoint discovery is static: URLs built at runtime from variables show as partial (e.g. `/v1/{…}`); bundles over 3 MB are listed but not parsed.

## v5 live inspector: what is and is not verified
- **Verified here (no network, no Chromium libraries)**: the live event bus, SSE replay and reconnection, chunked and Range delivery, ZIP validation (`backend/test-live.mjs`, over real HTTP with a bare Node server), the sidebar state, grouping and virtual-window logic (`frontend/test-live-state.mjs`), the sidebar components rendering with stubbed Monaco and icons, and that the whole frontend compiles.
- **Not run here**: the Playwright crawl with the new event hooks, the Express routes, and the UI in a real browser (Monaco, `EventSource`, video, fonts). Dependencies could not be installed, so `npm run setup` and a manual click-through are still needed. Treat the inspector as untested in a browser until you have done that.
- Progress shown per file is the stage reached (discovered, fetching, extracting, processing, completed), not a byte percentage. Playwright returns response bodies whole, so `file_fetch_progress` events are not emitted.
- The centre preview during a run is a screenshot of the start page, not a live frame (many sites forbid framing). The interactive preview appears when extraction finishes, as before.
- The inspector is read-only. Editing stays in the existing code view.
- WebSockets were not added; SSE covers one-way progress.
- Not built from the V3 brief: the `Web2Code_Export/css|js|assets/images/...` layout and rewriting of HTML to those paths (the export keeps `original/`, `reconstructed/`, `readable/`, `sources/`, `metadata/`), configurable tablet/mobile inspection passes, HLS/DASH manifest handling, a separate Asset Library view, selected-pages crawling UI, inline SVG references rewritten in HTML, global search across file contents (use the editor's find within a file).
- Event log is capped at 200,000 events per job; clients further behind than that receive a snapshot.
