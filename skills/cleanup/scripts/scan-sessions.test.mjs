import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import test from 'node:test';
import { zstdCompressSync } from 'node:zlib';

import { DAY, SCAN, age, fixture, git, landedOf, quietGit, verdicts } from './scan-test-support.mjs';
import { autoCleanup, drainCleanup, scan } from './scan.mjs';

test('transcripts (Claude scratch/project, Codex plain/zstd/corrupt) keep active worktrees, and autoCleanup respects daily stamp and models-sheet toggle', () => {
  const f = fixture();
  const config = join(f.root, 'claude-config');
  const id = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const proof = join(f.root, id, 'scratchpad', 'wt-proof');
  mkdirSync(dirname(proof), { recursive: true });
  git(f.main, 'worktree', 'add', '-q', '--detach', proof);
  const scratchTx = join(config, 'projects', '-repo', `${id}.jsonl`);
  const orphanTx = join(config, 'projects', f.orphan.replace(/[^a-zA-Z0-9]/gu, '-'), 'session.jsonl');
  mkdirSync(dirname(scratchTx), { recursive: true });
  mkdirSync(dirname(orphanTx), { recursive: true });
  writeFileSync(scratchTx, '{}\n');
  writeFileSync(orphanTx, '{}\n');

  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = config;
  const later = Date.now() + 2 * DAY;
  try {
    assert.equal(verdicts(scan({ repo: f.main, sessions: f.sessions, sizes: false, now: Date.now() }).items)[proof], 'keep');
    age(scratchTx, 2);
    assert.equal(verdicts(scan({ repo: f.main, sessions: f.sessions, sizes: false, now: Date.now() + 3 * DAY }).items)[proof], 'safe');

    utimesSync(orphanTx, new Date(later - 3_600_000), new Date(later - 3_600_000));
    assert.equal(verdicts(scan({ repo: f.main, sizes: false, now: later }).items)[f.orphan], 'keep');
    age(orphanTx, 0);
    assert.equal(verdicts(scan({ repo: f.main, sizes: false, now: later }).items)[f.orphan], 'safe');

    // Codex plain, zstd, and corrupt rollouts.
    const day = join(process.env.CODEX_HOME, 'sessions', '2026', '11', '15');
    mkdirSync(day, { recursive: true });
    const meta = `${JSON.stringify({ type: 'session_meta', payload: { cwd: join(f.orphan, 'apps') } })}\n{}\n`;
    const at = () => verdicts(scan({ repo: f.main, sizes: false, now: later }).items)[f.orphan];
    const writeRollout = (name, bytes) => {
      const p = join(day, name);
      writeFileSync(p, bytes);
      utimesSync(p, new Date(later - 3_600_000), new Date(later - 3_600_000));
      return p;
    };
    const plain = writeRollout('rollout-a.jsonl', meta);
    assert.equal(at(), 'keep');
    age(plain, 0);
    assert.equal(at(), 'safe');
    const packed = writeRollout('rollout-b.jsonl.zst', zstdCompressSync(meta));
    assert.equal(at(), 'keep');
    rmSync(packed);
    writeRollout('rollout-c.jsonl.zst', zstdCompressSync(meta).subarray(0, 8));
    assert.equal(at(), 'keep', 'corrupt recent rollout fails safe to keep');

    // autoCleanup daily throttling and opt-out.
    const started = [];
    const start = (repo, stamp) => started.push([repo, stamp]);
    const now = Date.now();
    const stamp = autoCleanup({ repo: f.orphan, now, start });
    assert.equal(stamp, join(f.main, '.git', 'cleanup', 'last-run'));
    assert.deepEqual(started, [[f.orphan, stamp]]);
    assert.equal(autoCleanup({ repo: f.main, now, start }), null);
    age(stamp, 2);
    writeFileSync(join(config, 'pstack-models.md'), 'auto cleanup: off\n');
    assert.equal(autoCleanup({ repo: f.main, now, start }), null);
    writeFileSync(join(config, 'pstack-models.md'), 'auto cleanup: on\n');
    assert.equal(autoCleanup({ repo: f.main, now, start }), stamp);
    assert.equal(started.length, 2);
  } finally {
    rmSync(join(process.env.CODEX_HOME, 'sessions'), { force: true, recursive: true });
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
  }
});

