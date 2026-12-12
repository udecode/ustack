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
//
// --sessions takes a JSON array of sessions, each with cwd, isRunning, pinned
// and title. Only a running or pinned session, a running process, or a write
// in the last day to the worktree or to a session transcript naming it keeps
// a worktree, except that an archived session's worktree or a clean, landed
// worktree (0 uncommitted/unique-ignored changes and 0 unmerged commits) with
// no active thread or process does not wait the day.
// A Codex rollout under $CODEX_HOME/sessions/ written in the last day keeps the
// worktree its chat works in, and one the scan cannot read keeps them all.
// Worktrees under ~/.t3/worktrees/ stay kept while their T3 thread is running,
// pinned, unsettled, or unreadable; archived, deleted, or orphaned ones that
// are clean and already landed on origin/HEAD classify safe with 0h quiet TTL,
// while settled-but-unarchived ones wait a 24h quiet window across git writes,
// transcripts, and T3 updatedAt/settledAt/lastVisitedAt, and dirty or unmerged
// ones stay kept during the quiet window.
// A write to the worktree is one git records or one to a file it has not
// committed, other than an ignored file an install or build recreates or, in a
// pstack project, one outside <plans>/artifacts/. Holding uncommitted changes
// does not keep a worktree, and neither does holding commits that no branch,
// tag or remote reaches, which only its HEAD history keeps, or ignored files.
// --delete measures each safe item, judges it again, checks the running
// processes once more and saves what a worktree alone holds to a folder of its
// own under the git folder's cleanup/: changes.patch for its uncommitted
// changes when the checkout lacks any, staged.patch for its staged changes
// when a staged version differs from its file, commits.bundle for the
// unreached commits, ignored/ for each ignored file the checkout lacks or
// holds with other content, and a file named worktree with its path, branch
// and HEAD. A worktree whose folder is gone or lost its .git file still gets
// its bundle, from git's record of it. It removes the worktree only when
// judging it once more still finds it safe and nothing wrote it during the
// save. Like --landed, it skips ignored files an install or build recreates
// and, in a pstack project, those outside <plans>/artifacts/. It deletes each
// save in cleanup/ two days after it was last written, and keeps the last-run
// report.
// The scan asks about a worktree whose commits git cannot list, whose index
// holds an unresolved merge or that has more than IGNORED_LIMIT ignored files
// to compare.
// In a pstack project, whose .agents/pstack.json names its plans directory,
// --landed counts only ignored files under <plans>/artifacts/, because there
// every other ignored file is build output or a copy of the checkout's, and
// one there counts as held once the checkout has that path, because the
// landing merge never overwrites the checkout's copy. It also skips commits
// only HEAD's reflog reaches, which land.mjs's squash leaves behind. When its
// config names a `companion` and a worktree holds `companion.dir`, removing
// that worktree first runs `companion.detach` in it, which saves the
// companion repository's uncommitted work there; a failed detach keeps it.
// --repos runs the scan, or --delete, on each checkout directly in a folder
// that has linked worktrees.
// It also judges the databases of each local Postgres server in Docker that an
// env file of a checkout points at, as databases.mjs says, and --delete drops
// the safe ones.
// In a pstack project the scan also judges each run folder in
// <plans>/artifacts/ (or each YYYY-MM-DD subfolder of a dated container such as
// local-ci, leaving loose sibling files and active plate-local-ci state/red
// evidence alone), and in any checkout each folder in an ignored .tmp/:
// --delete strips its installs and builds once nothing wrote it for a day and
// deletes it once nothing wrote it for a week, unless the ledger, a decision
// log changed that week, or active plate-local-ci state names it or a clone in
// it holds commits no remote has or git cannot list its commits.
// Before deleting it, --delete saves each clone's uncommitted changes as a
// patch, as it does for a worktree.
// --brief prints one line, or nothing, counting the unlocked agent worktrees and
// the checkout caches cleanup could remove that show no git or cache writes for
// three days. With --auto it also starts --delete in the background when the
// clone's last one started over a day ago, unless the user's pstack models
// sheet holds the line `auto cleanup: off`; git's cleanup/last-run file
// records the start and holds the run's report. --landed exits 0 only when
// every change and ignored file of one worktree is committed where a branch,
// tag or remote reaches it, recreated by an install or build, or in the
// checkout, where a tracked edit also counts once the checkout's copy holds its
// hunks.
// --remove takes worktrees whose work the caller knows landed and judges none of
// them: it stops each process working in one, saves what that worktree alone
// holds as --delete does, and removes it. It keeps a worktree git does not
// list, a locked one, one outside the folders agents make worktrees in, one
// holding another worktree, the one it runs in, one that lost its .git file
// while holding files, one whose commits git cannot list, one with more than
// IGNORED_LIMIT ignored files to compare, one with an unresolved merge, one
// whose processes lsof cannot list, one whose save fails, one a process starts
// in or something writes during the save and one git refuses to remove, and
// exits 1 when it keeps any.
import { execFileSync, execSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import { databaseItems, dropDatabase } from './databases.mjs';

const HOUR = 3_600_000;
const WEEK = 7 * 24;
const RUN_RETENTION_HOURS = 3 * 24;
const LOCAL_CI_RETENTION_HOURS = 2 * 24;
const ARTIFACT_BUDGET_BYTES = 400 * 1024 * 1024;
const ARTIFACT_BUDGET_TARGET_BYTES = 300 * 1024 * 1024;
const BUILD_OUTPUT = /^\.next(-plite)?$/u;
const BUILD_PARTS = ['dev', 'cache'];
const PORT_CACHE = /^\.next(-plite)?-\d+$/u;
const CACHE = /^\.next(-|$)/u;
const SKIP_DIRS = new Set(['node_modules', '.git', '.claude', '.turbo']);
const RECREATED = new Set(['node_modules', '.turbo', '.DS_Store']);
const PACKAGE_OUTPUT = new Set(['dist', 'build', 'out', 'coverage', '.cache', '.vite', '.vite-temp', '.swc']);
const IGNORED_LIMIT = 20_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

const git = (cwd, args) =>
  execFileSync('git', ['--no-optional-locks', ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: Number.POSITIVE_INFINITY,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).replace(/\n+$/u, '');

const resolves = (cwd, ref) => {
  try {
    git(cwd, ['rev-parse', '--verify', '--quiet', ref]);
    return true;
  } catch {
    return false;
  }
};

const real = (path) => (existsSync(path) ? realpathSync.native(path) : resolve(path));
const within = (path, root) => path === root || path.startsWith(root + sep);
const statOrNull = (path) => {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
};
const newestMtime = (paths) => Math.max(0, ...paths.map(statOrNull).filter(Boolean).map((stat) => stat.mtimeMs));
const newestChange = (paths) => Math.max(0, ...paths.map(statOrNull).filter(Boolean).map((stat) => Math.max(stat.mtimeMs, stat.ctimeMs)));
const entriesOf = (dir) => {
  try {
    return readdirSync(dir).map((name) => join(dir, name));
  } catch {
    return [];
  }
};
// git gc's reflog expire rewrites the logs/HEAD of every worktree at once, so
// the clock reads the time of its newest entry rather than the file's.
function reflogTime(admin) {
  try {
    const last = readFileSync(join(admin, 'logs', 'HEAD'), 'utf8').trimEnd().split('\n').at(-1);
    return Number(/> (\d+) [+-]\d{4}(\t|$)/u.exec(last)?.[1] ?? 0) * 1000;
  } catch {
    return 0;
  }
}
const adminMtime = (admin) => Math.max(newestMtime([join(admin, 'index'), join(admin, 'HEAD')]), reflogTime(admin));
// A symlink, such as a linked node_modules, holds no work, and removal deletes
// only the link.
const holdsFiles = (path) => readdirSync(path, { withFileTypes: true }).some((entry) => entry.isFile() || (entry.isDirectory() && holdsFiles(join(path, entry.name))));
// git marks a worktree prunable once its folder lost the .git link, and a git
// command run there reads whichever repository encloses the folder instead.
const unlinked = (entry) => 'prunable' in entry && existsSync(entry.path);

function cwdProcesses() {
  try {
    const out = execFileSync('lsof', ['-a', '-d', 'cwd', '-Fpn'], { encoding: 'utf8', maxBuffer: Number.POSITIVE_INFINITY, stdio: ['ignore', 'pipe', 'ignore'] });
    const found = [];
    let pid = null;
    for (const line of out.split('\n')) {
      if (line.startsWith('p')) pid = Number(line.slice(1));
      if (line.startsWith('n')) found.push({ pid, cwd: line.slice(1) });
    }
    return found;
  } catch {
    return null;
  }
}

const TURBO_BIN_RE = /(?:^|\/)turbo(?:\.exe)?$/u;
const NEXT_DETACHED_FLUSH_RE = /next\/dist\/telemetry\/detached-flush\.js(?:\s|$)/u;

function isTurboDaemonCommand(command) {
  const tokens = command.trim().split(/\s+/u).filter(Boolean);
  if (tokens.length < 2) return false;
  let binIdx = 0;
  if (/(?:^|\/)(?:env|node|bun)$/u.test(tokens[0])) binIdx = 1;
  if (!tokens[binIdx] || !TURBO_BIN_RE.test(tokens[binIdx])) return false;
  const rest = tokens.slice(binIdx + 1);
  if (rest.includes('--no-daemon')) return false;
  const firstPositional = rest.find((arg) => !arg.startsWith('-'));
  return firstPositional === 'daemon';
}

export function isDetachedWorktreeDaemon(proc) {
  if (Number(proc?.ppid) !== 1 || typeof proc?.command !== 'string') {
    return false;
  }
  return (
    NEXT_DETACHED_FLUSH_RE.test(proc.command) ||
    isTurboDaemonCommand(proc.command)
  );
}

function processMetaByPid(pids) {
  const unique = [...new Set(pids.filter((pid) => Number.isInteger(pid) && pid > 0))];
  const byPid = new Map();
  if (unique.length === 0) return byPid;
  const res = spawnSync('ps', ['-ww', '-o', 'pid=,ppid=,command=', '-p', unique.join(',')], {
    encoding: 'utf8',
    maxBuffer: 16 << 20,
    timeout: 5000,
  });
  if (!res.stdout) return byPid;
  for (const line of res.stdout.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/u);
    if (!m) continue;
    byPid.set(Number(m[1]), { command: m[3], pid: Number(m[1]), ppid: Number(m[2]) });
  }
  return byPid;
}

export function filterActiveWorktreeCwds(rows, worktrees, metaByPid = null) {
  if (!rows) return null;
  const wtPaths = worktrees.map((entry) => entry.path);
  const candidatePids = [];
  for (const row of rows) {
    if (!row?.cwd || !row?.pid) continue;
    const resolved = real(row.cwd);
    if (wtPaths.some((wt) => within(resolved, wt))) candidatePids.push(row.pid);
  }
  const meta = metaByPid ?? processMetaByPid(candidatePids);
  return rows
    .filter((row) => !isDetachedWorktreeDaemon(meta.get(row.pid)))
    .map((row) => row.cwd);
}

export function processCwds(worktrees = null) {
  const rows = cwdProcesses();
  if (!rows) return null;
  return worktrees ? filterActiveWorktreeCwds(rows, worktrees) : rows.map((each) => each.cwd);
}

// lsof exits 1 with nothing on stderr when no process has any of the files open.
function held(files) {
  const existing = files.filter(existsSync);
  if (existing.length === 0) return false;
  try {
    execFileSync('lsof', ['-t', ...existing], { stdio: ['ignore', 'ignore', 'pipe'] });
    return true;
  } catch (error) {
    if (error.status !== 1 || String(error.stderr ?? '').trim()) return null;
    return false;
  }
}

const AUTO_LOCK_RE = /^(?:scan\.mjs --landed kept worktree:|ASK\s)/u;

function usageVerdict(facts) {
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
  if (facts.unlinked) return facts.empty ? ['safe', 'git lost its link to it and it holds no files'] : ['ask', 'git lost its link to it, so the scan cannot read the files in it'];
  return null;
}

const unreachedReason = (count) =>
  count === null ? 'git could not list the commits its HEAD history keeps' : `${count} ${count === 1 ? 'commit' : 'commits'} that no branch, tag or remote reaches, kept only by its HEAD history, with changes the checkout lacks; save them with git branch <name> <sha>`;

const OVERFLOW = `more than ${IGNORED_LIMIT} ignored files to compare with the checkout`;
const UNMERGED = 'an unresolved merge, whose index stages a patch cannot save';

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
  return ['safe', facts.t3?.archived ? 'every session that used it is archived' : 'nothing wrote it or a session transcript naming it for a day'];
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

export function classifyCache(facts) {
  if (facts.held === null) return ['keep', 'lsof could not tell whether a server holds it'];
  if (facts.held) return ['keep', 'a running server holds its lock'];
  if (facts.inMain && isDevCache(facts.path) && facts.hoursIdle < WEEK) return ['keep', "the main checkout's next dev reads its cache back after a restart"];
  if (isBuildPart(facts.path)) return facts.hoursIdle < 24 ? ['keep', 'used in the last day'] : ['safe', 'next dev or next build recreates it, and nothing used it for a day'];
  if (facts.production && facts.hoursIdle < WEEK) return ['keep', 'a production build used this week, which next start may serve'];
  if (facts.hoursIdle < 1) return ['keep', 'written in the last hour'];
  return ['safe', 'no server holds it'];
}

function checkoutOf(repo) {
  return real(dirname(git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir'])));
}

function listWorktrees(main) {
  const entries = [];
  for (const block of git(main, ['worktree', 'list', '--porcelain']).split('\n\n')) {
    const fields = Object.fromEntries(
      block.split('\n').map((line) => {
        const space = line.indexOf(' ');
        return space === -1 ? [line, ''] : [line.slice(0, space), line.slice(space + 1)];
      })
    );
    if (fields.worktree) entries.push({ ...fields, path: real(fields.worktree) });
  }
  return entries.filter((entry) => entry.path !== main);
}

function adminDir(path) {
  const pointer = join(path, '.git');
  if (!existsSync(pointer) || statSync(pointer).isDirectory()) return null;
  const target = readFileSync(pointer, 'utf8').replace(/^gitdir: /u, '').trim();
  return isAbsolute(target) ? target : resolve(path, target);
}

// A case-insensitive disk opens foo.ts for Foo.ts, so presence is read from the
// folder listings, one path part at a time.
function spelledIn(root, rel, listings) {
  let dir = root;
  for (const part of rel.split('/')) {
    if (!listings.has(dir)) {
      try {
        listings.set(dir, new Set(readdirSync(dir)));
      } catch {
        listings.set(dir, new Set());
      }
    }
    if (!listings.get(dir).has(part)) return false;
    dir = join(dir, part);
  }
  return true;
}

function matchesCheckout(main, path, rel, listings) {
  const ours = spelledIn(path, rel, listings);
  const theirs = spelledIn(main, rel, listings);
  if (!ours || !theirs) return !ours && !theirs;
  const a = join(path, rel);
  const b = join(main, rel);
  if (within(real(b), path)) return false;
  const one = lstatSync(a);
  const two = lstatSync(b);
  if (one.isSymbolicLink() || two.isSymbolicLink()) return one.isSymbolicLink() && two.isSymbolicLink() && readlinkSync(a) === readlinkSync(b);
  if (!one.isFile() || !two.isFile()) return false;
  return (one.mode & 0o111) === (two.mode & 0o111) && one.size === two.size && readFileSync(a).equals(readFileSync(b));
}

function statusEntries(path) {
  const fields = git(path, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none']).split('\0');
  const entries = [];
  for (let at = 0; at < fields.length; at++) {
    if (!fields[at]) continue;
    const entry = { x: fields[at][0], y: fields[at][1], file: fields[at].slice(3) };
    if ('RC'.includes(entry.x) || 'RC'.includes(entry.y)) entry.from = fields[++at];
    entries.push(entry);
  }
  return entries;
}

const isUnmerged = (entry) => entry.x === 'U' || entry.y === 'U' || (entry.x === entry.y && 'AD'.includes(entry.x));

const nestedRepos = (path, entries) => entries.filter((entry) => existsSync(join(path, entry.file, '.git'))).length;

function checkoutHoldsHunks(main, path, entry) {
  if (!/^[ M]{2}$/u.test(entry.x + entry.y) || !statOrNull(join(main, entry.file))?.isFile()) return false;
  const scratch = mkdtempSync(join(tmpdir(), 'cleanup-merge-'));
  try {
    const base = join(scratch, 'base');
    writeFileSync(base, execFileSync('git', ['--no-optional-locks', 'show', `HEAD:${entry.file}`], { cwd: path, maxBuffer: Number.POSITIVE_INFINITY, stdio: ['ignore', 'pipe', 'ignore'] }));
    const ours = join(main, entry.file);
    const merged = execFileSync('git', ['merge-file', '-p', ours, base, join(path, entry.file)], { maxBuffer: Number.POSITIVE_INFINITY, stdio: ['ignore', 'pipe', 'ignore'] });
    return merged.equals(readFileSync(ours));
  } catch {
    return false;
  } finally {
    rmSync(scratch, { force: true, recursive: true });
  }
}

function compareWithCheckout(main, path, listings) {
  const entries = statusEntries(path);
  const repos = nestedRepos(path, entries);
  const staged = entries.filter((entry) => !' ?'.includes(entry.x) && entry.y !== ' ').length;
  const unlanded = entries.filter(
    (entry) =>
      (!matchesCheckout(main, path, entry.file, listings) && !checkoutHoldsHunks(main, path, entry)) ||
      (entry.from && !matchesCheckout(main, path, entry.from, listings))
  ).length;
  return { dirty: entries.length, repos, staged, unlanded };
}

function recreated(path, rel, isDir) {
  const name = basename(rel);
  if (RECREATED.has(name) || name.endsWith('.tsbuildinfo')) return true;
  if (!isDir) return false;
  return CACHE.test(name) || (PACKAGE_OUTPUT.has(name) && existsSync(join(path, dirname(rel), 'package.json')));
}

function runRoot(main) {
  try {
    const { plans } = JSON.parse(readFileSync(join(main, '.agents', 'pstack.json'), 'utf8'));
    return typeof plans === 'string' && plans ? join(plans, 'artifacts') : null;
  } catch {
    return null;
  }
}

function companionOf(main) {
  try {
    return JSON.parse(readFileSync(join(main, '.agents', 'pstack.json'), 'utf8')).companion ?? null;
  } catch {
    return null;
  }
}

function ignoredWork(main, path, { listings = new Map(), root = null, byContent = false, compare = true } = {}) {
  const unique = [];
  let seen = 0;
  let newest = 0;
  let changed = 0;
  const visit = (rel) => {
    if (seen > IGNORED_LIMIT) return;
    if (root && !within(join(path, rel), join(path, root)) && !within(join(path, root), join(path, rel))) return;
    const stat = statOrNull(join(path, rel));
    const isDir = Boolean(stat?.isDirectory());
    if (recreated(path, rel, isDir)) return;
    if (isDir) {
      for (const name of readdirSync(join(path, rel))) visit(join(rel, name));
      return;
    }
    seen += 1;
    newest = Math.max(newest, stat?.mtimeMs ?? 0);
    changed = Math.max(changed, stat?.mtimeMs ?? 0, stat?.ctimeMs ?? 0);
    if (!compare) return;
    if (root && !byContent ? !spelledIn(main, rel, listings) : !matchesCheckout(main, path, rel, listings)) unique.push(rel);
  };
  for (const entry of git(path, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory']).split('\0')) {
    const rel = entry.replace(/\/$/u, '');
    if (rel) visit(rel);
  }
  return { unique, overflow: seen > IGNORED_LIMIT, newest, changed };
}

export function findCaches(root, depth, worktrees) {
  const others = worktrees.map((entry) => entry.path).filter((path) => path !== root);
  const found = [];
  const walk = (dir, left) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return;
      throw error;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const path = join(dir, entry.name);
      if (others.includes(path)) continue;
      if (CACHE.test(entry.name)) {
        if (!others.some((other) => within(other, path))) found.push(path);
      } else if (left > 0 && !SKIP_DIRS.has(entry.name)) walk(path, left - 1);
    }
  };
  walk(root, depth);
  return found;
}

const isBuildPart = (path) => BUILD_PARTS.includes(basename(path)) && BUILD_OUTPUT.test(basename(dirname(path)));

const isDevCache = (path) => PORT_CACHE.test(basename(path)) || (basename(path) === 'dev' && isBuildPart(path));

// next start serves a build output's own files, so only its dev and cache
// folders, which Next recreates, can go.
const cacheRows = (path) => (BUILD_OUTPUT.test(basename(path)) ? BUILD_PARTS.map((part) => join(path, part)).filter(existsSync) : [path]);

const cacheLocks = (path) => {
  const owner = isBuildPart(path) ? dirname(path) : path;
  return [join(owner, 'dev', 'lock'), join(owner, 'lock')];
};

function cacheMtime(path) {
  if (!isBuildPart(path)) return newestMtime([path, join(path, 'dev'), join(path, 'BUILD_ID'), ...cacheLocks(path)]);
  // A dev server rewrites its manifests up to two levels down, which leaves
  // the folder's own mtime alone.
  const children = entriesOf(path);
  return newestMtime([path, ...children, ...children.flatMap(entriesOf), join(dirname(path), 'BUILD_ID'), ...cacheLocks(path)]);
}

function cacheFacts(path, now, inMain) {
  return { path, inMain, held: held(cacheLocks(path)), production: existsSync(join(path, 'BUILD_ID')), hoursIdle: (now - cacheMtime(path)) / HOUR };
}

function sessionFor(path, sessions) {
  const matches = sessions.filter((session) => session.cwd && within(real(session.cwd), path));
  if (matches.length === 0) return null;
  const live = matches.find((session) => session.isRunning || session.pinned);
  const session = live ?? matches[0];
  return { archived: matches.every((each) => each.isArchived), state: live ? (live.isRunning ? 'running' : 'pinned') : null, title: session.title ?? session.sessionId ?? 'untitled' };
}

// A lead's proof worktree sits in its session's scratch folder, whose path
// names that session. A session working in the worktree writes a transcript in
// a folder named for its working directory, every character but a letter or
// digit written as a dash. Either transcript changes while its session works.
function transcriptMtime(path, projects) {
  const id = path.split(sep).find((part) => UUID.test(part));
  const scratch = id ? entriesOf(projects).map((dir) => join(dir, `${id}.jsonl`)) : [];
  const own = entriesOf(join(projects, path.replace(/[^a-zA-Z0-9]/gu, '-'))).filter((file) => file.endsWith('.jsonl'));
  return newestMtime([...scratch, ...own]);
}

function firstLine(path) {
  const fd = openSync(path, 'r');
  try {
    const chunks = [];
    const buffer = Buffer.alloc(65_536);
    for (let read = readSync(fd, buffer); read > 0; read = readSync(fd, buffer)) {
      const chunk = Buffer.from(buffer.subarray(0, read));
      chunks.push(chunk);
      if (chunk.includes(10)) break;
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

// Node's zstd decoder returns nothing for a truncated frame, so a rollout
// without a whole first line counts as unreadable.
function rolloutCwd(path) {
  try {
    const text = path.endsWith('.zst') ? zlib.zstdDecompressSync(readFileSync(path)).toString('utf8') : firstLine(path);
    const end = text.indexOf('\n');
    return end === -1 ? null : JSON.parse(text.slice(0, end)).payload?.cwd;
  } catch {
    return null;
  }
}

// Codex writes each chat to a rollout under sessions/, appends to the file of
// the chat's first day when it resumes, and later compresses it to .jsonl.zst.
// The rollout's first line names the chat's working directory.
function codexCwds(now) {
  const cwds = [];
  const walk = (dir) => {
    for (const path of entriesOf(dir)) {
      const stat = statOrNull(path);
      if (stat?.isDirectory()) walk(path);
      else if (stat && /\.jsonl(\.zst)?$/u.test(path) && now - stat.mtimeMs < 24 * HOUR) cwds.push(rolloutCwd(path));
    }
  };
  walk(join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'sessions'));
  return cwds.includes(null) ? null : cwds.filter((cwd) => typeof cwd === 'string').map(real);
}

// Agents also add worktrees beside the checkout: Codex on a codex/ branch or a
// detached HEAD for a proof, Claude on a claude/ branch, T3 under ~/.t3/worktrees.
const t3WorktreesRoot = () => real(join(homedir(), '.t3', 'worktrees'));

const agentRoots = (main) =>
  [join(main, '.claude', 'worktrees'), join(main, 'docs', 'plans', 'artifacts'), t3WorktreesRoot(), tmpdir(), '/tmp', '/private/tmp'].map(real);

const T3_ACTIVE_STATUSES = new Set(['preparing', 'queued', 'running', 'starting', 'waiting']);

function parseIsoMs(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value !== 'string' || !value.trim()) return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

const newestIso = (a, b) => (parseIsoMs(a) >= parseIsoMs(b) ? (a ?? b ?? null) : (b ?? a ?? null));

function loadT3DbThreads() {
  const dbPath =
    process.env.CLEANUP_T3_DB ??
    join(process.env.T3CODE_HOME ?? join(homedir(), '.t3'), 'userdata', 'statev2.sqlite');
  if (!existsSync(dbPath)) return null;
  const sql = `
SELECT
  t.thread_id AS threadId,
  t.title AS title,
  t.archived_at AS archivedAt,
  t.deleted_at AS deletedAt,
  json_extract(t.payload_json, '$.worktreePath') AS worktreePath,
  json_extract(t.payload_json, '$.settledAt') AS settledAt,
  json_extract(t.payload_json, '$.settledOverride') AS settledOverride,
  json_extract(t.payload_json, '$.pinnedAt') AS pinnedAt,
  json_extract(t.payload_json, '$.updatedAt') AS updatedAt,
  json_extract(t.payload_json, '$.lastVisitedAt') AS lastVisitedAt,
  (SELECT r.status FROM orchestration_v2_projection_runs r
   WHERE r.thread_id = t.thread_id
     AND r.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
   ORDER BY r.ordinal DESC LIMIT 1) AS activeRunStatus
FROM orchestration_v2_projection_threads t
WHERE json_valid(t.payload_json)
  AND json_extract(t.payload_json, '$.worktreePath') IS NOT NULL;
`;
  const res = spawnSync('sqlite3', ['-readonly', '-json', dbPath, sql], {
    encoding: 'utf8',
    maxBuffer: 64 << 20,
    timeout: 15_000,
  });
  if (res.status !== 0 || res.error) return { ok: false, reason: 'could not read T3 sqlite state for ~/.t3/worktrees' };
  const raw = (res.stdout ?? '').trim();
  if (!raw) return { ok: true, threads: [] };
  try {
    const rows = JSON.parse(raw);
    return {
      ok: true,
      threads: rows.map((row) => ({
        archived: Boolean(row.archivedAt || row.deletedAt),
        deleted: Boolean(row.deletedAt),
        lastVisitedAt: row.lastVisitedAt ?? null,
        pinned: Boolean(row.pinnedAt),
        settled: Boolean(row.settledAt || row.settledOverride === 'settled'),
        settledAt: row.settledAt ?? null,
        status: row.activeRunStatus ?? 'completed',
        threadId: row.threadId,
        title: row.title,
        updatedAt: row.updatedAt ?? null,
        worktreePath: row.worktreePath,
      })),
    };
  } catch {
    return { ok: false, reason: 'T3 sqlite state returned invalid JSON' };
  }
}

function loadT3Threads(main) {
  if (process.env.CLEANUP_T3_THREADS_JSON !== undefined) {
    try {
      const parsed = JSON.parse(process.env.CLEANUP_T3_THREADS_JSON);
      return { ok: true, threads: Array.isArray(parsed) ? parsed : (parsed?.threads ?? []) };
    } catch {
      return { ok: false, reason: 'CLEANUP_T3_THREADS_JSON is not valid JSON' };
    }
  }
  const db = loadT3DbThreads();
  if (db && !db.ok) return db;

  const localBin = join(homedir(), '.local', 'bin', 't3');
  const bin = existsSync(localBin) ? localBin : 't3';
  const res = spawnSync(bin, ['thread', 'list', '--project', main, '--json'], {
    encoding: 'utf8',
    maxBuffer: 32 << 20,
    timeout: 15_000,
  });
  let cliThreads = null;
  if (res.status === 0 && !res.error) {
    try {
      const parsed = JSON.parse(res.stdout);
      cliThreads = Array.isArray(parsed) ? parsed : (parsed?.threads ?? []);
    } catch {
      cliThreads = null;
    }
  }

  if (!db) {
    if (!cliThreads) return { ok: false, reason: 'could not read T3 thread list for ~/.t3/worktrees' };
    if (cliThreads.length > 0 && !cliThreads.some((thread) => Boolean(thread?.worktreePath))) {
      return { ok: false, reason: 'T3 thread list omits worktreePath and statev2.sqlite is unavailable' };
    }
    return { ok: true, threads: cliThreads };
  }

  const liveById = new Map((cliThreads ?? []).map((thread) => [thread.threadId, thread]));
  const seenIds = new Set();
  const merged = db.threads.map((row) => {
    seenIds.add(row.threadId);
    const live = liveById.get(row.threadId);
    if (!live) return row;
    return {
      ...row,
      archived: row.archived || Boolean(live.archived),
      blockedOnThreadWait: live.blockedOnThreadWait === true,
      lastVisitedAt: newestIso(live.lastVisitedAt, row.lastVisitedAt),
      pendingBackgroundTasks: live.pendingBackgroundTasks,
      pinned: Boolean(live.pinned ?? row.pinned),
      settled: Boolean(live.settled ?? row.settled),
      settledAt: newestIso(live.settledAt, row.settledAt),
      status: live.status ?? row.status,
      title: live.title ?? row.title,
      updatedAt: newestIso(live.updatedAt, row.updatedAt),
    };
  });
  for (const live of cliThreads ?? []) {
    if (!seenIds.has(live.threadId) && live?.worktreePath) merged.push(live);
  }
  return { ok: true, threads: merged };
}

const T3_EPHEMERAL_THREAD_RE = /^(?:thread:delegated-task:|thread:subagent:)/u;

function t3StateFor(path, t3Threads) {
  if (!t3Threads) return { archived: false, ephemeral: false, keep: null, lastActivityMs: 0, matched: false, settled: false };
  if (!t3Threads.ok) return { archived: false, ephemeral: false, keep: t3Threads.reason, lastActivityMs: 0, matched: false, settled: false };
  const matches = t3Threads.threads.filter((thread) => thread?.worktreePath && within(real(thread.worktreePath), path));
  if (matches.length === 0) return { archived: false, ephemeral: false, keep: null, lastActivityMs: 0, matched: false, settled: false };
  let lastActivityMs = 0;
  for (const thread of matches) {
    if (thread.deleted) continue;
    lastActivityMs = Math.max(
      lastActivityMs,
      parseIsoMs(thread.updatedAt),
      parseIsoMs(thread.settledAt),
      parseIsoMs(thread.lastVisitedAt)
    );
    const title = thread.title ?? thread.threadId ?? 'untitled';
    const live =
      T3_ACTIVE_STATUSES.has(thread.status) ||
      thread.blockedOnThreadWait === true ||
      (Array.isArray(thread.pendingBackgroundTasks) && thread.pendingBackgroundTasks.length > 0);
    if (live) return { archived: false, ephemeral: false, keep: `T3 thread "${title}" is ${thread.status ?? 'running'}`, lastActivityMs, matched: true, settled: false };
    if (thread.pinned) return { archived: false, ephemeral: false, keep: `T3 thread "${title}" is pinned`, lastActivityMs, matched: true, settled: false };
    if (!thread.settled && !thread.archived) return { archived: false, ephemeral: false, keep: `T3 thread "${title}" is unsettled`, lastActivityMs, matched: true, settled: false };
  }
  const activeMatches = matches.filter((thread) => !thread.deleted);
  return {
    archived: matches.every((thread) => Boolean(thread.archived || thread.deleted)),
    ephemeral:
      activeMatches.length > 0 &&
      activeMatches.every((thread) => T3_EPHEMERAL_THREAD_RE.test(String(thread.threadId ?? ''))),
    keep: null,
    lastActivityMs,
    matched: true,
    settled: matches.every((thread) => Boolean(thread.settled || thread.archived || thread.deleted)),
  };
}

const nestedIn = (path, worktrees) => worktrees.find((other) => other.path !== path && within(other.path, path))?.path ?? null;

function usageFacts(main, entry, context) {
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
    isLocalCi: ['local-ci', 'local-ci-deploy', 'local-ci-ops'].includes(
      basename(path)
    ),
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

function heldCaches(path, worktrees) {
  const locks = findCaches(path, Number.POSITIVE_INFINITY, worktrees).flatMap(cacheLocks);
  const open = held(locks);
  return open === null ? null : open ? 1 : 0;
}

// Removing a worktree deletes its HEAD reflog, so a commit made on a detached
// HEAD and left behind by a later switch or reset is lost unless a ref reaches it.
// The reflog sits in git's record folder for the worktree, which outlives a
// folder that is gone or lost its .git file.
function reflogOf(main, entry) {
  const records = join(git(main, ['rev-parse', '--path-format=absolute', '--git-common-dir']), 'worktrees');
  const record = entriesOf(records).find((dir) => {
    try {
      return real(dirname(readFileSync(join(dir, 'gitdir'), 'utf8').trim())) === entry.path;
    } catch {
      return false;
    }
  });
  if (!record) throw new Error('git keeps no record folder for it');
  return execFileSync('git', ['--no-optional-locks', 'reflog', 'show', '--format=%H', `worktrees/${basename(record)}/HEAD`], { cwd: main, encoding: 'utf8', maxBuffer: Number.POSITIVE_INFINITY, stdio: ['ignore', 'pipe', 'ignore'] });
}

function unreachedList(main, entry, options, reflog = true) {
  const history = reflog ? reflogOf(main, entry) : '';
  const tips = [...new Set([entry.HEAD, ...history.split('\n')].filter(Boolean))];
  const input = [...tips, '--not', '--branches', '--tags', '--remotes', ''].join('\n');
  return execFileSync('git', ['--no-optional-locks', 'rev-list', ...options, '--ignore-missing', '--stdin'], { cwd: main, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'ignore'] });
}

function unreachedCommits(main, entry, reflog = true) {
  try {
    return Number(unreachedList(main, entry, ['--count'], reflog));
  } catch {
    return null;
  }
}

// A squash landing leaves the task's own commits in its worktree's HEAD
// history, so one counts as landed when each file it writes has its content
// in the checkout's HEAD or upstream, or changed there after it.
function unlandedCommits(main, entry, reflog = true) {
  try {
    const commits = unreachedList(main, entry, ['--no-merges'], reflog).split('\n').filter(Boolean);
    if (commits.length === 0) return 0;
    const bases = ['HEAD', '@{upstream}'].filter((ref) => resolves(main, ref));
    const trees = bases.map((ref) => new Map(git(main, ['ls-tree', '-r', '-z', ref]).split('\0').filter(Boolean).map((line) => [line.slice(line.indexOf('\t') + 1), line.split(' ')[2].split('\t')[0]])));
    return commits.filter((sha) => {
      const date = git(main, ['show', '-s', '--format=%cI', sha]).trim();
      const changed = new Set(bases.flatMap((ref) => git(main, ['log', `--since=${date}`, '--name-only', '--format=', ref]).split('\n')));
      const fields = git(main, ['diff-tree', '--no-commit-id', '-r', '-z', '--root', sha]).split('\0');
      for (let at = 0; at + 1 < fields.length; at += 2) {
        const blob = fields[at].split(' ')[3];
        const path = fields[at + 1];
        const content = /^0+$/u.test(blob) ? undefined : blob;
        if (!changed.has(path) && trees.every((tree) => tree.get(path) !== content)) return true;
      }
      return false;
    }).length;
  } catch {
    return null;
  }
}

function cleanupDir(main) {
  const dir = join(git(main, ['rev-parse', '--path-format=absolute', '--git-common-dir']), 'cleanup');
  mkdirSync(dir, { recursive: true });
  return dir;
}

const remoteDefault = (main) => {
  try {
    return git(main, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD']);
  } catch {
    return null;
  }
};

const saveName = (path) => `${basename(path).replace(/[^\w-]/gu, '-')}-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
const savedAt = (name) => {
  const stamp = /-([0-9a-z]+)-[0-9a-f]{6}(?:\.partial)?$/u.exec(name)?.[1];
  return stamp ? Number.parseInt(stamp, 36) : null;
};
const stampOverADayOld = (name, now) => {
  const at = savedAt(name);
  return at !== null && now - at > 24 * HOUR;
};

const SAVE_RETENTION_HOURS = 2 * 24;

function dropStaleSaves(main, now) {
  for (const ref of git(main, ['for-each-ref', '--format=%(refname)', 'refs/cleanup/']).split('\n')) {
    if (stampOverADayOld(ref.split('/')[2] ?? '', now)) git(main, ['update-ref', '-d', ref]);
  }
  const expired = [];
  for (const path of entriesOf(cleanupDir(main))) {
    const name = basename(path);
    if (name.endsWith('.partial')) {
      if (stampOverADayOld(name, now)) rmSync(path, { force: true, recursive: true });
    } else if (name !== 'last-run' && name !== 'last-drain' && now - (statOrNull(path)?.mtimeMs ?? now) > SAVE_RETENTION_HOURS * HOUR) {
      expired.push({ path, bytes: sizeOf(path) });
      rmSync(path, { force: true, recursive: true });
    }
  }
  return expired;
}

function companionGitDirOf(main) {
  const companion = companionOf(main);
  if (!companion?.dir) return null;
  const dir = join(main, companion.dir);
  return existsSync(dir) ? dir : null;
}

function listBranchesInWorktrees(main, gitPrefix = []) {
  const checkedOut = new Set();
  let out = '';
  try {
    out = git(main, [...gitPrefix, 'worktree', 'list', '--porcelain']);
  } catch {
    return checkedOut;
  }
  for (const line of out.split('\n')) {
    if (line.startsWith('branch ')) {
      checkedOut.add(line.slice(7).trim().replace(/^refs\/heads\//u, ''));
    }
  }
  try {
    const cur = git(main, [...gitPrefix, 'symbolic-ref', '-q', '--short', 'HEAD']);
    if (cur) checkedOut.add(cur);
  } catch {}
  return checkedOut;
}

function countPrunableWorktreeRecords(gitDir) {
  const dir = join(gitDir, 'worktrees');
  if (!existsSync(dir)) return 0;
  let count = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const gitdirFile = join(dir, entry.name, 'gitdir');
    try {
      const target = readFileSync(gitdirFile, 'utf8').trim();
      if (!target || !existsSync(dirname(target))) count += 1;
    } catch {
      count += 1;
    }
  }
  return count;
}

export function pruneCompanionWorktrees(main) {
  const companionDir = companionGitDirOf(main);
  if (!companionDir) return 0;
  const before = countPrunableWorktreeRecords(companionDir);
  if (before === 0) return 0;
  try {
    git(main, ['--git-dir', companionDir, 'worktree', 'prune']);
  } catch {
    return 0;
  }
  const after = countPrunableWorktreeRecords(companionDir);
  return Math.max(0, before - after);
}

function pruneMergedBranchesInRepo(main, gitPrefix, baseRef) {
  if (!baseRef) return 0;
  try {
    git(main, [...gitPrefix, 'rev-parse', '--verify', '--quiet', baseRef]);
  } catch {
    return 0;
  }
  const protectedNames = new Set(['main', 'master', 'next', baseRef.replace(/^refs\/remotes\/[^/]+\//u, '')]);
  for (const name of listBranchesInWorktrees(main, gitPrefix)) protectedNames.add(name);
  let merged = [];
  try {
    merged = git(main, [...gitPrefix, 'branch', '--merged', baseRef, '--format=%(refname:short)'])
      .split('\n')
      .map((line) => line.trim())
      .filter((name) => name && !protectedNames.has(name));
  } catch {
    return 0;
  }
  let deleted = 0;
  for (let i = 0; i < merged.length; i += 100) {
    const chunk = merged.slice(i, i + 100);
    // `--merged baseRef` already proved reachability from baseRef; `-D` avoids false
    // refusals when the checkout's local HEAD is stale behind origin/next.
    try {
      git(main, [...gitPrefix, 'branch', '-D', ...chunk]);
      deleted += chunk.length;
    } catch {
      for (const name of chunk) {
        try {
          git(main, [...gitPrefix, 'branch', '-D', name]);
          deleted += 1;
        } catch {}
      }
    }
  }
  return deleted;
}

export function pruneMergedBranches(main) {
  const base = remoteDefault(main) ?? (resolves(main, 'refs/remotes/origin/next') ? 'refs/remotes/origin/next' : resolves(main, 'refs/remotes/origin/main') ? 'refs/remotes/origin/main' : null);
  const publicDeleted = pruneMergedBranchesInRepo(main, [], base);
  let companionDeleted = 0;
  const companionDir = companionGitDirOf(main);
  if (companionDir) {
    const prefix = ['--git-dir', companionDir];
    let cBase = null;
    try {
      cBase = git(main, [...prefix, 'symbolic-ref', '-q', 'refs/remotes/origin/HEAD']);
    } catch {}
    if (!cBase && base) {
      const short = base.replace(/^refs\/remotes\/origin\//u, '');
      cBase = `refs/remotes/origin/${short}`;
    }
    companionDeleted = pruneMergedBranchesInRepo(main, prefix, cBase);
  }
  return { companion: companionDeleted, public: publicDeleted, total: publicDeleted + companionDeleted };
}

// A bundle keeps merges, which format-patch drops. git bundle packages only
// named refs, so each unreached tip gets a temporary ref for the run. The
// bundle leaves out only what a tag or origin's default branch reaches,
// because a deleted local branch or a pruned pull-request branch would take a
// prerequisite with it. Without origin/HEAD it leaves out what any remote
// reaches.
function saveUnreached(main, entry, file, name) {
  const commits = unreachedList(main, entry, ['--parents']).split('\n').filter(Boolean).map((line) => line.split(' '));
  if (commits.length === 0) return;
  const parents = new Set(commits.flatMap(([, ...each]) => each));
  const refs = commits.map(([sha]) => sha).filter((sha) => !parents.has(sha)).map((sha, at) => [`refs/cleanup/${name}/${at + 1}`, sha]);
  const base = remoteDefault(main);
  try {
    for (const [ref, sha] of refs) git(main, ['update-ref', ref, sha]);
    git(main, ['bundle', 'create', '--quiet', file, ...refs.map(([ref]) => ref), '--not', '--tags', ...(base ? [base] : ['--remotes'])]);
    git(main, ['bundle', 'verify', '--quiet', file]);
  } finally {
    for (const [ref] of refs) {
      try {
        git(main, ['update-ref', '-d', ref]);
      } catch {}
    }
  }
}

const RUN_BUILDS = /^(node_modules|\.turbo|\.next(-.*)?)$/u;
const DATED_RUN = /^\d{4}-\d{2}-\d{2}$/u;
const DAY_PREFIX = /^(\d{4}-\d{2}-\d{2})/u;
const DAY_SEGMENT = /(?:^|\/)(\d{4}-\d{2}-\d{2})(?:\/|$)/u;
const LOCAL_CI_RUN_KINDS = new Set(['red', 'flake', 'passed', 'green', 'broken']);

const ignoresTmp = (main) => {
  try {
    git(main, ['check-ignore', '-q', '.tmp/']);
    return true;
  } catch {
    return false;
  }
};

const isAncestor = (cwd, ancestor, descendant) => {
  try {
    execFileSync('git', ['--no-optional-locks', 'merge-base', '--is-ancestor', ancestor, descendant], { cwd, stdio: 'ignore' });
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
  return entries.filter((entry) => entry.isDirectory() && DATED_RUN.test(entry.name)).map((entry) => join(dir, entry.name));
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

function trackedArtifactRoots(main, root) {
  const tracked = new Set();
  const addFrom = (gitPrefix) => {
    try {
      const out = git(main, [...gitPrefix, 'ls-files', '-z', '--', root]);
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
  const companionDir = companionGitDirOf(main);
  if (companionDir) addFrom([`--git-dir=${companionDir}`, `--work-tree=${main}`]);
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
      ].filter((item) => item && !terminal.has(item.status));
      if (active.length > 0) chunks.push(JSON.stringify(active));
    } catch {}
  }
  return chunks.join('\n');
}

const isActiveLedgerFile = (entry, fullPath, now) =>
  entry.isFile() &&
  entry.name.endsWith('.tsv') &&
  !/archive/iu.test(entry.name) &&
  now - (statOrNull(fullPath)?.mtimeMs ?? 0) < WEEK * HOUR;

// The run folders and loose run files sit in the main checkout so they outlive
// the worktrees that write them. Active ledgers modified within a week, recent
// decision logs, open CEO queue items, and active local-ci state pin the runs
// they cite. Containers holding YYYY-MM-DD subfolders (such as local-ci/) are
// judged per day so rolling log directories expire old days without touching
// loose sibling files or active local-ci evidence.
function runFolders(main, now) {
  const root = runRoot(main);
  const roots = [root, ignoresTmp(main) ? '.tmp' : null].filter((each) => each && existsSync(join(main, each)));
  const tracked = root ? trackedArtifactRoots(main, root) : new Set();
  const activeLedgers = [];
  const folders = roots.flatMap((each) =>
    readdirSync(join(main, each), { withFileTypes: true }).flatMap((entry) => {
      if (entry.isSymbolicLink() || entry.name === '.git' || entry.name === 'node_modules') return [];
      const fullPath = join(main, each, entry.name);
      if (each === root && tracked.has(entry.name)) return [];
      if (entry.isDirectory()) return expandRunDir(fullPath, each === root);
      if (each !== root || !entry.isFile()) return [];
      if (isActiveLedgerFile(entry, fullPath, now)) {
        activeLedgers.push(fullPath);
        return [];
      }
      return [fullPath];
    })
  );
  if (!roots.includes(root)) return { main, root, folders, cited: '', localCi: null };
  const plans = join(main, dirname(root));
  const logs = readdirSync(plans).filter((name) => name.endsWith('.decisions.tsv')).map((name) => join(plans, name)).filter((path) => now - (statOrNull(path)?.mtimeMs ?? 0) < WEEK * HOUR);
  const cited = [...activeLedgers, ...logs].map((path) => readFileSync(path, 'utf8')).concat(activeCeoCited(main)).join('\n');
  return { main, root, folders, cited, localCi: localCiProtected(main) };
}

function isLocalCiDay(path, run) {
  if (!run.root) return false;
  const rel = relative(run.main, path);
  return dirname(rel) === join(run.root, 'local-ci') && DATED_RUN.test(basename(path));
}

function isCitedRun(path, run) {
  const rel = relative(run.main, path);
  if (run.cited.includes(rel)) return true;
  const { localCi } = run;
  if (!localCi) return false;
  if (localCi.paths.some((ref) => ref.includes(rel))) return true;
  const inLocalCi = Boolean(run.root) && dirname(rel) === join(run.root, 'local-ci');
  return inLocalCi && (localCi.all || localCi.days.has(basename(path)));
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
    return Number(git(repo, ['rev-list', '--count', '--all', '--not', '--remotes'])) > 0 ? `a clone in it holds commits no remote has: ${repo}` : null;
  } catch {
    return `git cannot list the commits of a clone in it: ${repo}`;
  }
}

function runFacts(path, context, run, { budgetEvict = false } = {}) {
  const { builds, newest, repos } = runWalk(path);
  return {
    budgetEvict,
    builds,
    cited: isCitedRun(path, run),
    hoursQuiet: (context.now - newest) / HOUR,
    nested: nestedIn(path, context.worktrees),
    processes: context.cwds === null ? null : context.cwds.filter((cwd) => within(cwd, path)).length,
    held: repos.map(holdReason).filter(Boolean),
    repos,
    retentionHours: isLocalCiDay(path, run) ? LOCAL_CI_RETENTION_HOURS : RUN_RETENTION_HOURS,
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
  if (facts.builds.length > 0) return ['safe', hold ? `its installs and builds go; it stays, because ${hold}` : 'its installs and builds go; its logs stay', 'strip'];
  return ['ask', `nothing wrote it for ${Math.round(retentionHours / 24)} days, but ${hold}`];
}

const runBytes = (path, action, builds) => (action === 'strip' ? builds.reduce((sum, build) => sum + (sizeOf(build) ?? 0), 0) : sizeOf(path));

function commitsAheadOf(main, entry, baseRef) {
  if (!baseRef || !entry.HEAD) return null;
  try {
    return Number(git(main, ['rev-list', '--count', `${baseRef}..${entry.HEAD}`]));
  } catch {
    return null;
  }
}

function companionCleanAndLanded(main, path) {
  const companion = companionOf(main);
  if (!companion?.dir) return true;
  const wtComp = join(path, companion.dir);
  if (!existsSync(wtComp)) return true;
  const mainComp = join(main, companion.dir);
  try {
    const dirty = git(path, [`--git-dir=${wtComp}`, `--work-tree=${path}`, 'status', '--porcelain=v1', '--untracked-files=no']);
    if (dirty.trim().length > 0) return false;
    let baseRef = null;
    try {
      baseRef = git(main, [`--git-dir=${mainComp}`, 'symbolic-ref', '-q', 'refs/remotes/origin/HEAD']);
    } catch {
      const mainRemote = remoteDefault(main);
      const branchName = mainRemote ? mainRemote.replace(/^refs\/remotes\/origin\//u, '') : null;
      if (branchName) {
        try {
          git(main, [`--git-dir=${mainComp}`, 'rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branchName}`]);
          baseRef = `refs/remotes/origin/${branchName}`;
        } catch {}
      }
      if (!baseRef) {
        try {
          baseRef = git(main, [`--git-dir=${mainComp}`, 'rev-parse', '--verify', '--quiet', 'HEAD']);
        } catch {
          return false;
        }
      }
    }
    const ahead = Number(git(path, [`--git-dir=${wtComp}`, 'rev-list', '--count', `${baseRef}..HEAD`]));
    return ahead === 0;
  } catch {
    return false;
  }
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

