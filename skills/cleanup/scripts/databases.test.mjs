import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { databaseItems, dropDatabase } from './databases.mjs';

const DAY = 86_400_000;
const seconds = (ms) => Math.floor(ms / 1000);

function fixture(t, rows) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cleanup-db-')));
  const bin = join(root, 'bin');
  const state = join(root, 'databases.tsv');
  const [main, worktree, beside] = ['app', 'app-lane', 'other'].map((n) => join(root, n));
  for (const dir of [bin, main, worktree, beside]) mkdirSync(dir);
  writeFileSync(state, rows.map((row) => row.join('\t')).join('\n'));
  writeFileSync(
    join(bin, 'docker'),
    `#!/bin/sh\ncase "$1" in\n  ps) printf 'other\\t0.0.0.0:5431->5432/tcp\\npg\\t0.0.0.0:55432->5432/tcp, [::]:55432->5432/tcp\\n' ;;\n  exec) sql=$(cat); case "$sql" in drop*) echo "$sql" >> '${root}/drops' ;; *) cat '${state}' ;; esac ;;\nesac\n`,
    { mode: 0o755 }
  );
  writeFileSync(join(main, '.env.local'), 'DATABASE_URL=postgresql://app:secret@localhost:55432/app\n');
  writeFileSync(join(worktree, '.env.development.local'), 'DATABASE_URL="postgres://app@127.0.0.1:55432/app_lane"\n');
  writeFileSync(join(beside, '.env'), 'DATABASE_URL=postgresql://app@localhost:55432/other_app\n');
  const prevPath = process.env.PATH;
  process.env.PATH = `${bin}:${prevPath}`;
  t.after(() => {
    process.env.PATH = prevPath;
    rmSync(root, { force: true, recursive: true });
  });
  return { root, main, worktrees: [{ path: worktree }] };
}

test('a database no env file names and nothing wrote for a day is safe, and every other one stays', (t) => {
  const now = Date.now();
  const old = seconds(now - 3 * DAY);
  const f = fixture(t, [
    ['postgres', '1', old, '100'], ['app', '0', old, '100'], ['app_lane', '0', old, '100'],
    ['other_app', '0', old, '100'], ['proof_open', '1', old, '100'], ['proof_fresh', '0', seconds(now - 3_600_000), '100'],
    ['proof_old', '0', old, '5000'],
  ]);
  const rows = Object.fromEntries(databaseItems({ main: f.main, worktrees: f.worktrees, now }).map((i) => [i.name, i]));
  assert.deepEqual(Object.keys(rows).sort(), ['app', 'app_lane', 'other_app', 'proof_fresh', 'proof_old', 'proof_open']);
  for (const name of ['app', 'app_lane', 'other_app']) assert.deepEqual([rows[name].verdict, rows[name].reason], ['keep', 'an env file of a checkout names it']);
  assert.deepEqual([rows.proof_open.verdict, rows.proof_open.reason], ['keep', '1 open connection']);
  assert.equal(rows.proof_fresh.verdict, 'keep');
  assert.deepEqual([rows.proof_old.verdict, rows.proof_old.path, rows.proof_old.bytes], ['safe', 'postgres://localhost:55432/proof_old', 5000]);
});

test('the drop judges the database again and skips one that gained a connection', (t) => {
  const now = Date.now();
  const old = seconds(now - 3 * DAY);
  const f = fixture(t, [['proof_old', '0', old, '5000'], ['proof_busy', '0', old, '5000']]);
  const items = databaseItems({ main: f.main, worktrees: f.worktrees, now });
  writeFileSync(join(f.root, 'databases.tsv'), [['proof_old', '0', old, '5000'], ['proof_busy', '2', old, '5000']].map((r) => r.join('\t')).join('\n'));
  assert.equal(dropDatabase(items.find((i) => i.name === 'proof_old'), now), null);
  assert.deepEqual(dropDatabase(items.find((i) => i.name === 'proof_busy'), now), ['keep', '2 open connections']);
  assert.equal(readFileSync(join(f.root, 'drops'), 'utf8'), 'drop database "proof_old"\n');
});
