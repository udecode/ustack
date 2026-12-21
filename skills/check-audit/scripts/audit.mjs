#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OVERSIZED_SCRIPT_LINES = 600;
const LARGE_BASELINE_ENTRIES = 100;
const RECENT_EVENTS_DAYS = 14;
const SKIP_DIRS = new Set(['node_modules', '.git', '.git-private', '.next', 'dist', 'artifacts']);
const RETIRED_HOOK_PATTERNS = [/Claude\\?\.app/u];
const HEAVY_LAND_COMMAND_RE = /\b(?:bun\s+test|vitest|playwright|turbo\s+run\s+build|next\s+build|vite\s+build|tsc|typecheck|sync-plate|bun\s+install|wrangler|pnpm\s+test|test:fast)\b/iu;
const RELATIVE_IMPORT_RE = /(?:\bfrom\s+|\bimport\s+|\bimport\s*\(\s*|\brequire\s*\(\s*)['"](\.\.?\/[^'"]+)['"]/gu;
const HOOK_FILES = [
  { runtime: 'antigravity', file: '.agents/hooks.json' },
  { runtime: 'claude', file: '.claude/settings.json' },
  { runtime: 'codex', file: '.codex/hooks.json' },
];

const readJson = (file) => { if (!existsSync(file)) return null; try { return JSON.parse(readFileSync(file, 'utf-8')); } catch { return null; } };
const lineCount = (file) => { const t = readFileSync(file, 'utf-8'); return t ? t.split('\n').length - (t.endsWith('\n') ? 1 : 0) : 0; };
const escapeRegExp = (t) => t.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

function collectCommands(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const item of node) collectCommands(item, out); return out; }
  if (typeof node.command === 'string') out.push(node.command);
  for (const v of Object.values(node)) collectCommands(v, out);
  return out;
}

function hookEventsOf(runtime, parsed) {
  if (!parsed || typeof parsed !== 'object') return {};
  const merged = {};
  if (runtime === 'antigravity') {
    for (const group of Object.values(parsed).filter((v) => v && typeof v === 'object' && !Array.isArray(v)))
      for (const [ev, entries] of Object.entries(group)) merged[ev] = [...(merged[ev] ?? []), ...collectCommands(entries)];
    return merged;
  }
  const hooks = parsed.hooks && typeof parsed.hooks === 'object' ? parsed.hooks : {};
  for (const [ev, entries] of Object.entries(hooks)) merged[ev] = collectCommands(entries);
  return merged;
}