test('scan checks T3 thread state for ~/.t3/worktrees: keeps live/pinned/unsettled/unreadable, marks settled/archived/orphaned safe', () => {
  const f = fixture();
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cleanup-home-')));
  const t3Unsettled = join(home, '.t3', 'worktrees', 'repo', 't3-unsettled');
  const t3Settled = join(home, '.t3', 'worktrees', 'repo', 't3-settled');
  const t3Orphan = join(home, '.t3', 'worktrees', 'repo', 't3-orphan');
  const t3Archived = join(home, '.t3', 'worktrees', 'repo', 't3-archived');
  mkdirSync(dirname(t3Unsettled), { recursive: true });
  git(f.main, 'worktree', 'add', '-q', '-b', 't3/unsettled', t3Unsettled);
  git(f.main, 'worktree', 'add', '-q', '-b', 't3/settled', t3Settled);
  git(f.main, 'worktree', 'add', '-q', '--detach', t3Orphan);
  git(f.main, 'worktree', 'add', '-q', '--detach', t3Archived);
  for (const p of [t3Unsettled, t3Settled, t3Orphan]) quietGit(p, 3);
  const elsewhere = realpathSync(mkdtempSync(join(f.root, 'tmp-')));

  // When T3 thread list is readable: unsettled stays keep; settled (>24h), orphan (>24h), and archived (immediately) are safe.
  const threads = [
    { archived: false, pinned: false, settled: false, status: 'completed', threadId: 't-1', title: '🟠 Wait owner', worktreePath: t3Unsettled },
    { archived: false, pinned: false, settled: true, status: 'completed', threadId: 't-2', title: 'Done work', worktreePath: t3Settled },
    { archived: true, pinned: false, settled: true, status: 'completed', threadId: 't-3', title: 'Old archived', worktreePath: t3Archived },
  ];
  const run = spawnSync(process.execPath, [SCAN, '--repo', f.main, '--no-sizes', '--json'], {
    encoding: 'utf8',
    env: { ...process.env, CLEANUP_T3_THREADS_JSON: JSON.stringify(threads), HOME: home, TMPDIR: elsewhere },
  });
  assert.equal(run.status, 0, run.stderr);
  const { items } = JSON.parse(run.stdout);
  assert.equal(items.find((each) => each.path === t3Unsettled)?.verdict, 'keep');
  assert.match(items.find((each) => each.path === t3Unsettled)?.reason ?? '', /unsettled/);
  assert.equal(items.find((each) => each.path === t3Settled)?.verdict, 'safe');
  assert.equal(items.find((each) => each.path === t3Orphan)?.verdict, 'safe');
  assert.equal(items.find((each) => each.path === t3Archived)?.verdict, 'safe');

  // Fail-closed when T3 thread list is unreadable.
  const unreadable = spawnSync(process.execPath, [SCAN, '--repo', f.main, '--no-sizes', '--json'], {
    encoding: 'utf8',
    env: { ...process.env, CLEANUP_T3_THREADS_JSON: 'not-json', HOME: home, TMPDIR: elsewhere },
  });
  assert.equal(unreadable.status, 0, unreadable.stderr);
  for (const p of [t3Unsettled, t3Settled, t3Orphan, t3Archived]) {
    assert.equal(JSON.parse(unreadable.stdout).items.find((each) => each.path === p)?.verdict, 'keep');
  }
  assert.equal(landedOf(t3Settled), 'safe');
});

