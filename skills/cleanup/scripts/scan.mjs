#!/usr/bin/env node
// Judges linked worktrees, Next.js caches, artifact runs, and local Postgres DBs as safe, ask, or keep.
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { databaseItems, dropDatabase } from './databases.mjs';
import { cacheFacts, cacheRows, classifyCache, findCaches } from './scan-caches.mjs';
import {
  ARTIFACT_BUDGET_BYTES, ARTIFACT_BUDGET_TARGET_BYTES, AUTO_LOCK_RE, HOUR,
  checkoutOf, cleanupDir, commonDir, configDir, fastRm, firstLineError, gib, git,
  isMainModule, listWorktrees, plural, sizeOf, statOrNull, t3WorktreesRoot, unlinked, within,
} from './scan-common.mjs';
import { dropStaleSaves, pruneCompanionWorktrees, pruneMergedBranches, removeFolder, saveName, savePatch, saveWork, writtenSince } from './scan-git.mjs';
import {
  filterActiveWorktreeCwds, findRunawayWorktreeProcesses, isDetachedWorktreeDaemon, parsePsElapsedSeconds,
  processCwds, processMetaByPid, processesIn, reapRunawayWorktreeProcesses, stopProcesses,
} from './scan-processes.mjs';
import { classifyRun, evaluateRuns, runBytes, runFacts, runFolders } from './scan-runs.mjs';
import { loadT3Threads } from './scan-sessions.mjs';
import { brief, checkoutsIn, contextFor, judgeWorktree, landed, rejudgeWorktree, removeLanded } from './scan-worktrees.mjs';

export {
  brief, checkoutsIn, classifyCache, classifyRun, filterActiveWorktreeCwds, findCaches, findRunawayWorktreeProcesses,
  isDetachedWorktreeDaemon, landed, parsePsElapsedSeconds, processCwds, pruneCompanionWorktrees, pruneMergedBranches,
  reapRunawayWorktreeProcesses, removeLanded,
};

export function scan({
  repo, sessions = [], sizes = true, now = Date.now(), worktreesOnly = false,
  artifactBudgetBytes = ARTIFACT_BUDGET_BYTES,
  artifactBudgetTargetBytes = Math.min(ARTIFACT_BUDGET_TARGET_BYTES, artifactBudgetBytes),
}) {
  const main = checkoutOf(repo);
  const context = contextFor(repo, main, sessions, now);
  const items = [];
  for (const entry of context.worktrees) {
    try {
      const { cleanLanded, verdict: [verdict, reason] } = judgeWorktree(main, entry, context);
      items.push({ kind: 'worktree', path: entry.path, verdict, reason, cleanLanded, bytes: sizes && existsSync(entry.path) ? sizeOf(entry.path) : null, unlinked: unlinked(entry) });
    } catch (error) {
      if (error?.code === 'ENOENT' || !existsSync(entry.path)) continue;
      throw error;
    }
  }
  if (worktreesOnly) return { main, items };
  const goes = new Set(items.filter((i) => i.kind === 'worktree' && i.verdict === 'safe').map((i) => i.path));
  const keptWorktrees = context.worktrees.filter((e) => existsSync(e.path) && !goes.has(e.path)).map((e) => e.path);
  items.push(...evaluateRuns(main, keptWorktrees, context, now, { sizes, artifactBudgetBytes, artifactBudgetTargetBytes }));
  const caches = new Map([main, ...keptWorktrees].flatMap((root) => findCaches(root, 3, context.worktrees).flatMap(cacheRows).map((p) => [p, root === main])));
  for (const [p, inMain] of caches) {
    const [verdict, reason] = classifyCache(cacheFacts(p, now, inMain));
    items.push({ kind: 'cache', path: p, inMain, verdict, reason, bytes: sizes ? sizeOf(p) : null });
  }
  items.push(...databaseItems({ main, worktrees: context.worktrees, now }));
  return { main, items };
}

const markRecheckError = (item, error) => {
  const vanished = error?.code === 'ENOENT' || !existsSync(item.path);
  Object.assign(item, { verdict: vanished ? 'keep' : 'ask', reason: vanished ? 'kept at removal: already vanished' : `recheck failed: ${firstLineError(error)}` });
};

