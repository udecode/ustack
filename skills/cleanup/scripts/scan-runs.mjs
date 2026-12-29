import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { StringDecoder } from 'node:string_decoder';

import {
  BUDGET_EVICT_MIN_QUIET_HOURS, HOUR, LOCAL_CI_RETENTION_HOURS, RUN_RETENTION_HOURS, WEEK,
  commonDir, companionOf, git, isAncestor, nestedIn, real, runRoot, sizeOf, statOrNull, tryGit, within,
} from './scan-common.mjs';
import { loadT3CitedRuns } from './scan-sessions.mjs';

const RUN_BUILDS = /^(node_modules|\.turbo|\.next(-.*)?)$/u;
const DATED_RUN = /^\d{4}-\d{2}-\d{2}$/u;
const TIMESTAMPED_RUN = /^\d{4}-\d{2}-\d{2}T\d{2}[:-]\d{2}/u;
const DAY_PREFIX = /^(\d{4}-\d{2}-\d{2})/u;
const DAY_SEGMENT = /(?:^|\/)(\d{4}-\d{2}-\d{2})(?:\/|$)/u;
const LOCAL_CI_RUN_KINDS = new Set(['red', 'flake', 'passed', 'green', 'broken']);
const TERMINAL_CEO = new Set(['done', 'dropped', 'resolved', 'dismissed', 'superseded']);
const CITED_CHUNK_BYTES = 4 * 1024 * 1024;

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function flushCitedText(text, limit, overlap, pushUnique, final) {
  let pending = text;
  while (pending.length > limit) {
    const nl = pending.lastIndexOf('\n', limit);
    if (nl > overlap) { pushUnique(pending.slice(0, nl)); pending = pending.slice(nl + 1); }
    else { pushUnique(pending.slice(0, limit)); pending = pending.slice(limit - overlap); }
  }
  if (final && pending) { pushUnique(pending); return ''; }
  return pending;
}

// Content-deduped bounded chunks preserve exact substring matching without hitting V8 string length limits.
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
        if (buf.length <= limit) pushUnique(buf.toString('utf8'));
        else flushCitedText(buf.toString('utf8'), limit, overlap, pushUnique, true);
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
      } finally { closeSync(fd); }
    } catch {}
  }
  for (const text of extraTexts) flushCitedText(text, limit, overlap, pushUnique, true);
  return chunks;
}

const ignoresTmp = (main) => tryGit(main, ['check-ignore', '-q', '.tmp/']) !== null;

function expandRunDir(dir, expandDated) {
  if (!expandDated) return [dir];
  try {
    const dated = readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && (DATED_RUN.test(e.name) || TIMESTAMPED_RUN.test(e.name)))
      .map((e) => join(dir, e.name));
    if (dated.length > 0) return dated;
  } catch {}
  return basename(dir) === 'local-ci' ? [] : [dir];
}

function recordLocalCiRef(value, days, paths) {
  if (typeof value !== 'string' || !value) return;
  const p = DAY_PREFIX.exec(value);
  if (p) days.add(p[1]);
  const s = DAY_SEGMENT.exec(value);
  if (s) days.add(s[1]);
  if (value.includes('/')) paths.push(value);
}

function recordLocalCiEntry(entry, days, paths) {
  if (typeof entry === 'string') return recordLocalCiRef(entry, days, paths);
  if (!entry || typeof entry !== 'object') return;
  for (const field of ['log', 'logPath', 'path', 'day', 'at', 'redSince', 'lastRun', 'lastRunAt']) recordLocalCiRef(entry[field], days, paths);
}

function readIfPresent(path) {
  try { statSync(path); } catch (error) {
    return error?.code === 'ENOENT' || error?.code === 'ENOTDIR' ? { status: 'missing' } : { status: 'error' };
  }
  try { return { status: 'ok', text: readFileSync(path, 'utf8') }; } catch { return { status: 'error' }; }
}

