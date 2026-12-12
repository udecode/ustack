#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OVERSIZED_SCRIPT_LINES = 600;
const LARGE_BASELINE_ENTRIES = 100;
const RECENT_EVENTS_DAYS = 14;
const RETIRED_HOOK_PATTERNS = [/Claude\\?\.app/u];
const HEAVY_LAND_COMMAND_RE =
  /\b(?:bun\s+test|vitest|playwright|turbo\s+run\s+build|next\s+build|vite\s+build|tsc|typecheck|sync-plate|bun\s+install|wrangler|pnpm\s+test|test:fast)\b/iu;
const HOOK_FILES = [
  { runtime: 'antigravity', file: '.agents/hooks.json' },
  { runtime: 'claude', file: '.claude/settings.json' },
  { runtime: 'codex', file: '.codex/hooks.json' },
];

const readJson = (file) => {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf-8'));
  } catch {
    return null;
  }
};

const lineCount = (file) => {
  const text = readFileSync(file, 'utf-8');
  if (!text) return 0;
  const trimmed = text.endsWith('\n') ? text.slice(0, -1) : text;
  return trimmed ? trimmed.split('\n').length : 0;
};

function collectCommands(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectCommands(item, out);
    return out;
  }
  if (typeof node.command === 'string') out.push(node.command);
  for (const value of Object.values(node)) collectCommands(value, out);
  return out;
}

function hookEventsOf(runtime, parsed) {
  if (!parsed || typeof parsed !== 'object') return {};
  if (runtime === 'antigravity') {
    const groups = Object.values(parsed).filter(
      (value) => value && typeof value === 'object' && !Array.isArray(value)
    );
    const merged = {};
    for (const group of groups) {
      for (const [event, entries] of Object.entries(group)) {
        merged[event] = [...(merged[event] ?? []), ...collectCommands(entries)];
      }
    }
    return merged;
  }
  const hooks = parsed.hooks && typeof parsed.hooks === 'object' ? parsed.hooks : {};
  const merged = {};
  for (const [event, entries] of Object.entries(hooks)) {
    merged[event] = collectCommands(entries);
  }
  return merged;
}

function extractScriptRefs(command) {
  const refs = [];
  for (const match of command.matchAll(
    /(?<![A-Za-z0-9_}$~\/])(?:tooling\/scripts|scripts|\.agents\/[^\s"'`]+)\/[A-Za-z0-9._-]+\.(?:[cm]?js|ts|sh)/gu
  )) {
    refs.push(match[0]);
  }
  return [...new Set(refs)];
}

function scanHooks(root) {
  const runtimes = [];
  const missingScripts = [];
  const retiredSignals = [];

  for (const { runtime, file } of HOOK_FILES) {
    const full = path.join(root, file);
    if (!existsSync(full)) continue;
    const parsed = readJson(full);
    const events = hookEventsOf(runtime, parsed);
    const commands = Object.values(events).flat();
    runtimes.push({
      file,
      runtime,
      eventCounts: Object.fromEntries(
        Object.entries(events).map(([event, list]) => [event, list.length])
      ),
      totalCommands: commands.length,
    });
    for (const [event, list] of Object.entries(events)) {
      for (const command of list) {
        for (const ref of extractScriptRefs(command)) {
          if (!existsSync(path.join(root, ref))) {
            missingScripts.push({ event, file, ref, runtime });
          }
        }
        for (const pattern of RETIRED_HOOK_PATTERNS) {
          if (pattern.test(command)) {
            retiredSignals.push({ command, event, file, runtime });
          }
        }
      }
    }
  }

  const withPreToolUse = runtimes.filter((r) => (r.eventCounts.PreToolUse ?? 0) > 0);
  const parityGaps =
    withPreToolUse.length > 0
      ? runtimes
          .filter((r) => (r.eventCounts.PreToolUse ?? 0) === 0)
          .map((r) => ({ file: r.file, missingEvent: 'PreToolUse', runtime: r.runtime }))
      : [];

  return { missingScripts, parityGaps, retiredSignals, runtimes };
}

function walkFiles(dir, { maxDepth = 4, depth = 0, out = [] } = {}) {
  if (!existsSync(dir) || depth > maxDepth) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === 'node_modules' ||
      entry.name === '.git' ||
      entry.name === '.git-private' ||
      entry.name === '.next' ||
      entry.name === 'dist' ||
      entry.name === 'artifacts'
    ) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, { depth: depth + 1, maxDepth, out });
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

