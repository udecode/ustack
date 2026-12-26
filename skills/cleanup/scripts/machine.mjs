#!/usr/bin/env node
// Judges global package tool caches (Bun, npx, uv, pnpm), unused Docker volumes, and agent state dirs.
//   node machine.mjs [--delete] [--json]
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { availableParallelism, homedir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

import { entriesOf, firstLineError, gib, isMainModule } from './scan-common.mjs';

const WEEK = 7 * 86_400_000;
const UNITS = { B: 1, kB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 };
const MAX_DU_WORKERS = 8;
const MAX_FANOUT_BRANCH = 64;
const DU_BATCH_SIZE = 32;

const mtime = (p) => {
  try {
    return statSync(p).mtimeMs;
  } catch {
    return 0;
  }
};

const parseDuBytes = (stdout) =>
  (stdout ?? '')
    .split('\n')
    .filter(Boolean)
    .reduce((sum, line) => sum + Number(line.split('\t')[0]) * 1024, 0);

const sizeOf = (paths) =>
  paths.length === 0
    ? 0
    : parseDuBytes(spawnSync('du', ['-sk', ...paths], { encoding: 'utf8', maxBuffer: 1024 ** 3 }).stdout);

const duAsync = (paths) =>
  paths.length === 0
    ? Promise.resolve(0)
    : new Promise((done) =>
        execFile('du', ['-sk', '--', ...paths], { encoding: 'utf8', maxBuffer: 1024 ** 3 }, (_err, stdout) =>
          done(parseDuBytes(stdout))
        )
      );

function createPool(concurrency) {
  let active = 0;
  const queue = [];
  const next = () => {
    while (active < concurrency && queue.length > 0) {
      const { run, resolve, reject } = queue.shift();
      active++;
      Promise.resolve()
        .then(run)
        .then(resolve, reject)
        .finally(() => {
          active--;
          next();
        });
    }
  };
  return (run) =>
    new Promise((resolve, reject) => {
      queue.push({ run, resolve, reject });
      next();
    });
}

function expandForDu(path, exclude, depth) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    return [];
  }
  if (!stat.isDirectory() || stat.isSymbolicLink() || depth <= 0) return [path];
  let entries;
  try {
    entries = readdirSync(path, { withFileTypes: true });
  } catch {
    return [path];
  }
  const filtered = entries.filter((e) => !exclude.has(e.name));
  if (filtered.length === 0) return exclude.size > 0 ? [] : [path];
  if (exclude.size === 0 && filtered.length > MAX_FANOUT_BRANCH) return [path];
  const out = [];
  for (const entry of filtered) {
    const child = join(path, entry.name);
    if (entry.isDirectory() && !entry.isSymbolicLink() && depth > 1) {
      out.push(...expandForDu(child, new Set(), depth - 1));
    } else {
      out.push(child);
    }
  }
  return out;
}

async function parallelSizeOf(dir, { exclude = new Set(), depth = 6, schedule } = {}) {
  const paths = expandForDu(dir, exclude, depth);
  if (paths.length === 0) return 0;
  const batchCount = Math.min(paths.length, Math.max(MAX_DU_WORKERS * 2, Math.ceil(paths.length / DU_BATCH_SIZE)));
  const batches = Array.from({ length: batchCount }, () => []);
  paths.forEach((p, i) => batches[i % batchCount].push(p));
  const totals = await Promise.all(batches.map((batch) => schedule(() => duAsync(batch))));
  return totals.reduce((sum, bytes) => sum + bytes, 0);
}

function claudeCleanupNote(claudeDir) {
  try {
    const raw = JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf8'));
    if (Number.isInteger(raw?.cleanupPeriodDays) && raw.cleanupPeriodDays >= 1) {
      return `cleanupPeriodDays=${raw.cleanupPeriodDays}d`;
    }
  } catch {}
  return 'cleanupPeriodDays unset, default 30d';
}

