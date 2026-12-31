// mac-watchdog's recorder: one JSONL line every 10 s in ~/Library/Logs/mac-watchdog/<day>.jsonl,
// so the next freeze leaves a record of what ran, who owned it, and how the kernel coped, and a
// guard that stops runaway processes, orphaned headless browsers, and idle mobile simulators/emulators.
// Attribution walks each process up to its Claude Code CLI (`--resume=<id>`) and names the
// session from the desktop app's records. Footprint, not RSS, because swapped and compressed
// pages vanish from RSS (on one frozen Mac, RSS summed to 46 GB while footprint was 172 GB).
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const FOOTPRINT = join(HERE, 'footprint');
const LOG_DIR = join(homedir(), 'Library/Logs/mac-watchdog');
export const WS_PRESSURE_FILE = join(LOG_DIR, 'windowserver-pressure.json');
export const ALERTS_CONFIG_FILE = join(homedir(), '.config/mac-watchdog/alerts.json');
const ALERTS_LOG_FILE = join(LOG_DIR, 'alerts.log');
const STORE = join(homedir(), 'Library/Application Support/Claude/claude-code-sessions');
const APP_LOG = join(homedir(), 'Library/Logs/Claude/main.log');
const INTERVAL_MS = 10_000;
const TOP_EVERY = 6; // root daemons (fseventsd, WindowServer) are only visible to top, which costs ~2 s of CPU
const KEEP_DAYS = 10;
const GROUP_MIN_MB = 256;
const BIG_MB = 1536;
const MB = 1024 * 1024;

const run = (cmd, args, timeout = 5000) => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', timeout, maxBuffer: 64 * MB });
  } catch {
    return '';
  }
};

// --- system counters -------------------------------------------------------
const PAGE = Number(run('sysctl', ['-n', 'hw.pagesize'])) || 16384;
const VM_KEYS = {
  'Pages free': 'freePages',
  'Pages stored in compressor': 'cmpStored',
  'Pages occupied by compressor': 'cmpOccupied',
  Pageins: 'pageins',
  Pageouts: 'pageouts',
  Swapins: 'swapins',
  Swapouts: 'swapouts',
  Compressions: 'compressions',
  Decompressions: 'decompressions',
};
const RATE_KEYS = ['pageins', 'pageouts', 'swapins', 'swapouts', 'compressions', 'decompressions'];

function vmStat() {
  const out = {};
  for (const line of run('vm_stat', []).split('\n')) {
    const m = line.match(/^([^:]+):\s+(\d+)\./);
    if (m && VM_KEYS[m[1]]) out[VM_KEYS[m[1]]] = Number(m[2]);
  }
  return out;
}

function sysctls() {
  const [level, pressure, swap, load] = run('sysctl', [
    '-n',
    'kern.memorystatus_level',
    'kern.memorystatus_vm_pressure_level',
    'vm.swapusage',
    'vm.loadavg',
  ]).split('\n');
  const used = swap?.match(/used = ([\d.]+)M/);
  const total = swap?.match(/total = ([\d.]+)M/);
  return {
    freePct: Number(level),
    pressure: { 1: 'normal', 2: 'warn', 4: 'critical' }[Number(pressure)] ?? pressure,
    swapUsedMB: used ? Math.round(Number(used[1])) : null,
    swapTotalMB: total ? Math.round(Number(total[1])) : null,
    load1: Number(load?.match(/[\d.]+/)?.[0]),
  };
}

// --- session names ---------------------------------------------------------
let sessions = new Map();
let sessionsAt = 0;
function sessionNames() {
  if (Date.now() - sessionsAt < 5 * 60_000) return sessions;
  const newest = new Map();
  try {
    for (const account of readdirSync(STORE, { withFileTypes: true })) {
      if (!account.isDirectory()) continue;
      for (const org of readdirSync(join(STORE, account.name), { withFileTypes: true })) {
        if (!org.isDirectory()) continue;
        const dir = join(STORE, account.name, org.name);
        for (const file of readdirSync(dir)) {
          if (!file.startsWith('local_') || !file.endsWith('.json')) continue;
          const path = join(dir, file);
          const mtime = statSync(path).mtimeMs;
          if ((newest.get(file)?.mtime ?? -1) < mtime) newest.set(file, { path, mtime });
        }
      }
    }
  } catch {}
  const next = new Map();
  for (const { path } of newest.values()) {
    try {
      const r = JSON.parse(readFileSync(path, 'utf8'));
      if (r.cliSessionId) next.set(r.cliSessionId, { local: r.sessionId, title: r.title, cwd: r.cwd });
    } catch {}
  }
  sessions = next;
  sessionsAt = Date.now();
  return sessions;
}

// --- processes -------------------------------------------------------------
const CLI = /\/claude\.app\/Contents\/MacOS\/claude\s.*?--(?:resume|session-id)[= ]([0-9a-f-]{36})/;
const APP = '/Applications/Claude.app/Contents/MacOS/Claude';

export function parseEtimeSeconds(etime) {
  if (typeof etime !== 'string') return null;
  const m = etime.trim().match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/);
  if (!m) return null;
  const days = Number(m[1] ?? 0);
  const hours = Number(m[2] ?? 0);
  const mins = Number(m[3]);
  const secs = Number(m[4]);
  return days * 86400 + hours * 3600 + mins * 60 + secs;
}