function judgeWorktree(main, entry, context) {
  const usage = usageFacts(main, entry, context);
  const early = usageVerdict(usage);
  if (early) return { cleanLanded: false, verdict: early };
  const cleanup = cleanupFacts(main, entry, context, usage);
  return { cleanLanded: cleanup.cleanLanded, verdict: cleanupVerdict({ ...usage, ...cleanup }) };
}

const sizeOf = (path) => {
  try {
    return Number(execFileSync('du', ['-sk', path], { encoding: 'utf8' }).split('\t')[0]) * 1024;
  } catch {
    return null;
  }
};

const configDir = () => process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');

function contextFor(repo, main, sessions, now, { t3Threads: cachedT3, worktrees: cachedWorktrees } = {}) {
  const projects = join(configDir(), 'projects');
  const worktrees = cachedWorktrees ?? listWorktrees(main);
  const t3Root = t3WorktreesRoot();
  const hasT3 = worktrees.some((entry) => within(entry.path, t3Root));
  const t3Threads = cachedT3 !== undefined ? cachedT3 : hasT3 ? loadT3Threads(main) : null;
  return { codex: codexCwds(now), cwds: processCwds(worktrees), here: [real(repo), real(process.cwd())], now, projects, sessions, t3Threads, worktrees };
}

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
    items.push({ kind: 'worktree', path: entry.path, verdict, reason, cleanLanded, bytes: sizes && existsSync(entry.path) ? sizeOf(entry.path) : null, unlinked: unlinked(entry) });
  }
  if (worktreesOnly) return { main, items };
  const run = runFolders(main, now);
  const runEvaluations = run.folders.map((path) => {
    const facts = runFacts(path, context, run);
    const verdict = classifyRun(facts);
    return { facts, path, verdict };
  });
  if (run.root && artifactBudgetBytes > 0) {
    const artifactRootDir = join(main, run.root);
    const totalArtifactBytes = existsSync(artifactRootDir) ? walkLogicalBytes(artifactRootDir) : 0;
    let projectedBytes = totalArtifactBytes;
    const candidates = [];
    for (const entry of runEvaluations) {
      if (!within(entry.path, artifactRootDir)) continue;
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
  for (const { facts, path, verdict } of runEvaluations) {
    if (!verdict) continue;
    const [kept, reason, action] = verdict;
    items.push({
      kind: 'run',
      path,
      verdict: kept,
      reason,
      action,
      ...(facts.budgetEvict ? { budgetEvict: true } : {}),
      bytes: sizes ? runBytes(path, action, facts.builds) : null,
    });
  }
  const goes = items.filter((item) => item.kind === 'worktree' && item.verdict === 'safe').map((item) => item.path);
  const roots = [main, ...context.worktrees.filter((entry) => existsSync(entry.path) && !goes.includes(entry.path)).map((entry) => entry.path)];
  const caches = new Map(roots.flatMap((root) => findCaches(root, 3, context.worktrees).flatMap(cacheRows).map((path) => [path, root === main])));
  for (const [path, inMain] of caches) {
    const [verdict, reason] = classifyCache(cacheFacts(path, now, inMain));
    items.push({ kind: 'cache', path, inMain, verdict, reason, bytes: sizes ? sizeOf(path) : null });
  }
  items.push(...databaseItems({ main, worktrees: context.worktrees, now }));
  return { main, items };
}

const gitBytes = (path, args, env = process.env) => execFileSync('git', ['--no-optional-locks', ...args], { cwd: path, env, maxBuffer: Number.POSITIVE_INFINITY, stdio: ['ignore', 'pipe', 'pipe'] });

// Starting from the worktree's index, not HEAD, keeps a file that git add -f
// tracks although an ignore rule matches it, which git add -A skips.
function savePatch(path, file) {
  const scratch = mkdtempSync(join(tmpdir(), 'cleanup-index-'));
  const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index') };
  const index = gitBytes(path, ['rev-parse', '--path-format=absolute', '--git-path', 'index']).toString().trim();
  try {
    if (existsSync(index)) copyFileSync(index, env.GIT_INDEX_FILE);
    else if (resolves(path, 'HEAD')) gitBytes(path, ['read-tree', 'HEAD'], env);
    gitBytes(path, ['add', '-A'], env);
    const patch = gitBytes(path, ['diff', '--cached', '--binary'], env);
    if (patch.length === 0) return null;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, patch);
    return file;
  } finally {
    rmSync(scratch, { force: true, recursive: true });
  }
}

