import assert from 'node:assert/strict';
import { existsSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import test from 'node:test';
import { zstdCompressSync } from 'node:zlib';

import {
  DAY,
  addWorktree,
  age,
  commitFile,
  createT3Env,
  fixture,
  git,
  landedOf,
  quietGit,
  runScanJson,
  seedT3Db,
  verdicts,
  writeFile,
} from './scan-test-support.mjs';
import { autoCleanup, drainCleanup, scan } from './scan.mjs';

const byPathOf = (items) => Object.fromEntries(items.map((item) => [item.path, item]));
const threadOf = (worktreePath, overrides = {}) => ({
  archived: false,
  pinned: false,
  settled: true,
  status: 'completed',
  title: 'thread',
  worktreePath,
  ...overrides,
});

test('transcripts (Claude scratch/project, Codex plain/zstd/corrupt) keep active worktrees, and autoCleanup respects daily stamp and models-sheet toggle', (t) => {
  const f = fixture();
  const config = join(f.root, 'claude-config');
  const id = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const proof = addWorktree(f.main, join(f.root, id, 'scratchpad', 'wt-proof'));
  const scratchTx = writeFile(join(config, 'projects', '-repo', `${id}.jsonl`), '{}\n');
  const orphanTx = writeFile(join(config, 'projects', f.orphan.replace(/[^a-zA-Z0-9]/gu, '-'), 'session.jsonl'), '{}\n');

  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = config;
  t.after(() => {
    rmSync(join(process.env.CODEX_HOME, 'sessions'), { force: true, recursive: true });
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
  });

  const later = Date.now() + 2 * DAY;
  assert.equal(verdicts(scan({ repo: f.main, sessions: f.sessions, sizes: false, now: Date.now() }).items)[proof], 'keep');
  age(scratchTx, 2);
  assert.equal(verdicts(scan({ repo: f.main, sessions: f.sessions, sizes: false, now: Date.now() + 3 * DAY }).items)[proof], 'safe');

  utimesSync(orphanTx, new Date(later - 3_600_000), new Date(later - 3_600_000));
  assert.equal(verdicts(scan({ repo: f.main, sizes: false, now: later }).items)[f.orphan], 'keep');
  age(orphanTx, 0);
  assert.equal(verdicts(scan({ repo: f.main, sizes: false, now: later }).items)[f.orphan], 'safe');

  const day = join(process.env.CODEX_HOME, 'sessions', '2026', '11', '15');
  const meta = `${JSON.stringify({ type: 'session_meta', payload: { cwd: join(f.orphan, 'apps') } })}\n{}\n`;
  const at = () => verdicts(scan({ repo: f.main, sizes: false, now: later }).items)[f.orphan];
  const writeRollout = (name, bytes) => {
    const p = writeFile(join(day, name), bytes);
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
});

test('scan checks T3 thread state for ~/.t3/worktrees: keeps live/pinned/unsettled/unreadable, marks settled/archived/orphaned safe', () => {
  const f = fixture();
  const { envFor, wts } = createT3Env(
    f,
    [
      ['unsettled', 't3-unsettled', 't3/unsettled'],
      ['settled', 't3-settled', 't3/settled'],
      ['orphan', 't3-orphan', null],
      ['archived', 't3-archived', null],
    ],
    { prefix: 'cleanup-home-', withOrigin: false }
  );
  for (const p of [wts.unsettled, wts.settled, wts.orphan]) quietGit(p, 3);
  const threads = [
    threadOf(wts.unsettled, { settled: false, threadId: 't-1', title: '🟠 Wait owner' }),
    threadOf(wts.settled, { threadId: 't-2', title: 'Done work' }),
    threadOf(wts.archived, { archived: true, threadId: 't-3', title: 'Old archived' }),
  ];
  const byPath = byPathOf(runScanJson(f.main, envFor({ CLEANUP_T3_THREADS_JSON: JSON.stringify(threads) })).items);
  assert.equal(byPath[wts.unsettled]?.verdict, 'keep');
  assert.match(byPath[wts.unsettled]?.reason ?? '', /unsettled/);
  for (const p of [wts.settled, wts.orphan, wts.archived]) assert.equal(byPath[p]?.verdict, 'safe');

  const unreadable = byPathOf(runScanJson(f.main, envFor({ CLEANUP_T3_THREADS_JSON: 'not-json' })).items);
  for (const p of Object.values(wts)) assert.equal(unreadable[p]?.verdict, 'keep');
  assert.equal(landedOf(wts.settled), 'safe');
});

test('scan keeps recently settled unarchived T3 worktrees for 24h while draining archived, orphaned, and >=24h quiet settled ones', () => {
  const f = fixture();
  const { envFor, wts } = createT3Env(
    f,
    [
      ['freshGit', 't3-settled-fresh-git', 't3/settled-fresh-git'],
      ['recentChat', 't3-settled-recent-chat', 't3/settled-recent-chat'],
      ['recentVisit', 't3-settled-recent-visit', 't3/settled-recent-visit'],
      ['quiet', 't3-settled-quiet', 't3/settled-quiet'],
      ['archived', 't3-archived-fresh', 't3/archived-fresh'],
      ['dirty', 't3-settled-dirty', 't3/settled-dirty'],
      ['unmerged', 't3-settled-unmerged', 't3/settled-unmerged'],
      ['orphan', 't3-orphan-clean', null],
      ['active', 't3-active-clean', 't3/active-clean'],
      ['locked', 't3-locked-clean', 't3/locked-clean'],
    ],
    { prefix: 'cleanup-t3-ttl-' }
  );
  for (const p of [wts.recentChat, wts.recentVisit, wts.quiet]) quietGit(p, 2);
  writeFile(join(wts.dirty, 'a.txt'), 'dirty edit\n');
  commitFile(wts.unmerged, 'unmerged.txt', 'ahead commit\n', 'unmerged work');
  git(f.main, 'worktree', 'lock', '--reason', 'pinned by owner', wts.locked);

  const now = Date.now();
  const twoHoursAgo = new Date(now - 2 * 3_600_000).toISOString();
  const twoDaysAgo = new Date(now - 48 * 3_600_000).toISOString();
  const threads = [
    threadOf(wts.freshGit, { settledAt: twoDaysAgo, threadId: 't-fresh-git', title: 'Fresh git write', updatedAt: twoDaysAgo }),
    threadOf(wts.recentChat, { settledAt: twoHoursAgo, threadId: 't-recent-chat', title: 'Settled today', updatedAt: twoHoursAgo }),
    threadOf(wts.recentVisit, { lastVisitedAt: twoHoursAgo, settledAt: twoDaysAgo, threadId: 't-recent-visit', title: 'Visited today', updatedAt: twoDaysAgo }),
    threadOf(wts.quiet, { lastVisitedAt: twoDaysAgo, settledAt: twoDaysAgo, threadId: 't-quiet', title: 'Settled 2d ago', updatedAt: twoDaysAgo }),
    threadOf(wts.archived, { archived: true, lastVisitedAt: twoHoursAgo, settledAt: twoHoursAgo, threadId: 't-archived', title: 'Archived fresh', updatedAt: twoHoursAgo }),
    threadOf(wts.dirty, { settledAt: twoDaysAgo, threadId: 't-dirty', title: 'Settled dirty', updatedAt: twoDaysAgo }),
    threadOf(wts.unmerged, { settledAt: twoDaysAgo, threadId: 't-ahead', title: 'Settled ahead', updatedAt: twoDaysAgo }),
    threadOf(wts.active, { settled: false, status: 'running', threadId: 't-active', title: 'Active worker' }),
    threadOf(wts.locked, { settledAt: twoDaysAgo, threadId: 't-locked', title: 'Locked done', updatedAt: twoDaysAgo }),
  ];
  const env = envFor({ CLEANUP_T3_THREADS_JSON: JSON.stringify(threads) });
  const byPath = byPathOf(runScanJson(f.main, env).items);
  for (const p of [wts.freshGit, wts.recentChat, wts.recentVisit, wts.dirty, wts.unmerged, wts.active, wts.locked]) {
    assert.equal(byPath[p]?.verdict, 'keep');
  }
  for (const p of [wts.quiet, wts.archived, wts.orphan]) {
    assert.equal(byPath[p]?.verdict, 'safe');
    assert.equal(byPath[p]?.cleanLanded, true);
  }
  assert.match(byPath[wts.dirty]?.reason ?? '', /uncommitted/);
  assert.match(byPath[wts.unmerged]?.reason ?? '', /unmerged/);

  const drained = runScanJson(f.main, env, ['--delete', '--clean-landed-only']).removed.map((i) => i.path).sort();
  assert.deepEqual(drained, [wts.archived, wts.orphan, wts.quiet].sort());
  for (const p of [wts.archived, wts.orphan, wts.quiet]) assert.ok(!existsSync(p));
  for (const p of [wts.freshGit, wts.recentChat, wts.recentVisit, wts.dirty, wts.unmerged, wts.active, wts.locked]) assert.ok(existsSync(p));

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
  const { envFor, home, wts } = createT3Env(
    f,
    [
      ['old', 't3-db-settled-old', 't3/db-settled-old'],
      ['recent', 't3-db-settled-recent', 't3/db-settled-recent'],
      ['archived', 't3-db-archived-fresh', 't3/db-archived-fresh'],
      ['running', 't3-db-running', 't3/db-running'],
    ],
    { prefix: 'cleanup-t3-db-' }
  );
  for (const p of [wts.old, wts.recent]) quietGit(p, 2);
  const now = Date.now();
  const oldIso = new Date(now - 48 * 3_600_000).toISOString();
  const recentIso = new Date(now - 2 * 3_600_000).toISOString();
  const dbPath = join(home, 'statev2.sqlite');
  seedT3Db(
    dbPath,
    [
      { id: 't-settled-old', payload: { lastVisitedAt: oldIso, settledAt: oldIso, settledOverride: 'settled', updatedAt: oldIso, worktreePath: wts.old }, title: 'Done work' },
      { id: 't-settled-recent', payload: { lastVisitedAt: recentIso, settledAt: oldIso, settledOverride: 'settled', updatedAt: recentIso, worktreePath: wts.recent }, title: 'Settled today' },
      { archivedAt: recentIso, id: 't-archived-fresh', payload: { lastVisitedAt: recentIso, settledAt: recentIso, updatedAt: recentIso, worktreePath: wts.archived }, title: 'Archived today' },
      { id: 't-running', payload: { worktreePath: wts.running }, title: 'Live work' },
    ],
    [['r-1', 't-running', 1, 'running']]
  );
  const env = envFor({ CLEANUP_T3_DB: dbPath });
  delete env.CLEANUP_T3_THREADS_JSON;
  const byPath = byPathOf(runScanJson(f.main, env).items);
  assert.equal(byPath[wts.old]?.verdict, 'safe');
  assert.equal(byPath[wts.old]?.cleanLanded, true);
  assert.equal(byPath[wts.recent]?.verdict, 'keep');
  assert.equal(byPath[wts.archived]?.verdict, 'safe');
  assert.equal(byPath[wts.archived]?.cleanLanded, true);
  assert.equal(byPath[wts.running]?.verdict, 'keep');
  assert.match(byPath[wts.running]?.reason ?? '', /running/);
});

test('scan drains clean+landed settled delegated-task/subagent T3 worktrees after 1h quiet while keeping fresh, dirty, unmerged, and top-level <24h worktrees', () => {
  const f = fixture();
  const { envFor, wts } = createT3Env(
    f,
    [
      ['quiet', 't3-delegated-quiet', 't3/delegated-quiet'],
      ['fresh', 't3-delegated-fresh', 't3/delegated-fresh'],
      ['dirty', 't3-delegated-dirty', 't3/delegated-dirty'],
      ['unmerged', 't3-delegated-unmerged', 't3/delegated-unmerged'],
      ['topLevel', 't3-top-level-settled', 't3/top-level-settled'],
    ],
    { prefix: 'cleanup-delegated-ttl-' }
  );
  for (const p of [wts.quiet, wts.dirty, wts.unmerged, wts.topLevel]) quietGit(p, 0.2);
  writeFile(join(wts.dirty, 'a.txt'), 'dirty edit\n');
  commitFile(wts.unmerged, 'extra.txt', 'ahead\n', 'unmerged');
  quietGit(wts.unmerged, 0.2);

  const now = Date.now();
  const twoHoursAgo = new Date(now - 2 * 3_600_000).toISOString();
  const tenMinsAgo = new Date(now - 10 * 60_000).toISOString();
  const threads = [
    threadOf(wts.quiet, { settledAt: twoHoursAgo, threadId: 'thread:delegated-task:command%3Amcp%3Aparent%3Adelegate-task%3Aworker-1', title: 'Delegated quiet', updatedAt: twoHoursAgo }),
    threadOf(wts.fresh, { settledAt: tenMinsAgo, threadId: 'thread:subagent:abc123', title: 'Delegated fresh', updatedAt: tenMinsAgo }),
    threadOf(wts.dirty, { settledAt: twoHoursAgo, threadId: 'thread:delegated-task:command%3Amcp%3Aparent%3Adelegate-task%3Aworker-dirty', title: 'Delegated dirty', updatedAt: twoHoursAgo }),
    threadOf(wts.unmerged, { settledAt: twoHoursAgo, threadId: 'thread:delegated-task:command%3Amcp%3Aparent%3Adelegate-task%3Aworker-ahead', title: 'Delegated unmerged', updatedAt: twoHoursAgo }),
    threadOf(wts.topLevel, { settledAt: twoHoursAgo, threadId: 'mcp:top-level-thread-1', title: 'Top level settled 2h ago', updatedAt: twoHoursAgo }),
  ];
  const env = envFor({ CLEANUP_T3_THREADS_JSON: JSON.stringify(threads) });
  const byPath = byPathOf(runScanJson(f.main, env).items);
  assert.equal(byPath[wts.quiet]?.verdict, 'safe');
  assert.equal(byPath[wts.quiet]?.cleanLanded, true);
  for (const p of [wts.fresh, wts.dirty, wts.unmerged, wts.topLevel]) assert.equal(byPath[p]?.verdict, 'keep');

  const drained = runScanJson(f.main, env, ['--delete', '--clean-landed-only']).removed.map((i) => i.path);
  assert.deepEqual(drained, [wts.quiet]);
  assert.ok(!existsSync(wts.quiet));
  for (const p of [wts.fresh, wts.dirty, wts.unmerged, wts.topLevel]) assert.ok(existsSync(p));
});
