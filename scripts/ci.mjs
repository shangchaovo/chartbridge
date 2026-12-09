#!/usr/bin/env node
/**
 * ChartBridge 4-stage CI runner.
 *
 * Usage:
 *   node scripts/ci.mjs [--skip-e2e]
 *
 * Stages:
 *   1. Static Integrity (syntax check, ES named-import verifier, index.html unique IDs, CSS brace balance)
 *   2. Build & Patch Idempotence (scripts/build.mjs, patchKLineCharts idempotence, dist syntax check)
 *   3. Full Unit & Integration Test Suite (node --test tests/*.test.mjs)
 *   4. Browser E2E Regression Backtest (scripts/ci-e2e.mjs, skipped with --skip-e2e)
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));

if (args.has('--help') || args.has('-h')) {
  console.log([
    'Usage: node scripts/ci.mjs [--skip-e2e]',
    '',
    'Options:',
    '  --skip-e2e   Skip Stage 4 headless browser E2E backtest',
    '  -h, --help   Show this help message',
  ].join('\n'));
  process.exit(0);
}

const SKIP_E2E = args.has('--skip-e2e') || process.env.CI_SKIP_E2E === '1';

function fmtMs(ms) {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;
}

function runNode(nodeArgs, { cwd = ROOT, stream = false, env = process.env } = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, nodeArgs, {
      cwd,
      env,
      stdio: stream ? 'inherit' : ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    if (!stream) {
      child.stdout?.on('data', (chunk) => { stdout += chunk; });
      child.stderr?.on('data', (chunk) => { stderr += chunk; });
    }
    child.on('error', (error) => {
      resolvePromise({ code: 1, stdout, stderr: `${stderr}\n${error.message}`.trim() });
    });
    child.on('close', (code) => {
      resolvePromise({ code: code ?? 1, stdout, stderr });
    });
  });
}

async function mapConcurrent(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const count = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: count }, async () => {
    while (true) {
      const idx = next++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  }));
  return results;
}

async function listFiles(dir, extension, { recursive = false } = {}) {
  const entries = await readdir(dir, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (recursive) {
        results.push(...await listFiles(fullPath, extension, { recursive: true }));
      }
    } else if (entry.isFile() && extname(entry.name) === extension) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

/**
 * Strip JS comments while preserving string literals, template literals, and regex literals
 * enough to prevent commented-out imports/exports from producing false positives.
 */
function stripJsComments(source) {
  let out = '';
  const len = source.length;
  let i = 0;
  let state = 'code'; // code | single | double | template | lineComment | blockComment
  const templateBraceDepth = [];

  while (i < len) {
    const ch = source[i];
    const next = i + 1 < len ? source[i + 1] : '';

    if (state === 'lineComment') {
      if (ch === '\n' || ch === '\r') {
        state = 'code';
        out += ch;
      }
      i += 1;
      continue;
    }

    if (state === 'blockComment') {
      if (ch === '*' && next === '/') {
        state = 'code';
        out += '  ';
        i += 2;
      } else {
        out += ch === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }

    if (state === 'single') {
      out += ch;
      if (ch === '\\' && i + 1 < len) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === "'") state = 'code';
      i += 1;
      continue;
    }

    if (state === 'double') {
      out += ch;
      if (ch === '\\' && i + 1 < len) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '"') state = 'code';
      i += 1;
      continue;
    }

    if (state === 'template') {
      out += ch;
      if (ch === '\\' && i + 1 < len) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '$' && next === '{') {
        out += '{';
        templateBraceDepth.push(0);
        state = 'code';
        i += 2;
        continue;
      }
      if (ch === '`') state = 'code';
      i += 1;
      continue;
    }

    // code state
    if (ch === '/' && next === '/') {
      state = 'lineComment';
      i += 2;
      continue;
    }
    if (ch === '/' && next === '*') {
      state = 'blockComment';
      out += '  ';
      i += 2;
      continue;
    }
    if (ch === "'") {
      state = 'single';
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      state = 'double';
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '`') {
      state = 'template';
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '{' && templateBraceDepth.length > 0) {
      templateBraceDepth[templateBraceDepth.length - 1] += 1;
    } else if (ch === '}' && templateBraceDepth.length > 0) {
      if (templateBraceDepth[templateBraceDepth.length - 1] === 0) {
        templateBraceDepth.pop();
        state = 'template';
      } else {
        templateBraceDepth[templateBraceDepth.length - 1] -= 1;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * Extract top-level declared identifier names from a destructuring pattern like
 * `{ a, b: c, d = 1, ...rest }` or `[x, y = 2, ...rest]`.
 */
function extractPatternIdentifiers(pattern) {
  const names = [];
  const trimmed = pattern.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    const inner = trimmed.slice(1, -1);
    const parts = splitTopLevelComma(inner);
    for (const part of parts) {
      const cleaned = part.trim().replace(/^\.\.\./, '');
      if (!cleaned) continue;
      const beforeDefault = splitTopLevelChar(cleaned, '=')[0].trim();
      const colonParts = splitTopLevelChar(beforeDefault, ':');
      const binding = colonParts.length > 1 ? colonParts.slice(1).join(':').trim() : colonParts[0].trim();
      if (binding.startsWith('{') || binding.startsWith('[')) {
        names.push(...extractPatternIdentifiers(binding));
      } else if (/^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u.test(binding)) {
        names.push(binding);
      }
    }
  } else if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1);
    const parts = splitTopLevelComma(inner);
    for (const part of parts) {
      const cleaned = part.trim().replace(/^\.\.\./, '');
      if (!cleaned) continue;
      const binding = splitTopLevelChar(cleaned, '=')[0].trim();
      if (binding.startsWith('{') || binding.startsWith('[')) {
        names.push(...extractPatternIdentifiers(binding));
      } else if (/^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u.test(binding)) {
        names.push(binding);
      }
    }
  }
  return names;
}

