import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { StringDecoder } from 'node:string_decoder';

import {
  HOUR,
  LOCAL_CI_RETENTION_HOURS,
  RUN_RETENTION_HOURS,
  WEEK,
  companionOf,
  git,
  isAncestor,
  nestedIn,
  real,
  runRoot,
  sizeOf,
  statOrNull,
  within,
} from './scan-common.mjs';

const RUN_BUILDS = /^(node_modules|\.turbo|\.next(-.*)?)$/u;
const DATED_RUN = /^\d{4}-\d{2}-\d{2}$/u;
const TIMESTAMPED_RUN = /^\d{4}-\d{2}-\d{2}T\d{2}[:-]\d{2}/u;
const DAY_PREFIX = /^(\d{4}-\d{2}-\d{2})/u;
const DAY_SEGMENT = /(?:^|\/)(\d{4}-\d{2}-\d{2})(?:\/|$)/u;
const LOCAL_CI_RUN_KINDS = new Set(['red', 'flake', 'passed', 'green', 'broken']);
const CITED_CHUNK_BYTES = 4 * 1024 * 1024;

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function flushCitedText(text, limit, overlap, pushUnique, final) {
  let pending = text;
  while (pending.length > limit) {
    const nl = pending.lastIndexOf('\n', limit);
    if (nl > overlap) {
      pushUnique(pending.slice(0, nl));
      pending = pending.slice(nl + 1);
    } else {
      pushUnique(pending.slice(0, limit));
      pending = pending.slice(limit - overlap);
    }
  }
  if (final && pending) {
    pushUnique(pending);
    return '';
  }
  return pending;
}

// Content-deduped bounded chunks preserve exact substring matching without
// concatenating duplicate worktree logs into one V8-limit-exceeding string.
function collectCitedChunks(paths, extraTexts, maxChunkBytes = CITED_CHUNK_BYTES) {
  const limit = Math.max(64, maxChunkBytes);
  const overlap = Math.min(4096, Math.floor(limit / 4));
  const seen = new Set();
  const chunks = [];
  const pushUnique = (chunk) => {
    if (!chunk) return;
    const hash = sha256(chunk);
    if (seen.has(hash)) return;
    seen.add(hash);
    chunks.push(chunk);
  };
  for (const path of paths) {
    try {
      const stat = statSync(path);
      if (!stat.isFile() || stat.size === 0) continue;
      if (stat.size <= limit) {
        const buf = readFileSync(path);
        if (buf.length === 0) continue;
        if (buf.length <= limit) {
          const hash = sha256(buf);
          if (!seen.has(hash)) {
            seen.add(hash);
            chunks.push(buf.toString('utf8'));
          }
        } else {
          flushCitedText(buf.toString('utf8'), limit, overlap, pushUnique, true);
        }
        continue;
      }
      const fd = openSync(path, 'r');
      try {
        const buf = Buffer.allocUnsafe(limit);
        const decoder = new StringDecoder('utf8');
        let pending = '';
        for (let n = readSync(fd, buf, 0, limit, null); n > 0; n = readSync(fd, buf, 0, limit, null)) {
          pending = flushCitedText(pending + decoder.write(buf.subarray(0, n)), limit, overlap, pushUnique, false);
        }
        flushCitedText(pending + decoder.end(), limit, overlap, pushUnique, true);
      } finally {
        closeSync(fd);
      }
    } catch {}
  }
  for (const text of extraTexts) flushCitedText(text, limit, overlap, pushUnique, true);
  return chunks;
}

const ignoresTmp = (main) => {
  try {
    git(main, ['check-ignore', '-q', '.tmp/']);
    return true;
  } catch {
    return false;
  }
};

function datedRunChildren(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && (DATED_RUN.test(entry.name) || TIMESTAMPED_RUN.test(entry.name)))
    .map((entry) => join(dir, entry.name));
}

function expandRunDir(dir, expandDated) {
  if (!expandDated) return [dir];
  const dated = datedRunChildren(dir);
  if (dated.length > 0) return dated;
  return basename(dir) === 'local-ci' ? [] : [dir];
}