// A FIFO or socket holds no content, and cpSync refuses to copy one.
function saveIgnored(main, path, dir) {
  const { overflow, unique } = ignoredWork(main, path, { root: runRoot(main), byContent: true });
  if (overflow) throw new Error(OVERFLOW);
  for (const rel of unique) {
    const stat = lstatSync(join(path, rel));
    if (stat.isFile() || stat.isSymbolicLink()) cpSync(join(path, rel), join(dir, rel), { preserveTimestamps: true, verbatimSymlinks: true });
  }
}

// A card's landing patch already holds what the checkout matches, so only a
// worktree with changes the checkout lacks gets a patch.
function saveWork(main, item, entry) {
  const name = saveName(item.path);
  const partial = join(cleanupDir(main), `${name}.partial`);
  mkdirSync(partial);
  try {
    saveUnreached(main, entry, join(partial, 'commits.bundle'), name);
    if (existsSync(item.path) && !item.unlinked) {
      const { staged, unlanded } = compareWithCheckout(main, item.path, new Map());
      if (unlanded > 0) savePatch(item.path, join(partial, 'changes.patch'));
      if (staged > 0) writeFileSync(join(partial, 'staged.patch'), gitBytes(item.path, ['diff', '--cached', '--binary']));
      saveIgnored(main, item.path, join(partial, 'ignored'));
    }
  } catch (error) {
    rmSync(partial, { force: true, recursive: true });
    throw error;
  }
  if (readdirSync(partial).length === 0) {
    rmSync(partial, { recursive: true });
    return;
  }
  writeFileSync(join(partial, 'worktree'), `path ${item.path}\nbranch ${entry.branch ?? 'detached'}\nHEAD ${entry.HEAD}\n`);
  item.saved = join(cleanupDir(main), name);
  renameSync(partial, item.saved);
}

