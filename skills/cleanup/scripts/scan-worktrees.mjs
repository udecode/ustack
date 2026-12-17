import { existsSync, readdirSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import process from 'node:process';

import { cacheMtime, cacheRows, classifyCache, findCaches, heldCaches } from './scan-caches.mjs';
import {
  AUTO_LOCK_RE,
  HOUR,
  OVERFLOW,
  UNMERGED,
  adminDir,
  adminMtime,
  agentRoots,
  checkoutOf,
  configDir,
  holdsFiles,
  listWorktrees,
  nestedIn,
  newestMtime,
  real,
  remoteDefault,
  runRoot,
  statOrNull,
  t3WorktreesRoot,
  unlinked,
  within,
} from './scan-common.mjs';
import {
  commitsAheadOf,
  companionCleanAndLanded,
  compareWithCheckout,
  ignoredWork,
  isUnmerged,
  nestedRepos,
  removeFolder,
  saveWork,
  statusEntries,
  unlandedCommits,
  unreachedCommits,
  writtenSince,
} from './scan-git.mjs';
import { processCwds, processesIn, stopProcesses } from './scan-processes.mjs';
import { codexCwds, loadT3Threads, sessionFor, t3StateFor, transcriptMtime } from './scan-sessions.mjs';

export function usageVerdict(facts) {
  if (facts.locked !== null && !(AUTO_LOCK_RE.test(facts.locked) && facts.hoursQuiet >= 24)) {
    return ['keep', `locked: ${facts.locked || 'no reason given'}`];
  }
  if (facts.missing) return ['safe', "its folder is gone, so only git's record of it goes"];
  if (facts.t3Keep) return ['keep', facts.t3Keep];
  if (facts.invoking) return ['keep', 'this scan runs in it'];
  if (facts.processes === null) return ['keep', 'lsof could not list the processes working in it'];
  if (facts.processes > 0) return ['keep', `${facts.processes} running processes work in it`];
  if (facts.session?.state) return ['keep', `session "${facts.session.title}" is ${facts.session.state}`];
  if (facts.codex === null) return ['keep', 'a Codex chat written in the last day could not be read'];
  if (facts.codex > 0) return ['keep', 'a Codex chat worked in it in the last day'];
  if (!facts.agentMade) return ['ask', 'it sits outside the folders agents make worktrees in'];
  if (facts.nested) return ['ask', `another worktree lives inside it: ${facts.nested}`];
  if (facts.unlinked) {
    return facts.empty
      ? ['safe', 'git lost its link to it and it holds no files']
      : ['ask', 'git lost its link to it, so the scan cannot read the files in it'];
  }
  return null;
}

export const unreachedReason = (count) =>
  count === null
    ? 'git could not list the commits its HEAD history keeps'
    : `${count} ${count === 1 ? 'commit' : 'commits'} that no branch, tag or remote reaches, kept only by its HEAD history, with changes the checkout lacks; save them with git branch <name> <sha>`;

const ignoredAsk = ({ overflow, unique }) => {
  if (overflow) return ['ask', OVERFLOW];
  return unique.length > 0 ? ['ask', `${unique.length} ignored files the checkout lacks, such as ${unique[0]}`] : null;
};

function cleanupVerdict(facts) {
  if (facts.heldCaches === null) return ['keep', 'lsof could not tell whether a server holds a cache inside it'];
  if (facts.heldCaches > 0) return ['keep', 'a running server holds a cache inside it'];
  if (facts.repos > 0) return ['ask', `${facts.repos} submodules or nested repositories inside it`];
  if (facts.unmerged > 0) return ['ask', UNMERGED];
  if (facts.ignored.overflow) return ['ask', OVERFLOW];
  if (facts.unreached === null) return ['ask', unreachedReason(null)];
  if (facts.cleanLanded) {
    if (facts.inT3) {
      if (facts.t3?.archived) {
        return ['safe', 'T3 thread is archived and worktree is clean and landed'];
      }
      if (!facts.t3?.matched) {
        return ['safe', 'no active thread or process and worktree is clean and landed'];
      }
      if (facts.t3?.ephemeral) {
        if (facts.hoursQuiet < 1) {
          return ['keep', 'delegated T3 worktree was active in the last hour'];
        }
        if (facts.hoursWritten < 1) {
          return ['keep', 'a file it has not committed changed in the last hour'];
        }
        return ['safe', 'delegated T3 thread is settled and worktree is clean, landed, and quiet for an hour'];
      }
      if (facts.hoursQuiet < 24) {
        return ['keep', 'T3 thread is settled and active in the last day'];
      }
      if (facts.hoursWritten < 24) {
        return ['keep', 'a file it has not committed changed in the last day'];
      }
      return ['safe', 'T3 thread is settled and worktree is clean, landed, and quiet for a day'];
    }
    if (!facts.isLocalCi && !facts.session && facts.hasRemoteBase && facts.hoursQuiet >= 0.5 && facts.hoursWritten >= 0.5) {
      return ['safe', 'no active session or process and worktree is clean and landed'];
    }
  }
  if (facts.isLocalCi) {
    return ['keep', 'persistent local-ci daemon worktree'];
  }
  if (!facts.inT3 && facts.session?.archived) {
    return ['safe', 'every session that used it is archived'];
  }
  if (facts.hoursQuiet < 24) {
    if (facts.inT3 && !facts.cleanLanded) {
      if (facts.dirty > 0) return ['keep', 'worktree has uncommitted changes'];
      if (facts.unmergedAhead !== 0) return ['keep', 'worktree has unmerged commits'];
    }
    return ['keep', 'it or a session transcript naming it changed in the last day'];
  }
  if (facts.hoursWritten < 24) return ['keep', 'a file it has not committed changed in the last day'];
  return [
    'safe',
    facts.t3?.archived ? 'every session that used it is archived' : 'nothing wrote it or a session transcript naming it for a day',
  ];
}

function landedVerdict(facts) {
  if (facts.heldCaches === null) return ['keep', 'lsof could not tell whether a server holds a cache inside it'];
  if (facts.heldCaches > 0) return ['keep', 'a running server holds a cache inside it'];
  if (facts.repos > 0) return ['ask', `${facts.repos} submodules or nested repositories inside it`];
  if (facts.staged > 0) return ['ask', `${facts.staged} staged changes that differ from its files`];
  if (facts.unlanded > 0) return ['ask', `${facts.unlanded} uncommitted changes the checkout does not hold`];
  const ignored = ignoredAsk(facts.ignored);
  if (ignored) return ignored;
  if (facts.unreached !== 0) return ['ask', unreachedReason(facts.unreached)];
  return ['safe', facts.dirty > 0 ? 'the checkout holds its changes' : 'nothing uncommitted'];
}

export function usageFacts(main, entry, context) {
  const { path } = entry;
  const missing = !existsSync(path);
  const admin = missing ? null : adminDir(path);
  const inT3 = within(path, t3WorktreesRoot());
  const t3 = inT3 ? t3StateFor(path, context.t3Threads) : { archived: false, keep: null, lastActivityMs: 0, matched: false, settled: false };
  const changed = Math.max(
    transcriptMtime(path, context.projects),
    admin ? adminMtime(admin) : newestMtime([path]),
    t3.lastActivityMs ?? 0
  );
  const session = sessionFor(path, context.sessions) ?? (t3.archived ? { archived: true, state: null, title: 'archived T3 thread' } : null);
  return {
    inT3,
    isLocalCi: ['local-ci', 'local-ci-deploy', 'local-ci-ops'].includes(basename(path)),
    locked: 'locked' in entry ? entry.locked : null,
    missing,
    t3,
    t3Keep: t3.keep,
    unlinked: unlinked(entry),
    empty: unlinked(entry) && !holdsFiles(path),
    invoking: context.here.some((dir) => within(dir, path)),
    processes: context.cwds === null ? null : context.cwds.filter((cwd) => within(cwd, path)).length,
    session,
    codex: context.codex === null ? null : context.codex.filter((cwd) => within(cwd, path)).length,
    hoursQuiet: (context.now - changed) / HOUR,
    agentMade: agentRoots(main).some((root) => within(path, root)) || 'detached' in entry || /^refs\/heads\/(codex|claude)\//u.test(entry.branch ?? ''),
    nested: nestedIn(path, context.worktrees),
  };
}

function cleanupFacts(main, entry, context, usage) {
  const entries = statusEntries(entry.path);
  const cleanTree = entries.length === 0;
  const ignored = ignoredWork(main, entry.path, { root: runRoot(main), compare: false });
  const written = Math.max(ignored.newest, newestMtime(entries.map((each) => join(entry.path, each.file))));
  const remoteBase = remoteDefault(main);
  const baseRef = remoteBase ?? (usage.inT3 && usage.t3?.settled ? 'HEAD' : null);
  const unmergedAhead = baseRef ? commitsAheadOf(main, entry, baseRef) : null;
  const repos = nestedRepos(entry.path, entries);
  const unmerged = entries.filter(isUnmerged).length;
  const cleanLanded =
    cleanTree &&
    repos === 0 &&
    unmerged === 0 &&
    !ignored.overflow &&
    unmergedAhead === 0 &&
    companionCleanAndLanded(main, entry.path);
  return {
    cleanLanded,
    dirty: entries.length,
    hasRemoteBase: Boolean(remoteBase),
    heldCaches: heldCaches(entry.path, context.worktrees),
    hoursWritten: (context.now - written) / HOUR,
    ignored,
    repos,
    unmerged,
    unmergedAhead,
    unreached: unreachedCommits(main, entry),
  };
}

function contentFacts(main, entry, worktrees) {
  const listings = new Map();
  const root = runRoot(main);
  return {
    ...compareWithCheckout(main, entry.path, listings),
    heldCaches: heldCaches(entry.path, worktrees),
    ignored: ignoredWork(main, entry.path, { listings, root }),
    unreached: unlandedCommits(main, entry, root === null),
  };
}

export function judgeWorktree(main, entry, context) {
  const usage = usageFacts(main, entry, context);
  const early = usageVerdict(usage);
  if (early) return { cleanLanded: false, verdict: early };
  const cleanup = cleanupFacts(main, entry, context, usage);
  return { cleanLanded: cleanup.cleanLanded, verdict: cleanupVerdict({ ...usage, ...cleanup }) };
}

export function contextFor(repo, main, sessions, now, { t3Threads: cachedT3, worktrees: cachedWorktrees } = {}) {
  const projects = join(configDir(), 'projects');
  const worktrees = cachedWorktrees ?? listWorktrees(main);
  const t3Root = t3WorktreesRoot();
  const hasT3 = worktrees.some((entry) => within(entry.path, t3Root));
  const t3Threads = cachedT3 !== undefined ? cachedT3 : hasT3 ? loadT3Threads(main) : null;
  return {
    codex: codexCwds(now),
    cwds: processCwds(worktrees),
    here: [real(repo), real(process.cwd())],
    now,
    projects,
    sessions,
    t3Threads,
    worktrees,
  };
}

const usageNow = (main, entry, context) =>
  usageVerdict(usageFacts(main, entry, { ...context, cwds: processCwds(context.worktrees) }));

export function rejudgeWorktree(repo, main, sessions, path, cached, { cleanLandedOnly = false } = {}) {
  const context = contextFor(repo, main, sessions, Date.now(), cached);
  const entry = context.worktrees.find((each) => each.path === path);
  if (!entry) return ['ask', 'git no longer lists it'];
  const { cleanLanded, verdict } = judgeWorktree(main, entry, context);
  if (verdict[0] !== 'safe') return verdict;
  if (cleanLandedOnly && !cleanLanded) return ['keep', 'worktree is no longer clean and landed'];
  return usageNow(main, entry, context) ?? verdict;
}

function removalRefusal(main, listed, path) {
  const entry = listed.find((each) => each.path === path);
  if (!entry) return 'git does not list it as a linked worktree';
  if ('locked' in entry) return `locked: ${entry.locked || 'no reason given'}`;
  if (!agentRoots(main).some((root) => within(path, root))) return 'it sits outside the folders agents make worktrees in';
  const nested = nestedIn(path, listed);
  if (nested) return `another worktree lives inside it: ${nested}`;
  if (within(real(process.cwd()), path)) return 'this command runs in it';
  if (unlinked(entry) && holdsFiles(path)) return 'git lost its link to it, so it cannot save the files in it';
  if (unreachedCommits(main, entry) === null) return unreachedReason(null);
  if (!unlinked(entry) && ignoredWork(main, path, { root: runRoot(main), compare: false }).overflow) return OVERFLOW;
  if (!unlinked(entry) && statusEntries(path).some(isUnmerged)) return UNMERGED;
  return null;
}

export function removeLanded({ repo, worktrees }) {
  const main = checkoutOf(repo);
  const listed = listWorktrees(main);
  return worktrees.map((given) => {
    const path = real(given);
    const refusal = removalRefusal(main, listed, path);
    if (refusal) return { path, removed: false, reason: refusal };
    const pids = processesIn(path);
    if (pids === null) return { path, removed: false, reason: 'lsof could not list the processes working in it' };
    stopProcesses(pids);
    const item = { kind: 'worktree', path, unlinked: unlinked(listed.find((each) => each.path === path)) };
    try {
      const started = Date.now();
      saveWork(main, item, listed.find((each) => each.path === path));
      const after = processesIn(path);
      const busy =
        after === null
          ? 'lsof could not list the processes working in it'
          : after.length > 0
            ? `${after.length} processes started in it during the save`
            : writtenSince(main, item, started)
              ? 'something wrote it during the save'
              : null;
      if (busy) {
        if (item.saved) rmSync(item.saved, { force: true, recursive: true });
        return { path, removed: false, reason: busy, stopped: pids.length };
      }
      removeFolder(main, item);
      return { path, removed: true, saved: item.saved ?? null, stopped: pids.length };
    } catch (error) {
      return { path, removed: false, reason: `removal failed: ${String(error.stderr ?? error.message).trim()}`, stopped: pids.length };
    }
  });
}

export function landed({ worktree }) {
  const path = real(worktree);
  const main = checkoutOf(path);
  const worktrees = listWorktrees(main);
  const entry = worktrees.find((each) => each.path === path);
  if (!entry) return ['ask', 'git lists no such worktree of the checkout'];
  const nested = nestedIn(path, worktrees);
  if (nested) return ['ask', `another worktree lives inside it: ${nested}`];
  return landedVerdict(contentFacts(main, entry, worktrees));
}

// A folder that is itself a linked worktree holds a .git file, not a folder.
export function checkoutsIn(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && statOrNull(join(dir, entry.name, '.git'))?.isDirectory())
    .map((entry) => real(join(dir, entry.name)))
    .filter((main) => {
      try {
        return listWorktrees(main).length > 0;
      } catch {
        return false;
      }
    });
}

export function brief({ repo, now = Date.now(), days = 3 }) {
  const main = checkoutOf(repo);
  const stale = (mtime) => now - mtime > days * 24 * HOUR;
  const roots = agentRoots(main);
  const worktrees = listWorktrees(main);
  const idle = worktrees.filter((entry) => {
    const admin = !('locked' in entry) && existsSync(entry.path) && roots.some((root) => within(entry.path, root)) ? adminDir(entry.path) : null;
    return admin && stale(adminMtime(admin));
  }).length;
  const caches = findCaches(main, 3, worktrees)
    .flatMap(cacheRows)
    .filter((path) => {
      const mtime = cacheMtime(path);
      return (
        stale(mtime) &&
        classifyCache({ path, inMain: true, held: false, production: existsSync(join(path, 'BUILD_ID')), hoursIdle: (now - mtime) / HOUR })[0] ===
          'safe'
      );
    }).length;
  if (idle + caches === 0) return '';
  return `cleanup: ${idle} worktrees and ${caches} Next cache folders here show no git or cache writes for ${days} days; /cleanup removes the ones nothing uses and lists the rest.`;
}