function recordLocalCiRef(value, days, paths) {
  if (typeof value !== 'string' || !value) return;
  const prefix = DAY_PREFIX.exec(value);
  if (prefix) days.add(prefix[1]);
  const segment = DAY_SEGMENT.exec(value);
  if (segment) days.add(segment[1]);
  if (value.includes('/')) paths.push(value);
}

function recordLocalCiEntry(entry, days, paths) {
  if (typeof entry === 'string') {
    recordLocalCiRef(entry, days, paths);
    return;
  }
  if (!entry || typeof entry !== 'object') return;
  for (const field of ['log', 'logPath', 'path', 'day', 'at', 'redSince', 'lastRun', 'lastRunAt']) {
    recordLocalCiRef(entry[field], days, paths);
  }
}

function probeFsPath(path) {
  try {
    statSync(path);
    return 'present';
  } catch (error) {
    return error?.code === 'ENOENT' || error?.code === 'ENOTDIR' ? 'missing' : 'error';
  }
}

// Local CI stores run state and active red/flake events under
// <git-common-dir>/plate-local-ci/. Fail closed if those files exist and cannot
// be read so active red evidence is never pruned.
function localCiProtected(main) {
  const days = new Set();
  const paths = [];
  let commonDir;
  try {
    commonDir = git(main, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  } catch {
    return { all: false, days, paths };
  }
  const ciDir = join(commonDir, 'plate-local-ci');
  const ciDirProbe = probeFsPath(ciDir);
  if (ciDirProbe === 'missing') return { all: false, days, paths };
  if (ciDirProbe === 'error') return { all: true, days, paths };
  try {
    readdirSync(ciDir);
  } catch {
    return { all: true, days, paths };
  }

  let state = null;
  const statePath = join(ciDir, 'state.json');
  const stateProbe = probeFsPath(statePath);
  if (stateProbe === 'error') return { all: true, days, paths };
  if (stateProbe === 'present') {
    try {
      state = JSON.parse(readFileSync(statePath, 'utf8'));
    } catch {
      return { all: true, days, paths };
    }
    if (state && typeof state === 'object') {
      for (const field of ['lastRun', 'lastRunAt', 'fullDay']) recordLocalCiRef(state[field], days, paths);
      recordLocalCiEntry(state.perf, days, paths);
      const reds = Array.isArray(state.reds) ? state.reds : state.reds && typeof state.reds === 'object' ? Object.values(state.reds) : [];
      for (const red of reds) recordLocalCiEntry(red, days, paths);
    }
  }

  const eventsPath = join(ciDir, 'events.jsonl');
  const eventsProbe = probeFsPath(eventsPath);
  if (eventsProbe === 'error') return { all: true, days, paths };
  if (eventsProbe === 'present') {
    let raw;
    try {
      raw = readFileSync(eventsPath, 'utf8');
    } catch {
      return { all: true, days, paths };
    }
    const active = new Map();
    let latestRun = null;
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let ev;
      try {
        ev = JSON.parse(trimmed);
      } catch {
        for (const match of trimmed.matchAll(/local-ci\/(\d{4}-\d{2}-\d{2})/gu)) days.add(match[1]);
        continue;
      }
      if (!ev || typeof ev !== 'object' || ev.dry || ev.offNext || !LOCAL_CI_RUN_KINDS.has(ev.kind)) continue;
      latestRun = ev;
      const step = typeof ev.step === 'string' ? ev.step : '';
      if (ev.kind === 'green') {
        for (const key of active.keys()) {
          if (!key.startsWith('deploy-') && !key.startsWith('sync-template-') && key !== 'perf' && key !== 'cross-editor-perf-gate') {
            active.delete(key);
          }
        }
      } else if (ev.kind === 'passed') {
        active.delete(step);
      } else if (ev.kind === 'red' || ev.kind === 'flake') {
        active.set(step, ev);
      }
    }
    const passed = state?.passed && typeof state.passed === 'object' ? state.passed : {};
    for (const [step, ev] of [...active]) {
      const passedTip = passed[step];
      if (passedTip && ev.tip && passedTip !== ev.tip && isAncestor(main, ev.tip, passedTip)) {
        active.delete(step);
      }
    }
    for (const ev of active.values()) recordLocalCiEntry(ev, days, paths);
    if (latestRun?.kind === 'broken') recordLocalCiEntry(latestRun, days, paths);
  }

  return { all: false, days, paths };
}