test('scan keeps recently settled unarchived T3 worktrees for 24h while draining archived, orphaned, and >=24h quiet settled ones', () => {
  const f = fixture();
  const remote = join(f.root, 'remote.git');
  git(f.root, 'init', '-q', '--bare', '-b', 'next', remote);
  git(f.main, 'remote', 'add', 'origin', remote);
  git(f.main, 'push', '-q', 'origin', 'next');
  git(f.main, 'remote', 'set-head', 'origin', 'next');

  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cleanup-t3-ttl-')));
  const wtRoot = join(home, '.t3', 'worktrees', 'repo');
  mkdirSync(wtRoot, { recursive: true });
  const t3SettledFreshGit = join(wtRoot, 't3-settled-fresh-git');
  const t3SettledRecentChat = join(wtRoot, 't3-settled-recent-chat');
  const t3SettledRecentVisit = join(wtRoot, 't3-settled-recent-visit');
  const t3SettledQuiet = join(wtRoot, 't3-settled-quiet');
  const t3ArchivedFresh = join(wtRoot, 't3-archived-fresh');
  const t3SettledDirty = join(wtRoot, 't3-settled-dirty');
  const t3SettledUnmerged = join(wtRoot, 't3-settled-unmerged');
  const t3OrphanClean = join(wtRoot, 't3-orphan-clean');
  const t3ActiveClean = join(wtRoot, 't3-active-clean');
  const t3LockedClean = join(wtRoot, 't3-locked-clean');

  git(f.main, 'worktree', 'add', '-q', '-b', 't3/settled-fresh-git', t3SettledFreshGit);
  git(f.main, 'worktree', 'add', '-q', '-b', 't3/settled-recent-chat', t3SettledRecentChat);
  git(f.main, 'worktree', 'add', '-q', '-b', 't3/settled-recent-visit', t3SettledRecentVisit);
  git(f.main, 'worktree', 'add', '-q', '-b', 't3/settled-quiet', t3SettledQuiet);
  git(f.main, 'worktree', 'add', '-q', '-b', 't3/archived-fresh', t3ArchivedFresh);
  git(f.main, 'worktree', 'add', '-q', '-b', 't3/settled-dirty', t3SettledDirty);
  git(f.main, 'worktree', 'add', '-q', '-b', 't3/settled-unmerged', t3SettledUnmerged);
  git(f.main, 'worktree', 'add', '-q', '--detach', t3OrphanClean);
  git(f.main, 'worktree', 'add', '-q', '-b', 't3/active-clean', t3ActiveClean);
  git(f.main, 'worktree', 'add', '-q', '-b', 't3/locked-clean', t3LockedClean);
  git(f.main, 'worktree', 'lock', '--reason', 'pinned by owner', t3LockedClean);

  // Age git metadata on settled worktrees whose T3 timestamps we test independently.
  for (const p of [t3SettledRecentChat, t3SettledRecentVisit, t3SettledQuiet]) quietGit(p, 2);

  writeFileSync(join(t3SettledDirty, 'a.txt'), 'dirty edit\n');
  writeFileSync(join(t3SettledUnmerged, 'unmerged.txt'), 'ahead commit\n');
  git(t3SettledUnmerged, 'add', 'unmerged.txt');
  git(t3SettledUnmerged, 'commit', '-q', '-m', 'unmerged work');

  const now = Date.now();
  const twoHoursAgo = new Date(now - 2 * 3_600_000).toISOString();
  const twoDaysAgo = new Date(now - 48 * 3_600_000).toISOString();

  const threads = [
    { archived: false, pinned: false, settled: true, settledAt: twoDaysAgo, status: 'completed', threadId: 't-fresh-git', title: 'Fresh git write', updatedAt: twoDaysAgo, worktreePath: t3SettledFreshGit },
    { archived: false, pinned: false, settled: true, settledAt: twoHoursAgo, status: 'completed', threadId: 't-recent-chat', title: 'Settled today', updatedAt: twoHoursAgo, worktreePath: t3SettledRecentChat },
    { archived: false, lastVisitedAt: twoHoursAgo, pinned: false, settled: true, settledAt: twoDaysAgo, status: 'completed', threadId: 't-recent-visit', title: 'Visited today', updatedAt: twoDaysAgo, worktreePath: t3SettledRecentVisit },
    { archived: false, lastVisitedAt: twoDaysAgo, pinned: false, settled: true, settledAt: twoDaysAgo, status: 'completed', threadId: 't-quiet', title: 'Settled 2d ago', updatedAt: twoDaysAgo, worktreePath: t3SettledQuiet },
    { archived: true, lastVisitedAt: twoHoursAgo, pinned: false, settled: true, settledAt: twoHoursAgo, status: 'completed', threadId: 't-archived', title: 'Archived fresh', updatedAt: twoHoursAgo, worktreePath: t3ArchivedFresh },
    { archived: false, pinned: false, settled: true, settledAt: twoDaysAgo, status: 'completed', threadId: 't-dirty', title: 'Settled dirty', updatedAt: twoDaysAgo, worktreePath: t3SettledDirty },
    { archived: false, pinned: false, settled: true, settledAt: twoDaysAgo, status: 'completed', threadId: 't-ahead', title: 'Settled ahead', updatedAt: twoDaysAgo, worktreePath: t3SettledUnmerged },
    { archived: false, pinned: false, settled: false, status: 'running', threadId: 't-active', title: 'Active worker', worktreePath: t3ActiveClean },
    { archived: false, pinned: false, settled: true, settledAt: twoDaysAgo, status: 'completed', threadId: 't-locked', title: 'Locked done', updatedAt: twoDaysAgo, worktreePath: t3LockedClean },
  ];
  const elsewhere = realpathSync(mkdtempSync(join(f.root, 'tmp-')));
  const env = { ...process.env, CLEANUP_T3_THREADS_JSON: JSON.stringify(threads), HOME: home, TMPDIR: elsewhere };

  const scanRun = spawnSync(process.execPath, [SCAN, '--repo', f.main, '--no-sizes', '--json'], { encoding: 'utf8', env });
  assert.equal(scanRun.status, 0, scanRun.stderr);
  const items = JSON.parse(scanRun.stdout).items;
  const byPath = Object.fromEntries(items.map((item) => [item.path, item]));

  assert.equal(byPath[t3SettledFreshGit]?.verdict, 'keep');
  assert.equal(byPath[t3SettledRecentChat]?.verdict, 'keep');
  assert.equal(byPath[t3SettledRecentVisit]?.verdict, 'keep');
  assert.equal(byPath[t3SettledQuiet]?.verdict, 'safe');
  assert.equal(byPath[t3SettledQuiet]?.cleanLanded, true);
  assert.equal(byPath[t3ArchivedFresh]?.verdict, 'safe');
  assert.equal(byPath[t3ArchivedFresh]?.cleanLanded, true);
  assert.equal(byPath[t3OrphanClean]?.verdict, 'safe');
  assert.equal(byPath[t3OrphanClean]?.cleanLanded, true);
  assert.equal(byPath[t3SettledDirty]?.verdict, 'keep');
  assert.match(byPath[t3SettledDirty]?.reason ?? '', /uncommitted/);
  assert.equal(byPath[t3SettledUnmerged]?.verdict, 'keep');
  assert.match(byPath[t3SettledUnmerged]?.reason ?? '', /unmerged/);
  assert.equal(byPath[t3ActiveClean]?.verdict, 'keep');
  assert.equal(byPath[t3LockedClean]?.verdict, 'keep');

  // --delete --clean-landed-only drains archived, orphaned, and >=24h quiet settled worktrees, leaving settled-today ones intact.
  const drainRun = spawnSync(process.execPath, [SCAN, '--repo', f.main, '--delete', '--clean-landed-only', '--json'], { encoding: 'utf8', env });
  assert.equal(drainRun.status, 0, drainRun.stderr);
  const drained = JSON.parse(drainRun.stdout).removed.map((item) => item.path).sort();
  assert.deepEqual(drained, [t3ArchivedFresh, t3OrphanClean, t3SettledQuiet].sort());
  assert.ok(!existsSync(t3ArchivedFresh) && !existsSync(t3OrphanClean) && !existsSync(t3SettledQuiet));
  assert.ok(existsSync(t3SettledFreshGit) && existsSync(t3SettledRecentChat) && existsSync(t3SettledRecentVisit));
  assert.ok(existsSync(t3SettledDirty) && existsSync(t3SettledUnmerged) && existsSync(t3ActiveClean) && existsSync(t3LockedClean));

  // drainCleanup throttles by intervalHours (1h default) and respects auto cleanup: off.
  const started = [];
  const start = (repo, stamp) => started.push([repo, stamp]);
  const stamp = drainCleanup({ repo: f.main, now, intervalHours: 1, start });
  assert.equal(stamp, join(f.main, '.git', 'cleanup', 'last-drain'));
  assert.equal(started.length, 1);
  assert.equal(drainCleanup({ repo: f.main, now: now + 30 * 60_000, intervalHours: 1, start }), null);
  assert.equal(drainCleanup({ repo: f.main, now: now + 2 * 3_600_000, intervalHours: 1, start }), stamp);
  assert.equal(started.length, 2);
});

