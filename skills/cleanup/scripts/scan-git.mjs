import { execFileSync, execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import process from 'node:process';

import { CACHE } from './scan-caches.mjs';
import {
  HOUR,
  IGNORED_LIMIT,
  OVERFLOW,
  adminDir,
  cleanupDir,
  companionOf,
  entriesOf,
  fastRm,
  git,
  gitBytes,
  newestChange,
  real,
  remoteDefault,
  resolves,
  runRoot,
  sizeOf,
  statOrNull,
  within,
} from './scan-common.mjs';

const RECREATED = new Set(['node_modules', '.turbo', '.DS_Store']);
const PACKAGE_OUTPUT = new Set(['dist', 'build', 'out', 'coverage', '.cache', '.vite', '.vite-temp', '.swc']);
const SAVE_RETENTION_HOURS = 2 * 24;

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
  if (one.isSymbolicLink() || two.isSymbolicLink()) {
    return one.isSymbolicLink() && two.isSymbolicLink() && readlinkSync(a) === readlinkSync(b);
  }
  if (!one.isFile() || !two.isFile()) return false;
  return (one.mode & 0o111) === (two.mode & 0o111) && one.size === two.size && readFileSync(a).equals(readFileSync(b));
}

export function statusEntries(path) {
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

export const isUnmerged = (entry) => entry.x === 'U' || entry.y === 'U' || (entry.x === entry.y && 'AD'.includes(entry.x));

export const nestedRepos = (path, entries) => entries.filter((entry) => existsSync(join(path, entry.file, '.git'))).length;

function checkoutHoldsHunks(main, path, entry) {
  if (!/^[ M]{2}$/u.test(entry.x + entry.y) || !statOrNull(join(main, entry.file))?.isFile()) return false;
  const scratch = mkdtempSync(join(tmpdir(), 'cleanup-merge-'));
  try {
    const base = join(scratch, 'base');
    writeFileSync(
      base,
      execFileSync('git', ['--no-optional-locks', 'show', `HEAD:${entry.file}`], {
        cwd: path,
        maxBuffer: Number.POSITIVE_INFINITY,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
    );
    const ours = join(main, entry.file);
    const merged = execFileSync('git', ['merge-file', '-p', ours, base, join(path, entry.file)], {
      maxBuffer: Number.POSITIVE_INFINITY,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return merged.equals(readFileSync(ours));
  } catch {
    return false;
  } finally {
    rmSync(scratch, { force: true, recursive: true });
  }
}

export function compareWithCheckout(main, path, listings) {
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

export function ignoredWork(main, path, { listings = new Map(), root = null, byContent = false, compare = true } = {}) {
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
  return execFileSync('git', ['--no-optional-locks', 'reflog', 'show', '--format=%H', `worktrees/${basename(record)}/HEAD`], {
    cwd: main,
    encoding: 'utf8',
    maxBuffer: Number.POSITIVE_INFINITY,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

function unreachedList(main, entry, options, reflog = true) {
  const history = reflog ? reflogOf(main, entry) : '';
  const tips = [...new Set([entry.HEAD, ...history.split('\n')].filter(Boolean))];
  const input = [...tips, '--not', '--branches', '--tags', '--remotes', ''].join('\n');
  return execFileSync('git', ['--no-optional-locks', 'rev-list', ...options, '--ignore-missing', '--stdin'], {
    cwd: main,
    encoding: 'utf8',
    input,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
}

export function unreachedCommits(main, entry, reflog = true) {
  try {
    return Number(unreachedList(main, entry, ['--count'], reflog));
  } catch {
    return null;
  }
}

// A squash landing leaves the task's own commits in its worktree's HEAD
// history, so one counts as landed when each file it writes has its content
// in the checkout's HEAD or upstream, or changed there after it.
export function unlandedCommits(main, entry, reflog = true) {
  try {
    const commits = unreachedList(main, entry, ['--no-merges'], reflog).split('\n').filter(Boolean);
    if (commits.length === 0) return 0;
    const bases = ['HEAD', '@{upstream}'].filter((ref) => resolves(main, ref));
    const trees = bases.map(
      (ref) =>
        new Map(
          git(main, ['ls-tree', '-r', '-z', ref])
            .split('\0')
            .filter(Boolean)
            .map((line) => [line.slice(line.indexOf('\t') + 1), line.split(' ')[2].split('\t')[0]])
        )
    );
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

export function commitsAheadOf(main, entry, baseRef) {
  if (!baseRef || !entry.HEAD) return null;
  try {
    return Number(git(main, ['rev-list', '--count', `${baseRef}..${entry.HEAD}`]));
  } catch {
    return null;
  }
}

export function companionCleanAndLanded(main, path) {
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

export const saveName = (path) => `${basename(path).replace(/[^\w-]/gu, '-')}-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;

const savedAt = (name) => {
  const stamp = /-([0-9a-z]+)-[0-9a-f]{6}(?:\.partial)?$/u.exec(name)?.[1];
  return stamp ? Number.parseInt(stamp, 36) : null;
};

const stampOverADayOld = (name, now) => {
  const at = savedAt(name);
  return at !== null && now - at > 24 * HOUR;
};

export function dropStaleSaves(main, now) {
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
  const base =
    remoteDefault(main) ??
    (resolves(main, 'refs/remotes/origin/next')
      ? 'refs/remotes/origin/next'
      : resolves(main, 'refs/remotes/origin/main')
        ? 'refs/remotes/origin/main'
        : null);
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
  const commits = unreachedList(main, entry, ['--parents'])
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split(' '));
  if (commits.length === 0) return;
  const parents = new Set(commits.flatMap(([, ...each]) => each));
  const refs = commits
    .map(([sha]) => sha)
    .filter((sha) => !parents.has(sha))
    .map((sha, at) => [`refs/cleanup/${name}/${at + 1}`, sha]);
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

// Starting from the worktree's index, not HEAD, keeps a file that git add -f
// tracks although an ignore rule matches it, which git add -A skips.
export function savePatch(path, file) {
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
export function saveWork(main, item, entry) {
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
export function writtenSince(main, item, started) {
  if (!existsSync(item.path) || item.unlinked) return false;
  const admin = adminDir(item.path);
  const meta = admin ? newestChange(['index', 'HEAD', join('logs', 'HEAD')].map((each) => join(admin, each))) : 0;
  const files = newestChange(statusEntries(item.path).map((each) => join(item.path, each.file)));
  return Math.max(meta, files, ignoredWork(main, item.path, { root: runRoot(main), compare: false }).changed) >= started;
}

export function removeFolder(main, item, { prune = true } = {}) {
  // Detach companion metadata before deleting, then native rm -rf + git worktree prune.
  if (item.kind === 'worktree') {
    const companion = companionOf(main);
    if (companion?.dir && companion.detach && existsSync(join(item.path, companion.dir))) {
      execSync(companion.detach, { cwd: item.path, stdio: ['ignore', 'pipe', 'pipe'] });
    }
  }
  fastRm(item.path);
  if (existsSync(item.path)) throw new Error(`could not remove ${item.path}`);
  if (item.kind === 'worktree' && prune) git(main, ['worktree', 'prune']);
}
