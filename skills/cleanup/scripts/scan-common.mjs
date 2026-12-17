import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import process from 'node:process';

export const HOUR = 3_600_000;
export const WEEK = 7 * 24;
export const RUN_RETENTION_HOURS = 3 * 24;
export const LOCAL_CI_RETENTION_HOURS = 2 * 24;
export const ARTIFACT_BUDGET_BYTES = 400 * 1024 * 1024;
export const ARTIFACT_BUDGET_TARGET_BYTES = 300 * 1024 * 1024;
export const IGNORED_LIMIT = 20_000;
export const OVERFLOW = `more than ${IGNORED_LIMIT} ignored files to compare with the checkout`;
export const UNMERGED = 'an unresolved merge, whose index stages a patch cannot save';
export const AUTO_LOCK_RE = /^(?:scan\.mjs --landed kept worktree:|ASK\s)/u;

export const git = (cwd, args) =>
  execFileSync('git', ['--no-optional-locks', ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: Number.POSITIVE_INFINITY,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).replace(/\n+$/u, '');

export const gitBytes = (path, args, env = process.env) =>
  execFileSync('git', ['--no-optional-locks', ...args], {
    cwd: path,
    env,
    maxBuffer: Number.POSITIVE_INFINITY,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

export const resolves = (cwd, ref) => {
  try {
    git(cwd, ['rev-parse', '--verify', '--quiet', ref]);
    return true;
  } catch {
    return false;
  }
};

export const remoteDefault = (main) => {
  try {
    return git(main, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD']);
  } catch {
    return null;
  }
};

export const isAncestor = (cwd, ancestor, descendant) => {
  try {
    execFileSync('git', ['--no-optional-locks', 'merge-base', '--is-ancestor', ancestor, descendant], {
      cwd,
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
};

export const real = (path) => (existsSync(path) ? realpathSync.native(path) : resolve(path));
export const within = (path, root) => path === root || path.startsWith(root + sep);

export const statOrNull = (path) => {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
};

export const newestMtime = (paths) =>
  Math.max(0, ...paths.map(statOrNull).filter(Boolean).map((stat) => stat.mtimeMs));

export const newestChange = (paths) =>
  Math.max(0, ...paths.map(statOrNull).filter(Boolean).map((stat) => Math.max(stat.mtimeMs, stat.ctimeMs)));

export const entriesOf = (dir) => {
  try {
    return readdirSync(dir).map((name) => join(dir, name));
  } catch {
    return [];
  }
};

// git gc's reflog expire rewrites the logs/HEAD of every worktree at once, so
// the clock reads the time of its newest entry rather than the file's.
export function reflogTime(admin) {
  try {
    const last = readFileSync(join(admin, 'logs', 'HEAD'), 'utf8').trimEnd().split('\n').at(-1);
    return Number(/> (\d+) [+-]\d{4}(\t|$)/u.exec(last)?.[1] ?? 0) * 1000;
  } catch {
    return 0;
  }
}

export const adminMtime = (admin) => Math.max(newestMtime([join(admin, 'index'), join(admin, 'HEAD')]), reflogTime(admin));

// A symlink, such as a linked node_modules, holds no work, and removal deletes
// only the link.
export const holdsFiles = (path) =>
  readdirSync(path, { withFileTypes: true }).some(
    (entry) => entry.isFile() || (entry.isDirectory() && holdsFiles(join(path, entry.name)))
  );

// git marks a worktree prunable once its folder lost the .git link, and a git
// command run there reads whichever repository encloses the folder instead.
export const unlinked = (entry) => 'prunable' in entry && existsSync(entry.path);

export function checkoutOf(repo) {
  return real(dirname(git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir'])));
}

export function listWorktrees(main) {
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

export function adminDir(path) {
  const pointer = join(path, '.git');
  if (!existsSync(pointer) || statSync(pointer).isDirectory()) return null;
  const target = readFileSync(pointer, 'utf8').replace(/^gitdir: /u, '').trim();
  return isAbsolute(target) ? target : resolve(path, target);
}

export function cleanupDir(main) {
  const dir = join(git(main, ['rev-parse', '--path-format=absolute', '--git-common-dir']), 'cleanup');
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function runRoot(main) {
  try {
    const { plans } = JSON.parse(readFileSync(join(main, '.agents', 'pstack.json'), 'utf8'));
    return typeof plans === 'string' && plans ? join(plans, 'artifacts') : null;
  } catch {
    return null;
  }
}

export function companionOf(main) {
  try {
    return JSON.parse(readFileSync(join(main, '.agents', 'pstack.json'), 'utf8')).companion ?? null;
  } catch {
    return null;
  }
}

// Agents also add worktrees beside the checkout: Codex on a codex/ branch or a
// detached HEAD for a proof, Claude on a claude/ branch, T3 under ~/.t3/worktrees.
export const t3WorktreesRoot = () => real(join(homedir(), '.t3', 'worktrees'));

export const agentRoots = (main) =>
  [join(main, '.claude', 'worktrees'), join(main, 'docs', 'plans', 'artifacts'), t3WorktreesRoot(), tmpdir(), '/tmp', '/private/tmp'].map(real);

export const nestedIn = (path, worktrees) =>
  worktrees.find((other) => other.path !== path && within(other.path, path))?.path ?? null;

export const sizeOf = (path) => {
  try {
    return Number(execFileSync('du', ['-sk', path], { encoding: 'utf8' }).split('\t')[0]) * 1024;
  } catch {
    return null;
  }
};

export const configDir = () => process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');

export function fastRm(target) {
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
