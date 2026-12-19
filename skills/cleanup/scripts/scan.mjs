#!/usr/bin/env node
// Judges each linked worktree of a repository, and each Next.js cache folder
// within four levels of its checkout and of each worktree not marked safe, as
// safe, ask or keep. A build output stays, and its dev and cache folders are
// judged instead.
//
//   node scan.mjs [--repo <checkout> | --repos <folder>] [--sessions <file>] [--json] [--no-sizes] [--delete [--clean-landed-only]]
//   node scan.mjs --drain [--interval-hours <n>] [--repo <checkout>]
//   node scan.mjs --brief [--auto] [--repo <checkout>]
//   node scan.mjs --landed <worktree>
//   node scan.mjs [--repo <checkout>] --remove <worktree>...
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { databaseItems, dropDatabase } from './databases.mjs';
import { cacheFacts, cacheRows, classifyCache, findCaches } from './scan-caches.mjs';
import {
  ARTIFACT_BUDGET_BYTES,
  ARTIFACT_BUDGET_TARGET_BYTES,
  AUTO_LOCK_RE,
  HOUR,
  checkoutOf,
  cleanupDir,
  configDir,
  fastRm,
  git,
  listWorktrees,
  real,
  sizeOf,
  statOrNull,
  t3WorktreesRoot,
  unlinked,
  within,
} from './scan-common.mjs';
import {
  dropStaleSaves,
  pruneCompanionWorktrees,
  pruneMergedBranches,
  removeFolder,
  saveName,
  savePatch,
  saveWork,
  writtenSince,
} from './scan-git.mjs';
import {
  filterActiveWorktreeCwds,
  findRunawayWorktreeProcesses,
  isDetachedWorktreeDaemon,
  parsePsElapsedSeconds,
  processCwds,
  processMetaByPid,
  processesIn,
  reapRunawayWorktreeProcesses,
  stopProcesses,
} from './scan-processes.mjs';
import { classifyRun, evaluateRuns, runBytes, runFacts, runFolders } from './scan-runs.mjs';
import { loadT3Threads } from './scan-sessions.mjs';
import { brief, checkoutsIn, contextFor, judgeWorktree, landed, rejudgeWorktree, removeLanded } from './scan-worktrees.mjs';

export {
  brief,
  checkoutsIn,
  classifyCache,
  classifyRun,
  filterActiveWorktreeCwds,
  findCaches,
  findRunawayWorktreeProcesses,
  isDetachedWorktreeDaemon,
  landed,
  parsePsElapsedSeconds,
  processCwds,
  pruneCompanionWorktrees,
  pruneMergedBranches,
  reapRunawayWorktreeProcesses,
  removeLanded,
};

export function scan({
  repo,
  sessions = [],
  sizes = true,
  now = Date.now(),
  worktreesOnly = false,
  artifactBudgetBytes = ARTIFACT_BUDGET_BYTES,
  artifactBudgetTargetBytes = Math.min(ARTIFACT_BUDGET_TARGET_BYTES, artifactBudgetBytes),
}) {
  const main = checkoutOf(repo);
  const context = contextFor(repo, main, sessions, now);
  const items = [];
  for (const entry of context.worktrees) {
    let cleanLanded = false;
    let verdict;
    let reason;
    try {
      ({ cleanLanded, verdict: [verdict, reason] } = judgeWorktree(main, entry, context));
    } catch (error) {
      if (error?.code === 'ENOENT' || !existsSync(entry.path)) continue;
      throw error;
    }
    items.push({
      kind: 'worktree',
      path: entry.path,
      verdict,
      reason,
      cleanLanded,
      bytes: sizes && existsSync(entry.path) ? sizeOf(entry.path) : null,
      unlinked: unlinked(entry),
    });
  }
  if (worktreesOnly) return { main, items };
  const goes = items.filter((item) => item.kind === 'worktree' && item.verdict === 'safe').map((item) => item.path);
  const keptWorktrees = context.worktrees.filter((entry) => existsSync(entry.path) && !goes.includes(entry.path)).map((entry) => entry.path);
  items.push(...evaluateRuns(main, keptWorktrees, context, now, { sizes, artifactBudgetBytes, artifactBudgetTargetBytes }));
  const roots = [main, ...keptWorktrees];
  const caches = new Map(roots.flatMap((root) => findCaches(root, 3, context.worktrees).flatMap(cacheRows).map((path) => [path, root === main])));
  for (const [path, inMain] of caches) {
    const [verdict, reason] = classifyCache(cacheFacts(path, now, inMain));
    items.push({ kind: 'cache', path, inMain, verdict, reason, bytes: sizes ? sizeOf(path) : null });
  }
  items.push(...databaseItems({ main, worktrees: context.worktrees, now }));
  return { main, items };
}

