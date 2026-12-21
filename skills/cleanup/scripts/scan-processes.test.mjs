import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { mkTemp } from './scan-test-support.mjs';
import {
  filterActiveWorktreeCwds,
  findRunawayWorktreeProcesses,
  isDetachedWorktreeDaemon,
  parsePsElapsedSeconds,
  reapRunawayWorktreeProcesses,
} from './scan.mjs';

test('parsePsElapsedSeconds and reapRunawayWorktreeProcesses target only >1h >=20% CPU worktree scripts', (t) => {
  assert.equal(parsePsElapsedSeconds('05:10'), 310);
  assert.equal(parsePsElapsedSeconds('01:02:03'), 3723);
  assert.equal(parsePsElapsedSeconds('2-00:01:00'), 2 * 86_400 + 60);

  const root = mkTemp('cleanup-runaway-');
  t.after(() => rmSync(root, { force: true, recursive: true }));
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
  const cwds = [94059, 94060, 94061, 94062, 94063, 94064, 94065, 94066].map((pid) => ({ cwd: pid === 94063 ? main : claudeWt, pid }));
  assert.deepEqual(findRunawayWorktreeProcesses(main, { cwds, psOutput }).map((r) => r.pid), [94059]);

  const killed = [];
  const reaped = reapRunawayWorktreeProcesses(main, { cwds, psOutput, stop: (pids) => killed.push(...pids) });
  assert.deepEqual(killed, [94059]);
  assert.equal(reaped.length, 1);
});

test('filterActiveWorktreeCwds ignores detached ppid=1 turbo daemons and Next telemetry flushers while keeping live processes', (t) => {
  for (const [proc, expected] of [
    [{ command: '/Users/zbeyens/.t3/worktrees/plate/wt-a/node_modules/.pnpm/turbo-darwin-arm64@2.6.1/node_modules/turbo-darwin-arm64/bin/turbo --skip-infer daemon', ppid: 1 }, true],
    [{ command: '/usr/local/bin/node /repo/node_modules/next/dist/telemetry/detached-flush.js', ppid: 1 }, true],
    [{ command: 'turbo --skip-infer daemon', ppid: 4200 }, false],
    [{ command: 'node next dev', ppid: 1 }, false],
    [{ command: 'turbo run daemon --no-daemon', ppid: 1 }, false],
    [{ command: 'turbo run daemon', ppid: 1 }, false],
    [{ command: 'turbo run dev --no-daemon', ppid: 1 }, false],
    [{ command: 'turbo run build --filter=sync-daemon', ppid: 1 }, false],
    [undefined, false],
  ]) assert.equal(isDetachedWorktreeDaemon(proc), expected);

  const root = mkTemp('cleanup-daemon-filter-');
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const [wtA, wtB] = [join(root, 'wt-a'), join(root, 'wt-b')];
  mkdirSync(wtA);
  mkdirSync(wtB);
  const rows = [{ cwd: wtA, pid: 101 }, { cwd: wtB, pid: 202 }, { cwd: wtB, pid: 303 }];
  const meta = new Map([
    [101, { command: `${wtA}/node_modules/.bin/turbo --skip-infer daemon`, pid: 101, ppid: 1 }],
    [202, { command: 'node next dev', pid: 202, ppid: 1 }],
  ]);
  assert.deepEqual(filterActiveWorktreeCwds(rows, [{ path: wtA }, { path: wtB }], meta), [wtB, wtB]);
});