function processes() {
  const procs = new Map();
  for (const line of run(FOOTPRINT, []).split('\n')) {
    const [pid, ppid, fp, rss, ...comm] = line.split(' ');
    if (!pid) continue;
    procs.set(Number(pid), {
      pid: Number(pid),
      ppid: Number(ppid),
      fpMB: Math.round(Number(fp) / MB),
      rssMB: Math.round(Number(rss) / MB),
      comm: comm.join(' '),
    });
  }
  for (const line of run('ps', ['-axo', 'pid=,etime=,command=']).split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\S+)\s+(.*)$/);
    const p = m && procs.get(Number(m[1]));
    if (p) Object.assign(p, { age: m[2], cmd: m[3] });
  }
  return procs;
}

// Group = the Claude session a process descends from, else the top-level program under launchd.
export function groupOf(procs, pid, memo) {
  const chain = [];
  let key = null;
  for (let p = procs.get(pid), hops = 0; p && hops < 64; p = procs.get(p.ppid), hops++) {
    if (memo.has(p.pid)) {
      key = memo.get(p.pid);
      break;
    }
    chain.push(p.pid);
    const cli = p.cmd?.match(CLI);
    if (cli) {
      key = `cli:${cli[1]}`;
      break;
    }
    if (/^claude -p\b/.test(p.cmd ?? '')) {
      key = `claude-p:${p.pid}`;
      break;
    }
    if (p.cmd?.startsWith(APP)) {
      key = chain.length === 1 ? 'app:Claude' : `app:${procs.get(chain.at(-2))?.comm ?? '?'}`;
      break;
    }
    if (p.ppid <= 1) {
      key = `top:${p.comm}`;
      break;
    }
  }
  key ??= `pid:${pid}`;
  for (const id of chain) memo.set(id, key);
  return key;
}

function attribute(procs) {
  const memo = new Map();
  const names = sessionNames();
  const groups = new Map();
  let fpMB = 0;
  const claudes = new Set();
  for (const p of procs.values()) {
    fpMB += p.fpMB;
    const cli = p.cmd?.match(CLI);
    if (cli) claudes.add(cli[1]);
    const g = groupOf(procs, p.pid, memo);
    const e = groups.get(g) ?? { g, mb: 0, n: 0, top: null };
    e.mb += p.fpMB;
    e.n++;
    if (!e.top || p.fpMB > e.top.fpMB) e.top = p;
    groups.set(g, e);
  }
  const named = (g) => {
    const s = g.startsWith('cli:') ? names.get(g.slice(4)) : null;
    return s ? { title: s.title, local: s.local } : {};
  };
  const top = [...groups.values()]
    .filter((e) => e.mb >= GROUP_MIN_MB)
    .sort((a, b) => b.mb - a.mb)
    .slice(0, 12)
    .map((e) => ({ g: e.g, ...named(e.g), mb: e.mb, n: e.n, biggest: `${e.top.comm}:${e.top.fpMB}` }));
  const big = [...procs.values()]
    .filter((p) => p.fpMB >= BIG_MB)
    .sort((a, b) => b.fpMB - a.fpMB)
    .map((p) => ({
      pid: p.pid,
      ppid: p.ppid,
      mb: p.fpMB,
      rss: p.rssMB,
      age: p.age,
      g: memo.get(p.pid),
      cmd: (p.cmd ?? p.comm).slice(0, 220),
    }));
  const { sim, emus } = simAndEmuStats(procs, memo);
  const out = { userFootprintMB: fpMB, procs: procs.size, claudes: claudes.size, groups: top, big };
  if (sim.n > 0) out.sim = sim;
  if (emus.length > 0) {
    const mb = emus.reduce((acc, e) => acc + e.mb, 0);
    const maxAgeS = Math.max(...emus.map((e) => e.ageS ?? 0));
    out.emu = { mb, n: emus.length, maxAgeH: Math.round((maxAgeS / 3600) * 10) / 10 };
  }
  return { summary: out, memo, sim, emus };
}

// Whole-machine view from top, including root daemons the helper cannot read, plus Mach port counts.
const parsePorts = (s) => {
  const m = s?.match(/^(\d+)[+-]?$/);
  return m ? Number(m[1]) : null;
};

function portsForPid(pid) {
  if (!pid) return null;
  const line = run('top', ['-l', '1', '-pid', String(pid), '-stats', 'pid,ports'], 4000).trim().split('\n').at(-1);
  const m = line?.match(new RegExp(`^\\s*${pid}\\s+(\\d+[+-]?)`));
  return m ? parsePorts(m[1]) : null;
}

function topSnapshot() {
  const out = run('top', ['-l', '1', '-n', '15', '-o', 'mem', '-stats', 'pid,mem,cmprs,ports,command'], 8000);
  const rows = [];
  let header = false;
  const toMB = (s) => {
    const m = s?.match(/^([\d.]+)([BKMGT])\+?-?$/);
    return m ? Math.round(Number(m[1]) * { B: 1 / MB, K: 1 / 1024, M: 1, G: 1024, T: 1024 * 1024 }[m[2]]) : null;
  };
  for (const line of out.split('\n')) {
    if (/^\s*PID\s/.test(line)) {
      header = true;
      continue;
    }
    if (!header) continue;
    const [pid, mem, cmprs, ports, ...cmd] = line.trim().split(/\s+/);
    if (pid) rows.push({ pid: Number(pid), mb: toMB(mem), cmprsMB: toMB(cmprs), ports: parsePorts(ports), comm: cmd.join(' ') });
  }
  const phys = out.match(/PhysMem: (.*)/)?.[1];

  const portsOut = run('top', ['-l', '1', '-n', '10', '-o', 'ports', '-stats', 'pid,ports,mem,command'], 8000);
  const byPorts = [];
  header = false;
  for (const line of portsOut.split('\n')) {
    if (/^\s*PID\s/.test(line)) {
      header = true;
      continue;
    }
    if (!header) continue;
    const [pid, ports, mem, ...cmd] = line.trim().split(/\s+/);
    if (pid) byPorts.push({ pid: Number(pid), ports: parsePorts(ports), mb: toMB(mem), comm: cmd.join(' ') });
  }
  let launchdPorts = byPorts.find((r) => r.pid === 1)?.ports ?? null;
  if (launchdPorts === null) launchdPorts = portsForPid(1);

  const wsRow = byPorts.find((r) => r.comm === 'WindowServer') ?? rows.find((r) => r.comm === 'WindowServer') ?? null;
  let windowServerPid = wsRow?.pid ?? null;
  let windowServerPorts = wsRow?.ports ?? null;
  if (windowServerPorts === null) {
    const pidStr = run('pgrep', ['-x', 'WindowServer'], 2000).trim().split('\n')[0];
    if (/^\d+$/.test(pidStr)) {
      windowServerPid = Number(pidStr);
      windowServerPorts = portsForPid(windowServerPid);
    }
  }
  return { phys, launchdPorts, windowServerPid, windowServerPorts, rows, byPorts };
}

