import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import process from 'node:process';

import { real, t3WorktreesRoot, within } from './scan-common.mjs';

const TURBO_BIN_RE = /(?:^|\/)turbo(?:\.exe)?$/u;
const NEXT_DETACHED_FLUSH_RE = /next\/dist\/telemetry\/detached-flush\.js(?:\s|$)/u;
const RUNAWAY_CMD_RE = /(?:^|\/|\s)(?:bun|node|tsx|ts-node|vitest|jest|playwright|tsc|tsgo)(?:\.exe)?(?:\s|$)/u;
const RUNAWAY_EXCLUDE_RE = /(?:T3 Code|(?:^|\/|\s)(?:antigravity|claude|codex|opencode)(?:\s|$)|next\s+dev|next-server|wrangler\s+dev|vite\b|esbuild\s+--service|pstack\.pulse|plate-bot|aswap|local-ci\.mjs|cleanup\/scripts\/(?:scan|daily)\.mjs|tour-map\.mjs\s+studio|\bmcp\b|sentry-mcp)/iu;
const PS_OPTS = { encoding: 'utf8', maxBuffer: 16 << 20, timeout: 5000 };

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export function cwdProcesses() {
  try {
    const out = execFileSync('lsof', ['-a', '-d', 'cwd', '-Fpn'], {
      encoding: 'utf8',
      maxBuffer: Number.POSITIVE_INFINITY,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const found = [];
    let pid = null;
    for (const line of out.split('\n')) {
      if (line.startsWith('p')) pid = Number(line.slice(1));
      else if (line.startsWith('n')) found.push({ pid, cwd: line.slice(1) });
    }
    return found;
  } catch {
    return null;
  }
}

function isTurboDaemonCommand(command) {
  const tokens = command.trim().split(/\s+/u).filter(Boolean);
  if (tokens.length < 2) return false;
  const binIdx = /(?:^|\/)(?:env|node|bun)$/u.test(tokens[0]) ? 1 : 0;
  if (!tokens[binIdx] || !TURBO_BIN_RE.test(tokens[binIdx])) return false;
  const rest = tokens.slice(binIdx + 1);
  return !rest.includes('--no-daemon') && rest.find((arg) => !arg.startsWith('-')) === 'daemon';
}

export const isDetachedWorktreeDaemon = (proc) =>
  Number(proc?.ppid) === 1 &&
  typeof proc?.command === 'string' &&
  (NEXT_DETACHED_FLUSH_RE.test(proc.command) || isTurboDaemonCommand(proc.command));

export function processMetaByPid(pids) {
  const unique = [...new Set(pids.filter((pid) => Number.isInteger(pid) && pid > 0))];
  const byPid = new Map();
  if (unique.length === 0) return byPid;
  const { stdout } = spawnSync('ps', ['-ww', '-o', 'pid=,ppid=,command=', '-p', unique.join(',')], PS_OPTS);
  for (const line of (stdout ?? '').split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/u);
    if (m) byPid.set(Number(m[1]), { command: m[3], pid: Number(m[1]), ppid: Number(m[2]) });
  }
  return byPid;
}

export function filterActiveWorktreeCwds(rows, worktrees, metaByPid = null) {
  if (!rows) return null;
  const wtPaths = worktrees.map((e) => e.path);
  const candidatePids = rows
    .filter((r) => r?.cwd && r?.pid && wtPaths.some((wt) => within(real(r.cwd), wt)))
    .map((r) => r.pid);
  const meta = metaByPid ?? processMetaByPid(candidatePids);
  return rows.filter((r) => !isDetachedWorktreeDaemon(meta.get(r.pid))).map((r) => r.cwd);
}

export function processCwds(worktrees = null) {
  const rows = cwdProcesses();
  return rows && (worktrees ? filterActiveWorktreeCwds(rows, worktrees) : rows.map((each) => each.cwd));
}

// lsof exits 1 with nothing on stderr when no process has any of the files open.
export function held(files) {
  const existing = files.filter(existsSync);
  if (existing.length === 0) return false;
  try {
    execFileSync('lsof', ['-t', ...existing], { stdio: ['ignore', 'ignore', 'pipe'] });
    return true;
  } catch (error) {
    return error.status !== 1 || String(error.stderr ?? '').trim() ? null : false;
  }
}

export function processesIn(path) {
  const found = cwdProcesses();
  return found && [...new Set(found.filter((e) => e.pid !== process.pid && within(real(e.cwd), path)).map((e) => e.pid))];
}

export function stopProcesses(pids) {
  const signal = (list, sig) => {
    for (const pid of list) {
      try {
        process.kill(pid, sig);
      } catch {}
    }
  };
  signal(pids, 'SIGTERM');
  for (let waited = 0; waited < 5000 && pids.some(alive); waited += 250) sleep(250);
  signal(pids.filter(alive), 'SIGKILL');
}

export function parsePsElapsedSeconds(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return 0;
  const [left, right] = text.split('-');
  const days = right !== undefined ? Number(left) : 0;
  const hms = (right ?? left).split(':').map(Number);
  if (!Number.isFinite(days) || hms.length > 3 || hms.some((n) => !Number.isFinite(n))) return 0;
  return days * 86_400 + hms.reduce((acc, n) => acc * 60 + n, 0);
}

export function findRunawayWorktreeProcesses(
  main,
  { cwds = null, minAvgCpuRatio = 0.2, minCpuPct = 10, minElapsedSec = 3600, psOutput = null, selfPid = process.pid } = {}
) {
  const mainReal = real(main);
  const roots = [join(main, '.claude', 'worktrees'), join(t3WorktreesRoot(), basename(mainReal)), join(homedir(), '.codex', 'worktrees')].map(real);
  const cwdByPid = new Map();
  for (const row of cwds ?? cwdProcesses() ?? []) {
    if (!row?.pid || !row?.cwd) continue;
    const resolvedCwd = real(row.cwd);
    if (resolvedCwd !== mainReal && roots.some((root) => within(resolvedCwd, root))) cwdByPid.set(Number(row.pid), resolvedCwd);
  }
  if (cwdByPid.size === 0) return [];
  const rawPs =
    psOutput ??
    (() => {
      const res = spawnSync('ps', ['-axo', 'pid=,ppid=,etime=,time=,%cpu=,command='], PS_OPTS);
      return res.status === 0 ? res.stdout : '';
    })();
  const found = [];
  for (const line of rawPs.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+([0-9.]+)\s+(.+)$/u);
    if (!m) continue;
    const pid = Number(m[1]);
    const cwd = pid !== selfPid ? cwdByPid.get(pid) : null;
    if (!cwd) continue;
    const elapsedSec = parsePsElapsedSeconds(m[3]);
    const cpuTimeSec = parsePsElapsedSeconds(m[4]);
    const cpuPct = Number(m[5]);
    const avgCpuRatio = elapsedSec > 0 ? cpuTimeSec / elapsedSec : 0;
    if (elapsedSec < minElapsedSec || avgCpuRatio < minAvgCpuRatio || cpuPct < minCpuPct) continue;
    if (!RUNAWAY_CMD_RE.test(m[6]) || RUNAWAY_EXCLUDE_RE.test(m[6])) continue;
    found.push({
      avgCpuRatio: Math.round(avgCpuRatio * 100) / 100,
      command: m[6].slice(0, 180),
      cpuPct,
      cpuTimeSec,
      cwd,
      elapsedSec,
      pid,
      ppid: Number(m[2]),
    });
  }
  return found;
}

export function reapRunawayWorktreeProcesses(main, { stop = stopProcesses, ...opts } = {}) {
  const runaways = findRunawayWorktreeProcesses(main, opts);
  if (runaways.length > 0) stop(runaways.map((r) => r.pid));
  return runaways;
}
