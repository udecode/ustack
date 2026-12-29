import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import process from 'node:process';
import zlib from 'node:zlib';

import { HOUR, RUN_RETENTION_HOURS, entriesOf, newestMtime, real, statOrNull, within } from './scan-common.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const T3_ACTIVE_STATUSES = new Set(['preparing', 'queued', 'running', 'starting', 'waiting']);
const T3_EPHEMERAL_THREAD_RE = /^(?:thread:delegated-task:|thread:subagent:)/u;
const T3_SQL = `SELECT t.thread_id AS threadId, t.title AS title, t.archived_at AS archivedAt, t.deleted_at AS deletedAt,
  json_extract(t.payload_json, '$.worktreePath') AS worktreePath,
  json_extract(t.payload_json, '$.settledAt') AS settledAt,
  json_extract(t.payload_json, '$.settledOverride') AS settledOverride,
  json_extract(t.payload_json, '$.pinnedAt') AS pinnedAt,
  json_extract(t.payload_json, '$.updatedAt') AS updatedAt,
  json_extract(t.payload_json, '$.lastVisitedAt') AS lastVisitedAt,
  (SELECT r.status FROM orchestration_v2_projection_runs r
   WHERE r.thread_id = t.thread_id AND r.status IN ('queued','preparing','starting','running','waiting')
   ORDER BY r.ordinal DESC LIMIT 1) AS activeRunStatus
FROM orchestration_v2_projection_threads t
WHERE json_valid(t.payload_json) AND json_extract(t.payload_json, '$.worktreePath') IS NOT NULL;`;

export function sessionFor(path, sessions) {
  const matches = sessions.filter((s) => s.cwd && within(real(s.cwd), path));
  if (matches.length === 0) return null;
  const live = matches.find((s) => s.isRunning || s.pinned);
  const session = live ?? matches[0];
  return {
    archived: matches.every((each) => each.isArchived),
    state: live ? (live.isRunning ? 'running' : 'pinned') : null,
    title: session.title ?? session.sessionId ?? 'untitled',
  };
}

export function transcriptMtime(path, projects) {
  const id = path.split(sep).find((part) => UUID.test(part));
  const scratch = id ? entriesOf(projects).map((dir) => join(dir, `${id}.jsonl`)) : [];
  const own = entriesOf(join(projects, path.replace(/[^a-zA-Z0-9]/gu, '-'))).filter((f) => f.endsWith('.jsonl'));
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

function rolloutCwd(path) {
  try {
    const text = path.endsWith('.zst') ? zlib.zstdDecompressSync(readFileSync(path)).toString('utf8') : firstLine(path);
    const end = text.indexOf('\n');
    return end === -1 ? null : JSON.parse(text.slice(0, end)).payload?.cwd;
  } catch {
    return null;
  }
}

export function codexCwds(now) {
  const cwds = [];
  const walk = (dir) => {
    for (const p of entriesOf(dir)) {
      const stat = statOrNull(p);
      if (stat?.isDirectory()) walk(p);
      else if (stat && /\.jsonl(\.zst)?$/u.test(p) && now - stat.mtimeMs < 24 * HOUR) cwds.push(rolloutCwd(p));
    }
  };
  walk(join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'sessions'));
  return cwds.includes(null) ? null : cwds.filter((cwd) => typeof cwd === 'string').map(real);
}

const parseIsoMs = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const ms = typeof v === 'string' && v.trim() ? Date.parse(v) : Number.NaN;
  return Number.isFinite(ms) ? ms : 0;
};
const newestIso = (a, b) => (parseIsoMs(a) >= parseIsoMs(b) ? (a ?? b ?? null) : (b ?? a ?? null));

const t3DbPath = () =>
  process.env.CLEANUP_T3_DB ?? join(process.env.T3CODE_HOME ?? join(homedir(), '.t3'), 'userdata', 'statev2.sqlite');

const sqlStr = (value) => `'${String(value).replaceAll("'", "''")}'`;

function runT3Sqlite(dbPath, sql, { json = false } = {}) {
  const args = ['-readonly', ...(json ? ['-json'] : []), dbPath, sql];
  return spawnSync('sqlite3', args, { encoding: 'utf8', maxBuffer: 64 << 20, timeout: 15_000 });
}