// Saving writes nothing in the worktree, so a write there since it began is
// another writer's, which the save may lack.
// A file moved over another keeps its old mtime, but its ctime moves.
function writtenSince(main, item, started) {
  if (!existsSync(item.path) || item.unlinked) return false;
  const admin = adminDir(item.path);
  const meta = admin ? newestChange(['index', 'HEAD', join('logs', 'HEAD')].map((each) => join(admin, each))) : 0;
  const files = newestChange(statusEntries(item.path).map((each) => join(item.path, each.file)));
  return Math.max(meta, files, ignoredWork(main, item.path, { root: runRoot(main), compare: false }).changed) >= started;
}

function fastRm(target) {
  if (!existsSync(target)) return;
  if (process.platform !== 'win32' && existsSync('/bin/rm')) {
    const res = spawnSync('/bin/rm', ['-rf', '--', target], { stdio: 'ignore' });
    if (res.status === 0 && !existsSync(target)) return;
    if (existsSync('/bin/chmod')) {
      spawnSync('/bin/chmod', ['-R', 'u+w', '--', target], { stdio: 'ignore' });
      const retry = spawnSync('/bin/rm', ['-rf', '--', target], { stdio: 'ignore' });
      if (retry.status === 0 && !existsSync(target)) return;
    }
  }
  rmSync(target, { force: true, recursive: true });
}

