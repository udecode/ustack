// Installed by the sync-pstack skill.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const STOPS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
// A 5xx or a lost connection can pass on a later try; a 4xx refuses the request.
export const TRANSIENT = /^fatal: unable to access '[^']*': (?!The requested URL returned error: 4)|^ssh: (?:connect to host|Could not resolve hostname) |^error: RPC failed; (?!HTTP 4)/mu;
export const STALL = /Operation too slow|Connection timed out|Operation timed out/iu;
export const DEFAULT_NET_TIMEOUT_MS = 3 * 60_000;
const NET_LOW_SPEED_LIMIT = 1000;
const NET_LOW_SPEED_TIME_S = 60;

export const netGitEnv = (timeoutMs = DEFAULT_NET_TIMEOUT_MS) => ({
  ...process.env,
  GIT_HTTP_LOW_SPEED_LIMIT: String(NET_LOW_SPEED_LIMIT),
  GIT_HTTP_LOW_SPEED_TIME: String(Math.min(NET_LOW_SPEED_TIME_S, Math.max(1, Math.ceil(timeoutMs / 1000)))),
});

// Runs a child in its own process group so timeouts and parent signals terminate every descendant (including git-remote-https).
export function spawnBounded(command, args, { timeoutMs, killGraceMs, stdio, shell = false, env } = {}) {
  return new Promise((resolve) => {
    const child = shell ? spawn(command, { shell: true, stdio, detached: true, env }) : spawn(command, args, { stdio, detached: true, env });
    let stderr = '';
    if (child.stderr) child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
    const killGroup = (signal) => {
      try {
        process.kill(-child.pid, signal);
      } catch (error) {
        if (error.code !== 'ESRCH' && error.code !== 'EPERM') throw error;
      }
    };
    const pass = (signal) => {
      killGroup(signal);
      for (const stop of STOPS) process.off(stop, pass);
      process.kill(process.pid, signal);
    };
    for (const stop of STOPS) process.on(stop, pass);
    let timedOut = false;
    let killTimer = null;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup('SIGTERM');
      killTimer = setTimeout(() => killGroup('SIGKILL'), killGraceMs);
    }, timeoutMs);
    child.on('close', (status) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      for (const stop of STOPS) process.off(stop, pass);
      if (timedOut) killGroup('SIGKILL');
      resolve({ status, stderr, timedOut });
    });
  });
}

export async function gitNetAsync(args, timeoutMs = DEFAULT_NET_TIMEOUT_MS) {
  if (timeoutMs <= 0) return { status: 124, stderr: 'git network command exceeded deadline', timedOut: true };
  const run = await spawnBounded('git', args, {
    timeoutMs,
    killGraceMs: Math.min(5000, Math.max(100, Math.floor(timeoutMs / 2))),
    stdio: ['ignore', 'ignore', 'pipe'],
    env: netGitEnv(timeoutMs),
  });
  if (!run.timedOut) return run;
  const note = `timed out after ${Math.round(timeoutMs / 1000) || '<1'}s`;
  return { status: 124, stderr: run.stderr.trim() ? `${run.stderr.trim()}\n${note}` : note, timedOut: true };
}

export const isStall = (run) => Boolean(run && run.status !== 0 && (run.timedOut || STALL.test(run.stderr)));
export const isTransient = (run) => Boolean(run && run.status !== 0 && (isStall(run) || TRANSIENT.test(run.stderr)));

const git = (...args) => spawnSync('git', args, { encoding: 'utf8' });
const gitNet = (timeoutMs, ...args) => spawnSync('git', args, { encoding: 'utf8', timeout: timeoutMs, env: netGitEnv(timeoutMs) });

function parseBranch(text) {
  try {
    const branch = JSON.parse(text)?.branch;
    return typeof branch === 'string' && branch.trim() ? branch.trim() : null;
  } catch {
    return null;
  }
}

function readJson(path) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function mainCheckoutRoot() {
  const common = git('rev-parse', '--path-format=absolute', '--git-common-dir');
  if (common.status !== 0 || !common.stdout.trim()) return null;
  const dir = common.stdout.trim();
  return basename(dir) === '.git' ? dirname(dir) : null;
}

function sameDir(a, b) {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return a === b;
  }
}

function companionGitDir(explicitDir, mainRoot) {
  const localConfig = readJson('.agents/pstack.json');
  const mainConfig = mainRoot ? readJson(join(mainRoot, '.agents/pstack.json')) : null;
  const names = [explicitDir, localConfig?.companion?.dir, mainConfig?.companion?.dir, '.git-private'].filter(
    (name, idx, all) => typeof name === 'string' && name.trim() && all.indexOf(name) === idx,
  );
  for (const name of names) {
    if (existsSync(name)) return name;
    if (mainRoot) {
      const inMain = join(mainRoot, name);
      if (existsSync(inMain)) return inMain;
    }
  }
  return null;
}