const keepAfterSave = (item, verdict, reason) => {
  if (item.saved && existsSync(item.path)) { rmSync(item.saved, { force: true, recursive: true }); item.saved = undefined; }
  Object.assign(item, { verdict, reason: `kept after saving: ${reason}` });
};

export function deleteSafe({
  repo, sessions = [], now = Date.now(), sizes = false, cleanLandedOnly = false,
  artifactBudgetBytes = ARTIFACT_BUDGET_BYTES,
  artifactBudgetTargetBytes = Math.min(ARTIFACT_BUDGET_TARGET_BYTES, artifactBudgetBytes),
}) {
  const { main, items } = scan({ repo, sessions, sizes: false, now, worktreesOnly: cleanLandedOnly, artifactBudgetBytes, artifactBudgetTargetBytes });
  const expired = dropStaleSaves(main, now);
  const removed = [];
  const worktrees = listWorktrees(main);
  const safeWorktrees = new Set(items.filter((e) => e.kind === 'worktree' && e.verdict === 'safe').map((e) => e.path));
  const keptWorktrees = worktrees.filter((e) => existsSync(e.path) && !safeWorktrees.has(e.path)).map((e) => e.path);
  const run = cleanLandedOnly ? null : runFolders(main, Date.now(), keptWorktrees);
  const t3Root = t3WorktreesRoot();
  const cached = { t3Threads: worktrees.some((e) => within(e.path, t3Root)) ? loadT3Threads(main) : null, worktrees };
  let cachedRunCtx = null;
  const runContext = () => (cachedRunCtx ??= { cwds: processCwds(worktrees), now: Date.now(), worktrees });
  let removedWorktrees = 0;

  for (const item of items.filter((e) => e.verdict === 'safe' && (!cleanLandedOnly || (e.kind === 'worktree' && e.cleanLanded)))) {
    if (item.kind === 'run') {
      let facts, verdict, reason, action;
      try {
        facts = runFacts({ checkout: item.checkout ?? main, path: item.path }, runContext(), run, { budgetEvict: Boolean(item.budgetEvict) });
        [verdict, reason, action] = classifyRun(facts) ?? ['keep', 'nothing left to remove'];
      } catch (error) { markRecheckError(item, error); continue; }
      if (verdict !== 'safe') { Object.assign(item, { verdict, reason: `kept at removal: ${reason}` }); continue; }
      Object.assign(item, { action, reason, bytes: sizes ? runBytes(item.path, action, facts.builds) : null });
      try {
        if (action === 'expire') item.patches = facts.repos.map((r) => savePatch(r, join(cleanupDir(main), `${saveName(r)}.patch`))).filter(Boolean);
        for (const p of action === 'strip' ? facts.builds : [item.path]) fastRm(p);
      } catch (error) { Object.assign(item, { verdict: 'ask', reason: `removal failed: ${firstLineError(error)}` }); continue; }
      removed.push(item);
      continue;
    }
    if (item.kind === 'database') {
      try {
        const kept = dropDatabase(item);
        if (kept) { Object.assign(item, { verdict: kept[0], reason: `kept at removal: ${kept[1]}` }); continue; }
      } catch (error) { Object.assign(item, { verdict: 'ask', reason: `drop failed: ${firstLineError(error)}` }); continue; }
      removed.push(item);
      continue;
    }
    item.bytes = sizes ? sizeOf(item.path) : null;
    let verdict, reason;
    try {
      [verdict, reason] = item.kind === 'cache'
        ? classifyCache(cacheFacts(item.path, Date.now(), item.inMain))
        : rejudgeWorktree(repo, main, sessions, item.path, cached, { cleanLandedOnly });
    } catch (error) { markRecheckError(item, error); continue; }
    if (verdict !== 'safe') { Object.assign(item, { verdict, reason: `kept at removal: ${reason}` }); continue; }
    try {
      if (item.kind === 'worktree') {
        const entry = worktrees.find((e) => e.path === item.path);
        const started = Date.now();
        saveWork(main, item, entry);
        const again = rejudgeWorktree(repo, main, sessions, item.path, cached, { cleanLandedOnly });
        const kept = again[0] !== 'safe' ? again : writtenSince(main, item, started) ? ['keep', 'something wrote it while the scan saved it'] : null;
        if (kept) { keepAfterSave(item, kept[0], kept[1]); continue; }
        if (entry && 'locked' in entry && AUTO_LOCK_RE.test(entry.locked ?? '')) git(main, ['worktree', 'unlock', item.path]);
        const livePids = processesIn(item.path);
        if (livePids === null) { keepAfterSave(item, 'keep', 'lsof could not list the processes working in it'); continue; }
        if (livePids.length > 0) {
          const meta = processMetaByPid(livePids);
          const realPids = livePids.filter((pid) => !isDetachedWorktreeDaemon(meta.get(pid)));
          if (realPids.length > 0) { keepAfterSave(item, 'keep', `${realPids.length} running processes work in it`); continue; }
          stopProcesses(livePids);
        }
      }
      removeFolder(main, item, { prune: false });
      if (item.kind === 'worktree') removedWorktrees += 1;
    } catch (error) { Object.assign(item, { verdict: 'ask', reason: `removal failed: ${firstLineError(error)}` }); continue; }
    removed.push(item);
  }
  if (removedWorktrees > 0) git(main, ['worktree', 'prune']);
  return { main, items, removed, expired, prunedCompanionWorktrees: pruneCompanionWorktrees(main), prunedBranches: pruneMergedBranches(main), reapedRunaways: reapRunawayWorktreeProcesses(main) };
}

