#!/usr/bin/env node
// Runs /cleanup all without a Claude session, for a launchd job.
//   node daily.mjs run|drain|install [--folder <dir>]
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { gib, isMainModule } from './scan-common.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCAN = join(HERE, 'scan.mjs');
const MACHINE = join(HERE, 'machine.mjs');
const LOGS = join(homedir(), 'Library', 'Logs', 'cleanup-daily');
const SESSIONS = join(homedir(), 'Library', 'Application Support', 'Claude', 'claude-code-sessions');
const KEEP_DAYS = 14;
const DAILY_HOUR = 5;
const DAILY_MINUTE = 30;

const freeBytes = (folder) => Number(execFileSync('df', ['-kP', folder], { encoding: 'utf8' }).trim().split('\n').at(-1).split(/\s+/u)[3]) * 1024;

function* sessionFiles(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* sessionFiles(p);
    else if (/^local_.+\.json$/u.test(e.name)) yield p;
  }
}

export function desktopSessions(dir = SESSIONS) {
  const sessions = [];
  for (const file of sessionFiles(dir)) {
    try {
      const r = JSON.parse(readFileSync(file, 'utf8'));
      const cwd = r.worktreePath ?? r.cwd;
      if (cwd) sessions.push({ cwd, isArchived: r.isArchived === true, sessionId: r.sessionId, title: r.title });
    } catch {}
  }
  return sessions;
}

function stopFlushers() {
  const pids = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' })
    .split('\n')
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/u))
    .filter((m) => m && m[2] === '1' && m[3].includes('next/dist/telemetry/detached-flush.js'))
    .map((m) => Number(m[1]));
  for (const pid of pids) {
    try {
      process.kill(pid);
    } catch {}
  }
  return pids.length;
}

function runScanWithSessions(tag, folder, extraArgs) {
  const sessionsFile = join(tmpdir(), `cleanup-${tag}-sessions-${process.pid}.json`);
  writeFileSync(sessionsFile, JSON.stringify(desktopSessions()));
  const res = spawnSync(process.execPath, [SCAN, '--repos', folder, '--delete', ...extraArgs, '--sessions', sessionsFile], {
    encoding: 'utf8',
    maxBuffer: 1024 ** 3,
  });
  rmSync(sessionsFile, { force: true });
  return res;
}

export const dailyReportName = (now = new Date()) => `${now.toISOString().slice(0, 10)}.txt`;

export function isDailyReportDue(logsDir = LOGS, now = new Date()) {
  const after = now.getHours() > DAILY_HOUR || (now.getHours() === DAILY_HOUR && now.getMinutes() >= DAILY_MINUTE);
  return after && !existsSync(join(logsDir, dailyReportName(now)));
}

function run(folder) {
  const before = freeBytes(folder);
  const stopped = stopFlushers();
  const scan = runScanWithSessions('daily', folder, []);
  const machine = spawnSync(process.execPath, [MACHINE, '--delete'], { encoding: 'utf8', maxBuffer: 1024 ** 3 });
  const after = freeBytes(folder);
  const asks = `${scan.stdout ?? ''}\n${machine.stdout ?? ''}`.split('\n').filter((l) => l.startsWith('ASK '));
  mkdirSync(LOGS, { recursive: true });
  const report = join(LOGS, dailyReportName());
  const summary = `free on ${folder}: ${gib(before)} before, ${gib(after)} after; stopped ${stopped} orphaned Next telemetry flushers; ${asks.length} rows to decide`;
  writeFileSync(
    report,
    [summary, '', scan.stdout ?? '', scan.stderr ? `stderr:\n${scan.stderr}` : '', `exit ${scan.status}`, '', '## tool caches and Docker volumes', machine.stdout ?? '', machine.stderr ? `stderr:\n${machine.stderr}` : '', `exit ${machine.status}`].join('\n')
  );
  for (const name of readdirSync(LOGS)) {
    const p = join(LOGS, name);
    if (Date.now() - statSync(p).mtimeMs > KEEP_DAYS * 86_400_000) rmSync(p, { force: true });
  }
  const failed = scan.status !== 0 || machine.status !== 0 ? ' The scan failed.' : '';
  const msg = `Freed ${gib(Math.max(0, after - before))}, ${asks.length} rows to decide.${failed} Report: ${report}`;
  spawnSync('osascript', ['-e', `display notification ${JSON.stringify(msg)} with title "Daily cleanup"`]);
  console.log(`${summary}\nreport: ${report}`);
  return scan.status ?? 1;
}

