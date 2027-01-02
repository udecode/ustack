import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { clearItem, machineItems, volumeRows } from './machine.mjs';

test('quiet Bun transpiled files and idle npx installs go, and a running or fresh one stays', async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cleanup-machine-')));
  const bin = join(home, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'docker'), `#!/bin/sh\necho '[{"Name":"anon","Links":"0","Labels":"com.docker.volume.anonymous=","Size":"1.5GB"}]'\n`, { mode: 0o755 });
  const prevPath = process.env.PATH;
  process.env.PATH = `${bin}:/usr/bin:/bin`;
  t.after(() => {
    process.env.PATH = prevPath;
    rmSync(home, { force: true, recursive: true });
  });
  const old = Date.now() / 1000 - 10 * 86_400;
  const writeAged = (at, content, quiet) => {
    mkdirSync(join(at, '..'), { recursive: true });
    writeFileSync(at, content);
    if (quiet) utimesSync(at, old, old);
  };
  const piles = join(home, 'Library', 'Caches', 'bun', '@t@');
  writeAged(join(piles, 'old.pile'), 'x'.repeat(100), true);
  writeAged(join(piles, 'new.pile'), 'x'.repeat(100), false);
  const npx = join(home, '.npm', '_npx');
  for (const [name, quiet] of [['idle', true], ['running', true], ['fresh', false]]) {
    writeAged(join(npx, name, 'package.json'), '{}', quiet);
    if (quiet) utimesSync(join(npx, name), old, old);
  }
  const options = { home, env: {}, running: `node ${join(npx, 'running')}/node_modules/.bin/server\n` };
  const items = Object.fromEntries((await machineItems(options)).map((i) => [i.kind, i]));
  assert.deepEqual(Object.keys(items).sort(), ['bun', 'npx', 'volume']);
  assert.deepEqual([items.bun.verdict, items.bun.bytes, items.npx.verdict], ['safe', 100, 'safe']);
  assert.match(items.npx.reason, /^1 npx installs/u);
  clearItem(items.bun, options);
  clearItem(items.npx, options);
  assert.deepEqual([existsSync(join(piles, 'old.pile')), existsSync(join(piles, 'new.pile'))], [false, true]);
  assert.deepEqual(['idle', 'running', 'fresh'].map((n) => existsSync(join(npx, n))), [false, true, true]);
});

test('an anonymous unused volume is safe, and named unused volumes are asked about once per compose project', () => {
  const rows = volumeRows([
    { Name: 'anon', Links: '0', Labels: 'com.docker.volume.anonymous=', Size: '1.5GB' },
    { Name: 'used', Links: '1', Labels: 'com.docker.volume.anonymous=', Size: '1GB' },
    { Name: 'api_db', Links: '0', Labels: 'com.docker.compose.project=api,com.docker.compose.volume=db', Size: '2GB' },
    { Name: 'api_cache', Links: '0', Labels: 'com.docker.compose.project=api', Size: '500MB' },
    { Name: 'loose', Links: '0', Labels: '', Size: '0B' },
  ]);
  assert.deepEqual(rows.map((r) => [r.verdict, r.path, r.names, r.bytes]), [
    ['safe', 'docker volume anon', ['anon'], 1_500_000_000],
    ['ask', 'docker compose project api', ['api_db', 'api_cache'], 2_500_000_000],
    ['ask', 'docker volume loose', ['loose'], 0],
  ]);
});

test('agent state directories report as keep, exclude worktrees, and surface Claude cleanupPeriodDays', async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cleanup-machine-agents-')));
  const prevPath = process.env.PATH;
  process.env.PATH = '/usr/bin:/bin';
  t.after(() => { process.env.PATH = prevPath; });
  const writeBlob = (rel, bytes) => {
    const at = join(home, rel);
    mkdirSync(join(at, '..'), { recursive: true });
    writeFileSync(at, Buffer.alloc(bytes, 1));
  };
  writeBlob('.claude/projects/session.jsonl', 256 * 1024);
  for (let i = 0; i < 20; i++) writeBlob(`.codex/sessions/run-${i}.jsonl`, 64 * 1024);
  writeBlob('.codex/worktrees/big.bin', 4 * 1024 * 1024);
  writeBlob('.t3/userdata/statev2.sqlite', 256 * 1024);
  writeBlob('.t3/worktrees/big.bin', 4 * 1024 * 1024);

  const withoutPeriod = (await machineItems({ home, env: {}, running: '' })).filter((i) => i.kind === 'agent');
  const byPath = Object.fromEntries(withoutPeriod.map((i) => [i.path, i]));
  assert.deepEqual(Object.keys(byPath).sort(), [join(home, '.claude'), join(home, '.codex'), join(home, '.t3')]);
  for (const item of withoutPeriod) assert.equal(item.verdict, 'keep');
  assert.ok(byPath[join(home, '.claude')].bytes >= 256 * 1024 && byPath[join(home, '.claude')].bytes < 1024 * 1024);
  assert.ok(byPath[join(home, '.codex')].bytes >= 20 * 64 * 1024 && byPath[join(home, '.codex')].bytes < 2 * 1024 * 1024, `codex bytes=${byPath[join(home, '.codex')].bytes} must sum all 20 concurrent batches and exclude worktrees`);
  assert.ok(byPath[join(home, '.t3')].bytes >= 256 * 1024 && byPath[join(home, '.t3')].bytes < 1024 * 1024);
  assert.match(byPath[join(home, '.claude')].reason, /cleanupPeriodDays unset, default 30d/u);

  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ cleanupPeriodDays: 14 }));
  const withPeriod = (await machineItems({ home, env: {}, running: '' })).find((i) => i.path === join(home, '.claude'));
  assert.match(withPeriod.reason, /cleanupPeriodDays=14d/u);
});