// Fail closed if <git-common-dir>/plate-local-ci files exist and cannot be read.
function localCiProtected(main) {
  const days = new Set();
  const paths = [];
  let gitCommon;
  try { gitCommon = commonDir(main); } catch { return { all: false, days, paths }; }
  const ciDir = join(gitCommon, 'plate-local-ci');
  try { statSync(ciDir); readdirSync(ciDir); } catch (error) {
    return { all: !(error?.code === 'ENOENT' || error?.code === 'ENOTDIR'), days, paths };
  }

  let state = null;
  const stateRead = readIfPresent(join(ciDir, 'state.json'));
  if (stateRead.status === 'error') return { all: true, days, paths };
  if (stateRead.status === 'ok') {
    try { state = JSON.parse(stateRead.text); } catch { return { all: true, days, paths }; }
    if (state && typeof state === 'object') {
      for (const f of ['lastRun', 'lastRunAt', 'fullDay']) recordLocalCiRef(state[f], days, paths);
      recordLocalCiEntry(state.perf, days, paths);
      const reds = Array.isArray(state.reds) ? state.reds : state.reds && typeof state.reds === 'object' ? Object.values(state.reds) : [];
      for (const red of reds) recordLocalCiEntry(red, days, paths);
    }
  }

  const eventsRead = readIfPresent(join(ciDir, 'events.jsonl'));
  if (eventsRead.status === 'error') return { all: true, days, paths };
  if (eventsRead.status === 'ok') {
    const active = new Map();
    let latestRun = null;
    for (const line of eventsRead.text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let ev;
      try { ev = JSON.parse(trimmed); } catch {
        for (const m of trimmed.matchAll(/local-ci\/(\d{4}-\d{2}-\d{2})/gu)) days.add(m[1]);
        continue;
      }
      if (!ev || typeof ev !== 'object' || ev.dry || ev.offNext || !LOCAL_CI_RUN_KINDS.has(ev.kind)) continue;
      latestRun = ev;
      const step = typeof ev.step === 'string' ? ev.step : '';
      if (ev.kind === 'green') {
        for (const key of active.keys()) {
          if (!key.startsWith('deploy-') && !key.startsWith('sync-template-') && key !== 'perf' && key !== 'cross-editor-perf-gate') active.delete(key);
        }
      } else if (ev.kind === 'passed') active.delete(step);
      else if (ev.kind === 'red' || ev.kind === 'flake') active.set(step, ev);
    }
    const passed = state?.passed && typeof state.passed === 'object' ? state.passed : {};
    for (const [step, ev] of [...active]) {
      if (passed[step] && ev.tip && passed[step] !== ev.tip && isAncestor(main, ev.tip, passed[step])) active.delete(step);
    }
    for (const ev of active.values()) recordLocalCiEntry(ev, days, paths);
    if (latestRun?.kind === 'broken') recordLocalCiEntry(latestRun, days, paths);
  }
  return { all: false, days, paths };
}

function trackedArtifactRoots(checkout, root, companion) {
  const tracked = new Set();
  const compDir = companion?.dir ? join(checkout, companion.dir) : null;
  const prefixes = [[], ...(compDir && existsSync(compDir) ? [[`--git-dir=${compDir}`, `--work-tree=${checkout}`]] : [])];
  for (const prefix of prefixes) {
    for (const file of (tryGit(checkout, [...prefix, 'ls-files', '-z', '--', root]) ?? '').split('\0')) {
      const rel = file && relative(root, file);
      if (rel && !rel.startsWith('..')) tracked.add(rel.split(/[\\/]/u)[0]);
    }
  }
  return tracked;
}

function activeCeoCited(main) {
  let gitCommon = null;
  try { gitCommon = commonDir(main); } catch {}
  const chunks = [];
  for (const queuePath of [...(gitCommon ? [join(gitCommon, 'ceo-queue.json'), join(gitCommon, 'agent-ceo-queue.json')] : []), join(main, 'docs/plans/topics/agent-ceo-queue.json')]) {
    if (!existsSync(queuePath)) continue;
    try {
      const data = JSON.parse(readFileSync(queuePath, 'utf8'));
      const active = [...(Array.isArray(data?.cards) ? data.cards : []), ...(Array.isArray(data?.inbox) ? data.inbox : [])].filter(
        (item) => item && !TERMINAL_CEO.has(item.status) && item.skill !== 'cleanup' && item.source !== 'tripwire:factory:unpruned-artifacts'
      );
      if (active.length > 0) chunks.push(JSON.stringify(active));
    } catch {}
  }
  return chunks;
}

const isActiveLedgerFile = (entry, fullPath, now) =>
  entry.isFile() && entry.name.endsWith('.tsv') && !/archive/iu.test(entry.name) && now - (statOrNull(fullPath)?.mtimeMs ?? 0) < WEEK * HOUR;