function removeFolder(main, item, { prune = true } = {}) {
  // Detach companion metadata before deleting, then native rm -rf + git worktree prune.
  if (item.kind === 'worktree') {
    const companion = companionOf(main);
    if (companion?.dir && companion.detach && existsSync(join(item.path, companion.dir))) execSync(companion.detach, { cwd: item.path, stdio: ['ignore', 'pipe', 'pipe'] });
  }
  fastRm(item.path);
  if (existsSync(item.path)) throw new Error(`could not remove ${item.path}`);
  if (item.kind === 'worktree' && prune) git(main, ['worktree', 'prune']);
}

const usageNow = (main, entry, context) => usageVerdict(usageFacts(main, entry, { ...context, cwds: processCwds(context.worktrees) }));

function rejudgeWorktree(repo, main, sessions, path, cached, { cleanLandedOnly = false } = {}) {
  const context = contextFor(repo, main, sessions, Date.now(), cached);
  const entry = context.worktrees.find((each) => each.path === path);
  if (!entry) return ['ask', 'git no longer lists it'];
  const { cleanLanded, verdict } = judgeWorktree(main, entry, context);
  if (verdict[0] !== 'safe') return verdict;
  if (cleanLandedOnly && !cleanLanded) return ['keep', 'worktree is no longer clean and landed'];
  return usageNow(main, entry, context) ?? verdict;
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
  const run = cleanLandedOnly ? null : runFolders(main, Date.now());
  const worktrees = listWorktrees(main);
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
        facts = runFacts(item.path, runContext(), run, { budgetEvict: Boolean(item.budgetEvict) });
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
        if (action === 'expire') item.patches = facts.repos.map((repo) => savePatch(repo, join(cleanupDir(main), `${saveName(repo)}.patch`))).filter(Boolean);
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

const RUNAWAY_MIN_ELAPSED_SEC = 3600;
const RUNAWAY_MIN_AVG_CPU_RATIO = 0.2;
const RUNAWAY_MIN_CPU_PCT = 10;
const RUNAWAY_CMD_RE = /(?:^|\/|\s)(?:bun|node|tsx|ts-node|vitest|jest|playwright|tsc|tsgo)(?:\.exe)?(?:\s|$)/u;
const RUNAWAY_EXCLUDE_RE = /(?:T3 Code|(?:^|\/|\s)(?:antigravity|claude|codex|opencode)(?:\s|$)|next\s+dev|next-server|wrangler\s+dev|vite\b|esbuild\s+--service|pstack\.pulse|plate-bot|aswap|local-ci\.mjs|cleanup\/scripts\/(?:scan|daily)\.mjs|tour-map\.mjs\s+studio|\bmcp\b|sentry-mcp)/iu;

export function parsePsElapsedSeconds(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return 0;
  const daySplit = text.split('-');
  const days = daySplit.length === 2 ? Number(daySplit[0]) : 0;
  const hms = (daySplit.length === 2 ? daySplit[1] : daySplit[0]).split(':').map(Number);
  if (!Number.isFinite(days) || hms.some((n) => !Number.isFinite(n))) return 0;
  if (hms.length === 3) return days * 86_400 + hms[0] * 3600 + hms[1] * 60 + hms[2];
  if (hms.length === 2) return days * 86_400 + hms[0] * 60 + hms[1];
  if (hms.length === 1) return days * 86_400 + hms[0];
  return 0;
}

export function findRunawayWorktreeProcesses(
  main,
  {
    cwds = null,
    minAvgCpuRatio = RUNAWAY_MIN_AVG_CPU_RATIO,
    minCpuPct = RUNAWAY_MIN_CPU_PCT,
    minElapsedSec = RUNAWAY_MIN_ELAPSED_SEC,
    psOutput = null,
    selfPid = process.pid,
  } = {}
) {
  const mainReal = real(main);
  const repoName = basename(mainReal);
  const roots = [
    real(join(main, '.claude', 'worktrees')),
    real(join(t3WorktreesRoot(), repoName)),
    real(join(homedir(), '.codex', 'worktrees')),
  ];
  const cwdList = cwds ?? cwdProcesses();
  if (!cwdList || cwdList.length === 0) return [];
  const cwdByPid = new Map();
  for (const row of cwdList) {
    if (!row?.pid || !row?.cwd) continue;
    const resolvedCwd = real(row.cwd);
    if (resolvedCwd === mainReal) continue;
    if (roots.some((root) => within(resolvedCwd, root))) {
      cwdByPid.set(Number(row.pid), resolvedCwd);
    }
  }
  if (cwdByPid.size === 0) return [];
  const rawPs =
    psOutput ??
    (() => {
      const res = spawnSync('ps', ['-axo', 'pid=,ppid=,etime=,time=,%cpu=,command='], {
        encoding: 'utf8',
        maxBuffer: 16 << 20,
        timeout: 5000,
      });
      return res.status === 0 ? res.stdout : '';
    })();
  if (!rawPs) return [];
  const found = [];
  for (const line of rawPs.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+([0-9.]+)\s+(.+)$/u);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    const elapsedSec = parsePsElapsedSeconds(m[3]);
    const cpuTimeSec = parsePsElapsedSeconds(m[4]);
    const cpuPct = Number(m[5]);
    const command = m[6];
    if (pid === selfPid) continue;
    const cwd = cwdByPid.get(pid);
    if (!cwd) continue;
    const avgCpuRatio = elapsedSec > 0 ? cpuTimeSec / elapsedSec : 0;
    if (elapsedSec < minElapsedSec || avgCpuRatio < minAvgCpuRatio || cpuPct < minCpuPct) continue;
    if (!RUNAWAY_CMD_RE.test(command) || RUNAWAY_EXCLUDE_RE.test(command)) continue;
    found.push({ avgCpuRatio: Math.round(avgCpuRatio * 100) / 100, command: command.slice(0, 180), cpuPct, cpuTimeSec, cwd, elapsedSec, pid, ppid });
  }
  return found;
}

