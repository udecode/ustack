// Installed by the sync-pstack skill.

import { spawn, spawnSync } from 'node:child_process';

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

export function remoteWorkingBranch(remote = 'origin', timeoutMs = 60_000) {
  const listed = gitNet(timeoutMs, 'ls-remote', '--symref', remote, 'HEAD');
  if (listed.status !== 0) return null;
  const head = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(listed.stdout)?.[1];
  const tip = /^([0-9a-f]{40,64})\s+HEAD$/m.exec(listed.stdout)?.[1];
  if (!head || !tip) return null;
  if (git('cat-file', '-e', `${tip}^{commit}`).status !== 0 && gitNet(timeoutMs, 'fetch', '--quiet', remote, `+refs/heads/${head}:refs/remotes/${remote}/${head}`).status !== 0) return null;
  const shown = git('show', `${tip}:.agents/pstack.json`);
  if (shown.status !== 0) return null;
  try {
    return JSON.parse(shown.stdout).branch ?? null;
  } catch {
    return null;
  }
}