// --- WindowServer Mach port growth & alerting ------------------------------
export const WS_FORCE_SHARED_BROWSER_PORTS = 40_000;
export const WS_PAUSE_BACKGROUND_BROWSERS_PORTS = 220_000;
export const WS_ALERT_TIERS = [
  { level: 'CRITICAL', limit: 200_000, cooldownMs: 4 * 60 * 60_000, notify: true },
  { level: 'HIGH', limit: 120_000, cooldownMs: 6 * 60 * 60_000, notify: true },
  { level: 'WARN', limit: 50_000, cooldownMs: 60 * 60_000, notify: false },
];
const WS_HISTORY_WINDOW_MS = 15 * 60_000;
const WS_HISTORY_MIN_DT_MS = 45_000;
const WS_TIER_RANK = { WARN: 1, HIGH: 2, CRITICAL: 3 };

export function buildWindowServerPressure({ now, pid, ports, ratePerMin, suspects = null }) {
  const tier = ports != null ? WS_ALERT_TIERS.find((t) => ports >= t.limit) ?? null : null;
  return {
    updatedAt: new Date(now).toISOString(),
    pid: pid ?? null,
    ports: ports ?? null,
    ratePerMin: ratePerMin ?? null,
    suspects: suspects || null,
    level: tier ? tier.level.toLowerCase() : 'normal',
    forceSharedBrowser: ports != null && ports >= WS_FORCE_SHARED_BROWSER_PORTS,
    pauseBackgroundBrowsers: ports != null && ports >= WS_PAUSE_BACKGROUND_BROWSERS_PORTS,
  };
}

export function writeWindowServerPressure(state, filePath = WS_PRESSURE_FILE) {
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(tmp, filePath);
  } catch {}
}

export function updateWindowServerRate(history, now, pid, ports) {
  if (ports == null || pid == null) return null;
  if (history.length && history.at(-1).pid !== pid) history.length = 0;
  history.push({ at: now, pid, ports });
  const cutoff = now - WS_HISTORY_WINDOW_MS;
  while (history.length > 2 && history[0].at < cutoff) history.shift();
  const base = history[0];
  const dtMs = now - base.at;
  if (history.length < 2 || dtMs < WS_HISTORY_MIN_DT_MS) return null;
  return Math.round(((ports - base.ports) / (dtMs / 60_000)) * 10) / 10;
}

const HEADLESS_AUTOMATION =
  /\/(?:Library\/Caches|\.cache)\/ms-playwright\/|chrome-headless-shell\b|Google Chrome for Testing\b|\bplaywright\b|@vitest\/browser/i;

export function windowServerSuspects(procs, topSnap, groups = []) {
  const parts = [];
  let headlessN = 0;
  for (const p of procs.values()) {
    if (p.cmd && HEADLESS_AUTOMATION.test(p.cmd)) headlessN++;
  }
  if (headlessN > 0) parts.push(`headless-browsers:${headlessN}`);
  for (const r of topSnap?.byPorts ?? []) {
    if (r.pid === 1 || r.comm === 'WindowServer' || r.ports == null) continue;
    parts.push(`${r.comm}:${r.ports}p`);
    if (parts.length >= 4) break;
  }
  for (const g of groups) {
    if (g.n >= 25 && (g.g === 'top:launchd_sim' || g.g === 'top:node' || g.g.includes('T3'))) {
      parts.push(`${g.g.replace(/^top:/, '')}(${g.n})`);
      if (parts.length >= 6) break;
    }
  }
  return parts.join(', ') || 'none';
}

export function evaluateWindowServerAlert(state, { now, pid, ports, ratePerMin, suspects }) {
  if (ports == null) return { level: null, warn: null, notifyText: null };
  if (state.pid !== null && pid !== null && state.pid !== pid) {
    state.level = null;
    state.lastAt = 0;
  }
  if (pid !== null) state.pid = pid;

  const tier = WS_ALERT_TIERS.find((t) => ports >= t.limit) ?? null;
  if (!tier) {
    state.level = null;
    return { level: null, warn: null, notifyText: null };
  }

  const rateText = ratePerMin != null ? ` ${ratePerMin >= 0 ? '+' : ''}${ratePerMin}/min` : '';
  const warn = `WindowServer ${tier.level} ports=${ports}${rateText} (limit ${tier.limit}) suspects=[${suspects}]`;
  const escalated = (WS_TIER_RANK[tier.level] ?? 0) > (WS_TIER_RANK[state.level] ?? 0);
  const cooledDown = now - state.lastAt >= tier.cooldownMs;

  let notifyText = null;
  if (tier.notify && (escalated || cooledDown)) {
    state.level = tier.level;
    state.lastAt = now;
    const action =
      tier.level === 'CRITICAL'
        ? ' Log out and back in soon before macOS hits ~307k IPC limit (background browser brake active at 220k+).'
        : ' Shared-browser mode forced; plan a logout before 307k.';
    notifyText = `WindowServer ${tier.level}: ${ports.toLocaleString()} Mach ports${rateText}. Suspects: ${suspects}.${action}`;
  } else if (escalated) {
    state.level = tier.level;
  }
  return { level: tier.level, warn, notifyText };
}

