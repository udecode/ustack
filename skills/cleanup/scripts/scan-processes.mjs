import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import process from 'node:process';

import { real, t3WorktreesRoot, within } from './scan-common.mjs';

const TURBO_BIN_RE = /(?:^|\/)turbo(?:\.exe)?$/u;
const NEXT_DETACHED_FLUSH_RE = /next\/dist\/telemetry\/detached-flush\.js(?:\s|$)/u;

const RUNAWAY_MIN_ELAPSED_SEC = 3600;
const RUNAWAY_MIN_AVG_CPU_RATIO = 0.2;
const RUNAWAY_MIN_CPU_PCT = 10;
const RUNAWAY_CMD_RE = /(?:^|\/|\s)(?:bun|node|tsx|ts-node|vitest|jest|playwright|tsc|tsgo)(?:\.exe)?(?:\s|$)/u;
const RUNAWAY_EXCLUDE_RE = /(?:T3 Code|(?:^|\/|\s)(?:antigravity|claude|codex|opencode)(?:\s|$)|next\s+dev|next-server|wrangler\s+dev|vite\b|esbuild\s+--service|pstack\.pulse|plate-bot|aswap|local-ci\.mjs|cleanup\/scripts\/(?:scan|daily)\.mjs|tour-map\.mjs\s+studio|\bmcp\b|sentry-mcp)/iu;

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
      if (line.startsWith('n')) found.push({ pid, cwd: line.slice(1) });
    }
    return found;
  } catch {
    return null;
  }
}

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
  return NEXT_DETACHED_FLUSH_RE.test(proc.command) || isTurboDaemonCommand(proc.command);
}

export function processMetaByPid(pids) {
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
  return rows.filter((row) => !isDetachedWorktreeDaemon(meta.get(row.pid))).map((row) => row.cwd);
}

export function processCwds(worktrees = null) {
  const rows = cwdProcesses();
  if (!rows) return null;
  return worktrees ? filterActiveWorktreeCwds(rows, worktrees) : rows.map((each) => each.cwd);
}

// lsof exits 1 with nothing on stderr when no process has any of the files open.
export function held(files) {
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

export function processesIn(path) {
  const found = cwdProcesses();
  return (
    found && [
      ...new Set(found.filter((each) => each.pid !== process.pid && within(real(each.cwd), path)).map((each) => each.pid)),
    ]
  );
}

export function stopProcesses(pids) {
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
    found.push({
      avgCpuRatio: Math.round(avgCpuRatio * 100) / 100,
      command: command.slice(0, 180),
      cpuPct,
      cpuTimeSec,
      cwd,
      elapsedSec,
      pid,
      ppid,
    });
  }
  return found;
}

export function reapRunawayWorktreeProcesses(main, { stop = stopProcesses, ...opts } = {}) {
  const runaways = findRunawayWorktreeProcesses(main, opts);
  if (runaways.length === 0) return [];
  stop(runaways.map((r) => r.pid));
  return runaways;
}