export function deleteSafe({
  repo,
  sessions = [],
  now = Date.now(),
  sizes = false,
  cleanLandedOnly = false,
  artifactBudgetBytes = ARTIFACT_BUDGET_BYTES,
  artifactBudgetTargetBytes = Math.min(ARTIFACT_BUDGET_TARGET_BYTES, artifactBudgetBytes),
}) {
  const { main, items } = scan({
    repo,
    sessions,
    sizes: false,
    now,
    worktreesOnly: cleanLandedOnly,
    artifactBudgetBytes,
    artifactBudgetTargetBytes,
  });
  const expired = dropStaleSaves(main, now);
  const removed = [];
  const worktrees = listWorktrees(main);
  const safeWorktrees = new Set(items.filter((each) => each.kind === 'worktree' && each.verdict === 'safe').map((each) => each.path));
  const keptWorktrees = worktrees.filter((entry) => existsSync(entry.path) && !safeWorktrees.has(entry.path)).map((entry) => entry.path);
  const run = cleanLandedOnly ? null : runFolders(main, Date.now(), keptWorktrees);
  const t3Root = t3WorktreesRoot();
  const cachedT3 = worktrees.some((entry) => within(entry.path, t3Root)) ? loadT3Threads(main) : null;
  let cachedRunContext = null;
  const runContext = () => {
    cachedRunContext ??= { cwds: processCwds(worktrees), now: Date.now(), worktrees };
    return cachedRunContext;
  };
  let removedWorktrees = 0;
  for (const item of items.filter((each) => each.verdict === 'safe' && (!cleanLandedOnly || (each.kind === 'worktree' && each.cleanLanded)))) {
    if (item.kind === 'run') {
      let facts;
      let verdict;
      let reason;
      let action;
      try {
        facts = runFacts({ checkout: item.checkout ?? main, path: item.path }, runContext(), run, { budgetEvict: Boolean(item.budgetEvict) });
        [verdict, reason, action] = classifyRun(facts) ?? ['keep', 'nothing left to remove'];
      } catch (error) {
        const vanished = error?.code === 'ENOENT' || !existsSync(item.path);
        Object.assign(item, {
          verdict: vanished ? 'keep' : 'ask',
          reason: vanished ? 'kept at removal: already vanished' : `recheck failed: ${String(error.message).split('\n')[0]}`,
        });
        continue;
      }
      if (verdict !== 'safe') {
        Object.assign(item, { verdict, reason: `kept at removal: ${reason}` });
        continue;
      }
      Object.assign(item, { action, reason, bytes: sizes ? runBytes(item.path, action, facts.builds) : null });
      try {
        if (action === 'expire') {
          item.patches = facts.repos.map((r) => savePatch(r, join(cleanupDir(main), `${saveName(r)}.patch`))).filter(Boolean);
        }
        for (const path of action === 'strip' ? facts.builds : [item.path]) fastRm(path);
      } catch (error) {
        Object.assign(item, { verdict: 'ask', reason: `removal failed: ${String(error.message).split('\n')[0]}` });
        continue;
      }
      removed.push(item);
      continue;
    }
    if (item.kind === 'database') {
      try {
        const kept = dropDatabase(item);
        if (kept) {
          Object.assign(item, { verdict: kept[0], reason: `kept at removal: ${kept[1]}` });
          continue;
        }
      } catch (error) {
        Object.assign(item, { verdict: 'ask', reason: `drop failed: ${String(error.message).split('\n')[0]}` });
        continue;
      }
      removed.push(item);
      continue;
    }
    item.bytes = sizes ? sizeOf(item.path) : null;
    const cached = { t3Threads: cachedT3, worktrees };
    let verdict;
    let reason;
    try {
      [verdict, reason] =
        item.kind === 'cache'
          ? classifyCache(cacheFacts(item.path, Date.now(), item.inMain))
          : rejudgeWorktree(repo, main, sessions, item.path, cached, { cleanLandedOnly });
    } catch (error) {
      const vanished = error?.code === 'ENOENT' || !existsSync(item.path);
      Object.assign(item, {
        verdict: vanished ? 'keep' : 'ask',
        reason: vanished ? 'kept at removal: already vanished' : `recheck failed: ${String(error.message).split('\n')[0]}`,
      });
      continue;
    }
    if (verdict !== 'safe') {
      Object.assign(item, { verdict, reason: `kept at removal: ${reason}` });
      continue;
    }
    try {
      if (item.kind === 'worktree') {
        const entry = worktrees.find((each) => each.path === item.path);
        const started = Date.now();
        saveWork(main, item, entry);
        const again = rejudgeWorktree(repo, main, sessions, item.path, cached, { cleanLandedOnly });
        const kept = again[0] !== 'safe' ? again : writtenSince(main, item, started) ? ['keep', 'something wrote it while the scan saved it'] : null;
        if (kept) {
          if (item.saved && existsSync(item.path)) {
            rmSync(item.saved, { force: true, recursive: true });
            item.saved = undefined;
          }
          Object.assign(item, { verdict: kept[0], reason: `kept after saving: ${kept[1]}` });
          continue;
        }
        if (entry && 'locked' in entry && AUTO_LOCK_RE.test(entry.locked ?? '')) {
          git(main, ['worktree', 'unlock', item.path]);
        }
        // Stop any detached orphan daemons (e.g. ppid=1 turbo daemon) holding
        // cwd in this verified-safe worktree right before removal; if a real
        // process appeared since rejudge, abort and keep the worktree.
        const livePids = processesIn(item.path);
        if (livePids === null) {
          if (item.saved && existsSync(item.path)) {
            rmSync(item.saved, { force: true, recursive: true });
            item.saved = undefined;
          }
          Object.assign(item, { verdict: 'keep', reason: 'kept after saving: lsof could not list the processes working in it' });
          continue;
        }
        if (livePids.length > 0) {
          const meta = processMetaByPid(livePids);
          const realPids = livePids.filter((pid) => !isDetachedWorktreeDaemon(meta.get(pid)));
          if (realPids.length > 0) {
            if (item.saved && existsSync(item.path)) {
              rmSync(item.saved, { force: true, recursive: true });
              item.saved = undefined;
            }
            Object.assign(item, { verdict: 'keep', reason: `kept after saving: ${realPids.length} running processes work in it` });
            continue;
          }
          stopProcesses(livePids);
        }
      }
      removeFolder(main, item, { prune: false });
      if (item.kind === 'worktree') removedWorktrees += 1;
    } catch (error) {
      Object.assign(item, { verdict: 'ask', reason: `removal failed: ${String(error.message).split('\n')[0]}` });
      continue;
    }
    removed.push(item);
  }
  if (removedWorktrees > 0) git(main, ['worktree', 'prune']);
  const prunedCompanionWorktrees = pruneCompanionWorktrees(main);
  const prunedBranches = pruneMergedBranches(main);
  const reapedRunaways = reapRunawayWorktreeProcesses(main);
  return { main, items, removed, expired, prunedCompanionWorktrees, prunedBranches, reapedRunaways };
}