function scanHooks(root) {
  const runtimes = [], missingScripts = [], retiredSignals = [];
  for (const { runtime, file } of HOOK_FILES) {
    const full = path.join(root, file);
    if (!existsSync(full)) continue;
    const events = hookEventsOf(runtime, readJson(full));
    const commands = Object.values(events).flat();
    runtimes.push({ file, runtime, eventCounts: Object.fromEntries(Object.entries(events).map(([ev, l]) => [ev, l.length])), totalCommands: commands.length });
    for (const [event, list] of Object.entries(events)) {
      for (const command of list) {
        const refs = [...new Set([...command.matchAll(/(?<![A-Za-z0-9_}$~\/])(?:tooling\/scripts|scripts|\.agents\/[^\s"'`]+)\/[A-Za-z0-9._-]+\.(?:[cm]?js|ts|sh)/gu)].map((m) => m[0]))];
        for (const ref of refs) if (!existsSync(path.join(root, ref))) missingScripts.push({ event, file, ref, runtime });
        for (const pattern of RETIRED_HOOK_PATTERNS) if (pattern.test(command)) retiredSignals.push({ command, event, file, runtime });
      }
    }
  }
  const parityGaps = runtimes.some((r) => (r.eventCounts.PreToolUse ?? 0) > 0)
    ? runtimes.filter((r) => (r.eventCounts.PreToolUse ?? 0) === 0).map((r) => ({ file: r.file, missingEvent: 'PreToolUse', runtime: r.runtime }))
    : [];
  return { missingScripts, parityGaps, retiredSignals, runtimes };
}

function walkFiles(dir, { maxDepth = 4, depth = 0, out = [] } = {}) {
  if (!existsSync(dir) || depth > maxDepth) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(full, { depth: depth + 1, maxDepth, out });
    else if (e.isFile()) out.push(full);
  }
  return out;
}

function readCorpusText(root) {
  const chunks = [], seen = new Set();
  const addFile = (file) => {
    if (!/\.(?:[cm]?[jt]sx?|json|ya?ml|md|mdc|sh)$/u.test(file)) return;
    const rel = path.relative(root, file).split(path.sep).join('/');
    if (seen.has(rel)) return;
    seen.add(rel);
    try { chunks.push({ file: rel, text: readFileSync(file, 'utf-8') }); } catch {}
  };
  for (const e of readdirSync(root, { withFileTypes: true })) {
    if (e.isFile()) addFile(path.join(root, e.name));
    else if (e.isDirectory() && !SKIP_DIRS.has(e.name) && e.name !== 'packages' && e.name !== 'apps') {
      const pkg = path.join(root, e.name, 'package.json');
      if (existsSync(pkg)) addFile(pkg);
    }
  }
  for (const rel of ['.agents', '.claude', '.codex', '.github', 'tooling', 'scripts']) {
    const full = path.join(root, rel);
    if (!existsSync(full)) continue;
    for (const f of statSync(full).isDirectory() ? walkFiles(full, { maxDepth: 5 }) : [full]) addFile(f);
  }
  for (const base of ['packages', 'apps', 'private-apps']) {
    const dir = path.join(root, base);
    if (!existsSync(dir)) continue;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const pkg = path.join(dir, e.name, 'package.json');
      if (existsSync(pkg)) addFile(pkg);
      if (base === 'apps') {
        for (const sub of ['scripts', 'tests']) {
          for (const f of walkFiles(path.join(dir, e.name, sub), { maxDepth: 4 })) addFile(f);
        }
      } else if (base === 'private-apps') {
        for (const sub of ['src', 'tooling', 'scripts', 'apps']) {
          for (const f of walkFiles(path.join(dir, e.name, sub), { maxDepth: 5 })) addFile(f);
        }
      }
    }
  }
  return chunks;
}

function scanScripts(root) {
  const scripts = [];
  const walkDir = (dirAbs, relPrefix) => {
    for (const e of readdirSync(dirAbs, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (e.name !== 'node_modules' && e.name !== '__fixtures__' && e.name !== 'fixtures' && !e.name.startsWith('.'))
          walkDir(path.join(dirAbs, e.name), `${relPrefix}/${e.name}`);
        continue;
      }
      if (!e.isFile() || !/\.(?:[cm]?js|ts|mts|sh)$/u.test(e.name) || /\.d\.[cm]?ts$/u.test(e.name)) continue;
      const rel = `${relPrefix}/${e.name}`, full = path.join(root, rel), text = readFileSync(full, 'utf-8');
      scripts.push({
        isTest: /\.(?:test|spec)\.[^.]+$/u.test(e.name),
        lines: lineCount(full), name: e.name, path: rel,
        retiredSignals: RETIRED_HOOK_PATTERNS.filter((re) => re.test(text)).map((re) => re.source),
      });
    }
  };
  for (const relDir of ['tooling/scripts', 'scripts']) if (existsSync(path.join(root, relDir))) walkDir(path.join(root, relDir), relDir);

  const corpus = readCorpusText(root), importTargets = new Map();
  for (const { file, text } of corpus) {
    if (!/\.(?:[cm]?[jt]sx?)$/u.test(file)) continue;
    const dir = path.posix.dirname(file), targets = new Set();
    for (const m of text.matchAll(RELATIVE_IMPORT_RE)) targets.add(path.posix.normalize(path.posix.join(dir, m[1])));
    if (targets.size > 0) importTargets.set(file, targets);
  }

  const nonTests = scripts.filter((s) => !s.isTest), orphans = [];
  for (const s of nonTests) {
    const stem = s.name.replace(/\.[^.]+$/u, ''), pathNoExt = s.path.replace(/\.[^.]+$/u, ''), scriptDir = path.posix.dirname(s.path);
    const subPath = s.path.replace(/^(?:tooling\/scripts|scripts)\//u, '');
    const nameRe = new RegExp(`(?<![A-Za-z0-9_.-])${escapeRegExp(subPath.includes('/') ? subPath : s.name)}(?![A-Za-z0-9_.-])`, 'u');
    const referenced = corpus.some(({ file, text }) => {
      const base = path.posix.basename(file);
      if (file === s.path || (base.startsWith(`${stem}.`) && /\.(?:test|spec)\.[^.]+$/u.test(base))) return false;
      const targets = importTargets.get(file);
      return (targets && (targets.has(s.path) || targets.has(pathNoExt) || (stem === 'index' && targets.has(scriptDir)))) || nameRe.test(text);
    });
    if (!referenced) orphans.push({ lines: s.lines, path: s.path });
  }
  return {
    orphans: orphans.sort((a, b) => b.lines - a.lines),
    oversized: nonTests.filter((s) => s.lines >= OVERSIZED_SCRIPT_LINES).sort((a, b) => b.lines - a.lines).map(({ lines, path: p }) => ({ lines, path: p })),
    retired: nonTests.filter((s) => s.retiredSignals.length > 0).map(({ lines, path: p, retiredSignals }) => ({ lines, path: p, retiredSignals })),
    totalLines: scripts.reduce((sum, s) => sum + s.lines, 0),
    totalScripts: scripts.length,
  };
}

function countBaselineEntries(node) {
  if (Array.isArray(node)) return node.length;
  if (!node || typeof node !== 'object') return 0;
  if (Array.isArray(node.findings)) return node.findings.length;
  let total = 0, nested = false;
  for (const v of Object.values(node)) if (Array.isArray(v) || (v && typeof v === 'object')) { nested = true; total += countBaselineEntries(v); }
  return nested ? total : Object.keys(node).length;
}

function skipCommentOrString(text, i) {
  const ch = text[i], next = text[i + 1];
  if (ch === '/' && next === '/') { const nl = text.indexOf('\n', i + 2); return { end: nl === -1 ? text.length : nl + 1, isString: false }; }
  if (ch === '/' && next === '*') { const end = text.indexOf('*/', i + 2); return { end: end === -1 ? text.length : end + 2, isString: false }; }
  if (ch === "'" || ch === '"' || ch === '`') {
    let j = i + 1;
    while (j < text.length) { if (text[j] === '\\') j += 2; else if (text[j] === ch) return { end: j + 1, isString: true }; else j += 1; }
    return { end: j, isString: true };
  }
  return null;
}

function extractHeavyLandSteps(text) {
  const blocks = [], stack = [];
  for (let i = 0; i < text.length; ) {
    const skipped = skipCommentOrString(text, i);
    if (skipped) { i = skipped.end; continue; }
    if (text[i] === '{') stack.push(i);
    else if (text[i] === '}' && stack.length > 0) blocks.push({ end: i + 1, start: stack.pop() });
    i += 1;
  }
  const stripNested = (slice) => {
    let out = '', depth = 0;
    for (let i = 0; i < slice.length; ) {
      const skipped = skipCommentOrString(slice, i);
      if (skipped) { if (skipped.isString && depth === 1) out += slice.slice(i, skipped.end); i = skipped.end; continue; }
      const ch = slice[i];
      if (ch === '{') { depth += 1; out += depth === 1 ? ch : ' '; }
      else if (ch === '}') { if (depth === 1) out += ch; depth = Math.max(0, depth - 1); }
      else if (depth === 1) out += ch;
      i += 1;
    }
    return out;
  };
  const strProp = (s, prop) => s.match(new RegExp(`\\b${prop}\\s*:\\s*(['"\`])((?:\\\\.|(?!\\1)[^\\\\])*)\\1`, 'u'))?.[2] ?? null;
  const seen = new Set(), heavy = [];
  for (const m of text.matchAll(/\bland\s*:\s*true\b/gu)) {
    const idx = m.index ?? -1;
    let best = null;
    for (const b of blocks) if (b.start < idx && idx < b.end && (!best || b.end - b.start < best.end - best.start)) best = b;
    if (!best || seen.has(best.start)) continue;
    seen.add(best.start);
    const top = stripNested(text.slice(best.start, best.end));
    if (!/\bland\s*:\s*true\b/u.test(top)) continue;
    const name = strProp(top, 'name') ?? '(unnamed)', run = strProp(top, 'run'), hasAffected = /\baffected\s*:/u.test(top);
    const reasons = [];
    const heavyMatch = run?.match(HEAVY_LAND_COMMAND_RE);
    if (heavyMatch) reasons.push(`heavy command (${heavyMatch[0]})`);
    if (!hasAffected) reasons.push('missing affected');
    if (reasons.length > 0) heavy.push({ hasAffected, name, reasons, run });
  }
  return heavy;
}

function scanLandingAndChecks(root) {
  const pstack = readJson(path.join(root, '.agents/pstack.json'));
  const landChecks = Array.isArray(pstack?.landChecks) ? pstack.landChecks : [];
  const alwaysGenerated = Array.isArray(pstack?.generated)
    ? pstack.generated.filter((e) => e?.always).map((e) => ({ command: e.command, paths: e.paths ?? [], ...(Array.isArray(e.sources) ? { sources: e.sources } : {}) }))
    : [];

  let checkFile = null, checkText = null;
  const splitDir = path.join(root, 'tooling/scripts/check');
  const splitFiles = existsSync(splitDir) ? readdirSync(splitDir).filter((n) => /^steps-.*\.mjs$/u.test(n) && n !== 'steps-formal.mjs').sort() : [];
  if (splitFiles.length > 0) {
    checkFile = 'tooling/scripts/check/steps.mjs';
    checkText = splitFiles.map((n) => readFileSync(path.join(splitDir, n), 'utf-8')).join('\n');
  } else {
    for (const c of ['tooling/scripts/check.mjs', 'scripts/check.mjs', 'scripts/run-checks.ts']) {
      if (existsSync(path.join(root, c))) { checkFile = c; checkText = readFileSync(path.join(root, c), 'utf-8'); break; }
    }
  }
  let landSteps = checkText ? (checkText.match(/\bland:\s*true\b/gu) ?? []).length : 0;
  if (landSteps === 0 && checkFile === 'scripts/run-checks.ts') {
    const pkg = readJson(path.join(root, 'package.json'));
    const checkLand = typeof pkg?.scripts?.['check:land'] === 'string' ? pkg.scripts['check:land'] : '';
    const match = checkLand.match(/scripts\/run-checks\.ts\s+(.+)$/u);
    if (match) landSteps = match[1].trim().split(/\s+/u).filter((tok) => tok && !tok.startsWith('--')).length;
  }
  const auditSteps = checkText ? (checkText.match(/\baudit:\s*true\b|\boptIn:\s*['"]--audit['"]/gu) ?? []).length : 0;
  const heavyLandSteps = checkText ? extractHeavyLandSteps(checkText) : [];

  const baselines = walkFiles(root, { maxDepth: 4 })
    .filter((f) => /-baseline\.json$/u.test(f))
    .map((f) => ({ entries: countBaselineEntries(readJson(f)), lines: lineCount(f), path: path.relative(root, f).split(path.sep).join('/') }))
    .sort((a, b) => b.entries - a.entries);
  return { alwaysGenerated, auditSteps, baselines, checkFile, heavyLandSteps, landChecks, landSteps, largeBaselines: baselines.filter((b) => b.entries >= LARGE_BASELINE_ENTRIES) };
}

function findEventsFile(root, explicitPath) {
  if (explicitPath) return path.resolve(root, explicitPath);
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (existsSync(common))
      for (const e of readdirSync(common, { withFileTypes: true })) {
        const candidate = e.isDirectory() && e.name.includes('local-ci') && path.join(common, e.name, 'events.jsonl');
        if (candidate && existsSync(candidate)) return candidate;
      }
  } catch {}
  return null;
}

function scanEvents(eventsPath, nowMs = Date.now()) {
  if (!eventsPath || !existsSync(eventsPath)) return null;
  const cutoff = nowMs - RECENT_EVENTS_DAYS * 86_400_000;
  const counts = { flake: 0, green: 0, other: 0, red: 0 }, stepFails = new Map();
  for (const line of readFileSync(eventsPath, 'utf-8').split('\n')) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    const ts = Date.parse(r.at ?? r.ts ?? r.timestamp ?? '');
    if (!Number.isNaN(ts) && ts < cutoff) continue;
    const kind = r.kind ?? r.status ?? r.type ?? 'other';
    counts[kind === 'green' || kind === 'red' || kind === 'flake' ? kind : 'other'] += 1;
    if ((kind === 'red' || kind === 'flake') && typeof r.step === 'string') stepFails.set(r.step, (stepFails.get(r.step) ?? 0) + 1);
  }
  return { counts, days: RECENT_EVENTS_DAYS, path: eventsPath, topFailingSteps: [...stepFails.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([step, count]) => ({ count, step })) };
}

export function auditRepo(root, { eventsPath, nowMs } = {}) {
  const absRoot = path.resolve(root);
  return { events: scanEvents(findEventsFile(absRoot, eventsPath), nowMs), hooks: scanHooks(absRoot), landing: scanLandingAndChecks(absRoot), root: absRoot, scripts: scanScripts(absRoot) };
}

export function formatText(r) {
  const lines = [
    `check-audit: ${r.root}`,
    `landing: ${r.landing.landChecks.length} landChecks, ${r.landing.landSteps} land steps (${r.landing.checkFile ?? 'no check.mjs'}), ${r.landing.alwaysGenerated.length} always-generated entries`,
  ];
  if (r.landing.heavyLandSteps.length) lines.push(`  heavy land steps (${r.landing.heavyLandSteps.length}): ${r.landing.heavyLandSteps.slice(0, 10).map((s) => `${s.name} [${s.reasons.join(', ')}]`).join(', ')}`);
  lines.push(`scripts: ${r.scripts.totalScripts} files (${r.scripts.totalLines} lines), ${r.scripts.orphans.length} zero-caller orphans, ${r.scripts.oversized.length} >=${OVERSIZED_SCRIPT_LINES} lines, ${r.scripts.retired.length} retired-runtime signals`);
  if (r.scripts.orphans.length) lines.push(`  orphans: ${r.scripts.orphans.slice(0, 10).map((o) => `${o.path} (${o.lines}L)`).join(', ')}`);
  if (r.scripts.oversized.length) lines.push(`  oversized: ${r.scripts.oversized.slice(0, 10).map((o) => `${o.path} (${o.lines}L)`).join(', ')}`);
  lines.push(`hooks: ${r.hooks.runtimes.map((x) => `${x.runtime}=${x.totalCommands}`).join(', ') || 'none'} (${r.hooks.missingScripts.length} missing scripts, ${r.hooks.parityGaps.length} parity gaps)`);
  if (r.hooks.missingScripts.length) lines.push(`  missing hook scripts: ${r.hooks.missingScripts.map((m) => `${m.file}:${m.event}->${m.ref}`).join(', ')}`);
  if (r.hooks.parityGaps.length) lines.push(`  hook parity gaps: ${r.hooks.parityGaps.map((g) => `${g.file} missing ${g.missingEvent}`).join(', ')}`);
  if (r.landing.largeBaselines.length) lines.push(`large baselines (>=${LARGE_BASELINE_ENTRIES}): ${r.landing.largeBaselines.map((b) => `${b.path} (${b.entries})`).join(', ')}`);
  if (r.events) {
    const { green, red, flake } = r.events.counts;
    lines.push(`local-ci (${r.events.days}d): green=${green} red=${red} flake=${flake}${r.events.topFailingSteps.length ? ` top=${r.events.topFailingSteps.map((s) => `${s.step}:${s.count}`).join(', ')}` : ''}`);
  }
  return lines.join('\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  let target = '.', json = false, eventsPath;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--json') json = true;
    else if (argv[i] === '--events') eventsPath = argv[(i += 1)];
    else if (!argv[i].startsWith('-')) target = argv[i];
  }
  const rep = auditRepo(target, { eventsPath });
  console.log(json ? JSON.stringify(rep, null, 2) : formatText(rep));
}