const RELATIVE_IMPORT_RE =
  /(?:\bfrom\s+|\bimport\s+|\bimport\s*\(\s*|\brequire\s*\(\s*)['"](\.\.?\/[^'"]+)['"]/gu;

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

const isSiblingScriptTest = (file, stem) => {
  const base = path.posix.basename(file);
  return (
    base.startsWith(`${stem}.`) && /\.(?:test|spec)\.[^.]+$/u.test(base)
  );
};

function readCorpusText(root) {
  const dirs = ['.agents', '.claude', '.codex', '.github', 'tooling', 'scripts'];
  const chunks = [];
  const seen = new Set();
  const addFile = (file) => {
    if (!/\.(?:[cm]?[jt]sx?|json|ya?ml|md|mdc|sh)$/u.test(file)) return;
    const rel = path.relative(root, file).split(path.sep).join('/');
    if (seen.has(rel)) return;
    seen.add(rel);
    try {
      chunks.push({
        file: rel,
        text: readFileSync(file, 'utf-8'),
      });
    } catch {
      // skip unreadable files
    }
  };
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isFile()) {
      addFile(path.join(root, entry.name));
    } else if (
      entry.isDirectory() &&
      entry.name !== 'node_modules' &&
      entry.name !== '.git' &&
      entry.name !== '.git-private' &&
      entry.name !== '.next' &&
      entry.name !== 'dist' &&
      entry.name !== 'packages' &&
      entry.name !== 'apps'
    ) {
      const pkg = path.join(root, entry.name, 'package.json');
      if (existsSync(pkg)) addFile(pkg);
    }
  }
  for (const rel of dirs) {
    const full = path.join(root, rel);
    if (!existsSync(full)) continue;
    const stat = statSync(full);
    const files = stat.isDirectory() ? walkFiles(full, { maxDepth: 5 }) : [full];
    for (const file of files) addFile(file);
  }
  const packagesDir = path.join(root, 'packages');
  if (existsSync(packagesDir)) {
    for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkg = path.join(packagesDir, entry.name, 'package.json');
      if (existsSync(pkg)) addFile(pkg);
    }
  }
  const appsDir = path.join(root, 'apps');
  if (existsSync(appsDir)) {
    for (const entry of readdirSync(appsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const appRoot = path.join(appsDir, entry.name);
      const pkg = path.join(appRoot, 'package.json');
      if (existsSync(pkg)) addFile(pkg);
      for (const sub of ['scripts', 'tests']) {
        const subDir = path.join(appRoot, sub);
        if (existsSync(subDir)) {
          for (const file of walkFiles(subDir, { maxDepth: 4 })) addFile(file);
        }
      }
    }
  }
  return chunks;
}

function collectRelativeImportTargets(corpus) {
  const targetsByFile = new Map();
  for (const { file, text } of corpus) {
    if (!/\.(?:[cm]?[jt]sx?)$/u.test(file)) continue;
    const dir = path.posix.dirname(file);
    const targets = new Set();
    for (const match of text.matchAll(RELATIVE_IMPORT_RE)) {
      targets.add(path.posix.normalize(path.posix.join(dir, match[1])));
    }
    if (targets.size > 0) targetsByFile.set(file, targets);
  }
  return targetsByFile;
}