export function runFolders(main, now, extraCheckouts = [], { maxChunkBytes = CITED_CHUNK_BYTES } = {}) {
  const root = runRoot(main);
  const companion = companionOf(main);
  const seenCheckouts = new Set();
  const checkouts = [main, ...extraCheckouts].filter((c) => {
    if (!c || !existsSync(c)) return false;
    const key = real(c);
    return seenCheckouts.has(key) ? false : (seenCheckouts.add(key), true);
  });
  const activeLedgers = [];
  const decisionLogs = [];
  const artifactDirs = [];
  const trackedByDir = new Map();
  const seenArtifactDirs = new Set();
  const seenPlanDirs = new Set();
  const entries = [];
  const mainIgnoresTmp = ignoresTmp(main);
  const mainTracked = root ? trackedArtifactRoots(main, root, companion) : new Set();
  for (const checkout of checkouts) {
    const isMain = checkout === main;
    if (root) {
      const plans = join(checkout, dirname(root));
      const realPlans = existsSync(plans) ? real(plans) : null;
      if (realPlans && !seenPlanDirs.has(realPlans)) {
        seenPlanDirs.add(realPlans);
        try {
          for (const name of readdirSync(plans)) {
            const logPath = join(plans, name);
            if (name.endsWith('.decisions.tsv') && now - (statOrNull(logPath)?.mtimeMs ?? 0) < WEEK * HOUR) decisionLogs.push(logPath);
          }
        } catch {}
      }
    }
    const roots = [root, isMain && mainIgnoresTmp ? '.tmp' : null].filter((each) => each && existsSync(join(checkout, each)));
    if (roots.length === 0) continue;
    const tracked = isMain || !root ? mainTracked : trackedArtifactRoots(checkout, root, companion);
    for (const each of roots) {
      const baseDir = join(checkout, each);
      if (each === root) {
        const realDir = real(baseDir);
        if (seenArtifactDirs.has(realDir)) continue;
        seenArtifactDirs.add(realDir);
        artifactDirs.push(baseDir);
        trackedByDir.set(baseDir, new Set([...mainTracked, ...tracked]));
      }
      let dirEntries;
      try { dirEntries = readdirSync(baseDir, { withFileTypes: true }); } catch { continue; }
      for (const entry of dirEntries) {
        if (entry.isSymbolicLink() || entry.name === '.git' || entry.name === 'node_modules') continue;
        const fullPath = join(baseDir, entry.name);
        if (each === root && (mainTracked.has(entry.name) || tracked.has(entry.name))) continue;
        if (entry.isDirectory()) for (const p of expandRunDir(fullPath, each === root)) entries.push({ checkout, path: p });
        else if (each === root && entry.isFile()) (isActiveLedgerFile(entry, fullPath, now) ? activeLedgers : entries).push(isActiveLedgerFile(entry, fullPath, now) ? fullPath : { checkout, path: fullPath });
      }
    }
  }
  if (!root || artifactDirs.length === 0) return { artifactDirs, cited: [], entries, localCi: null, main, root, t3CitedAll: false, trackedByDir };
  const t3Cited = loadT3CitedRuns(main, root, checkouts, now);
  const cited = collectCitedChunks([...activeLedgers, ...decisionLogs], [...activeCeoCited(main), ...t3Cited.texts], maxChunkBytes);
  return { artifactDirs, cited, entries, localCi: localCiProtected(main), main, root, t3CitedAll: t3Cited.all, trackedByDir };
}

const isLocalCiDay = (entry, run) =>
  Boolean(run.root) && dirname(relative(entry.checkout, entry.path)) === join(run.root, 'local-ci') && DATED_RUN.test(basename(entry.path));

function isCitedRun(entry, run) {
  if (run.t3CitedAll) return true;
  const rel = relative(entry.checkout, entry.path);
  if (run.cited.some((chunk) => chunk.includes(rel))) return true;
  const { localCi } = run;
  if (!localCi) return false;
  if (localCi.paths.some((ref) => ref.includes(rel))) return true;
  return Boolean(run.root) && dirname(rel) === join(run.root, 'local-ci') && (localCi.all || localCi.days.has(basename(entry.path)));
}

function runWalk(path) {
  const stat = statOrNull(path);
  if (!stat) return { builds: [], newest: 0, repos: [] };
  if (stat.isFile()) return { builds: [], newest: stat.mtimeMs, repos: [] };
  const builds = [];
  const repos = [];
  let newest = 0;
  const visit = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const child = join(dir, e.name);
      if (e.name === '.git') repos.push(dir);
      if (e.isDirectory() && RUN_BUILDS.test(e.name)) builds.push(child);
      else if (e.isDirectory() && e.name !== '.git') visit(child);
      else newest = Math.max(newest, statOrNull(child)?.mtimeMs ?? 0);
    }
  };
  visit(path);
  return { builds, newest: newest || stat.mtimeMs, repos };
}

function walkLogicalBytes(path, skipNames = null) {
  const stat = statOrNull(path);
  if (!stat || stat.isSymbolicLink()) return 0;
  if (stat.isFile()) return stat.size;
  if (!stat.isDirectory()) return 0;
  let total = 0;
  try {
    for (const e of readdirSync(path, { withFileTypes: true })) {
      if (!e.isSymbolicLink() && e.name !== '.git' && e.name !== 'node_modules' && !skipNames?.has(e.name)) {
        total += walkLogicalBytes(join(path, e.name));
      }
    }
  } catch {}
  return total;
}

function holdReason(repo) {
  try {
    return Number(git(repo, ['rev-list', '--count', '--all', '--not', '--remotes'])) > 0 ? `a clone in it holds commits no remote has: ${repo}` : null;
  } catch {
    return `git cannot list the commits of a clone in it: ${repo}`;
  }
}