function loadT3DbThreads() {
  const dbPath = t3DbPath();
  if (!existsSync(dbPath)) return null;
  const res = runT3Sqlite(dbPath, T3_SQL, { json: true });
  if (res.status !== 0 || res.error) return { ok: false, reason: 'could not read T3 sqlite state for ~/.t3/worktrees' };
  const raw = (res.stdout ?? '').trim();
  if (!raw) return { ok: true, threads: [] };
  try {
    return {
      ok: true,
      threads: JSON.parse(raw).map((row) => ({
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
  const res = spawnSync(existsSync(localBin) ? localBin : 't3', ['thread', 'list', '--project', main, '--json'], {
    encoding: 'utf8',
    maxBuffer: 32 << 20,
    timeout: 15_000,
  });
  let cliThreads = null;
  if (res.status === 0 && !res.error) {
    try {
      const parsed = JSON.parse(res.stdout);
      cliThreads = Array.isArray(parsed) ? parsed : (parsed?.threads ?? []);
    } catch {}
  }
  if (!db) {
    if (!cliThreads) return { ok: false, reason: 'could not read T3 thread list for ~/.t3/worktrees' };
    if (cliThreads.length > 0 && !cliThreads.some((t) => Boolean(t?.worktreePath))) {
      return { ok: false, reason: 'T3 thread list omits worktreePath and statev2.sqlite is unavailable' };
    }
    return { ok: true, threads: cliThreads };
  }
  const liveById = new Map((cliThreads ?? []).map((t) => [t.threadId, t]));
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
  for (const live of cliThreads ?? []) if (!seenIds.has(live.threadId) && live?.worktreePath) merged.push(live);
  return { ok: true, threads: merged };
}

const t3Result = (overrides = {}) => ({ archived: false, ephemeral: false, keep: null, lastActivityMs: 0, matched: false, settled: false, ...overrides });

export function t3StateFor(path, t3Threads) {
  if (!t3Threads) return t3Result();
  if (!t3Threads.ok) return t3Result({ keep: t3Threads.reason });
  const matches = t3Threads.threads.filter((t) => t?.worktreePath && within(real(t.worktreePath), path));
  if (matches.length === 0) return t3Result();
  let lastActivityMs = 0;
  for (const t of matches) {
    if (t.deleted) continue;
    lastActivityMs = Math.max(lastActivityMs, parseIsoMs(t.updatedAt), parseIsoMs(t.settledAt), parseIsoMs(t.lastVisitedAt));
    const title = t.title ?? t.threadId ?? 'untitled';
    const live = T3_ACTIVE_STATUSES.has(t.status) || t.blockedOnThreadWait === true || (Array.isArray(t.pendingBackgroundTasks) && t.pendingBackgroundTasks.length > 0);
    if (live) return t3Result({ keep: `T3 thread "${title}" is ${t.status ?? 'running'}`, lastActivityMs, matched: true });
    if (t.pinned) return t3Result({ keep: `T3 thread "${title}" is pinned`, lastActivityMs, matched: true });
    if (!t.settled && !t.archived) return t3Result({ keep: `T3 thread "${title}" is unsettled`, lastActivityMs, matched: true });
  }
  const active = matches.filter((t) => !t.deleted);
  return t3Result({
    archived: matches.every((t) => Boolean(t.archived || t.deleted)),
    ephemeral: active.length > 0 && active.every((t) => T3_EPHEMERAL_THREAD_RE.test(String(t.threadId ?? ''))),
    lastActivityMs,
    matched: true,
    settled: matches.every((t) => Boolean(t.settled || t.archived || t.deleted)),
  });
}

// Fail closed when statev2.sqlite exists but cannot be queried so active T3 threads do not lose referenced artifacts.
export function loadT3CitedRuns(main, root, checkouts = [], now = Date.now(), { retentionHours = RUN_RETENTION_HOURS } = {}) {
  if (!root) return { all: false, texts: [] };
  if (process.env.CLEANUP_T3_THREADS_JSON !== undefined && process.env.CLEANUP_T3_DB === undefined) return { all: false, texts: [] };
  const dbPath = t3DbPath();
  if (!existsSync(dbPath)) return { all: false, texts: [] };

  const schemaRes = runT3Sqlite(
    dbPath,
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('projection_projects','orchestration_v2_projection_threads','orchestration_v2_projection_runs','orchestration_v2_projection_messages','orchestration_v2_projection_plans');",
    { json: true }
  );
  if (schemaRes.status !== 0 || schemaRes.error) return { all: true, texts: [] };
  let tables;
  try {
    const raw = (schemaRes.stdout ?? '').trim();
    tables = new Set((raw ? JSON.parse(raw) : []).map((row) => row.name));
  } catch {
    return { all: true, texts: [] };
  }
  if (!tables.has('orchestration_v2_projection_threads')) return { all: false, texts: [] };
  const hasMessages = tables.has('orchestration_v2_projection_messages');
  const hasPlans = tables.has('orchestration_v2_projection_plans');
  if (!hasMessages && !hasPlans) return { all: false, texts: [] };

  const projectIds = [];
  if (tables.has('projection_projects')) {
    const projRes = runT3Sqlite(dbPath, 'SELECT project_id, workspace_root FROM projection_projects WHERE deleted_at IS NULL;', { json: true });
    if (projRes.status !== 0 || projRes.error) return { all: true, texts: [] };
    try {
      const raw = (projRes.stdout ?? '').trim();
      for (const row of raw ? JSON.parse(raw) : []) {
        if (row.workspace_root && real(row.workspace_root) === main) projectIds.push(row.project_id);
      }
    } catch {
      return { all: true, texts: [] };
    }
  }
  const checkoutPaths = [...new Set([main, ...checkouts].flatMap((p) => (p ? [p, real(p)] : [])))];
  const repoConds = [
    ...(projectIds.length > 0 ? [`t.project_id IN (${projectIds.map(sqlStr).join(',')})`] : []),
    ...(checkoutPaths.length > 0 ? [`json_extract(t.payload_json, '$.worktreePath') IN (${checkoutPaths.map(sqlStr).join(',')})`] : []),
  ];
  if (repoConds.length === 0) return { all: false, texts: [] };

  const needle = `${root.replaceAll('\\', '/')}/`;
  const cutoff = new Date(now - retentionHours * HOUR).toISOString();
  const liveRunCond = tables.has('orchestration_v2_projection_runs')
    ? "OR EXISTS (SELECT 1 FROM orchestration_v2_projection_runs r WHERE r.thread_id = t.thread_id AND r.status IN ('queued','preparing','starting','running','waiting'))"
    : '';
  const selects = [
    ...(hasMessages
      ? [
          `SELECT m.payload_json FROM orchestration_v2_projection_messages m JOIN active_threads a ON a.thread_id = m.thread_id WHERE instr(m.payload_json, ${sqlStr(needle)}) > 0 AND (a.pinnedAt IS NULL OR m.created_at >= ${sqlStr(cutoff)})`,
        ]
      : []),
    ...(hasPlans
      ? [
          `SELECT p.payload_json FROM orchestration_v2_projection_plans p JOIN active_threads a ON a.thread_id = p.thread_id WHERE instr(p.payload_json, ${sqlStr(needle)}) > 0 AND (a.pinnedAt IS NULL OR p.status = 'active')`,
        ]
      : []),
    `SELECT t.title FROM orchestration_v2_projection_threads t JOIN active_threads a ON a.thread_id = t.thread_id WHERE instr(t.title, ${sqlStr(needle)}) > 0`,
  ];
  const sql = `WITH root_active AS (
  SELECT t.thread_id, json_extract(t.payload_json, '$.pinnedAt') AS pinnedAt
  FROM orchestration_v2_projection_threads t
  WHERE t.deleted_at IS NULL AND t.archived_at IS NULL AND json_valid(t.payload_json)
    AND (${repoConds.join(' OR ')})
    AND (
      (json_extract(t.payload_json, '$.settledAt') IS NULL AND COALESCE(json_extract(t.payload_json, '$.settledOverride'), '') != 'settled')
      OR json_extract(t.payload_json, '$.pinnedAt') IS NOT NULL
      ${liveRunCond}
    )
),
active_threads AS (
  SELECT thread_id, pinnedAt FROM root_active
  UNION ALL
  SELECT t.thread_id, 'child' AS pinnedAt
  FROM orchestration_v2_projection_threads t
  WHERE t.deleted_at IS NULL AND t.archived_at IS NULL AND json_valid(t.payload_json)
    AND t.thread_id NOT IN (SELECT thread_id FROM root_active)
    AND COALESCE(json_extract(t.payload_json, '$.updatedAt'), '') >= ${sqlStr(cutoff)}
    AND (
      json_extract(t.payload_json, '$.lineage.parentThreadId') IN (SELECT thread_id FROM root_active)
      OR json_extract(t.payload_json, '$.lineage.rootThreadId') IN (SELECT thread_id FROM root_active)
    )
)
${selects.join('\nUNION ALL\n')};`;
  const res = runT3Sqlite(dbPath, sql);
  if (res.status !== 0 || res.error) return { all: true, texts: [] };
  return { all: false, texts: res.stdout ? [res.stdout] : [] };
}