function readRemoteHead(prefix, remote, timeoutMs) {
  const listed = gitNet(timeoutMs, ...prefix, 'ls-remote', '--symref', remote, 'HEAD');
  if (listed.status !== 0) return { ok: false, head: null, branch: null };
  const head = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(listed.stdout)?.[1] ?? null;
  const tip = /^([0-9a-f]{40,64})\s+HEAD$/m.exec(listed.stdout)?.[1] ?? null;
  if (!head || !tip) return { ok: false, head: null, branch: null };
  const trackingRef = `refs/remotes/${remote}/${head}`;
  const needFetch =
    git(...prefix, 'cat-file', '-e', `${tip}^{commit}`).status !== 0 ||
    git(...prefix, 'show-ref', '--verify', '--quiet', trackingRef).status !== 0;
  if (needFetch && gitNet(timeoutMs, ...prefix, 'fetch', '--quiet', remote, `+refs/heads/${head}:${trackingRef}`).status !== 0) {
    return { ok: false, head, branch: null };
  }
  const shown = git(...prefix, 'show', `${tip}:.agents/pstack.json`);
  return { ok: true, head, branch: shown.status === 0 ? parseBranch(shown.stdout) : null };
}

function readRemoteBranch(prefix, remote, branchName, timeoutMs) {
  const listed = gitNet(timeoutMs, ...prefix, 'ls-remote', remote, `refs/heads/${branchName}`);
  if (listed.status !== 0) return null;
  const tip = /^([0-9a-f]{40,64})\s+/m.exec(listed.stdout)?.[1];
  if (!tip) return null;
  const trackingRef = `refs/remotes/${remote}/${branchName}`;
  const needFetch =
    git(...prefix, 'cat-file', '-e', `${tip}^{commit}`).status !== 0 ||
    git(...prefix, 'show-ref', '--verify', '--quiet', trackingRef).status !== 0;
  if (needFetch && gitNet(timeoutMs, ...prefix, 'fetch', '--quiet', remote, `+refs/heads/${branchName}:${trackingRef}`).status !== 0) {
    return null;
  }
  const shown = git(...prefix, 'show', `${tip}:.agents/pstack.json`);
  return shown.status === 0 ? parseBranch(shown.stdout) : null;
}

function readLocalRefBranch(prefix, refs) {
  for (const ref of refs) {
    if (!ref) continue;
    const shown = git(...prefix, 'show', `${ref}:.agents/pstack.json`);
    if (shown.status === 0) {
      const branch = parseBranch(shown.stdout);
      if (branch) return branch;
    }
  }
  return null;
}

export function resolveRemoteWorkingBranch(remote = 'origin', timeoutMs = 60_000, { companionDir } = {}) {
  const pub = readRemoteHead([], remote, timeoutMs);
  if (pub.branch) return { branch: pub.branch, head: pub.head, reachable: true };

  const mainRoot = mainCheckoutRoot();
  const compDir = companionGitDir(companionDir, mainRoot);
  if (compDir) {
    const compPrefix = ['--git-dir', compDir];
    const priv = readRemoteHead(compPrefix, 'origin', timeoutMs);
    if (priv.branch) return { branch: priv.branch, head: pub.head ?? priv.head, reachable: true };
    if (priv.ok && pub.head && pub.head !== priv.head) {
      const byPubHead = readRemoteBranch(compPrefix, 'origin', pub.head, timeoutMs);
      if (byPubHead) return { branch: byPubHead, head: pub.head, reachable: true };
    }
    if (!priv.ok) {
      const cached = readLocalRefBranch(compPrefix, [
        pub.head ? `refs/remotes/origin/${pub.head}` : null,
        'refs/remotes/origin/HEAD',
      ]);
      if (cached) return { branch: cached, head: pub.head, reachable: false };
    }
  }

  if (!pub.ok) {
    const cached = readLocalRefBranch([], [`refs/remotes/${remote}/HEAD`]);
    if (cached) return { branch: cached, head: null, reachable: false };
  }

  if (mainRoot && !sameDir(process.cwd(), mainRoot)) {
    const mainConfig = readJson(join(mainRoot, '.agents/pstack.json'));
    const mainBranch = typeof mainConfig?.branch === 'string' && mainConfig.branch.trim() ? mainConfig.branch.trim() : null;
    if (mainBranch && !mainConfig?.protected) {
      const mainCurrent = git('-C', mainRoot, 'branch', '--show-current').stdout.trim();
      if (mainCurrent === mainBranch || (pub.head && pub.head === mainBranch)) {
        return { branch: mainBranch, head: pub.head, reachable: false };
      }
    }
  }

  return { branch: null, head: pub.head, reachable: pub.ok };
}

export function remoteWorkingBranch(remote = 'origin', timeoutMs = 60_000, options) {
  return resolveRemoteWorkingBranch(remote, timeoutMs, options).branch;
}