test('scan reads T3 worktreePath and settled/active/timestamp state from statev2.sqlite when CLEANUP_T3_THREADS_JSON is unset', () => {
  const f = fixture();
  const remote = join(f.root, 'remote.git');
  git(f.root, 'init', '-q', '--bare', '-b', 'next', remote);
  git(f.main, 'remote', 'add', 'origin', remote);
  git(f.main, 'push', '-q', 'origin', 'next');
  git(f.main, 'remote', 'set-head', 'origin', 'next');

  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cleanup-t3-db-')));
  const wtRoot = join(home, '.t3', 'worktrees', 'repo');
  mkdirSync(wtRoot, { recursive: true });
  const t3SettledOld = join(wtRoot, 't3-db-settled-old');
  const t3SettledRecent = join(wtRoot, 't3-db-settled-recent');
  const t3ArchivedFresh = join(wtRoot, 't3-db-archived-fresh');
  const t3Running = join(wtRoot, 't3-db-running');
  git(f.main, 'worktree', 'add', '-q', '-b', 't3/db-settled-old', t3SettledOld);
  git(f.main, 'worktree', 'add', '-q', '-b', 't3/db-settled-recent', t3SettledRecent);
  git(f.main, 'worktree', 'add', '-q', '-b', 't3/db-archived-fresh', t3ArchivedFresh);
  git(f.main, 'worktree', 'add', '-q', '-b', 't3/db-running', t3Running);
  for (const p of [t3SettledOld, t3SettledRecent]) quietGit(p, 2);

  const now = Date.now();
  const oldIso = new Date(now - 48 * 3_600_000).toISOString();
  const recentIso = new Date(now - 2 * 3_600_000).toISOString();

  const dbPath = join(home, 'statev2.sqlite');
  const sql = `
CREATE TABLE orchestration_v2_projection_threads (
  thread_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  archived_at TEXT,
  deleted_at TEXT,
  payload_json TEXT NOT NULL
);
CREATE TABLE orchestration_v2_projection_runs (
  run_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  status TEXT NOT NULL
);
INSERT INTO orchestration_v2_projection_threads VALUES (
  't-settled-old', 'Done work', NULL, NULL,
  '${JSON.stringify({ lastVisitedAt: oldIso, settledAt: oldIso, settledOverride: 'settled', updatedAt: oldIso, worktreePath: t3SettledOld }).replaceAll("'", "''")}'
);
INSERT INTO orchestration_v2_projection_threads VALUES (
  't-settled-recent', 'Settled today', NULL, NULL,
  '${JSON.stringify({ lastVisitedAt: recentIso, settledAt: oldIso, settledOverride: 'settled', updatedAt: recentIso, worktreePath: t3SettledRecent }).replaceAll("'", "''")}'
);
INSERT INTO orchestration_v2_projection_threads VALUES (
  't-archived-fresh', 'Archived today', '${recentIso}', NULL,
  '${JSON.stringify({ lastVisitedAt: recentIso, settledAt: recentIso, updatedAt: recentIso, worktreePath: t3ArchivedFresh }).replaceAll("'", "''")}'
);
INSERT INTO orchestration_v2_projection_threads VALUES (
  't-running', 'Live work', NULL, NULL,
  '${JSON.stringify({ worktreePath: t3Running }).replaceAll("'", "''")}'
);
INSERT INTO orchestration_v2_projection_runs VALUES ('r-1', 't-running', 1, 'running');
`;
  execFileSync('sqlite3', [dbPath, sql], { stdio: 'ignore' });

  const elsewhere = realpathSync(mkdtempSync(join(f.root, 'tmp-')));
  const env = { ...process.env, CLEANUP_T3_DB: dbPath, HOME: home, TMPDIR: elsewhere };
  delete env.CLEANUP_T3_THREADS_JSON;

  const run = spawnSync(process.execPath, [SCAN, '--repo', f.main, '--no-sizes', '--json'], { encoding: 'utf8', env });
  assert.equal(run.status, 0, run.stderr);
  const byPath = Object.fromEntries(JSON.parse(run.stdout).items.map((item) => [item.path, item]));
  assert.equal(byPath[t3SettledOld]?.verdict, 'safe');
  assert.equal(byPath[t3SettledOld]?.cleanLanded, true);
  assert.equal(byPath[t3SettledRecent]?.verdict, 'keep');
  assert.equal(byPath[t3ArchivedFresh]?.verdict, 'safe');
  assert.equal(byPath[t3ArchivedFresh]?.cleanLanded, true);
  assert.equal(byPath[t3Running]?.verdict, 'keep');
  assert.match(byPath[t3Running]?.reason ?? '', /running/);
});