function trackedArtifactRoots(checkout, root, companion) {
  const tracked = new Set();
  const addFrom = (gitPrefix) => {
    try {
      const out = git(checkout, [...gitPrefix, 'ls-files', '-z', '--', root]);
      for (const file of out.split('\0')) {
        if (!file) continue;
        const rel = relative(root, file);
        if (!rel || rel.startsWith('..')) continue;
        const top = rel.split(/[\\/]/u)[0];
        if (top) tracked.add(top);
      }
    } catch {}
  };
  addFrom([]);
  const companionDir = companion?.dir ? join(checkout, companion.dir) : null;
  if (companionDir && existsSync(companionDir)) addFrom([`--git-dir=${companionDir}`, `--work-tree=${checkout}`]);
  return tracked;
}

function activeCeoCited(main) {
  let commonDir = null;
  try {
    commonDir = git(main, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  } catch {
    commonDir = null;
  }
  const queuePaths = [
    ...(commonDir ? [join(commonDir, 'ceo-queue.json')] : []),
    join(main, 'docs', 'plans', 'topics', 'agent-ceo-queue.json'),
  ];
  const terminal = new Set(['done', 'dropped', 'resolved', 'dismissed', 'superseded']);
  const chunks = [];
  for (const queuePath of queuePaths) {
    if (!existsSync(queuePath)) continue;
    try {
      const data = JSON.parse(readFileSync(queuePath, 'utf8'));
      const active = [
        ...(Array.isArray(data?.cards) ? data.cards : []),
        ...(Array.isArray(data?.inbox) ? data.inbox : []),
      ].filter(
        (item) =>
          item &&
          !terminal.has(item.status) &&
          item.skill !== 'cleanup' &&
          item.source !== 'tripwire:factory:unpruned-artifacts'
      );
      if (active.length > 0) chunks.push(JSON.stringify(active));
    } catch {}
  }
  return chunks;
}

const isActiveLedgerFile = (entry, fullPath, now) =>
  entry.isFile() &&
  entry.name.endsWith('.tsv') &&
  !/archive/iu.test(entry.name) &&
  now - (statOrNull(fullPath)?.mtimeMs ?? 0) < WEEK * HOUR;

// Run folders and loose run files live under <plans>/artifacts/ in the main
// checkout and in kept linked worktrees. Active ledgers modified within a week,
// recent decision logs, open CEO queue items, and active local-ci state pin the
// runs they cite. Containers holding YYYY-MM-DD or ISO-timestamped subfolders
// (such as local-ci/ or pandora-measure/) are judged per child run so rolling
// directories expire old runs without touching loose sibling files or active
// evidence.
export function runFolders(main, now, extraCheckouts = [], { maxChunkBytes = CITED_CHUNK_BYTES } = {}) {
  const root = runRoot(main);
  const companion = companionOf(main);
  const checkouts = [];
  const seenCheckouts = new Set();
  for (const candidate of [main, ...extraCheckouts]) {
    if (!candidate || !existsSync(candidate)) continue;
    const key = real(candidate);
    if (seenCheckouts.has(key)) continue;
    seenCheckouts.add(key);
    checkouts.push(candidate);
  }
  const activeLedgers = [];
  const decisionLogs = [];
  const artifactDirs = [];
  const seenArtifactDirs = new Set();
  const entries = [];
  const mainIgnoresTmp = ignoresTmp(main);
  const mainTracked = root ? trackedArtifactRoots(main, root, companion) : new Set();
  for (const checkout of checkouts) {
    const isMain = checkout === main;
    if (root) {
      const plans = join(checkout, dirname(root));
      try {
        for (const name of readdirSync(plans)) {
          if (!name.endsWith('.decisions.tsv')) continue;
          const logPath = join(plans, name);
          if (now - (statOrNull(logPath)?.mtimeMs ?? 0) < WEEK * HOUR) decisionLogs.push(logPath);
        }
      } catch {}
    }
    const roots = [root, isMain && mainIgnoresTmp ? '.tmp' : null].filter(
      (each) => each && existsSync(join(checkout, each))
    );
    if (roots.length === 0) continue;
    const tracked = isMain || !root ? mainTracked : trackedArtifactRoots(checkout, root, companion);
    for (const each of roots) {
      const baseDir = join(checkout, each);
      if (each === root) {
        const realDir = real(baseDir);
        if (seenArtifactDirs.has(realDir)) continue;
        seenArtifactDirs.add(realDir);
        artifactDirs.push(baseDir);
      }
      let dirEntries;
      try {
        dirEntries = readdirSync(baseDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of dirEntries) {
        if (entry.isSymbolicLink() || entry.name === '.git' || entry.name === 'node_modules') continue;
        const fullPath = join(baseDir, entry.name);
        if (each === root && (mainTracked.has(entry.name) || tracked.has(entry.name))) continue;
        if (entry.isDirectory()) {
          for (const path of expandRunDir(fullPath, each === root)) entries.push({ checkout, path });
          continue;
        }
        if (each !== root || !entry.isFile()) continue;
        if (isActiveLedgerFile(entry, fullPath, now)) {
          activeLedgers.push(fullPath);
          continue;
        }
        entries.push({ checkout, path: fullPath });
      }
    }
  }
  if (!root || artifactDirs.length === 0) {
    return { artifactDirs, cited: [], entries, localCi: null, main, root };
  }
  const cited = collectCitedChunks([...activeLedgers, ...decisionLogs], activeCeoCited(main), maxChunkBytes);
  return { artifactDirs, cited, entries, localCi: localCiProtected(main), main, root };
}

function isLocalCiDay(entry, run) {
  if (!run.root) return false;
  const rel = relative(entry.checkout, entry.path);
  return dirname(rel) === join(run.root, 'local-ci') && DATED_RUN.test(basename(entry.path));
}

function isCitedRun(entry, run) {
  const rel = relative(entry.checkout, entry.path);
  if (run.cited.some((chunk) => chunk.includes(rel))) return true;
  const { localCi } = run;
  if (!localCi) return false;
  if (localCi.paths.some((ref) => ref.includes(rel))) return true;
  const inLocalCi = Boolean(run.root) && dirname(rel) === join(run.root, 'local-ci');
  return inLocalCi && (localCi.all || localCi.days.has(basename(entry.path)));
}

// Files only, because removing an install changes its parent folder's mtime.
function runWalk(path) {
  const stat = statOrNull(path);
  if (!stat) return { builds: [], newest: 0, repos: [] };
  if (stat.isFile()) return { builds: [], newest: stat.mtimeMs, repos: [] };
  const builds = [];
  const repos = [];
  let newest = 0;
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const child = join(dir, entry.name);
      if (entry.name === '.git') repos.push(dir);
      if (entry.isDirectory() && RUN_BUILDS.test(entry.name)) builds.push(child);
      else if (entry.isDirectory() && entry.name !== '.git') visit(child);
      else newest = Math.max(newest, statOrNull(child)?.mtimeMs ?? 0);
    }
  };
  visit(path);
  return { builds, newest: newest || stat.mtimeMs, repos };
}

