import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { desktopSessions, isDailyReportDue } from './daily.mjs';

test('desktop session records become the scan session list, keyed by their worktree', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cleanup-daily-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const dir = join(root, 'account', 'org');
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of [
    ['local_a.json', JSON.stringify({ cwd: '/repo', worktreePath: '/repo/.claude/worktrees/a', isArchived: true, sessionId: 'local_a', title: 'A' })],
    ['local_b.json', JSON.stringify({ cwd: '/repo', sessionId: 'local_b', title: 'B' })],
    ['local_bad.json', '{'],
    ['other.json', JSON.stringify({ cwd: '/elsewhere' })],
  ]) writeFileSync(join(dir, name), content);
  assert.deepEqual(desktopSessions(root).sort((a, b) => a.sessionId.localeCompare(b.sessionId)), [
    { cwd: '/repo/.claude/worktrees/a', isArchived: true, sessionId: 'local_a', title: 'A' },
    { cwd: '/repo', isArchived: false, sessionId: 'local_b', title: 'B' },
  ]);
});

test('isDailyReportDue catches up missed 05:30 runs once per day and skips before 05:30 or after report exists', (t) => {
  const logs = mkdtempSync(join(tmpdir(), 'cleanup-daily-due-'));
  t.after(() => rmSync(logs, { force: true, recursive: true }));
  const before = new Date(2026, 11, 8, 5, 29, 0);
  const after = new Date(2026, 11, 8, 9, 0, 0);
  assert.equal(isDailyReportDue(logs, before), false);
  assert.equal(isDailyReportDue(logs, after), true);
  writeFileSync(join(logs, `${after.toISOString().slice(0, 10)}.txt`), 'ok\n');
  assert.equal(isDailyReportDue(logs, after), false);
});