function startDelete(repo, stamp) {
  const out = openSync(stamp, 'a');
  spawn(process.execPath, [fileURLToPath(import.meta.url), '--delete', '--repo', repo], {
    cwd: repo,
    detached: true,
    stdio: ['ignore', out, out],
  }).unref();
  closeSync(out);
}

function startDrain(repo, stamp) {
  const main = checkoutOf(repo);
  const out = openSync(stamp, 'a');
  spawn(process.execPath, [fileURLToPath(import.meta.url), '--delete', '--clean-landed-only', '--repo', main], {
    cwd: main,
    detached: true,
    stdio: ['ignore', out, out],
  }).unref();
  closeSync(out);
}

export function autoCleanup({ repo, now = Date.now(), start = startDelete }) {
  const sheet = join(configDir(), 'pstack-models.md');
  if (existsSync(sheet) && /^auto cleanup:\s*off\s*$/imu.test(readFileSync(sheet, 'utf8'))) return null;
  const stamp = join(git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']), 'cleanup', 'last-run');
  if (now - (statOrNull(stamp)?.mtimeMs ?? 0) < 24 * HOUR) return null;
  mkdirSync(dirname(stamp), { recursive: true });
  writeFileSync(stamp, `started ${new Date(now).toISOString()}\n`);
  start(repo, stamp);
  return stamp;
}

export function drainCleanup({ repo, now = Date.now(), intervalHours = 1, start = startDrain }) {
  const sheet = join(configDir(), 'pstack-models.md');
  if (existsSync(sheet) && /^auto cleanup:\s*off\s*$/imu.test(readFileSync(sheet, 'utf8'))) return null;
  const stamp = join(git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']), 'cleanup', 'last-drain');
  if (now - (statOrNull(stamp)?.mtimeMs ?? 0) < intervalHours * HOUR) return null;
  mkdirSync(dirname(stamp), { recursive: true });
  writeFileSync(stamp, `started ${new Date(now).toISOString()}\n`);
  start(repo, stamp);
  return stamp;
}

const gib = (bytes) => (bytes === null ? '?' : `${(bytes / 1024 ** 3).toFixed(1)}G`);

function render({ items, removed, expired, prunedCompanionWorktrees = 0, prunedBranches = null, reapedRunaways = [] }) {
  const order = { ask: 0, keep: 2, safe: 1 };
  const rows = [...items].sort((a, b) => order[a.verdict] - order[b.verdict] || (b.bytes ?? 0) - (a.bytes ?? 0));
  const lines = rows.map((item) =>
    [item.verdict.toUpperCase().padEnd(4), gib(item.bytes).padStart(7), item.kind.padEnd(8), item.path, item.reason, ...(item.saved ? [`saved ${item.saved}`] : [])].join('  ')
  );
  const outermost = items.filter((item) => !items.some((other) => other !== item && other.bytes !== null && within(item.path, other.path)));
  const total = (verdict) => {
    const group = items.filter((item) => item.verdict === verdict);
    const sized = outermost.filter((item) => item.verdict === verdict && item.bytes !== null);
    return sized.length === 0 ? `${group.length}` : `${group.length} (${gib(sized.reduce((sum, item) => sum + item.bytes, 0))})`;
  };
  lines.push('', `safe ${total('safe')}, ask ${total('ask')}, keep ${total('keep')}`);
  if (removed) {
    const sized = removed.filter((item) => item.bytes !== null);
    lines.push(
      sized.length > 0
        ? `removed ${removed.length} items, ${gib(sized.reduce((sum, item) => sum + item.bytes, 0))} by du, which counts shared hard links and APFS clones again`
        : `removed ${removed.length} items`
    );
  }
  const saved = (removed ?? []).filter((item) => item.saved);
  if (saved.length > 0) lines.push(`saved what ${saved.length} worktrees alone held, one folder each, in ${dirname(saved[0].saved)}`);
  const clones = (removed ?? []).flatMap((item) => item.patches ?? []);
  if (clones.length > 0) lines.push(`saved the uncommitted changes of ${clones.length} clones as patches in ${dirname(clones[0])}`);
  if (expired?.length > 0) {
    lines.push(
      `deleted ${expired.length} saves written more than a week ago, ${gib(expired.reduce((sum, item) => sum + (item.bytes ?? 0), 0))}, from ${dirname(expired[0].path)}`
    );
  }
  if (prunedCompanionWorktrees > 0) {
    lines.push(`pruned ${prunedCompanionWorktrees} orphaned companion worktree record${prunedCompanionWorktrees === 1 ? '' : 's'}`);
  }
  if (prunedBranches?.total > 0) {
    lines.push(
      `deleted ${prunedBranches.total} merged unattached local branch${prunedBranches.total === 1 ? '' : 'es'} (${prunedBranches.public} public, ${prunedBranches.companion} companion)`
    );
  }
  if (reapedRunaways?.length > 0) {
    lines.push(`reaped ${reapedRunaways.length} runaway worktree process${reapedRunaways.length === 1 ? '' : 'es'} (>1h, >=20% CPU)`);
  }
  return lines.join('\n');
}

const USAGE = `Usage: node scan.mjs [--repo <checkout> | --repos <folder>] [--sessions <file>] [--json] [--no-sizes] [--delete [--clean-landed-only]]
       node scan.mjs --drain [--interval-hours <n>] [--repo <checkout>]
       node scan.mjs --brief [--auto] [--hook] [--repo <checkout>]
       node scan.mjs --landed [<worktree>]
       node scan.mjs [--repo <checkout>] --remove <worktree>...`;

const VALUE_FLAGS = new Set(['--repo', '--repos', '--sessions', '--interval-hours']);
const BOOL_FLAGS = new Set(['--json', '--no-sizes', '--delete', '--clean-landed-only', '--drain', '--brief', '--auto', '--hook', '--landed', '--remove']);

function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(USAGE);
    return 0;
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('-')) continue;
    if (VALUE_FLAGS.has(arg)) {
      i += 1;
      continue;
    }
    if (BOOL_FLAGS.has(arg)) continue;
    console.error(`scan.mjs: unknown flag: ${arg}\n${USAGE}`);
    return 2;
  }
  const value = (flag) => {
    const at = argv.indexOf(flag);
    return at === -1 ? undefined : argv[at + 1];
  };
  if (argv.includes('--landed')) {
    const target = value('--landed');
    const [verdict, reason] = landed({ worktree: resolve(target && !target.startsWith('--') ? target : process.cwd()) });
    console.log(`${verdict.toUpperCase()}  ${reason}`);
    return verdict === 'safe' ? 0 : 1;
  }
  const repo = resolve(value('--repo') ?? process.cwd());
  if (argv.includes('--remove')) {
    const after = argv.slice(argv.indexOf('--remove') + 1);
    const flag = after.findIndex((arg) => arg.startsWith('--'));
    const paths = flag === -1 ? after : after.slice(0, flag);
    const results = removeLanded({ repo, worktrees: paths });
    for (const result of results) {
      const stopped = result.stopped ? `  stopped ${result.stopped} process${result.stopped === 1 ? '' : 'es'}` : '';
      console.log(
        result.removed
          ? `REMOVED  ${result.path}${result.saved ? `  saved ${result.saved}` : ''}${stopped}`
          : `KEPT  ${result.path}  ${result.reason}${stopped}`
      );
    }
    return results.every((result) => result.removed) ? 0 : 1;
  }
  if (argv.includes('--drain')) {
    const interval = Number(value('--interval-hours'));
    const stamp = drainCleanup({ repo, intervalHours: Number.isFinite(interval) && interval > 0 ? interval : 1 });
    if (stamp) console.log(`drain started -> ${stamp}`);
    return 0;
  }
  if (argv.includes('--brief')) {
    let isAgy = false;
    if (argv.includes('--hook') && !process.stdin.isTTY) {
      try {
        const raw = JSON.parse(readFileSync(0, 'utf8') || '{}');
        isAgy = Boolean(raw.hookEventName || raw.conversationId);
      } catch {}
    }
    const notes = [];
    const line = brief({ repo });
    if (line) notes.push(line);
    const stamp = argv.includes('--auto') ? autoCleanup({ repo }) : null;
    if (stamp) {
      notes.push(
        `cleanup: removing in the background what nothing used for a day, as /cleanup does; its report goes to ${stamp}, and the line "auto cleanup: off" in ~/.claude/pstack-models.md turns this off.`
      );
    }
    if (isAgy) {
      console.log(JSON.stringify(notes.length ? { injectSteps: [{ systemMessage: { systemMessage: notes.join('\n') } }] } : {}));
    } else if (notes.length) {
      console.log(notes.join('\n'));
    }
    return 0;
  }
  const sessionsFile = value('--sessions');
  const sessions = sessionsFile ? JSON.parse(readFileSync(sessionsFile, 'utf8')) : [];
  const cleanLandedOnly = argv.includes('--clean-landed-only');
  const many = argv.includes('--repos');
  const targets = many ? checkoutsIn(resolve(value('--repos'))) : [repo];
  const results = [];
  let failed = false;
  for (const each of targets) {
    try {
      results.push(
        argv.includes('--delete')
          ? deleteSafe({ repo: each, sessions, cleanLandedOnly })
          : scan({ repo: each, sessions, sizes: !argv.includes('--no-sizes'), worktreesOnly: cleanLandedOnly })
      );
    } catch (error) {
      if (!many) throw error;
      failed = true;
      const message = String(error?.message ?? error).trim() || String(error);
      console.error(`scan.mjs: failed for ${each}: ${message}`);
      results.push({ error: message, items: [], main: each });
    }
  }
  if (argv.includes('--json')) console.log(JSON.stringify(many ? results : results[0], null, 2));
  else {
    console.log(
      results
        .map((result) => {
          const body = result.error ? `ERROR  ${result.error}` : render(result);
          return many ? `## ${result.main}\n${body}` : body;
        })
        .join('\n\n')
    );
  }
  return failed ? 1 : 0;
}

// exitCode instead of exit, so a long report piped elsewhere finishes writing.
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