// --- Claude app stalls -----------------------------------------------------
let appLogAt = null;
function appStalls() {
  try {
    const size = statSync(APP_LOG).size;
    if (appLogAt === null || size < appLogAt) {
      appLogAt = size;
      return [];
    }
    const len = Math.min(size - appLogAt, 4 * MB);
    const buf = Buffer.alloc(len);
    const fd = openSync(APP_LOG, 'r');
    readSync(fd, buf, 0, len, size - len);
    closeSync(fd);
    appLogAt = size;
    return buf
      .toString('utf8')
      .split('\n')
      .filter((l) => /event-loop-stall|Starting app|process-memory\] app processes' footprint/.test(l))
      .map((l) => l.slice(0, 240));
  } catch {
    return [];
  }
}

// --- runaway, orphan headless browser, and mobile sim/emu guards -----------
// One leaking test grew to 214 GB on a 128 GB Mac, and the freeze that followed made macOS kill
// WindowServer, which logs the user out. A single process this large is a runaway, so it gets
// SIGTERM, then SIGKILL at the next sample if it is still over the limit.
const RAM_MB = Math.round(Number(run('sysctl', ['-n', 'hw.memsize'])) / MB);
const KILL_GB = process.env.MAC_WATCHDOG_KILL_GB;
const KILL_MB = KILL_GB === undefined ? Math.round(RAM_MB * 0.4) : Number(KILL_GB) * 1024;
const TERM_GRACE_MS = INTERVAL_MS / 2;

// Apps and system programs are never signalled: user apps live under /Applications or .app bundles.
// Cached Playwright test browsers under ms-playwright/ are excluded from .app protection so runaway
// or orphaned automation browsers cannot evade the guard.
const PROTECTED = /\.app\/Contents\/|^\/(System|usr|bin|sbin|Library\/Apple)\//;
const USER_APP_PREFIX = /^\/(?:System\/)?Applications\//;
const MS_PLAYWRIGHT_CACHE = /\/(?:Library\/Caches|\.cache)\/ms-playwright\//;
const ORPHAN_HEADLESS_BROWSER = /\/(?:Library\/Caches|\.cache)\/ms-playwright\/|\bchrome-headless-shell\b/;
const ORPHAN_PLAYWRIGHT_MCP = /\bplaywright-mcp\b|@playwright\/mcp\b/i;
const CRASHPAD_HANDLER = /\bchrome_crashpad_handler\b/;
export const ORPHAN_HEADLESS_MIN_AGE_S = 30 * 60;

export function isProtected(cmd) {
  if (!cmd) return true;
  if (USER_APP_PREFIX.test(cmd)) return true;
  if (MS_PLAYWRIGHT_CACHE.test(cmd)) return false;
  return PROTECTED.test(cmd);
}

// macOS 27.x LoginItems.appex leaks OSLaunchdJob monitors into PID 1 launchd on every BTM change until
// launchd exhausts its Mach IPC port table (MACH_MSG_IPC_SPACE) and the hardware watchdog panics the Mac.
// It is a disposable user-owned Settings pane extension that respawns cleanly when System Settings opens it.
const LOGIN_ITEMS_EXT = /^\/System\/Library\/ExtensionKit\/Extensions\/LoginItems\.appex\/Contents\/MacOS\/LoginItems(?:\s|$)/;
const LOGIN_ITEMS_LIMIT_MB = 256;
const LOGIN_ITEMS_LIMIT_PORTS = 5000;
const ONE_PASSWORD_BROWSER_HELPER = /\b1password\.browser-helper\b|1Password Browser Helper/i;
export const ONE_PASSWORD_HELPER_LIMIT_PORTS = 5000;
const USER_PORTS_LIMIT = 25_000;
const LAUNCHD_PORTS_WARN = 25_000;
const LAUNCHD_WARN_COOLDOWN_MS = 60 * 60_000;

// Aggregate iOS Simulator (launchd_sim) and headless Android Emulator (qemu-system-* -avd) guard.
export const SIM_WARN_MB = 25 * 1024;
export const SIM_WARN_PROCS = 400;
export const SIM_SHUTDOWN_MB = 35 * 1024;
export const SIM_IDLE_GRACE_MS = 10 * 60_000;
export const SIM_IDLE_SHUTDOWN_MS = 30 * 60_000;
export const SIM_WARN_COOLDOWN_MS = 60 * 60_000;
export const SIM_SHUTDOWN_COOLDOWN_MS = 15 * 60_000;

export const EMU_WARN_AGE_S = 6 * 3600;
export const EMU_SHUTDOWN_AGE_S = 24 * 3600;
export const EMU_PRESSURE_SHUTDOWN_AGE_S = 2 * 3600;
export const EMU_WARN_COOLDOWN_MS = 2 * 60 * 60_000;
export const EMU_SHUTDOWN_COOLDOWN_MS = 15 * 60_000;