function splitTopLevelChar(str, targetChar) {
  const parts = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '{' || ch === '[' || ch === '(') depth += 1;
    else if (ch === '}' || ch === ']' || ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === targetChar && depth === 0) {
      parts.push(str.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(str.slice(start));
  return parts;
}

function splitTopLevelComma(str) {
  return splitTopLevelChar(str, ',');
}

function findMatchingBracket(str, openIdx) {
  const open = str[openIdx];
  const close = open === '{' ? '}' : open === '[' ? ']' : ')';
  let depth = 0;
  let quote = '';
  for (let i = openIdx; i < str.length; i += 1) {
    const ch = str[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseNamedList(specText) {
  const result = [];
  for (const raw of specText.split(',')) {
    const item = raw.trim();
    if (!item) continue;
    const asMatch = item.match(/^([$\w]+)\s+as\s+([$\w]+)$/);
    if (asMatch) {
      result.push({ local: asMatch[1], exported: asMatch[2] });
    } else if (/^[$\w]+$/.test(item)) {
      result.push({ local: item, exported: item });
    }
  }
  return result;
}

function parseModuleStatic(cleanSource) {
  const imports = [];
  const exports = new Set();
  const starReExports = [];
  const namedReExports = [];

  // 1. Static import statements
  const importRe = /(?:^|[;\n])\s*import\s+(?:(?:"([^"]+)"|'([^']+)')|([\s\S]*?)\s+from\s+(?:"([^"]+)"|'([^']+)'))/g;
  for (const match of cleanSource.matchAll(importRe)) {
    const sideEffectSpec = match[1] || match[2];
    if (sideEffectSpec) {
      imports.push({ specifier: sideEffectSpec, defaultImport: false, namespace: false, named: [] });
      continue;
    }
    const clause = match[3].trim();
    const specifier = match[4] || match[5];
    let defaultImport = false;
    let namespace = false;
    const named = [];

    // Strip `{ ... }` block if present
    const braceStart = clause.indexOf('{');
    const braceEnd = braceStart >= 0 ? clause.indexOf('}', braceStart) : -1;
    let rest = clause;
    if (braceStart >= 0 && braceEnd > braceStart) {
      const inner = clause.slice(braceStart + 1, braceEnd);
      for (const pair of parseNamedList(inner)) {
        named.push(pair.local);
      }
      rest = `${clause.slice(0, braceStart)} ${clause.slice(braceEnd + 1)}`.trim();
    }
    if (/\*\s+as\s+[$\w]+/.test(rest)) {
      namespace = true;
    } else {
      const cleanedRest = rest.replace(/,/g, '').trim();
      if (/^[$\w]+$/.test(cleanedRest)) defaultImport = true;
    }
    imports.push({ specifier, defaultImport, namespace, named });
  }

  // 2. Direct exports: function / async function / class / default
  for (const m of cleanSource.matchAll(/(?:^|[;\n])\s*export\s+default\b/g)) {
    if (m) exports.add('default');
  }
  for (const m of cleanSource.matchAll(/(?:^|[;\n])\s*export\s+(?:async\s+)?function\s*\*?\s*([$\w]+)/g)) {
    exports.add(m[1]);
  }
  for (const m of cleanSource.matchAll(/(?:^|[;\n])\s*export\s+class\s+([$\w]+)/g)) {
    exports.add(m[1]);
  }

  // 3. Variable exports: `export const/let/var a = 1, b = 2;` or destructuring `export const { a, b } = ...`
  const varExportRe = /(?:^|[;\n])\s*export\s+(?:const|let|var)\s+/g;
  for (const m of cleanSource.matchAll(varExportRe)) {
    let idx = m.index + m[0].length;
    while (idx < cleanSource.length) {
      while (idx < cleanSource.length && /\s/.test(cleanSource[idx])) idx += 1;
      const ch = cleanSource[idx];
      if (ch === '{' || ch === '[') {
        const end = findMatchingBracket(cleanSource, idx);
        if (end < 0) break;
        for (const name of extractPatternIdentifiers(cleanSource.slice(idx, end + 1))) {
          exports.add(name);
        }
        idx = end + 1;
      } else {
        const idMatch = cleanSource.slice(idx).match(/^([$\w]+)/);
        if (!idMatch) break;
        exports.add(idMatch[1]);
        idx += idMatch[1].length;
      }
      // Advance past initializer to `,` or `;` / newline boundary
      let depth = 0;
      let quote = '';
      let sawComma = false;
      while (idx < cleanSource.length) {
        const c = cleanSource[idx];
        if (quote) {
          if (c === '\\') { idx += 2; continue; }
          if (c === quote) quote = '';
          idx += 1;
          continue;
        }
        if (c === "'" || c === '"' || c === '`') { quote = c; idx += 1; continue; }
        if (c === '{' || c === '[' || c === '(') { depth += 1; idx += 1; continue; }
        if (c === '}' || c === ']' || c === ')') {
          if (depth === 0) break;
          depth -= 1;
          idx += 1;
          continue;
        }
        if (depth === 0 && c === ',') { sawComma = true; idx += 1; break; }
        if (depth === 0 && (c === ';' || c === '\n')) { break; }
        idx += 1;
      }
      if (!sawComma) break;
    }
  }

  // 4. `export { a, b as c }` and `export { a, b as c } from './x.js'`
  const braceExportRe = /(?:^|[;\n])\s*export\s*\{([^}]*)\}(?:\s*from\s*(?:"([^"]+)"|'([^']+)'))?/g;
  for (const m of cleanSource.matchAll(braceExportRe)) {
    const items = parseNamedList(m[1]);
    const fromSpec = m[2] || m[3];
    for (const item of items) {
      exports.add(item.exported);
    }
    if (fromSpec) {
      namedReExports.push({ specifier: fromSpec, items });
    }
  }

  // 5. `export * from './x.js'` and `export * as ns from './x.js'`
  const starExportRe = /(?:^|[;\n])\s*export\s*\*\s*(?:as\s+([$\w]+)\s+)?from\s*(?:"([^"]+)"|'([^']+)')/g;
  for (const m of cleanSource.matchAll(starExportRe)) {
    const alias = m[1];
    const fromSpec = m[2] || m[3];
    if (alias) {
      exports.add(alias);
      imports.push({ specifier: fromSpec, defaultImport: false, namespace: true, named: [] });
    } else {
      starReExports.push(fromSpec);
    }
  }

  return { imports, exports, starReExports, namedReExports };
}

async function verifyStaticImports(srcFiles, pkg) {
  const declaredDeps = new Set([
    ...Object.keys(pkg.dependencies || {}),
    ...Object.keys(pkg.devDependencies || {}),
  ]);
  const parsedCache = new Map();

  async function loadParsed(absPath) {
    if (parsedCache.has(absPath)) return parsedCache.get(absPath);
    const raw = await readFile(absPath, 'utf8');
    const parsed = parseModuleStatic(stripJsComments(raw));
    parsedCache.set(absPath, parsed);
    return parsed;
  }

  async function resolveExports(absPath, visiting = new Set()) {
    if (visiting.has(absPath)) return new Set();
    visiting.add(absPath);
    const parsed = await loadParsed(absPath);
    const all = new Set(parsed.exports);
    for (const spec of parsed.starReExports) {
      if (!spec.startsWith('.')) continue;
      const target = resolve(dirname(absPath), spec);
      if (!existsSync(target)) continue;
      const sub = await resolveExports(target, visiting);
      for (const name of sub) {
        if (name !== 'default') all.add(name);
      }
    }
    return all;
  }

  const errors = [];
  let checkedImports = 0;

  for (const file of srcFiles) {
    const rel = relative(ROOT, file);
    const parsed = await loadParsed(file);

    const allRefs = [
      ...parsed.imports.map((imp) => ({
        specifier: imp.specifier,
        defaultImport: imp.defaultImport,
        named: imp.named,
      })),
      ...parsed.namedReExports.map((re) => ({
        specifier: re.specifier,
        defaultImport: re.items.some((i) => i.local === 'default'),
        named: re.items.map((i) => i.local).filter((n) => n !== 'default'),
      })),
      ...parsed.starReExports.map((spec) => ({
        specifier: spec,
        defaultImport: false,
        named: [],
      })),
    ];

    for (const ref of allRefs) {
      checkedImports += 1;
      const spec = ref.specifier;
      if (spec.startsWith('node:')) continue;
      if (!spec.startsWith('.') && !spec.startsWith('/')) {
        const pkgName = spec.startsWith('@')
          ? spec.split('/').slice(0, 2).join('/')
          : spec.split('/')[0];
        if (!declaredDeps.has(pkgName)) {
          errors.push(`${rel}: bare import "${spec}" is not listed in package.json dependencies`);
        }
        continue;
      }

      const target = spec.startsWith('/')
        ? resolve(ROOT, spec.slice(1))
        : resolve(dirname(file), spec);

      if (!existsSync(target)) {
        errors.push(`${rel}: broken import path "${spec}" (resolved ${relative(ROOT, target)})`);
        continue;
      }

      const ext = extname(target);
      if (ext !== '.js' && ext !== '.mjs') continue;

      const targetExports = await resolveExports(target);
      if (ref.defaultImport && !targetExports.has('default')) {
        errors.push(`${rel}: default import from "${spec}" not found in exports`);
      }
      for (const symbol of ref.named) {
        if (!targetExports.has(symbol)) {
          errors.push(`${rel}: named import "${symbol}" not exported by "${spec}"`);
        }
      }
    }
  }

  return { checkedImports, errors };
}

async function verifyHtmlUniqueIds(htmlPath) {
  const raw = await readFile(htmlPath, 'utf8');
  const stripped = raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');

  const counts = new Map();
  const idRe = /\bid\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  for (const m of stripped.matchAll(idRe)) {
    const id = (m[1] ?? m[2] ?? '').trim();
    if (!id) continue;
    counts.set(id, (counts.get(id) || 0) + 1);
  }

  const duplicates = [...counts.entries()].filter(([, count]) => count > 1);
  return { totalIds: counts.size, duplicates };
}

async function verifyCssBraces(cssFiles) {
  const errors = [];
  for (const file of cssFiles) {
    const rel = relative(ROOT, file);
    const src = await readFile(file, 'utf8');
    let depth = 0;
    let inComment = false;
    let quote = '';
    let line = 1;

    for (let i = 0; i < src.length; i += 1) {
      const ch = src[i];
      const next = i + 1 < src.length ? src[i + 1] : '';
      if (ch === '\n') line += 1;

      if (inComment) {
        if (ch === '*' && next === '/') {
          inComment = false;
          i += 1;
        }
        continue;
      }
      if (quote) {
        if (ch === '\\') { i += 1; continue; }
        if (ch === quote) quote = '';
        continue;
      }
      if (ch === '/' && next === '*') {
        inComment = true;
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth < 0) {
          errors.push(`${rel}:${line}: unexpected closing brace "}"`);
          break;
        }
      }
    }
    if (inComment) errors.push(`${rel}: unclosed CSS comment`);
    if (quote) errors.push(`${rel}: unclosed CSS string (${quote})`);
    if (depth > 0) errors.push(`${rel}: ${depth} unclosed opening brace(s) "{"`);
  }
  return errors;
}

async function stage1StaticIntegrity() {
  const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
  const srcJs = await listFiles(join(ROOT, 'src'), '.js', { recursive: true });
  const serverMjs = await listFiles(join(ROOT, 'server'), '.mjs');
  const scriptsMjs = await listFiles(join(ROOT, 'scripts'), '.mjs');
  const cssFiles = await listFiles(join(ROOT, 'src'), '.css', { recursive: true });
  const allJsFiles = [...srcJs, ...serverMjs, ...scriptsMjs];

  const failures = [];

  // 1a. node --check on every src/*.js, server/*.mjs, scripts/*.mjs
  const syntaxResults = await mapConcurrent(allJsFiles, 8, async (file) => {
    const res = await runNode(['--check', file]);
    return { file, res };
  });
  for (const { file, res } of syntaxResults) {
    if (res.code !== 0) {
      failures.push(`syntax error in ${relative(ROOT, file)}:\n${(res.stderr || res.stdout).trim()}`);
    }
  }

  // 1b. Static named-import verifier across src/*.js
  const { checkedImports, errors: importErrors } = await verifyStaticImports(srcJs, pkg);
  for (const err of importErrors) failures.push(`import error: ${err}`);

  // 1c. index.html unique ID check
  const { totalIds, duplicates } = await verifyHtmlUniqueIds(join(ROOT, 'index.html'));
  for (const [id, count] of duplicates) {
    failures.push(`index.html duplicate id="${id}" (${count} occurrences)`);
  }

  // 1d. CSS brace-balance check across src/*.css
  const cssErrors = await verifyCssBraces(cssFiles);
  for (const err of cssErrors) failures.push(`css error: ${err}`);

  if (failures.length) {
    for (const f of failures) console.error(`  [FAIL] ${f}`);
    return {
      ok: false,
      detail: `${failures.length} issue(s) across ${allJsFiles.length} JS/MJS, ${totalIds} HTML IDs, ${cssFiles.length} CSS`,
    };
  }
  return {
    ok: true,
    detail: `${allJsFiles.length} files syntax-ok, ${checkedImports} imports verified, ${totalIds} unique IDs, ${cssFiles.length} CSS balanced`,
  };
}

async function stage2BuildAndPatch() {
  const buildRes = await runNode([join(ROOT, 'scripts/build.mjs')]);
  if (buildRes.code !== 0) {
    console.error((buildRes.stderr || buildRes.stdout).trim());
    return { ok: false, detail: `scripts/build.mjs failed (exit ${buildRes.code})` };
  }

  // Verify patchKLineCharts idempotence: patch(patch(raw)) === patch(raw)
  const patchModUrl = `${pathToFileURL(join(ROOT, 'scripts/patch-klinecharts.mjs')).href}?ci=${Date.now()}`;
  const { patchKLineCharts } = await import(patchModUrl);
  if (typeof patchKLineCharts !== 'function') {
    return { ok: false, detail: 'patchKLineCharts export missing from scripts/patch-klinecharts.mjs' };
  }
  const rawVendor = await readFile(join(ROOT, 'node_modules/klinecharts/dist/index.esm.js'), 'utf8');
  const once = patchKLineCharts(rawVendor);
  if (once === rawVendor) {
    return { ok: false, detail: 'patchKLineCharts(raw) returned unmodified vendor source' };
  }
  const twice = patchKLineCharts(once);
  if (twice !== once) {
    let diffAt = 0;
    const minLen = Math.min(once.length, twice.length);
    while (diffAt < minLen && once[diffAt] === twice[diffAt]) diffAt += 1;
    console.error(`  [FAIL] patchKLineCharts is not idempotent (first diff at offset ${diffAt})`);
    console.error(`    once : ${JSON.stringify(once.slice(Math.max(0, diffAt - 40), diffAt + 80))}`);
    console.error(`    twice: ${JSON.stringify(twice.slice(Math.max(0, diffAt - 40), diffAt + 80))}`);
    return { ok: false, detail: `patchKLineCharts idempotence failed at offset ${diffAt}` };
  }

  // Syntax check built outputs
  const distTargets = [
    join(ROOT, 'dist/src/main.js'),
    join(ROOT, 'dist/src/ta-engine/index.js'),
    join(ROOT, 'dist/vendor/klinecharts.js'),
  ];
  for (const target of distTargets) {
    if (!existsSync(target)) {
      return { ok: false, detail: `missing build output ${relative(ROOT, target)}` };
    }
    const checkRes = await runNode(['--check', target]);
    if (checkRes.code !== 0) {
      console.error((checkRes.stderr || checkRes.stdout).trim());
      return { ok: false, detail: `syntax check failed on ${relative(ROOT, target)}` };
    }
  }

  return { ok: true, detail: 'dist built, patchKLineCharts idempotent, dist JS syntax-ok' };
}

async function stage3UnitTests() {
  const testFiles = (await listFiles(join(ROOT, 'tests'), '.mjs'))
    .filter((file) => file.endsWith('.test.mjs'));
  if (!testFiles.length) {
    return { ok: false, detail: 'no tests/*.test.mjs files found' };
  }
  const res = await runNode(['--test', ...testFiles]);
  const combined = `${res.stdout}\n${res.stderr}`;
  const passMatch = combined.match(/(?:#|ℹ)\s*pass\s+(\d+)/);
  const failMatch = combined.match(/(?:#|ℹ)\s*fail\s+(\d+)/);
  const totalMatch = combined.match(/(?:#|ℹ)\s*tests\s+(\d+)/);

  if (res.code !== 0) {
    console.error(combined.trim());
    const fails = failMatch ? failMatch[1] : '?';
    return { ok: false, detail: `${fails} failed across ${testFiles.length} suites (exit ${res.code})` };
  }

  const passed = passMatch ? passMatch[1] : '?';
  const total = totalMatch ? totalMatch[1] : passed;
  return { ok: true, detail: `${passed}/${total} tests passed across ${testFiles.length} suites` };
}

async function stage4BrowserE2e() {
  const e2eScript = join(ROOT, 'scripts/ci-e2e.mjs');
  if (!existsSync(e2eScript)) {
    return { ok: false, detail: 'scripts/ci-e2e.mjs not found' };
  }
  const res = await runNode([e2eScript], { stream: true });
  if (res.code !== 0) {
    return { ok: false, detail: `headless E2E backtest failed (exit ${res.code})` };
  }
  return { ok: true, detail: 'headless Chrome E2E regression backtest passed' };
}

function printSummary(rows, totalMs) {
  const stageW = Math.max(28, ...rows.map((r) => r.name.length));
  const statusW = 6;
  const timeW = 8;
  const pad = (text, width) => String(text).padEnd(width);
  const line = `${'-'.repeat(stageW + 2)}+${'-'.repeat(statusW + 2)}+${'-'.repeat(timeW + 2)}+${'-'.repeat(48)}`;

  console.log(`\n${line}`);
  console.log(` ${pad('Stage', stageW)} | ${pad('Status', statusW)} | ${pad('Time', timeW)} | Detail`);
  console.log(line);
  for (const row of rows) {
    console.log(` ${pad(row.name, stageW)} | ${pad(row.status, statusW)} | ${pad(fmtMs(row.ms), timeW)} | ${row.detail}`);
  }
  console.log(line);
  const failed = rows.filter((r) => r.status === 'FAIL').length;
  const skipped = rows.filter((r) => r.status === 'SKIP').length;
  const verdict = failed === 0 ? 'PASS' : 'FAIL';
  console.log(`CI ${verdict} in ${fmtMs(totalMs)} (${rows.length - failed - skipped} passed, ${failed} failed, ${skipped} skipped)\n`);
}

async function main() {
  const totalStart = performance.now();
  const stages = [
    { name: '1. Static Integrity', run: stage1StaticIntegrity },
    { name: '2. Build & Patch Idempotence', run: stage2BuildAndPatch },
    { name: '3. Unit & Integration Tests', run: stage3UnitTests },
    { name: '4. Browser E2E Backtest', run: stage4BrowserE2e, skip: SKIP_E2E },
  ];

  const rows = [];
  let anyFailed = false;

  for (const stage of stages) {
    if (stage.skip) {
      console.log(`[CI] ${stage.name} ... SKIP (--skip-e2e)`);
      rows.push({ name: stage.name, status: 'SKIP', ms: 0, detail: 'skipped via --skip-e2e' });
      continue;
    }
    console.log(`[CI] ${stage.name} ...`);
    const t0 = performance.now();
    try {
      const result = await stage.run();
      const ms = performance.now() - t0;
      rows.push({
        name: stage.name,
        status: result.ok ? 'PASS' : 'FAIL',
        ms,
        detail: result.detail,
      });
      if (!result.ok) anyFailed = true;
    } catch (error) {
      const ms = performance.now() - t0;
      console.error(`  [ERROR] ${stage.name}: ${error?.stack || error?.message || error}`);
      rows.push({
        name: stage.name,
        status: 'FAIL',
        ms,
        detail: error?.message || String(error),
      });
      anyFailed = true;
    }
  }

  printSummary(rows, performance.now() - totalStart);
  process.exit(anyFailed ? 1 : 0);
}

await main();