export function runFacts(entry, context, run, { budgetEvict = false } = {}) {
  const { builds, newest, repos } = runWalk(entry.path);
  return {
    budgetEvict, builds, cited: isCitedRun(entry, run), hoursQuiet: (context.now - newest) / HOUR,
    nested: nestedIn(entry.path, context.worktrees),
    processes: context.cwds === null ? null : context.cwds.filter((cwd) => within(cwd, entry.path)).length,
    held: repos.map(holdReason).filter(Boolean), repos,
    retentionHours: isLocalCiDay(entry, run) ? LOCAL_CI_RETENTION_HOURS : RUN_RETENTION_HOURS,
  };
}

export function classifyRun(facts) {
  const retentionHours = facts.retentionHours ?? RUN_RETENTION_HOURS;
  const ageExpired = facts.hoursQuiet >= retentionHours && !facts.cited;
  const budgetExpired = facts.budgetEvict === true && facts.hoursQuiet >= BUDGET_EVICT_MIN_QUIET_HOURS && !facts.cited;
  const expires = ageExpired || budgetExpired;
  if (!expires && facts.builds.length === 0) return null;
  if (facts.nested) return ['keep', `a worktree lives inside it: ${facts.nested}`];
  if (facts.processes === null) return ['keep', 'lsof could not list the processes working in it'];
  if (facts.processes > 0) return ['keep', `${facts.processes} running processes work in it`];
  if (!budgetExpired && facts.hoursQuiet < 24) return ['keep', 'something wrote it in the last day'];
  const hold = facts.held[0];
  if (expires && !hold) {
    const reason = ageExpired
      ? `nothing wrote it for ${Math.round(retentionHours / 24)} days, and no active ledger, decision log, CEO item, or T3 thread names it`
      : `artifacts exceed retention budget; quiet for over ${BUDGET_EVICT_MIN_QUIET_HOURS} hours and uncited`;
    return ['safe', reason, 'expire'];
  }
  if (facts.builds.length > 0) return ['safe', hold ? `its installs and builds go; it stays, because ${hold}` : 'its installs and builds go; its logs stay', 'strip'];
  return ['ask', `nothing wrote it for ${Math.round(retentionHours / 24)} days, but ${hold}`];
}

export const runBytes = (path, action, builds) => (action === 'strip' ? builds.reduce((sum, b) => sum + (sizeOf(b) ?? 0), 0) : sizeOf(path));

export function evaluateRuns(main, keptWorktrees, context, now, { sizes, artifactBudgetBytes, artifactBudgetTargetBytes }) {
  const run = runFolders(main, now, keptWorktrees);
  const evals = run.entries.map((entry) => { const facts = runFacts(entry, context, run); return { checkout: entry.checkout, facts, path: entry.path, verdict: classifyRun(facts) }; });
  if (run.root && artifactBudgetBytes > 0 && run.artifactDirs.length > 0) {
    let projected = run.artifactDirs.reduce((sum, dir) => sum + walkLogicalBytes(dir, run.trackedByDir?.get(dir)), 0);
    const candidates = [];
    for (const e of evals) {
      if (!run.artifactDirs.some((dir) => within(e.path, dir))) continue;
      if (e.verdict?.[0] === 'safe' && e.verdict?.[2] === 'expire') projected -= walkLogicalBytes(e.path);
      else {
        if (e.verdict?.[0] === 'safe' && e.verdict?.[2] === 'strip') {
          for (const b of e.facts.builds) if (basename(b) !== 'node_modules') projected -= walkLogicalBytes(b);
        }
        if (!e.facts.cited && !e.facts.nested && e.facts.processes === 0 && e.facts.held.length === 0 && e.facts.hoursQuiet >= BUDGET_EVICT_MIN_QUIET_HOURS) {
          candidates.push({ bytes: walkLogicalBytes(e.path), entry: e });
        }
      }
    }
    if (projected > artifactBudgetBytes) {
      candidates.sort((a, b) => b.bytes - a.bytes || b.entry.facts.hoursQuiet - a.entry.facts.hoursQuiet);
      for (const c of candidates) {
        if (projected <= artifactBudgetTargetBytes) break;
        c.entry.facts = { ...c.entry.facts, budgetEvict: true };
        c.entry.verdict = classifyRun(c.entry.facts);
        projected -= c.bytes;
      }
    }
  }
  return evals.filter((e) => e.verdict).map(({ checkout, facts, path, verdict: [verdict, reason, action] }) => ({
    kind: 'run', path, verdict, reason, action,
    ...(checkout !== main ? { checkout } : {}),
    ...(facts.budgetEvict ? { budgetEvict: true } : {}),
    bytes: sizes ? runBytes(path, action, facts.builds) : null,
  }));
}