export function reapRunawayWorktreeProcesses(
  main,
  { stop = stopProcesses, ...opts } = {}
) {
  const runaways = findRunawayWorktreeProcesses(main, opts);
  if (runaways.length === 0) return [];
  stop(runaways.map((r) => r.pid));
  return runaways;
}

const TERM_GRACE_MS = 5000;
const POLL_MS = 250;
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

function processesIn(path) {
  const found = cwdProcesses();
  return found && [...new Set(found.filter((each) => each.pid !== process.pid && within(real(each.cwd), path)).map((each) => each.pid))];
}

function stopProcesses(pids) {
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {}
  }
  for (let waited = 0; waited < TERM_GRACE_MS && pids.some(alive); waited += POLL_MS) sleep(POLL_MS);
  for (const pid of pids.filter(alive)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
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
      const busy = after === null ? 'lsof could not list the processes working in it' : after.length > 0 ? `${after.length} processes started in it during the save` : writtenSince(main, item, started) ? 'something wrote it during the save' : null;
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
  const caches = findCaches(main, 3, worktrees).flatMap(cacheRows).filter((path) => {
    const mtime = cacheMtime(path);
    return stale(mtime) && classifyCache({ path, inMain: true, held: false, production: existsSync(join(path, 'BUILD_ID')), hoursIdle: (now - mtime) / HOUR })[0] === 'safe';
  }).length;
  if (idle + caches === 0) return '';
  return `cleanup: ${idle} worktrees and ${caches} Next cache folders here show no git or cache writes for ${days} days; /cleanup removes the ones nothing uses and lists the rest.`;
}

