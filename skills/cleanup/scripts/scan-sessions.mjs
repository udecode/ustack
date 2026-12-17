import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import process from 'node:process';
import zlib from 'node:zlib';

import { HOUR, entriesOf, newestMtime, real, statOrNull, within } from './scan-common.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const T3_ACTIVE_STATUSES = new Set(['preparing', 'queued', 'running', 'starting', 'waiting']);
const T3_EPHEMERAL_THREAD_RE = /^(?:thread:delegated-task:|thread:subagent:)/u;

export function sessionFor(path, sessions) {
  const matches = sessions.filter((session) => session.cwd && within(real(session.cwd), path));
  if (matches.length === 0) return null;
  const live = matches.find((session) => session.isRunning || session.pinned);
  const session = live ?? matches[0];
  return {
    archived: matches.every((each) => each.isArchived),
    state: live ? (live.isRunning ? 'running' : 'pinned') : null,
    title: session.title ?? session.sessionId ?? 'untitled',
  };
}

// A lead's proof worktree sits in its session's scratch folder, whose path
// names that session. A session working in the worktree writes a transcript in
// a folder named for its working directory, every character but a letter or
// digit written as a dash. Either transcript changes while its session works.
export function transcriptMtime(path, projects) {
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
export function codexCwds(now) {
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

function parseIsoMs(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value !== 'string' || !value.trim()) return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

const newestIso = (a, b) => (parseIsoMs(a) >= parseIsoMs(b) ? (a ?? b ?? null) : (b ?? a ?? null));

function loadT3DbThreads() {
  const dbPath =
    process.env.CLEANUP_T3_DB ?? join(process.env.T3CODE_HOME ?? join(homedir(), '.t3'), 'userdata', 'statev2.sqlite');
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

export function loadT3Threads(main) {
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

export function t3StateFor(path, t3Threads) {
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
    if (live) {
      return {
        archived: false,
        ephemeral: false,
        keep: `T3 thread "${title}" is ${thread.status ?? 'running'}`,
        lastActivityMs,
        matched: true,
        settled: false,
      };
    }
    if (thread.pinned) {
      return {
        archived: false,
        ephemeral: false,
        keep: `T3 thread "${title}" is pinned`,
        lastActivityMs,
        matched: true,
        settled: false,
      };
    }
    if (!thread.settled && !thread.archived) {
      return {
        archived: false,
        ephemeral: false,
        keep: `T3 thread "${title}" is unsettled`,
        lastActivityMs,
        matched: true,
        settled: false,
      };
    }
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
