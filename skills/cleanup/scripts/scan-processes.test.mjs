import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import './scan-test-support.mjs';
import {
  filterActiveWorktreeCwds,
  findRunawayWorktreeProcesses,
  isDetachedWorktreeDaemon,
  parsePsElapsedSeconds,
  reapRunawayWorktreeProcesses,
} from './scan.mjs';

test('parsePsElapsedSeconds and reapRunawayWorktreeProcesses target only >1h >=20% CPU worktree scripts', () => {
  assert.equal(parsePsElapsedSeconds('05:10'), 310);
  assert.equal(parsePsElapsedSeconds('01:02:03'), 3723);
  assert.equal(parsePsElapsedSeconds('2-00:01:00'), 2 * 86_400 + 60);

  const root = mkdtempSync(join(tmpdir(), 'cleanup-runaway-'));
  try {
    const main = join(root, 'plate');
    const claudeWt = join(main, '.claude', 'worktrees', 'wt-a');
    mkdirSync(claudeWt, { recursive: true });
    const psOutput = [
      '94059 1 08:36:23 440:27.64 58.3 /Users/zbeyens/git/plate/.claude/worktrees/wt-a/node_modules/.bin/bun --preload ./config/plite-source.ts scratch/verify-cut8.ts',
      '94060 1 00:45:00 40:00.00 95.0 bun test packages/plitejs',
      '94061 1 08:36:23 02:10.00 35.0 node scripts/idle-spiky-server.mjs',
      '94062 1 08:36:23 400:00.00 80.0 /Applications/T3 Code (Nightly).app/Contents/MacOS/T3 Code',
      '94063 1 08:36:23 400:00.00 90.0 bun --preload ./config/plite-source.ts scratch/main-run.ts',
      '94064 1 08:36:23 400:00.00 75.0 node next dev',
      '94065 1 08:36:23 400:00.00 45.0 node tooling/scripts/ceo/tour-map.mjs studio',
      '94066 1 08:36:23 400:00.00 45.0 node sentry-mcp',
    ].join('\n');
    const cwds = [
      { cwd: claudeWt, pid: 94059 },
      { cwd: claudeWt, pid: 94060 },
      { cwd: claudeWt, pid: 94061 },
      { cwd: claudeWt, pid: 94062 },
      { cwd: main, pid: 94063 },
      { cwd: claudeWt, pid: 94064 },
      { cwd: claudeWt, pid: 94065 },
      { cwd: claudeWt, pid: 94066 },
    ];
    const found = findRunawayWorktreeProcesses(main, { cwds, psOutput });
    assert.deepEqual(
      found.map((r) => r.pid),
      [94059]
    );

    const killed = [];
    const reaped = reapRunawayWorktreeProcesses(main, {
      cwds,
      psOutput,
      stop: (pids) => killed.push(...pids),
    });
    assert.deepEqual(killed, [94059]);
    assert.equal(reaped.length, 1);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test('filterActiveWorktreeCwds ignores detached ppid=1 turbo daemons and Next telemetry flushers while keeping live processes', () => {
  assert.equal(
    isDetachedWorktreeDaemon({
      command:
        '/Users/zbeyens/.t3/worktrees/plate/wt-a/node_modules/.pnpm/turbo-darwin-arm64@2.6.1/node_modules/turbo-darwin-arm64/bin/turbo --skip-infer daemon',
      ppid: 1,
    }),
    true
  );
  assert.equal(
    isDetachedWorktreeDaemon({
      command: '/usr/local/bin/node /repo/node_modules/next/dist/telemetry/detached-flush.js',
      ppid: 1,
    }),
    true
  );
  // Non-orphaned (ppid !== 1) or active dev/agent processes must never be ignored.
  assert.equal(
    isDetachedWorktreeDaemon({
      command: 'turbo --skip-infer daemon',
      ppid: 4200,
    }),
    false
  );
  assert.equal(
    isDetachedWorktreeDaemon({
      command: 'node next dev',
      ppid: 1,
    }),
    false
  );
  assert.equal(
    isDetachedWorktreeDaemon({
      command: 'turbo run daemon --no-daemon',
      ppid: 1,
    }),
    false
  );
  assert.equal(
    isDetachedWorktreeDaemon({
      command: 'turbo run daemon',
      ppid: 1,
    }),
    false
  );
  assert.equal(
    isDetachedWorktreeDaemon({
      command: 'turbo run dev --no-daemon',
      ppid: 1,
    }),
    false
  );
  assert.equal(
    isDetachedWorktreeDaemon({
      command: 'turbo run build --filter=sync-daemon',
      ppid: 1,
    }),
    false
  );
  assert.equal(isDetachedWorktreeDaemon(undefined), false);

  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cleanup-daemon-filter-')));
  try {
    const wtA = join(root, 'wt-a');
    const wtB = join(root, 'wt-b');
    mkdirSync(wtA);
    mkdirSync(wtB);
    const rows = [
      { cwd: wtA, pid: 101 },
      { cwd: wtB, pid: 202 },
      { cwd: wtB, pid: 303 },
    ];
    const meta = new Map([
      [101, { command: `${wtA}/node_modules/.bin/turbo --skip-infer daemon`, pid: 101, ppid: 1 }],
      [202, { command: 'node next dev', pid: 202, ppid: 1 }],
      // pid 303 missing from ps output -> fail closed and keep as active.
    ]);
    const active = filterActiveWorktreeCwds(rows, [{ path: wtA }, { path: wtB }], meta);
    assert.deepEqual(active, [wtB, wtB]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