function spawnSelf(cwd, stamp, args) {
  const out = openSync(stamp, 'a');
  spawn(process.execPath, [fileURLToPath(import.meta.url), ...args], { cwd, detached: true, stdio: ['ignore', out, out] }).unref();
  closeSync(out);
}

function runScheduledCleanup({ repo, now, intervalHours, stampName, start }) {
  const sheet = join(configDir(), 'pstack-models.md');
  if (existsSync(sheet) && /^auto cleanup:\s*off\s*$/imu.test(readFileSync(sheet, 'utf8'))) return null;
  const stamp = join(commonDir(repo), 'cleanup', stampName);
  if (now - (statOrNull(stamp)?.mtimeMs ?? 0) < intervalHours * HOUR) return null;
  mkdirSync(dirname(stamp), { recursive: true });
  writeFileSync(stamp, `started ${new Date(now).toISOString()}\n`);
  start(repo, stamp);
  return stamp;
}

export const autoCleanup = ({ repo, now = Date.now(), start = (r, s) => spawnSelf(r, s, ['--delete', '--repo', r]) }) =>
  runScheduledCleanup({ repo, now, intervalHours: 24, stampName: 'last-run', start });

export const drainCleanup = ({ repo, now = Date.now(), intervalHours = 1, start = (r, s) => { const m = checkoutOf(r); spawnSelf(m, s, ['--delete', '--clean-landed-only', '--repo', m]); } }) =>
  runScheduledCleanup({ repo, now, intervalHours, stampName: 'last-drain', start });