const HEADLESS_ANDROID_EMU = /\bqemu-system-[^\s]+(?=.*\s-avd\s+\S+)(?=.*(?:-no-window|-headless)\b)/;
const IDLE_MOBILE_DAEMON = /\bagent-device\b.*(?:daemon(?:\.m?js)?|--daemon\b)/i;
const ACTIVE_MOBILE_CMD =
  /\b(?:mobile-e2e|mobile:install|mobile:test|agent-device|xcodebuild|devicectl|detox|maestro|appium|wdaproxy|WebDriverAgent)\b|(?:^|\/|\s)(?:expo|metro|react-native|gradle|gradlew)(?:\s|$|\/bin\/)|\bsimctl\s+(?!shutdown\s+all\b)|\badb\s+(?:(?:-s\s+\S+\s+)?(?:install|shell|logcat|emu|instrument|push|pull|forward|reverse|wait-for-device))\b/;

export function hasActiveMobileWork(procs) {
  for (const p of procs.values()) {
    if (!p.cmd) continue;
    if (IDLE_MOBILE_DAEMON.test(p.cmd)) continue;
    if (ACTIVE_MOBILE_CMD.test(p.cmd)) return true;
  }
  return false;
}

export function simAndEmuStats(procs, memo = new Map()) {
  let simMb = 0;
  let simN = 0;
  const emus = [];
  for (const p of procs.values()) {
    const g = memo.get(p.pid) ?? groupOf(procs, p.pid, memo);
    if (g === 'top:launchd_sim' || p.comm === 'launchd_sim') {
      simMb += p.fpMB;
      simN++;
    }
    if (p.cmd && !USER_APP_PREFIX.test(p.cmd) && HEADLESS_ANDROID_EMU.test(p.cmd)) {
      const portMatch = p.cmd.match(/\s-port\s+(\d+)\b/);
      const avdMatch = p.cmd.match(/\s-avd\s+(\S+)/);
      emus.push({
        pid: p.pid,
        mb: p.fpMB,
        age: p.age ?? null,
        ageS: parseEtimeSeconds(p.age),
        port: portMatch ? Number(portMatch[1]) : null,
        serial: portMatch ? `emulator-${portMatch[1]}` : null,
        avd: avdMatch ? avdMatch[1] : null,
        cmd: p.cmd,
      });
    }
  }
  return { sim: { mb: simMb, n: simN }, emus };
}

function findAdb() {
  const candidates = [
    join(homedir(), 'Android/Sdk/platform-tools/adb'),
    join(homedir(), 'Library/Android/sdk/platform-tools/adb'),
    '/opt/homebrew/bin/adb',
    '/usr/local/bin/adb',
  ];
  for (const c of candidates) if (existsSync(c)) return c;
  const fromPath = run('which', ['adb'], 2000).trim();
  return fromPath || null;
}

export function evaluateSimAndEmu(
  state,
  {
    now,
    sim,
    emus,
    mobileActive,
    pressure,
    wsPorts = null,
    allowShutdown,
    shutdownSimulators,
    killEmulator,
    notifyFn,
  },
) {
  const warns = [];
  const actions = [];
  const underPressure = pressure === 'warn' || pressure === 'critical';
  const wsPressureHigh = wsPorts != null && wsPorts >= WS_FORCE_SHARED_BROWSER_PORTS;

  if (mobileActive) {
    state.simIdleSince = 0;
    state.emuIdleSince = 0;
    return { warns, actions };
  }

  // --- iOS Simulators (launchd_sim) ---
  const simBooted = sim.n > 0;
  const simHigh = sim.mb >= SIM_WARN_MB || sim.n > SIM_WARN_PROCS;
  if (!simBooted) {
    state.simIdleSince = 0;
  } else {
    if (!state.simIdleSince) state.simIdleSince = now;
    const idleMs = now - state.simIdleSince;
    const shouldShutdown =
      allowShutdown &&
      (idleMs >= SIM_IDLE_SHUTDOWN_MS ||
        (idleMs >= SIM_IDLE_GRACE_MS && (sim.mb >= SIM_SHUTDOWN_MB || underPressure || wsPressureHigh)));
    if (shouldShutdown && now - state.lastSimShutdownAt >= SIM_SHUTDOWN_COOLDOWN_MS) {
      state.lastSimShutdownAt = now;
      const gb = (sim.mb / 1024).toFixed(1);
      const ok = shutdownSimulators();
      warns.push(`launchd_sim idle shutdown (${gb}G, ${sim.n} procs, pressure=${pressure}, ok=${ok})`);
      if (ok) {
        actions.push({
          pid: 0,
          signal: 'simctl-shutdown',
          reason: 'idle-simulators',
          mb: sim.mb,
          procs: sim.n,
          pressure,
          g: 'top:launchd_sim',
          cmd: 'xcrun simctl shutdown all',
        });
      }
    } else if (simHigh && idleMs >= SIM_IDLE_GRACE_MS) {
      const gb = (sim.mb / 1024).toFixed(1);
      warns.push(`launchd_sim idle high (${gb}G, ${sim.n} procs)`);
      if (now - state.lastSimWarnAt >= SIM_WARN_COOLDOWN_MS && now - state.lastSimShutdownAt >= SIM_SHUTDOWN_COOLDOWN_MS) {
        state.lastSimWarnAt = now;
      }
    }
  }

  // --- Headless Android Emulators (qemu-system-* -avd) ---
  const oldEmus = emus.filter((e) => e.ageS != null && e.ageS >= (underPressure ? EMU_PRESSURE_SHUTDOWN_AGE_S : EMU_WARN_AGE_S));
  if (oldEmus.length === 0) {
    state.emuIdleSince = 0;
  } else {
    if (!state.emuIdleSince) state.emuIdleSince = now;
    const idleMs = now - state.emuIdleSince;
    if (idleMs >= SIM_IDLE_GRACE_MS) {
      const shutdownAge = underPressure ? EMU_PRESSURE_SHUTDOWN_AGE_S : EMU_SHUTDOWN_AGE_S;
      const toShutdown = allowShutdown ? oldEmus.filter((e) => e.serial && e.ageS >= shutdownAge) : [];
      if (toShutdown.length > 0 && now - state.lastEmuShutdownAt >= EMU_SHUTDOWN_COOLDOWN_MS) {
        state.lastEmuShutdownAt = now;
        for (const e of toShutdown) {
          const ok = killEmulator(e.serial);
          const gb = (e.mb / 1024).toFixed(1);
          const ageH = Math.round(e.ageS / 3600);
          warns.push(`android-emu idle shutdown (${e.serial} ${e.avd ?? ''} ${gb}G ${ageH}h ok=${ok})`);
          if (ok) {
            actions.push({
              pid: e.pid,
              signal: 'adb-emu-kill',
              reason: 'idle-android-emulator',
              mb: e.mb,
              age: e.age,
              avd: e.avd,
              serial: e.serial,
              pressure,
              g: 'top:qemu-system-aar',
              cmd: e.cmd.slice(0, 400),
            });
          }
        }
      } else {
        const totalGB = (oldEmus.reduce((a, e) => a + e.mb, 0) / 1024).toFixed(1);
        const maxH = Math.round(Math.max(...oldEmus.map((e) => e.ageS)) / 3600);
        warns.push(`android-emu idle (${oldEmus.length} emu, ${totalGB}G, maxAge=${maxH}h)`);
        if (now - state.lastEmuWarnAt >= EMU_WARN_COOLDOWN_MS && now - state.lastEmuShutdownAt >= EMU_SHUTDOWN_COOLDOWN_MS) {
          state.lastEmuWarnAt = now;
        }
      }
    }
  }

  return { warns, actions };
}