test('scan drains clean+landed settled delegated-task/subagent T3 worktrees after 1h quiet while keeping fresh, dirty, unmerged, and top-level <24h worktrees', () => {
  const f = fixture();
  const remote = join(f.root, 'remote.git');
  git(f.root, 'init', '-q', '--bare', '-b', 'next', remote);
  git(f.main, 'remote', 'add', 'origin', remote);
  git(f.main, 'push', '-q', 'origin', 'next');
  git(f.main, 'remote', 'set-head', 'origin', 'next');

  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cleanup-delegated-ttl-')));
  const wtRoot = join(home, '.t3', 'worktrees', 'repo');
  mkdirSync(wtRoot, { recursive: true });
  const delegatedQuiet = join(wtRoot, 't3-delegated-quiet');
  const delegatedFresh = join(wtRoot, 't3-delegated-fresh');
  const delegatedDirty = join(wtRoot, 't3-delegated-dirty');
  const delegatedUnmerged = join(wtRoot, 't3-delegated-unmerged');
  const topLevelSettled = join(wtRoot, 't3-top-level-settled');

  git(f.main, 'worktree', 'add', '-q', '-b', 't3/delegated-quiet', delegatedQuiet);
  git(f.main, 'worktree', 'add', '-q', '-b', 't3/delegated-fresh', delegatedFresh);
  git(f.main, 'worktree', 'add', '-q', '-b', 't3/delegated-dirty', delegatedDirty);
  git(f.main, 'worktree', 'add', '-q', '-b', 't3/delegated-unmerged', delegatedUnmerged);
  git(f.main, 'worktree', 'add', '-q', '-b', 't3/top-level-settled', topLevelSettled);

  for (const p of [delegatedQuiet, delegatedDirty, delegatedUnmerged, topLevelSettled]) {
    quietGit(p, 0.2); // ~4.8h old (>1h, <24h)
  }
  writeFileSync(join(delegatedDirty, 'a.txt'), 'dirty edit\n');
  writeFileSync(join(delegatedUnmerged, 'extra.txt'), 'ahead\n');
  git(delegatedUnmerged, 'add', 'extra.txt');
  git(delegatedUnmerged, 'commit', '-q', '-m', 'unmerged');
  quietGit(delegatedUnmerged, 0.2);

  const now = Date.now();
  const twoHoursAgo = new Date(now - 2 * 3_600_000).toISOString();
  const tenMinsAgo = new Date(now - 10 * 60_000).toISOString();

  const threads = [
    {
      archived: false,
      pinned: false,
      settled: true,
      settledAt: twoHoursAgo,
      status: 'completed',
      threadId: 'thread:delegated-task:command%3Amcp%3Aparent%3Adelegate-task%3Aworker-1',
      title: 'Delegated quiet',
      updatedAt: twoHoursAgo,
      worktreePath: delegatedQuiet,
    },
    {
      archived: false,
      pinned: false,
      settled: true,
      settledAt: tenMinsAgo,
      status: 'completed',
      threadId: 'thread:subagent:abc123',
      title: 'Delegated fresh',
      updatedAt: tenMinsAgo,
      worktreePath: delegatedFresh,
    },
    {
      archived: false,
      pinned: false,
      settled: true,
      settledAt: twoHoursAgo,
      status: 'completed',
      threadId: 'thread:delegated-task:command%3Amcp%3Aparent%3Adelegate-task%3Aworker-dirty',
      title: 'Delegated dirty',
      updatedAt: twoHoursAgo,
      worktreePath: delegatedDirty,
    },
    {
      archived: false,
      pinned: false,
      settled: true,
      settledAt: twoHoursAgo,
      status: 'completed',
      threadId: 'thread:delegated-task:command%3Amcp%3Aparent%3Adelegate-task%3Aworker-ahead',
      title: 'Delegated unmerged',
      updatedAt: twoHoursAgo,
      worktreePath: delegatedUnmerged,
    },
    {
      archived: false,
      pinned: false,
      settled: true,
      settledAt: twoHoursAgo,
      status: 'completed',
      threadId: 'mcp:top-level-thread-1',
      title: 'Top level settled 2h ago',
      updatedAt: twoHoursAgo,
      worktreePath: topLevelSettled,
    },
  ];
  const elsewhere = realpathSync(mkdtempSync(join(f.root, 'tmp-')));
  const env = { ...process.env, CLEANUP_T3_THREADS_JSON: JSON.stringify(threads), HOME: home, TMPDIR: elsewhere };

  const scanRun = spawnSync(process.execPath, [SCAN, '--repo', f.main, '--no-sizes', '--json'], { encoding: 'utf8', env });
  assert.equal(scanRun.status, 0, scanRun.stderr);
  const byPath = Object.fromEntries(JSON.parse(scanRun.stdout).items.map((item) => [item.path, item]));

  assert.equal(byPath[delegatedQuiet]?.verdict, 'safe');
  assert.equal(byPath[delegatedQuiet]?.cleanLanded, true);
  assert.equal(byPath[delegatedFresh]?.verdict, 'keep');
  assert.equal(byPath[delegatedDirty]?.verdict, 'keep');
  assert.equal(byPath[delegatedUnmerged]?.verdict, 'keep');
  assert.equal(byPath[topLevelSettled]?.verdict, 'keep');

  const drainRun = spawnSync(process.execPath, [SCAN, '--repo', f.main, '--delete', '--clean-landed-only', '--json'], { encoding: 'utf8', env });
  assert.equal(drainRun.status, 0, drainRun.stderr);
  const drained = JSON.parse(drainRun.stdout).removed.map((item) => item.path);
  assert.deepEqual(drained, [delegatedQuiet]);
  assert.ok(!existsSync(delegatedQuiet));
  assert.ok(existsSync(delegatedFresh) && existsSync(delegatedDirty) && existsSync(delegatedUnmerged) && existsSync(topLevelSettled));
});