function drain(folder) {
  if (isDailyReportDue(LOGS)) return run(folder);
  const scan = runScanWithSessions('drain', folder, ['--clean-landed-only']);
  mkdirSync(LOGS, { recursive: true });
  const removed = (scan.stdout ?? '').split('\n').filter((l) => l.startsWith('removed ')).join('; ') || 'removed 0 items';
  const entry = `${new Date().toISOString()} drain ${folder}: ${removed} (exit ${scan.status})\n`;
  writeFileSync(join(LOGS, 'drain-last.txt'), `${entry}${scan.stdout ?? ''}${scan.stderr ? `\nstderr:\n${scan.stderr}` : ''}`);
  console.log(entry.trim());
  return scan.status ?? 1;
}

function writeAndLoadPlist({ domain, label, args, scheduleXml, pathEnv, logFile }) {
  const plist = join(homedir(), 'Library', 'LaunchAgents', `${label}.plist`);
  const s = (v) => `<string>${v.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</string>`;
  writeFileSync(
    plist,
    `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n<key>Label</key>${s(label)}\n<key>ProgramArguments</key><array>${args.map(s).join('')}</array>\n${scheduleXml}\n<key>EnvironmentVariables</key><dict><key>PATH</key>${s(pathEnv)}<key>HOME</key>${s(homedir())}</dict>\n<key>StandardOutPath</key>${s(logFile)}\n<key>StandardErrorPath</key>${s(logFile)}\n</dict></plist>\n`
  );
  spawnSync('launchctl', ['bootout', `${domain}/${label}`]);
  return { loaded: spawnSync('launchctl', ['bootstrap', domain, plist], { encoding: 'utf8' }), plist };
}

function resolveStableNode() {
  const fnmDefault = join(homedir(), '.local/share/fnm/aliases/default/bin/node');
  if (existsSync(fnmDefault)) return fnmDefault;
  return realpathSync(process.execPath);
}

function install(folder) {
  const node = resolveStableNode();
  const script = realpathSync(fileURLToPath(import.meta.url));
  const pathEnv = [dirname(node), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':');
  mkdirSync(LOGS, { recursive: true });
  const domain = `gui/${process.getuid()}`;
  spawnSync('launchctl', ['bootout', `${domain}/dev.dotai.cleanup-daily`]);
  rmSync(join(homedir(), 'Library', 'LaunchAgents', 'dev.dotai.cleanup-daily.plist'), { force: true });
  const jobs = [
    ['dev.ustack.cleanup-daily', 'run', 'launchd.log', '<key>StartCalendarInterval</key><dict><key>Hour</key><integer>5</integer><key>Minute</key><integer>30</integer></dict>', `running daily at 05:30 over ${folder}`],
    ['dev.ustack.cleanup-drain', 'drain', 'drain-launchd.log', '<key>StartInterval</key><integer>3600</integer>', `draining clean landed worktrees hourly over ${folder}`],
  ].map(([label, cmd, log, scheduleXml, desc]) => {
    const job = writeAndLoadPlist({ args: [node, script, cmd, '--folder', folder], domain, label, logFile: join(LOGS, log), pathEnv, scheduleXml });
    console.log(job.loaded.status === 0 ? `installed ${job.plist}, ${desc}` : `wrote ${job.plist}, but launchctl refused it: ${job.loaded.stderr.trim()}`);
    return job.loaded.status === 0;
  });
  return jobs.every(Boolean) ? 0 : 1;
}

if (isMainModule(import.meta.url)) {
  const [command, ...rest] = process.argv.slice(2);
  const at = rest.indexOf('--folder');
  const folder = resolve(at === -1 ? join(homedir(), 'git') : rest[at + 1]);
  const handlers = { drain, install, run };
  if (handlers[command]) process.exitCode = handlers[command](folder);
  else {
    console.error('usage: node daily.mjs run|drain|install [--folder <dir>]');
    process.exitCode = 2;
  }
}