const terminated = new Map();
let lastLaunchdWarnAt = 0;
const wsHistory = [];
const wsAlertState = { pid: null, level: null, lastAt: 0 };
const mobileGuardState = {
  simIdleSince: 0,
  lastSimWarnAt: 0,
  lastSimShutdownAt: 0,
  emuIdleSince: 0,
  lastEmuWarnAt: 0,
  lastEmuShutdownAt: 0,
};

let cachedDmChannelId = null;

function expandHome(p) {
  return typeof p === 'string' && p.startsWith('~/') ? join(homedir(), p.slice(2)) : p;
}

function readEnvKey(text, key) {
  const m = text.match(new RegExp(`^${key}=(.*)$`, 'mu'));
  if (!m) return '';
  const raw = m[1].trim();
  return (raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))
    ? raw.slice(1, -1).trim()
    : raw;
}

export function readAlertsConfig(filePath = ALERTS_CONFIG_FILE) {
  try {
    if (!existsSync(filePath)) return null;
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!raw || typeof raw !== 'object') return null;
    let discordBotToken = typeof raw.discordBotToken === 'string' ? raw.discordBotToken.trim() : '';
    if (!discordBotToken && typeof raw.discordTokenFile === 'string') {
      const tf = expandHome(raw.discordTokenFile);
      if (existsSync(tf)) discordBotToken = readEnvKey(readFileSync(tf, 'utf8'), 'DISCORD_BOT_TOKEN');
    }
    return {
      discordBotToken: discordBotToken || null,
      discordChannelId: typeof raw.discordChannelId === 'string' ? raw.discordChannelId.trim() || null : null,
      discordUserId: typeof raw.discordUserId === 'string' ? raw.discordUserId.trim() || null : null,
      macosNotify: raw.macosNotify !== false,
      webhookUrl: typeof raw.webhookUrl === 'string' ? raw.webhookUrl.trim() || null : null,
    };
  } catch {
    return null;
  }
}

function logAlert(line) {
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    appendFileSync(ALERTS_LOG_FILE, `${new Date().toISOString()} ${line}\n`);
  } catch {}
}

export async function dispatchAlert(
  text,
  {
    config = readAlertsConfig(),
    fetchFn = globalThis.fetch,
    logFn = logAlert,
    osascriptFn = (msg) =>
      execFileSync(
        'osascript',
        ['-e', `display notification ${JSON.stringify(msg)} with title "mac-watchdog" sound name "Submarine"`],
        { encoding: 'utf8', timeout: 5000 },
      ),
  } = {},
) {
  const results = [];
  const bodyText = `[mac-watchdog] ${text}`;

  if (config?.webhookUrl && typeof fetchFn === 'function') {
    try {
      const res = await fetchFn(config.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: bodyText }),
      });
      results.push(`webhook:${res.status}`);
    } catch (err) {
      results.push(`webhook:err:${err?.message ?? err}`);
    }
  } else if (config?.discordBotToken && (config.discordChannelId || config.discordUserId) && typeof fetchFn === 'function') {
    try {
      const headers = {
        Authorization: `Bot ${config.discordBotToken}`,
        'Content-Type': 'application/json',
      };
      let channelId = config.discordChannelId || cachedDmChannelId;
      if (!channelId && config.discordUserId) {
        const dmRes = await fetchFn('https://discord.com/api/v10/users/@me/channels', {
          method: 'POST',
          headers,
          body: JSON.stringify({ recipient_id: config.discordUserId }),
        });
        if (!dmRes.ok) {
          results.push(`discord-dm-open:${dmRes.status}`);
        } else {
          const dm = await dmRes.json();
          channelId = dm?.id ?? null;
          cachedDmChannelId = channelId;
        }
      }
      if (channelId) {
        const msgRes = await fetchFn(`https://discord.com/api/v10/channels/${channelId}/messages`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ content: bodyText }),
        });
        results.push(`discord:${msgRes.status}`);
      }
    } catch (err) {
      results.push(`discord:err:${err?.message ?? err}`);
    }
  }

  if (config?.macosNotify !== false) {
    try {
      osascriptFn(text);
      results.push('macos:ok');
    } catch (err) {
      results.push(`macos:err:${err?.message ?? err}`);
    }
  }

  logFn(`${results.join(' ')} | ${text}`);
  return results;
}

