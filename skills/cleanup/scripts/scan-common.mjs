import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const HOUR = 3_600_000;
export const WEEK = 7 * 24;
export const RUN_RETENTION_HOURS = 3 * 24;
export const LOCAL_CI_RETENTION_HOURS = 2 * 24;
export const BUDGET_EVICT_MIN_QUIET_HOURS = 24;
export const ARTIFACT_BUDGET_BYTES = 250 * 1024 * 1024;
export const ARTIFACT_BUDGET_TARGET_BYTES = 180 * 1024 * 1024;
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

export const tryGit = (cwd, args) => {
  try {
    return git(cwd, args);
  } catch {
    return null;
  }
};

export const resolves = (cwd, ref) => tryGit(cwd, ['rev-parse', '--verify', '--quiet', ref]) !== null;
export const remoteDefault = (main) => tryGit(main, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD']);

export const isAncestor = (cwd, ancestor, descendant) => {
  try {
    execFileSync('git', ['--no-optional-locks', 'merge-base', '--is-ancestor', ancestor, descendant], { cwd, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

export const real = (path) => (existsSync(path) ? realpathSync.native(path) : resolve(path));
export const within = (path, root) => path === root || path.startsWith(root + sep);
export const gib = (bytes) => (bytes === null ? '?' : `${(bytes / 1024 ** 3).toFixed(1)}G`);
export const firstLineError = (err) => String(err?.message ?? err).split('\n')[0];
export const plural = (n, singular, many = `${singular}s`) => `${n} ${n === 1 ? singular : many}`;
export const isMainModule = (url) => Boolean(process.argv[1] && real(process.argv[1]) === real(fileURLToPath(url)));

export const statOrNull = (path) => {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
};

export const newestMtime = (paths) => Math.max(0, ...paths.map(statOrNull).filter(Boolean).map((s) => s.mtimeMs));
export const newestChange = (paths) => Math.max(0, ...paths.map(statOrNull).filter(Boolean).map((s) => Math.max(s.mtimeMs, s.ctimeMs)));

export const entriesOf = (dir) => {
  try {
    return readdirSync(dir).map((name) => join(dir, name));
  } catch {
    return [];
  }
};

// git gc's reflog expire rewrites logs/HEAD at once, so read the newest entry's timestamp.
export function reflogTime(admin) {
  try {
    const last = readFileSync(join(admin, 'logs', 'HEAD'), 'utf8').trimEnd().split('\n').at(-1);
    return Number(/> (\d+) [+-]\d{4}(\t|$)/u.exec(last)?.[1] ?? 0) * 1000;
  } catch {
    return 0;
  }
}

export const adminMtime = (admin) => Math.max(newestMtime([join(admin, 'index'), join(admin, 'HEAD')]), reflogTime(admin));

// A symlink, such as a linked node_modules, holds no work; removal deletes only the link.
export const holdsFiles = (path) =>
  readdirSync(path, { withFileTypes: true }).some((e) => e.isFile() || (e.isDirectory() && holdsFiles(join(path, e.name))));

// git marks a worktree prunable once its folder lost the .git link.
export const unlinked = (entry) => 'prunable' in entry && existsSync(entry.path);
export const commonDir = (repo) => git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
export const checkoutOf = (repo) => real(dirname(commonDir(repo)));

export function listWorktrees(main) {
  const entries = [];
  for (const block of git(main, ['worktree', 'list', '--porcelain']).split('\n\n')) {
    const fields = Object.fromEntries(
      block.split('\n').map((line) => {
        const sp = line.indexOf(' ');
        return sp === -1 ? [line, ''] : [line.slice(0, sp), line.slice(sp + 1)];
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
  const dir = join(commonDir(main), 'cleanup');
  mkdirSync(dir, { recursive: true });
  return dir;
}

const pstackConfig = (main) => {
  try {
    return JSON.parse(readFileSync(join(main, '.agents', 'pstack.json'), 'utf8'));
  } catch {
    return null;
  }
};

export const runRoot = (main) => {
  const plans = pstackConfig(main)?.plans;
  return typeof plans === 'string' && plans ? join(plans, 'artifacts') : null;
};

export const workingBranchOf = (main) => {
  const branch = pstackConfig(main)?.branch;
  return typeof branch === 'string' && branch.trim() ? branch.trim() : null;
};

export const companionOf = (main) => pstackConfig(main)?.companion ?? null;
export const t3WorktreesRoot = () => real(join(homedir(), '.t3', 'worktrees'));
export const agentRoots = (main) =>
  [join(main, '.claude', 'worktrees'), join(main, 'docs', 'plans', 'artifacts'), t3WorktreesRoot(), tmpdir(), '/tmp', '/private/tmp'].map(real);
export const nestedIn = (path, worktrees) => worktrees.find((other) => other.path !== path && within(other.path, path))?.path ?? null;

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
    if (spawnSync('/bin/rm', ['-rf', '--', target], { stdio: 'ignore' }).status === 0 && !existsSync(target)) return;
    if (existsSync('/bin/chmod')) {
      spawnSync('/bin/chmod', ['-R', 'u+w', '--', target], { stdio: 'ignore' });
      if (spawnSync('/bin/rm', ['-rf', '--', target], { stdio: 'ignore' }).status === 0 && !existsSync(target)) return;
    }
  }
  rmSync(target, { force: true, recursive: true });
}