function walkLogicalBytes(path) {
  const stat = statOrNull(path);
  if (!stat || stat.isSymbolicLink()) return 0;
  if (stat.isFile()) return stat.size;
  if (!stat.isDirectory()) return 0;
  let total = 0;
  try {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || entry.name === '.git' || entry.name === 'node_modules') continue;
      total += walkLogicalBytes(join(path, entry.name));
    }
  } catch {}
  return total;
}

function holdReason(repo) {
  try {
    return Number(git(repo, ['rev-list', '--count', '--all', '--not', '--remotes'])) > 0
      ? `a clone in it holds commits no remote has: ${repo}`
      : null;
  } catch {
    return `git cannot list the commits of a clone in it: ${repo}`;
  }
}

export function runFacts(entry, context, run, { budgetEvict = false } = {}) {
  const { builds, newest, repos } = runWalk(entry.path);
  return {
    budgetEvict,
    builds,
    cited: isCitedRun(entry, run),
    hoursQuiet: (context.now - newest) / HOUR,
    nested: nestedIn(entry.path, context.worktrees),
    processes: context.cwds === null ? null : context.cwds.filter((cwd) => within(cwd, entry.path)).length,
    held: repos.map(holdReason).filter(Boolean),
    repos,
    retentionHours: isLocalCiDay(entry, run) ? LOCAL_CI_RETENTION_HOURS : RUN_RETENTION_HOURS,
  };
}