function notify(text) {
  void dispatchAlert(text).catch((err) => logAlert(`dispatch:err:${err?.message ?? err} | ${text}`));
}

function shutdownIdleSimulators() {
  try {
    execFileSync('/usr/bin/xcrun', ['simctl', 'shutdown', 'all'], { encoding: 'utf8', timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

function killIdleEmulator(serial) {
  const adb = findAdb();
  if (!adb || !serial) return false;
  try {
    execFileSync(adb, ['-s', serial, 'emu', 'kill'], { encoding: 'utf8', timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

export function guard(
  procs,
  topSnap,
  {
    now = Date.now(),
    pressure = 'normal',
    wsPorts = null,
    groups = [],
    sim = null,
    emus = null,
    killMB = KILL_MB,
    selfPid = process.pid,
    terminatedMap = terminated,
    wsState = wsAlertState,
    mobileState = mobileGuardState,
    killFn = (pid, sig) => process.kill(pid, sig),
    notifyFn = notify,
    shutdownSimulatorsFn = shutdownIdleSimulators,
    killEmulatorFn = killIdleEmulator,
    getSession = (cliId) => sessionNames().get(cliId) ?? null,
    launchdWarnRef = null,
  } = {},
) {
  for (const [pid, t] of terminatedMap) if (procs.get(pid)?.cmd !== t.cmd) terminatedMap.delete(pid);
  const portsByPid = new Map();
  for (const r of topSnap?.rows ?? []) if (r.ports != null) portsByPid.set(r.pid, r.ports);
  for (const r of topSnap?.byPorts ?? []) if (r.ports != null) portsByPid.set(r.pid, r.ports);
  const kills = [];
  const warns = [];

  if (killMB > 0) {
    for (const p of procs.values()) {
      if (p.pid === selfPid || !p.cmd) continue;
      const ports = portsByPid.get(p.pid) ?? null;
      const isLoginItems = LOGIN_ITEMS_EXT.test(p.cmd);
      const isOnePasswordHelper = ONE_PASSWORD_BROWSER_HELPER.test(p.cmd);
      let reason = null;
      let limitMB = killMB;
      let limitPorts = null;
      if (isLoginItems) {
        if (p.fpMB >= LOGIN_ITEMS_LIMIT_MB || (ports !== null && ports >= LOGIN_ITEMS_LIMIT_PORTS)) {
          reason = 'login-items-leak';
          limitMB = LOGIN_ITEMS_LIMIT_MB;
          limitPorts = LOGIN_ITEMS_LIMIT_PORTS;
        }
      } else if (isOnePasswordHelper) {
        if (ports !== null && ports >= ONE_PASSWORD_HELPER_LIMIT_PORTS) {
          reason = 'one-password-helper-ports';
          limitMB = null;
          limitPorts = ONE_PASSWORD_HELPER_LIMIT_PORTS;
        }
      } else if (!isProtected(p.cmd)) {
        if (p.fpMB >= killMB) {
          reason = 'memory';
        } else if (ports !== null && ports >= USER_PORTS_LIMIT) {
          reason = 'mach-ports';
          limitMB = null;
          limitPorts = USER_PORTS_LIMIT;
        } else if (p.ppid === 1 && ORPHAN_HEADLESS_BROWSER.test(p.cmd) && !CRASHPAD_HANDLER.test(p.cmd)) {
          const ageS = parseEtimeSeconds(p.age);
          if (ageS !== null && ageS >= ORPHAN_HEADLESS_MIN_AGE_S) {
            reason = 'orphaned-headless-browser';
            limitMB = null;
          }
        } else if (p.ppid === 1 && ORPHAN_PLAYWRIGHT_MCP.test(p.cmd)) {
          const ageS = parseEtimeSeconds(p.age);
          if (ageS !== null && ageS >= ORPHAN_HEADLESS_MIN_AGE_S) {
            reason = 'orphaned-playwright-mcp';
            limitMB = null;
          }
        }
      }
      if (!reason) continue;
      const t = terminatedMap.get(p.pid);
      if (t && now - t.at < TERM_GRACE_MS) continue;
      const signal = t ? 'SIGKILL' : 'SIGTERM';
      try {
        killFn(p.pid, signal);
      } catch {
        continue;
      }
      if (!t) terminatedMap.set(p.pid, { at: now, cmd: p.cmd });
      const g = groupOf(procs, p.pid, new Map());
      const s = g.startsWith('cli:') ? getSession(g.slice(4)) : null;
      const entry = {
        pid: p.pid,
        signal,
        reason,
        mb: p.fpMB,
        ...(limitMB != null ? { limitMB } : {}),
        ...(ports != null ? { ports } : {}),
        ...(limitPorts != null ? { limitPorts } : {}),
        ...(topSnap?.launchdPorts != null ? { launchdPorts: topSnap.launchdPorts } : {}),
        ...(topSnap?.windowServerPorts != null ? { windowServerPorts: topSnap.windowServerPorts } : {}),
        age: p.age,
        g,
        title: s?.title,
        local: s?.local,
        cwd: s?.cwd,
        cmd: p.cmd.slice(0, 400),
      };
      kills.push(entry);
    }
  }

  if (topSnap?.launchdPorts != null && topSnap.launchdPorts >= LAUNCHD_PORTS_WARN) {
    const topHolder = (topSnap.byPorts ?? []).find((r) => r.pid !== 1);
    warns.push(
      `launchd ports=${topSnap.launchdPorts} (limit ${LAUNCHD_PORTS_WARN})${topHolder ? ` top=${topHolder.comm}:${topHolder.ports}` : ''}`,
    );
    const lastAt = launchdWarnRef ? launchdWarnRef.at : lastLaunchdWarnAt;
    if (now - lastAt >= LAUNCHD_WARN_COOLDOWN_MS) {
      if (launchdWarnRef) launchdWarnRef.at = now;
      else lastLaunchdWarnAt = now;
      notifyFn(
        `launchd holds ${topSnap.launchdPorts} Mach ports (baseline ~5k). Top: ${topHolder ? `${topHolder.comm} (${topHolder.ports})` : 'unknown'}.`,
      );
    }
  }

  if (topSnap?.windowServerPorts != null) {
    const suspects = windowServerSuspects(procs, topSnap, groups);
    const wsRes = evaluateWindowServerAlert(wsState, {
      now,
      pid: topSnap.windowServerPid ?? null,
      ports: topSnap.windowServerPorts,
      ratePerMin: topSnap.windowServerRatePerMin ?? null,
      suspects,
    });
    if (wsRes.warn) warns.push(wsRes.warn);
    if (wsRes.notifyText) notifyFn(wsRes.notifyText);
  }

  const resolvedMobile = sim && emus ? { sim, emus } : simAndEmuStats(procs);
  const mobileRes = evaluateSimAndEmu(mobileState, {
    now,
    sim: resolvedMobile.sim,
    emus: resolvedMobile.emus,
    mobileActive: hasActiveMobileWork(procs),
    pressure,
    wsPorts: wsPorts ?? topSnap?.windowServerPorts ?? null,
    allowShutdown: killMB > 0,
    shutdownSimulators: shutdownSimulatorsFn,
    killEmulator: killEmulatorFn,
    notifyFn,
  });
  warns.push(...mobileRes.warns);
  kills.push(...mobileRes.actions);

  return { kills, warn: warns.length ? warns.join(' ; ') : null };
}

// --- loop ------------------------------------------------------------------
let day = '';
function logPath(now) {
  const d = now.toISOString().slice(0, 10);
  if (d !== day) {
    day = d;
    const cutoff = Date.now() - KEEP_DAYS * 86400e3;
    for (const f of readdirSync(LOG_DIR)) {
      if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && Date.parse(f.slice(0, 10)) < cutoff) rmSync(join(LOG_DIR, f), { force: true });
    }
  }
  return join(LOG_DIR, `${day}.jsonl`);
}

let prev = null;
let tick = 0;
let lastWsPorts = null;
function sample() {
  const started = Date.now();
  const now = new Date(started);
  const vm = vmStat();
  const rec = { t: now.toISOString(), ...sysctls() };
  if (prev) {
    const secs = (started - prev.at) / 1000;
    rec.gapS = Math.round(secs * 10) / 10; // well over 10 means this logger itself was starved
    for (const k of RATE_KEYS) {
      if (vm[k] !== undefined && prev.vm[k] !== undefined) {
        rec[`${k}MBps`] = Math.round((((vm[k] - prev.vm[k]) * PAGE) / MB / secs) * 10) / 10;
      }
    }
  }
  rec.freeMB = Math.round((vm.freePages * PAGE) / MB);
  rec.compressedMB = Math.round((vm.cmpStored * PAGE) / MB);
  rec.compressorMB = Math.round((vm.cmpOccupied * PAGE) / MB);
  const procs = processes();
  const { summary, sim, emus } = attribute(procs);
  Object.assign(rec, summary);
  const topSnap = tick % TOP_EVERY === 0 ? topSnapshot() : null;
  if (topSnap) {
    if (topSnap.windowServerPorts != null) lastWsPorts = topSnap.windowServerPorts;
    const rate = updateWindowServerRate(wsHistory, started, topSnap.windowServerPid, topSnap.windowServerPorts);
    if (rate !== null) topSnap.windowServerRatePerMin = rate;
    rec.top = topSnap;
    writeWindowServerPressure(
      buildWindowServerPressure({
        now: started,
        pid: topSnap.windowServerPid,
        ports: topSnap.windowServerPorts,
        ratePerMin: topSnap.windowServerRatePerMin ?? null,
        suspects: windowServerSuspects(procs, topSnap, summary.groups),
      }),
    );
  }
  const { kills, warn } = guard(procs, topSnap, {
    now: started,
    pressure: rec.pressure,
    wsPorts: topSnap?.windowServerPorts ?? lastWsPorts,
    groups: summary.groups,
    sim,
    emus,
  });
  if (kills.length) {
    rec.kills = kills;
    appendFileSync(join(LOG_DIR, 'kills.jsonl'), kills.map((k) => `${JSON.stringify({ t: rec.t, ...k })}\n`).join(''));
  }
  if (warn) rec.warn = warn;
  const stalls = appStalls();
  if (stalls.length) rec.app = stalls;
  rec.sampleMs = Date.now() - started;
  appendFileSync(logPath(now), `${JSON.stringify(rec)}\n`);
  prev = { at: started, vm };
  tick++;
  setTimeout(sample, Math.max(1000, INTERVAL_MS - (Date.now() - started)));
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return fileURLToPath(import.meta.url) === resolve(process.argv[1]);
  }
}

if (isMain()) {
  mkdirSync(LOG_DIR, { recursive: true });
  appStalls(); // start at the current end of the app log
  sample();
}