const AGENT_DIRS = [
  {
    name: '.claude',
    exclude: new Set(['worktrees']),
    reason: (dir) => `Claude Code transcripts and state (${claudeCleanupNote(dir)})`,
  },
  {
    name: '.codex',
    exclude: new Set(['worktrees']),
    reason: () => 'Codex sessions and state databases (excludes worktrees)',
  },
  {
    name: '.t3',
    exclude: new Set(['worktrees']),
    reason: () => 'T3 Code state and provider histories (excludes worktrees)',
  },
];

const commandLines = () => spawnSync('ps', ['-axo', 'command='], { encoding: 'utf8', maxBuffer: 1024 ** 3 }).stdout ?? '';
const docker = (args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
const parseSize = (text) => {
  const m = /^([\d.]+)\s*([kMGT]?B)$/u.exec(text ?? '');
  return m ? Math.round(Number(m[1]) * UNITS[m[2]]) : null;
};

export function bunCaches({ home = homedir(), env = process.env } = {}) {
  const set = env.BUN_RUNTIME_TRANSPILER_CACHE_PATH;
  if (set === '0' || set === '') return [];
  const dirs = set
    ? [set]
    : [env.XDG_CACHE_HOME && join(env.XDG_CACHE_HOME, 'bun', '@t@'), join(home, 'Library', 'Caches', 'bun', '@t@'), join(home, '.bun', 'install', 'cache', '@t@')];
  return [...new Set(dirs.filter((d) => d && existsSync(d)).map((d) => realpathSync(d)))];
}

const quietPiles = (dir, now) => entriesOf(dir).filter((p) => p.endsWith('.pile') && now - mtime(p) > WEEK);
const npxDir = ({ home, env }) => join(env.npm_config_cache ?? join(home, '.npm'), '_npx');

const quietNpx = (dir, now, running) =>
  entriesOf(dir).filter((entry) => {
    const newest = Math.max(...[entry, 'package.json', 'package-lock.json', 'node_modules', 'node_modules/.package-lock.json'].map((n) => mtime(n === entry ? entry : join(entry, n))));
    return now - newest > WEEK && !running.includes(entry);
  });

export function volumeRows(volumes) {
  const rows = [];
  const projects = new Map();
  for (const v of volumes.filter((e) => e.Links === '0')) {
    const labels = v.Labels ?? '';
    const bytes = parseSize(v.Size);
    if (/(^|,)com\.docker\.volume\.anonymous=/u.test(labels)) {
      rows.push({ kind: 'volume', path: `docker volume ${v.Name}`, names: [v.Name], verdict: 'safe', reason: 'an anonymous volume no container uses, which docker volume prune removes', bytes });
      continue;
    }
    const project = /com\.docker\.compose\.project=([^,]+)/u.exec(labels)?.[1];
    const key = project ? `docker compose project ${project}` : `docker volume ${v.Name}`;
    const row = projects.get(key) ?? { kind: 'volume', path: key, names: [], verdict: 'ask', bytes: 0 };
    row.names.push(v.Name);
    row.bytes += bytes ?? 0;
    row.reason = `${row.names.length === 1 ? 'a named volume' : `${row.names.length} named volumes`} no container uses, which may hold ${project ? 'the project' : 'a project'}'s data: ${row.names.join(' ')}`;
    projects.set(key, row);
  }
  return [...rows, ...projects.values()];
}

function volumeItems() {
  try {
    return volumeRows(JSON.parse(docker(['system', 'df', '-v', '--format', '{{json .Volumes}}'])) ?? []);
  } catch {
    return [];
  }
}

const uvDir = () => {
  const found = spawnSync('uv', ['cache', 'dir'], { encoding: 'utf8' });
  const dir = found.status === 0 ? found.stdout.trim() : '';
  return dir && existsSync(dir) ? dir : null;
};

const pnpmStore = (home) => [join(home, 'Library', 'pnpm', 'store'), join(home, '.local', 'share', 'pnpm', 'store')].find(existsSync) ?? null;

export async function machineItems({ home = homedir(), env = process.env, now = Date.now(), running = commandLines() } = {}) {
  const items = [];
  for (const dir of bunCaches({ home, env })) {
    const files = quietPiles(dir, now);
    if (files.length > 0) items.push({ kind: 'bun', path: dir, verdict: 'safe', reason: `${files.length} transpiled files nothing wrote for a week; Bun never evicts them`, bytes: files.reduce((s, f) => s + statSync(f).size, 0) });
  }
  const schedule = createPool(Math.min(availableParallelism(), MAX_DU_WORKERS));
  const tasks = [];
  const npx = npxDir({ home, env });
  const installs = quietNpx(npx, now, running);
  if (installs.length > 0) {
    tasks.push(schedule(() => duAsync(installs)).then((bytes) => ({ kind: 'npx', path: npx, verdict: 'safe', reason: `${installs.length} npx installs nothing wrote for a week and no running process uses`, bytes })));
  }
  const uv = uvDir();
  if (uv) {
    tasks.push(schedule(() => duAsync([uv])).then((bytes) => ({ kind: 'uv', path: uv, verdict: 'safe', reason: `uv cache prune removes the entries no package uses, out of ${gib(bytes)}`, bytes: null })));
  }
  const store = pnpmStore(home);
  if (store) {
    tasks.push(schedule(() => duAsync([store])).then((bytes) => ({ kind: 'pnpm', path: store, verdict: 'ask', reason: 'the package store every checkout installs from; pnpm store prune removes the files no lockfile of a project pnpm knows names', bytes })));
  }
  for (const spec of AGENT_DIRS) {
    const dir = join(home, spec.name);
    if (!existsSync(dir)) continue;
    tasks.push(
      parallelSizeOf(dir, { exclude: spec.exclude, schedule }).then((bytes) => ({
        kind: 'agent',
        path: dir,
        verdict: 'keep',
        reason: spec.reason(dir),
        bytes,
      }))
    );
  }
  items.push(...(await Promise.all(tasks)), ...volumeItems());
  return items;
}

export function clearItem(item, { home = homedir(), env = process.env, now = Date.now(), running = commandLines() } = {}) {
  if (item.kind === 'bun') {
    let bytes = 0;
    for (const file of quietPiles(item.path, now)) {
      bytes += statSync(file).size;
      rmSync(file, { force: true });
    }
    item.bytes = bytes;
  } else if (item.kind === 'npx') {
    const installs = quietNpx(npxDir({ home, env }), now, running);
    item.bytes = sizeOf(installs);
    for (const entry of installs) rmSync(entry, { force: true, recursive: true });
  } else if (item.kind === 'uv') {
    const before = sizeOf([item.path]);
    execFileSync('uv', ['cache', 'prune'], { stdio: 'ignore', timeout: 600_000 });
    item.bytes = Math.max(0, before - sizeOf([item.path]));
  } else if (item.kind === 'volume') {
    docker(['volume', 'rm', ...item.names]);
  }
}

function render({ items, removed }) {
  const order = { ask: 0, safe: 1, keep: 2 };
  const lines = [...items]
    .sort((a, b) => order[a.verdict] - order[b.verdict] || (b.bytes ?? 0) - (a.bytes ?? 0))
    .map((i) => [i.verdict.toUpperCase().padEnd(4), gib(i.bytes).padStart(7), i.kind.padEnd(8), i.path, i.reason].join('  '));
  const count = (v) => items.filter((i) => i.verdict === v).length;
  const parts = [`safe ${count('safe')}`, `ask ${count('ask')}`];
  if (count('keep') > 0) parts.push(`keep ${count('keep')}`);
  lines.push('', parts.join(', '));
  if (removed) lines.push(`cleared ${removed.length} items, ${gib(removed.reduce((s, i) => s + (i.bytes ?? 0), 0))}`);
  return lines.join('\n');
}

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2);
  const items = await machineItems();
  let removed;
  if (argv.includes('--delete')) {
    removed = [];
    for (const item of items.filter((e) => e.verdict === 'safe')) {
      try {
        clearItem(item);
        removed.push(item);
      } catch (error) {
        Object.assign(item, { verdict: 'ask', reason: `clear failed: ${firstLineError(error)}` });
      }
    }
  }
  console.log(argv.includes('--json') ? JSON.stringify({ items, removed }, null, 2) : render({ items, removed }));
}
