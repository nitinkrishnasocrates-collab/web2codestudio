// Static inspection of an uploaded project ZIP. Uploaded code is parsed, never executed.
import JSZip from 'jszip';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const SKIP = /(^|\/)(node_modules|\.git|dist|build|__pycache__|\.next|venv|\.venv|__MACOSX)\//;
const PRIVATE = /(^|\/)(\.env(?!\.example$)[^/]*|[^/]*\.(pem|key|p12|pfx|sqlite3?|db))$/i;
const TEXT = /\.(m?jsx?|cjs|tsx?|py|java|php|cs|go|rb|html?|s?css|json|ya?ml|toml|xml|sql|prisma|graphql|md|txt|sh|bat|properties|ini|vue|svelte)$|(^|\/)(Dockerfile|\.env\.example|\.gitignore|\.dockerignore)$/i;
const SECRETS = [
  ['Private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g],
  ['Provider token', /\b(AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{36}|sk[-_](live|proj|ant)[-_][\w-]{16,}|AIza[\w-]{35})/g],
  ['Hardcoded credential', /((?:password|passwd|secret|api_?key|token)\w*["']?\s*[:=]\s*["'])([^"'\s$]{8,})(?=["'])/gi],
  ['Credential in URL', /(\b[a-z+]+:\/\/[^/\s:'"]+:)([^@\s'"$]{3,})(?=@)/gi],
];
const RISKS = [
  ['high', 'Possible SQL injection', /(query|execute)\(\s*(`[^`]*\$\{|f["']|["'][^"']*["']\s*\+)/, 'Use parameterised queries.'],
  ['high', 'Dynamic code execution', /\b(eval|new Function)\s*\(|pickle\.loads|yaml\.load\((?![^)]*Safe)/, 'Never evaluate untrusted input.'],
  ['medium', 'Raw HTML injection', /dangerouslySetInnerHTML|\.innerHTML\s*=|v-html=/, 'Sanitise the value or render it as text.'],
  ['medium', 'Permissive CORS', /Access-Control-Allow-Origin['"]?\s*[,:]\s*['"]\*|\bcors\(\s*\)/, 'Restrict allowed origins.'],
];
const DB = { pg: 'PostgreSQL', mysql2: 'MySQL', mysql: 'MySQL', sqlite3: 'SQLite', 'better-sqlite3': 'SQLite', mongoose: 'MongoDB', mongodb: 'MongoDB', redis: 'Redis', prisma: 'Prisma ORM', sequelize: 'Sequelize ORM' };
const FRAMEWORKS = { express: 'Express', '@nestjs/core': 'NestJS', next: 'Next.js', react: 'React', vue: 'Vue', nuxt: 'Nuxt', svelte: 'Svelte', '@angular/core': 'Angular', fastify: 'Fastify' };
const lineOf = (t, i) => t.slice(0, i).split('\n').length;
const shape = r => '/' + r.replace(/^https?:\/\/[^/]+/, '').replace(/\?.*$/, '').split('/').filter(Boolean).map(s => /^[:{<$*]|\$\{/.test(s) ? '*' : s).join('/');

async function syntax(file, text) {
  if (/\.json$/.test(file) && !/(tsconfig|jsconfig|\.vscode)/.test(file)) { try { JSON.parse(text); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; } }
  if (!/\.(js|mjs|cjs)$/.test(file)) return null;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'w2c-'));
  try {
    const ext = file.endsWith('.cjs') ? '.cjs' : file.endsWith('.mjs') || /^\s*(import|export)\s/m.test(text) ? '.mjs' : '.cjs';
    await writeFile(path.join(dir, 'f' + ext), text);
    await run(process.execPath, ['--check', path.join(dir, 'f' + ext)], { timeout: 10000 }); // parses only
    return { ok: true };
  } catch (e) {
    const out = String(e.stderr || e.message);
    if (/Unexpected token '<'/.test(out)) return null; // JSX in a .js file: not checkable with Node
    return { ok: false, error: out.match(/\w*Error:.*/)?.[0] || 'Parse failed' };
  } finally { await rm(dir, { recursive: true, force: true }); }
}

export async function inspectSource(buffer) {
  const zip = await JSZip.loadAsync(buffer).catch(() => { throw new Error('That file is not a readable ZIP'); });
  const entries = Object.values(zip.files).filter(f => !f.dir);
  const excluded = [], files = [], out = new JSZip(), findings = [];
  let size = 0;
  for (const e of entries) {
    const p = path.posix.normalize(e.name).replace(/^(\.\.\/|\/)+/, '');
    const why = SKIP.test(p) ? 'dependency or build folder' : PRIVATE.test(p) ? 'private file (secrets or data)' : null;
    if (why) { if (why.startsWith('private')) excluded.push({ path: p, reason: why }); continue; }
    if (files.length >= 2000 || (size += e._data?.uncompressedSize || 0) > 100e6) throw new Error('Project is too large (limit 2000 files, 100 MB unpacked)');
    let body = await e.async('nodebuffer'), text = TEXT.test(p) && body.length < 2e6 ? body.toString() : null, redacted = false;
    if (text != null) {
      for (const [title, re] of SECRETS) text = text.replace(re, (m, a, b, offset) => {
        redacted = true;
        const grouped = typeof b === 'string' && m.startsWith(a);
        findings.push({ severity: 'high', title, file: p, line: lineOf(body.toString(), body.toString().indexOf(m)), fix: 'Move it to an environment variable and rotate it.' });
        return grouped && !/^(AKIA|ghp_|sk|AIza)/.test(m) ? a + '[REDACTED]' : '[REDACTED]';
      });
      if (redacted) body = Buffer.from(text);
    }
    files.push({ path: p, text, bytes: body.length, classification: redacted ? 'ORIGINAL_SOURCE_REDACTED' : 'ORIGINAL_SOURCE', sha256: createHash('sha256').update(body).digest('hex') });
    out.file('project/' + p, body);
  }
  if (!files.length) throw new Error('No source files found in the ZIP');

  const manifests = [], deps = new Set(), routes = [], calls = [], models = [], missing = [], checks = [], env = new Set();
  for (const f of files.filter(f => /(^|\/)package\.json$/.test(f.path))) try {
    const j = JSON.parse(f.text), d = { ...j.dependencies, ...j.devDependencies, ...j.peerDependencies, ...j.optionalDependencies };
    manifests.push({ dir: path.posix.dirname(f.path), name: j.name, d });
    Object.keys(d).forEach(k => deps.add(k));
  } catch {}
  for (const f of files) {
    const t = f.text, p = f.path;
    if (t == null) continue;
    const c = await syntax(p, t);
    if (c) checks.push({ file: p, ...c });
    if (!/\.(m?jsx?|cjs|tsx?|py|java|php|vue|svelte|sql|prisma)$/.test(p)) continue;
    const at = m => ({ file: p, line: lineOf(t, m.index) });
    for (const m of t.matchAll(/\b(?:app|server|api|\w*[rR]outer)\.(get|post|put|patch|delete)\(\s*(['"`])(\/[^'"`]*)\2/g)) routes.push({ method: m[1].toUpperCase(), route: m[3], ...at(m) });
    for (const m of t.matchAll(/@\w+\.(get|post|put|patch|delete|route)\(\s*['"]([^'"]*)['"]([^)\n]*)/g)) routes.push({ method: m[1] === 'route' ? (m[3].match(/methods\s*=\s*\[([^\]]*)/)?.[1].replace(/['" ]/g, '') || 'GET') : m[1].toUpperCase(), route: m[2], ...at(m) });
    for (const m of t.matchAll(/(?:@(Get|Post|Put|Patch|Delete)Mapping\(\s*(?:value\s*=\s*)?|Route::(get|post|put|patch|delete)\(\s*)['"]([^'"]*)['"]/g)) routes.push({ method: (m[1] || m[2]).toUpperCase(), route: m[3], ...at(m) });
    for (const m of t.matchAll(/(?:\bfetch|\baxios(?:\.(get|post|put|patch|delete))?)\(\s*(['"`])((?:\/|https?:\/\/)[^'"`]*)\2(?:\s*,\s*\{[^}]*?method:\s*['"](\w+))?/g)) calls.push({ method: (m[1] || m[4] || 'GET').toUpperCase(), url: m[3], ...at(m) });
    for (const m of t.matchAll(/(?:mongoose\.model\(\s*['"]|sequelize\.define\(\s*['"]|CREATE TABLE\s+(?:IF NOT EXISTS\s+)?[`"]?|^model\s+(?=\w+\s*\{)|^class\s+(?=\w+\(models\.Model\)))(\w+)/gm)) models.push({ name: m[1], ...at(m) });
    for (const m of t.matchAll(/process\.env\.(\w+)|os\.(?:environ(?:\.get)?|getenv)\s*[([]\s*['"](\w+)/g)) env.add(m[1] || m[2]);
    t.split('\n').forEach((line, i) => { for (const [severity, title, re, fix] of RISKS) if (line.length < 500 && re.test(line)) findings.push({ severity, title, file: p, line: i + 1, fix }); });
    if (/\.(m?jsx?|cjs|tsx?)$/.test(p) && manifests.length) for (const m of t.matchAll(/^\s*(?:import\s+(?:[\w*{}\s,]+\s+from\s+)?|(?:const|let|var)\s+[\w{}\s,:]+=\s*require\(\s*)['"]([^'"]+)['"]/gm)) {
      const s = m[1], name = s.split('/').slice(0, s.startsWith('@') ? 2 : 1).join('/');
      if (/^(\.|\/|node:|virtual:|@\/|~|#)/.test(s) || builtinModules.includes(name) || deps.has(name)) continue;
      missing.push({ name, ...at(m) });
    }
  }
  const api = routes.map(r => ({ ...r, key: shape(r.route) }));
  const links = calls.map(c => {
    const k = shape(c.url), hit = api.find(r => r.method.includes(c.method) && (r.key === k || (r.key !== '/' && k.endsWith(r.key))));
    return { ...c, backend: hit ? `${hit.method} ${hit.route} (${hit.file}:${hit.line})` : null, confidence: hit ? 'inferred' : 'unknown' };
  });
  const ext = {}; for (const f of files) { const x = path.posix.extname(f.path) || '(none)'; ext[x] = (ext[x] || 0) + 1; }
  const stack = [...new Set([...deps].map(d => FRAMEWORKS[d]).filter(Boolean))];
  for (const [name, re] of [['Flask', /from flask import/], ['FastAPI', /from fastapi import/], ['Django', /from django/], ['Spring Boot', /@SpringBootApplication/], ['Laravel', /Illuminate\\/]]) if (files.some(f => re.test(f.text || ''))) stack.push(name);
  const report = {
    generatedAt: new Date().toISOString(), method: 'Static analysis only. Nothing was installed, built, run or tested.',
    totals: { files: files.length, routes: routes.length, apiCalls: calls.length, models: models.length, syntaxChecked: checks.length, syntaxErrors: checks.filter(c => !c.ok).length, missingDependencies: missing.length, securityFindings: findings.length },
    stack, databases: [...new Set([...deps].map(d => DB[d]).filter(Boolean))], backend: routes.length ? 'Routes found' : 'No backend routes detected. Backend source may be absent or use an unsupported pattern.',
    fileTypes: ext, routes, apiLinks: links, models, environmentVariables: [...env], syntaxErrors: checks.filter(c => !c.ok), missingDependencies: missing, securityFindings: findings, excluded,
  };
  const md = ['# Inspection report', report.method, `Stack: ${stack.join(', ') || 'not identified'}`, ...Object.entries({ Routes: routes, 'API links': links, Models: models, 'Syntax errors': report.syntaxErrors, 'Missing dependencies': missing, 'Security findings (unverified)': findings, Excluded: excluded })
    .map(([h, rows]) => `## ${h} (${rows.length})\n${rows.map(r => '- ' + Object.values(r).join(' | ')).join('\n')}`)].join('\n\n');
  out.file('docs/INSPECTION_REPORT.md', md);
  out.file('docs/inspection-report.json', JSON.stringify(report, null, 2));
  out.file('inspection-manifest.json', JSON.stringify({ files: [...files.map(({ text, ...f }) => f), ...['docs/INSPECTION_REPORT.md', 'docs/inspection-report.json'].map(p => ({ path: p, classification: 'GENERATED' }))], excluded }, null, 2));
  return { report, zip: await out.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }) };
}