export function classifyRun(facts) {
  const retentionHours = facts.retentionHours ?? RUN_RETENTION_HOURS;
  const ageExpired = facts.hoursQuiet >= retentionHours && !facts.cited;
  const budgetExpired = facts.budgetEvict === true && facts.hoursQuiet >= 24 && !facts.cited;
  const expires = ageExpired || budgetExpired;
  if (!expires && facts.builds.length === 0) return null;
  if (facts.nested) return ['keep', `a worktree lives inside it: ${facts.nested}`];
  if (facts.processes === null) return ['keep', 'lsof could not list the processes working in it'];
  if (facts.processes > 0) return ['keep', `${facts.processes} running processes work in it`];
  if (facts.hoursQuiet < 24) return ['keep', 'something wrote it in the last day'];
  const hold = facts.held[0];
  if (expires && !hold) {
    const days = Math.round(retentionHours / 24);
    const reason = ageExpired
      ? `nothing wrote it for ${days} days, and no active ledger, decision log, or open CEO item names it`
      : 'artifacts exceed retention budget; quiet for over a day and uncited';
    return ['safe', reason, 'expire'];
  }
  if (facts.builds.length > 0) {
    return ['safe', hold ? `its installs and builds go; it stays, because ${hold}` : 'its installs and builds go; its logs stay', 'strip'];
  }
  return ['ask', `nothing wrote it for ${Math.round(retentionHours / 24)} days, but ${hold}`];
}

export const runBytes = (path, action, builds) =>
  action === 'strip' ? builds.reduce((sum, build) => sum + (sizeOf(build) ?? 0), 0) : sizeOf(path);

export function evaluateRuns(main, keptWorktrees, context, now, { sizes, artifactBudgetBytes, artifactBudgetTargetBytes }) {
  const run = runFolders(main, now, keptWorktrees);
  const runEvaluations = run.entries.map((entry) => {
    const facts = runFacts(entry, context, run);
    const verdict = classifyRun(facts);
    return { checkout: entry.checkout, facts, path: entry.path, verdict };
  });
  if (run.root && artifactBudgetBytes > 0 && run.artifactDirs.length > 0) {
    const totalArtifactBytes = run.artifactDirs.reduce((sum, dir) => sum + walkLogicalBytes(dir), 0);
    let projectedBytes = totalArtifactBytes;
    const candidates = [];
    for (const entry of runEvaluations) {
      if (!run.artifactDirs.some((dir) => within(entry.path, dir))) continue;
      if (entry.verdict?.[0] === 'safe' && entry.verdict?.[2] === 'expire') {
        projectedBytes -= walkLogicalBytes(entry.path);
        continue;
      }
      if (
        !entry.facts.cited &&
        !entry.facts.nested &&
        entry.facts.processes === 0 &&
        entry.facts.held.length === 0 &&
        entry.facts.hoursQuiet >= 24
      ) {
        candidates.push({ bytes: walkLogicalBytes(entry.path), entry });
      }
    }
    if (projectedBytes > artifactBudgetBytes) {
      candidates.sort((a, b) => b.entry.facts.hoursQuiet - a.entry.facts.hoursQuiet || b.bytes - a.bytes);
      for (const candidate of candidates) {
        if (projectedBytes <= artifactBudgetTargetBytes) break;
        candidate.entry.facts = { ...candidate.entry.facts, budgetEvict: true };
        candidate.entry.verdict = classifyRun(candidate.entry.facts);
        projectedBytes -= candidate.bytes;
      }
    }
  }
  const items = [];
  for (const { checkout, facts, path, verdict } of runEvaluations) {
    if (!verdict) continue;
    const [kept, reason, action] = verdict;
    items.push({
      kind: 'run',
      path,
      verdict: kept,
      reason,
      action,
      ...(checkout !== main ? { checkout } : {}),
      ...(facts.budgetEvict ? { budgetEvict: true } : {}),
      bytes: sizes ? runBytes(path, action, facts.builds) : null,
    });
  }
  return items;
}