function render({ items, removed, expired, prunedCompanionWorktrees = 0, prunedBranches = null, reapedRunaways = [] }) {
  const order = { ask: 0, keep: 2, safe: 1 };
  const lines = [...items]
    .sort((a, b) => order[a.verdict] - order[b.verdict] || (b.bytes ?? 0) - (a.bytes ?? 0))
    .map((i) => [i.verdict.toUpperCase().padEnd(4), gib(i.bytes).padStart(7), i.kind.padEnd(8), i.path, i.reason, ...(i.saved ? [`saved ${i.saved}`] : [])].join('  '));
  const outermost = items.filter((i) => !items.some((o) => o !== i && o.bytes !== null && within(i.path, o.path)));
  const total = (v) => {
    const group = items.filter((i) => i.verdict === v);
    const sized = outermost.filter((i) => i.verdict === v && i.bytes !== null);
    return sized.length === 0 ? `${group.length}` : `${group.length} (${gib(sized.reduce((s, i) => s + i.bytes, 0))})`;
  };
  lines.push('', `safe ${total('safe')}, ask ${total('ask')}, keep ${total('keep')}`);
  if (removed) {
    const sized = removed.filter((i) => i.bytes !== null);
    lines.push(sized.length > 0 ? `removed ${removed.length} items, ${gib(sized.reduce((s, i) => s + i.bytes, 0))} by du, which counts shared hard links and APFS clones again` : `removed ${removed.length} items`);
  }
  const saved = (removed ?? []).filter((i) => i.saved);
  if (saved.length > 0) lines.push(`saved what ${saved.length} worktrees alone held, one folder each, in ${dirname(saved[0].saved)}`);
  const clones = (removed ?? []).flatMap((i) => i.patches ?? []);
  if (clones.length > 0) lines.push(`saved the uncommitted changes of ${clones.length} clones as patches in ${dirname(clones[0])}`);
  if (expired?.length > 0) lines.push(`deleted ${expired.length} saves written more than a week ago, ${gib(expired.reduce((s, i) => s + (i.bytes ?? 0), 0))}, from ${dirname(expired[0].path)}`);
  if (prunedCompanionWorktrees > 0) lines.push(`pruned ${plural(prunedCompanionWorktrees, 'orphaned companion worktree record')}`);
  if (prunedBranches?.total > 0) lines.push(`deleted ${plural(prunedBranches.total, 'merged unattached local branch', 'merged unattached local branches')} (${prunedBranches.public} public, ${prunedBranches.companion} companion)`);
  if (reapedRunaways?.length > 0) lines.push(`reaped ${plural(reapedRunaways.length, 'runaway worktree process', 'runaway worktree processes')} (>1h, >=20% CPU)`);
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
  if (argv.includes('--help') || argv.includes('-h')) { console.log(USAGE); return 0; }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('-')) continue;
    if (VALUE_FLAGS.has(arg)) i += 1;
    else if (!BOOL_FLAGS.has(arg)) { console.error(`scan.mjs: unknown flag: ${arg}\n${USAGE}`); return 2; }
  }
  const value = (flag) => { const at = argv.indexOf(flag); return at === -1 ? undefined : argv[at + 1]; };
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
    const results = removeLanded({ repo, worktrees: flag === -1 ? after : after.slice(0, flag) });
    for (const r of results) {
      const stopped = r.stopped ? `  stopped ${plural(r.stopped, 'process', 'processes')}` : '';
      console.log(r.removed ? `REMOVED  ${r.path}${r.saved ? `  saved ${r.saved}` : ''}${stopped}` : `KEPT  ${r.path}  ${r.reason}${stopped}`);
    }
    return results.every((r) => r.removed) ? 0 : 1;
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
      try { const raw = JSON.parse(readFileSync(0, 'utf8') || '{}'); isAgy = Boolean(raw.hookEventName || raw.conversationId); } catch {}
    }
    const notes = [];
    const line = brief({ repo });
    if (line) notes.push(line);
    const stamp = argv.includes('--auto') ? autoCleanup({ repo }) : null;
    if (stamp) notes.push(`cleanup: removing in the background what nothing used for a day, as /cleanup does; its report goes to ${stamp}, and the line "auto cleanup: off" in ~/.claude/pstack-models.md turns this off.`);
    if (isAgy) console.log(JSON.stringify(notes.length ? { injectSteps: [{ systemMessage: { systemMessage: notes.join('\n') } }] } : {}));
    else if (notes.length) console.log(notes.join('\n'));
    return 0;
  }
  const sessions = value('--sessions') ? JSON.parse(readFileSync(value('--sessions'), 'utf8')) : [];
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
  console.log(
    argv.includes('--json')
      ? JSON.stringify(many ? results : results[0], null, 2)
      : results.map((r) => { const body = r.error ? `ERROR  ${r.error}` : render(r); return many ? `## ${r.main}\n${body}` : body; }).join('\n\n')
  );
  return failed ? 1 : 0;
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