function startDelete(repo, stamp) {
  const out = openSync(stamp, 'a');
  spawn(process.execPath, [fileURLToPath(import.meta.url), '--delete', '--repo', repo], { cwd: repo, detached: true, stdio: ['ignore', out, out] }).unref();
  closeSync(out);
}

function startDrain(repo, stamp) {
  const main = checkoutOf(repo);
  const out = openSync(stamp, 'a');
  spawn(process.execPath, [fileURLToPath(import.meta.url), '--delete', '--clean-landed-only', '--repo', main], { cwd: main, detached: true, stdio: ['ignore', out, out] }).unref();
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
  const lines = rows.map((item) => [item.verdict.toUpperCase().padEnd(4), gib(item.bytes).padStart(7), item.kind.padEnd(8), item.path, item.reason, ...(item.saved ? [`saved ${item.saved}`] : [])].join('  '));
  const outermost = items.filter((item) => !items.some((other) => other !== item && other.bytes !== null && within(item.path, other.path)));
  const total = (verdict) => {
    const group = items.filter((item) => item.verdict === verdict);
    const sized = outermost.filter((item) => item.verdict === verdict && item.bytes !== null);
    return sized.length === 0 ? `${group.length}` : `${group.length} (${gib(sized.reduce((sum, item) => sum + item.bytes, 0))})`;
  };
  lines.push('', `safe ${total('safe')}, ask ${total('ask')}, keep ${total('keep')}`);
  if (removed) {
    const sized = removed.filter((item) => item.bytes !== null);
    lines.push(sized.length > 0 ? `removed ${removed.length} items, ${gib(sized.reduce((sum, item) => sum + item.bytes, 0))} by du, which counts shared hard links and APFS clones again` : `removed ${removed.length} items`);
  }
  const saved = (removed ?? []).filter((item) => item.saved);
  if (saved.length > 0) lines.push(`saved what ${saved.length} worktrees alone held, one folder each, in ${dirname(saved[0].saved)}`);
  const clones = (removed ?? []).flatMap((item) => item.patches ?? []);
  if (clones.length > 0) lines.push(`saved the uncommitted changes of ${clones.length} clones as patches in ${dirname(clones[0])}`);
  if (expired?.length > 0) lines.push(`deleted ${expired.length} saves written more than a week ago, ${gib(expired.reduce((sum, item) => sum + (item.bytes ?? 0), 0))}, from ${dirname(expired[0].path)}`);
  if (prunedCompanionWorktrees > 0) lines.push(`pruned ${prunedCompanionWorktrees} orphaned companion worktree record${prunedCompanionWorktrees === 1 ? '' : 's'}`);
  if (prunedBranches?.total > 0) lines.push(`deleted ${prunedBranches.total} merged unattached local branch${prunedBranches.total === 1 ? '' : 'es'} (${prunedBranches.public} public, ${prunedBranches.companion} companion)`);
  if (reapedRunaways?.length > 0) lines.push(`reaped ${reapedRunaways.length} runaway worktree process${reapedRunaways.length === 1 ? '' : 'es'} (>1h, >=20% CPU)`);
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
      console.log(result.removed ? `REMOVED  ${result.path}${result.saved ? `  saved ${result.saved}` : ''}${stopped}` : `KEPT  ${result.path}  ${result.reason}${stopped}`);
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
    if (stamp) notes.push(`cleanup: removing in the background what nothing used for a day, as /cleanup does; its report goes to ${stamp}, and the line "auto cleanup: off" in ~/.claude/pstack-models.md turns this off.`);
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
  const results = (many ? checkoutsIn(resolve(value('--repos'))) : [repo]).map((each) =>
    argv.includes('--delete')
      ? deleteSafe({ repo: each, sessions, cleanLandedOnly })
      : scan({ repo: each, sessions, sizes: !argv.includes('--no-sizes'), worktreesOnly: cleanLandedOnly })
  );
  if (argv.includes('--json')) console.log(JSON.stringify(many ? results : results[0], null, 2));
  else console.log(results.map((result) => (many ? `## ${result.main}\n${render(result)}` : render(result))).join('\n\n'));
  return 0;
}

// exitCode instead of exit, so a long report piped elsewhere finishes writing.
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