function scanScripts(root) {
  const dirs = ['tooling/scripts', 'scripts'].filter((rel) =>
    existsSync(path.join(root, rel))
  );
  const scripts = [];
  const walkDir = (dirAbs, relPrefix) => {
    for (const entry of readdirSync(dirAbs, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (
          entry.name === 'node_modules' ||
          entry.name === '__fixtures__' ||
          entry.name === 'fixtures' ||
          entry.name.startsWith('.')
        ) {
          continue;
        }
        walkDir(path.join(dirAbs, entry.name), `${relPrefix}/${entry.name}`);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!/\.(?:[cm]?js|ts|mts|sh)$/u.test(entry.name) || /\.d\.[cm]?ts$/u.test(entry.name)) continue;
      const rel = `${relPrefix}/${entry.name}`;
      const full = path.join(root, rel);
      const lines = lineCount(full);
      const isTest = /\.(?:test|spec)\.[^.]+$/u.test(entry.name);
      const text = readFileSync(full, 'utf-8');
      const retiredSignals = RETIRED_HOOK_PATTERNS.filter((re) => re.test(text)).map(
        (re) => re.source
      );
      scripts.push({ isTest, lines, name: entry.name, path: rel, retiredSignals });
    }
  };
  for (const relDir of dirs) {
    walkDir(path.join(root, relDir), relDir);
  }

  const corpus = readCorpusText(root);
  const importTargets = collectRelativeImportTargets(corpus);
  const nonTests = scripts.filter((s) => !s.isTest);
  const orphans = [];
  for (const script of nonTests) {
    const stem = script.name.replace(/\.[^.]+$/u, '');
    const pathNoExt = script.path.replace(/\.[^.]+$/u, '');
    const scriptDir = path.posix.dirname(script.path);
    const subPath = script.path.replace(/^(?:tooling\/scripts|scripts)\//u, '');
    const matchTarget = subPath.includes('/') ? subPath : script.name;
    const nameRe = new RegExp(
      `(?<![A-Za-z0-9_.-])${escapeRegExp(matchTarget)}(?![A-Za-z0-9_.-])`,
      'u'
    );
    const referenced = corpus.some(({ file, text }) => {
      if (file === script.path || isSiblingScriptTest(file, stem)) return false;
      const targets = importTargets.get(file);
      if (
        targets &&
        (targets.has(script.path) ||
          targets.has(pathNoExt) ||
          (stem === 'index' && targets.has(scriptDir)))
      ) {
        return true;
      }
      return nameRe.test(text);
    });
    if (!referenced) {
      orphans.push({ lines: script.lines, path: script.path });
    }
  }

  const oversized = nonTests
    .filter((s) => s.lines >= OVERSIZED_SCRIPT_LINES)
    .sort((a, b) => b.lines - a.lines)
    .map(({ lines, path: p }) => ({ lines, path: p }));

  const retired = nonTests
    .filter((s) => s.retiredSignals.length > 0)
    .map(({ lines, path: p, retiredSignals }) => ({ lines, path: p, retiredSignals }));

  return {
    orphans: orphans.sort((a, b) => b.lines - a.lines),
    oversized,
    retired,
    totalLines: scripts.reduce((sum, s) => sum + s.lines, 0),
    totalScripts: scripts.length,
  };
}

function countBaselineEntries(node) {
  if (Array.isArray(node)) return node.length;
  if (!node || typeof node !== 'object') return 0;
  if (Array.isArray(node.findings)) return node.findings.length;
  let total = 0;
  let nested = false;
  for (const value of Object.values(node)) {
    if (Array.isArray(value) || (value && typeof value === 'object')) {
      nested = true;
      total += countBaselineEntries(value);
    }
  }
  return nested ? total : Object.keys(node).length;
}

function scanObjectBlocks(text) {
  const blocks = [];
  const stack = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '/' && next === '/') {
      const nl = text.indexOf('\n', i + 2);
      i = nl === -1 ? text.length : nl + 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < text.length) {
        if (text[i] === '\\') {
          i += 2;
          continue;
        }
        if (text[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === '{') {
      stack.push(i);
    } else if (ch === '}' && stack.length > 0) {
      blocks.push({ end: i + 1, start: stack.pop() });
    }
    i += 1;
  }
  return blocks;
}

function stripNestedBraces(objectSlice) {
  let out = '';
  let depth = 0;
  let i = 0;
  while (i < objectSlice.length) {
    const ch = objectSlice[i];
    const next = objectSlice[i + 1];
    if (ch === '/' && next === '/') {
      const nl = objectSlice.indexOf('\n', i + 2);
      i = nl === -1 ? objectSlice.length : nl;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = objectSlice.indexOf('*/', i + 2);
      i = end === -1 ? objectSlice.length : end + 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const start = i;
      const quote = ch;
      i += 1;
      while (i < objectSlice.length) {
        if (objectSlice[i] === '\\') {
          i += 2;
          continue;
        }
        if (objectSlice[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      if (depth === 1) out += objectSlice.slice(start, i);
      continue;
    }
    if (ch === '{') {
      depth += 1;
      if (depth === 1) out += ch;
      else out += ' ';
    } else if (ch === '}') {
      if (depth === 1) out += ch;
      depth = Math.max(0, depth - 1);
    } else if (depth === 1) {
      out += ch;
    }
    i += 1;
  }
  return out;
}

function extractStringProp(topLevel, prop) {
  const re = new RegExp(`\\b${prop}\\s*:\\s*(['"\`])((?:\\\\.|(?!\\1)[^\\\\])*)\\1`, 'u');
  const match = topLevel.match(re);
  return match ? match[2] : null;
}

function extractHeavyLandSteps(text) {
  const blocks = scanObjectBlocks(text);
  const seen = new Set();
  const heavy = [];
  for (const match of text.matchAll(/\bland\s*:\s*true\b/gu)) {
    const idx = match.index ?? -1;
    let best = null;
    for (const block of blocks) {
      if (block.start < idx && idx < block.end) {
        if (!best || block.end - block.start < best.end - best.start) {
          best = block;
        }
      }
    }
    if (!best || seen.has(best.start)) continue;
    seen.add(best.start);
    const topLevel = stripNestedBraces(text.slice(best.start, best.end));
    if (!/\bland\s*:\s*true\b/u.test(topLevel)) continue;
    const name = extractStringProp(topLevel, 'name') ?? '(unnamed)';
    const run = extractStringProp(topLevel, 'run');
    const hasAffected = /\baffected\s*:/u.test(topLevel);
    const reasons = [];
    const heavyMatch = run ? run.match(HEAVY_LAND_COMMAND_RE) : null;
    if (heavyMatch) reasons.push(`heavy command (${heavyMatch[0]})`);
    if (!hasAffected) reasons.push('missing affected');
    if (reasons.length > 0) {
      heavy.push({ hasAffected, name, reasons, run });
    }
  }
  return heavy;
}

function scanLandingAndChecks(root) {
  const pstack = readJson(path.join(root, '.agents/pstack.json'));
  const landChecks = Array.isArray(pstack?.landChecks) ? pstack.landChecks : [];
  const alwaysGenerated = Array.isArray(pstack?.generated)
    ? pstack.generated
        .filter((entry) => entry?.always)
        .map((entry) => ({
          command: entry.command,
          paths: entry.paths ?? [],
          ...(Array.isArray(entry.sources) ? { sources: entry.sources } : {}),
        }))
    : [];

  let checkFile = null;
  let landSteps = 0;
  let auditSteps = 0;
  let heavyLandSteps = [];
  const splitCheckDir = path.join(root, 'tooling/scripts/check');
  const splitStepFiles = existsSync(splitCheckDir)
    ? readdirSync(splitCheckDir)
        .filter((name) => /^steps-.*\.mjs$/u.test(name) && name !== 'steps-formal.mjs')
        .sort((a, b) => a.localeCompare(b))
    : [];
  if (splitStepFiles.length > 0) {
    checkFile = 'tooling/scripts/check/steps.mjs';
    const text = splitStepFiles
      .map((name) => readFileSync(path.join(splitCheckDir, name), 'utf-8'))
      .join('\n');
    landSteps = (text.match(/\bland:\s*true\b/gu) ?? []).length;
    auditSteps = (text.match(/\baudit:\s*true\b|\boptIn:\s*['"]--audit['"]/gu) ?? []).length;
    heavyLandSteps = extractHeavyLandSteps(text);
  } else {
    for (const candidate of ['tooling/scripts/check.mjs', 'scripts/check.mjs']) {
      const full = path.join(root, candidate);
      if (existsSync(full)) {
        checkFile = candidate;
        const text = readFileSync(full, 'utf-8');
        landSteps = (text.match(/\bland:\s*true\b/gu) ?? []).length;
        auditSteps = (text.match(/\baudit:\s*true\b|\boptIn:\s*['"]--audit['"]/gu) ?? []).length;
        heavyLandSteps = extractHeavyLandSteps(text);
        break;
      }
    }
  }

  const baselines = [];
  for (const file of walkFiles(root, { maxDepth: 4 })) {
    if (!/-baseline\.json$/u.test(file)) continue;
    const rel = path.relative(root, file).split(path.sep).join('/');
    const parsed = readJson(file);
    const entries = countBaselineEntries(parsed);
    baselines.push({ entries, lines: lineCount(file), path: rel });
  }
  baselines.sort((a, b) => b.entries - a.entries);

  return {
    alwaysGenerated,
    auditSteps,
    baselines,
    checkFile,
    heavyLandSteps,
    landChecks,
    landSteps,
    largeBaselines: baselines.filter((b) => b.entries >= LARGE_BASELINE_ENTRIES),
  };
}

function findEventsFile(root, explicitPath) {
  if (explicitPath) return path.resolve(root, explicitPath);
  try {
    const common = execFileSync(
      'git',
      ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      { cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim();
    if (existsSync(common)) {
      for (const entry of readdirSync(common, { withFileTypes: true })) {
        if (!entry.isDirectory() || !entry.name.includes('local-ci')) continue;
        const candidate = path.join(common, entry.name, 'events.jsonl');
        if (existsSync(candidate)) return candidate;
      }
    }
  } catch {
    // not a git repo or no common dir
  }
  return null;
}

function scanEvents(eventsPath, nowMs = Date.now()) {
  if (!eventsPath || !existsSync(eventsPath)) return null;
  const cutoff = nowMs - RECENT_EVENTS_DAYS * 86_400_000;
  const counts = { flake: 0, green: 0, other: 0, red: 0 };
  const stepFails = new Map();
  for (const line of readFileSync(eventsPath, 'utf-8').split('\n')) {
    if (!line.trim()) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    const ts = Date.parse(record.at ?? record.ts ?? record.timestamp ?? '');
    if (!Number.isNaN(ts) && ts < cutoff) continue;
    const kind = record.kind ?? record.status ?? record.type ?? 'other';
    if (kind === 'green' || kind === 'red' || kind === 'flake') {
      counts[kind] += 1;
    } else {
      counts.other += 1;
    }
    if ((kind === 'red' || kind === 'flake') && typeof record.step === 'string') {
      stepFails.set(record.step, (stepFails.get(record.step) ?? 0) + 1);
    }
  }
  return {
    counts,
    days: RECENT_EVENTS_DAYS,
    path: eventsPath,
    topFailingSteps: [...stepFails.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([step, count]) => ({ count, step })),
  };
}

export function auditRepo(root, { eventsPath, nowMs } = {}) {
  const absRoot = path.resolve(root);
  return {
    events: scanEvents(findEventsFile(absRoot, eventsPath), nowMs),
    hooks: scanHooks(absRoot),
    landing: scanLandingAndChecks(absRoot),
    root: absRoot,
    scripts: scanScripts(absRoot),
  };
}

export function formatText(report) {
  const lines = [`check-audit: ${report.root}`];
  lines.push(
    `landing: ${report.landing.landChecks.length} landChecks, ${report.landing.landSteps} land steps (${report.landing.checkFile ?? 'no check.mjs'}), ${report.landing.alwaysGenerated.length} always-generated entries`
  );
  if (report.landing.heavyLandSteps.length) {
    lines.push(
      `  heavy land steps (${report.landing.heavyLandSteps.length}): ${report.landing.heavyLandSteps
        .slice(0, 10)
        .map((s) => `${s.name} [${s.reasons.join(', ')}]`)
        .join(', ')}`
    );
  }
  lines.push(
    `scripts: ${report.scripts.totalScripts} files (${report.scripts.totalLines} lines), ${report.scripts.orphans.length} zero-caller orphans, ${report.scripts.oversized.length} >=${OVERSIZED_SCRIPT_LINES} lines, ${report.scripts.retired.length} retired-runtime signals`
  );
  if (report.scripts.orphans.length) {
    lines.push(
      `  orphans: ${report.scripts.orphans
        .slice(0, 10)
        .map((o) => `${o.path} (${o.lines}L)`)
        .join(', ')}`
    );
  }
  if (report.scripts.oversized.length) {
    lines.push(
      `  oversized: ${report.scripts.oversized
        .slice(0, 10)
        .map((o) => `${o.path} (${o.lines}L)`)
        .join(', ')}`
    );
  }
  lines.push(
    `hooks: ${report.hooks.runtimes.map((r) => `${r.runtime}=${r.totalCommands}`).join(', ') || 'none'} (${report.hooks.missingScripts.length} missing scripts, ${report.hooks.parityGaps.length} parity gaps)`
  );
  if (report.hooks.missingScripts.length) {
    lines.push(
      `  missing hook scripts: ${report.hooks.missingScripts.map((m) => `${m.file}:${m.event}->${m.ref}`).join(', ')}`
    );
  }
  if (report.hooks.parityGaps.length) {
    lines.push(
      `  hook parity gaps: ${report.hooks.parityGaps.map((g) => `${g.file} missing ${g.missingEvent}`).join(', ')}`
    );
  }
  if (report.landing.largeBaselines.length) {
    lines.push(
      `large baselines (>=${LARGE_BASELINE_ENTRIES}): ${report.landing.largeBaselines.map((b) => `${b.path} (${b.entries})`).join(', ')}`
    );
  }
  if (report.events) {
    const { green, red, flake } = report.events.counts;
    lines.push(
      `local-ci (${report.events.days}d): green=${green} red=${red} flake=${flake}${
        report.events.topFailingSteps.length
          ? ` top=${report.events.topFailingSteps.map((s) => `${s.step}:${s.count}`).join(', ')}`
          : ''
      }`
    );
  }
  return lines.join('\n');
}

function main(argv) {
  let target = '.';
  let json = false;
  let eventsPath;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') json = true;
    else if (arg === '--events') eventsPath = argv[(i += 1)];
    else if (!arg.startsWith('-')) target = arg;
  }
  const report = auditRepo(target, { eventsPath });
  console.log(json ? JSON.stringify(report, null, 2) : formatText(report));
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main(process.argv.slice(2));
}
