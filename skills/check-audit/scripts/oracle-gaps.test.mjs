import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  assertCalibration,
  assertReached,
  generateMutants,
  runOracleGaps,
} from './oracle-gaps.mjs';

test('assertCalibration requires rejection by the named law and assertReached rejects unreached states', () => {
  assertCalibration('tie-break', 'LAW_ORDER', () => {
    throw new Error('LAW_ORDER violated: expected [A, B], got [B, A]');
  });
  assert.throws(
    () => assertCalibration('silent-pass', 'LAW_ORDER', () => {}),
    /corrupted observation was accepted/,
  );
  assert.throws(
    () =>
      assertCalibration('wrong-law', 'LAW_ORDER', () => {
        throw new Error('TypeError: undefined is not iterable');
      }),
    /wrong failure/,
  );
  assertReached('boundary-hit', true);
  assert.throws(() => assertReached('boundary-miss', false, '0 tie cases'), /never entered target boundary/);
});

test('generateMutants creates boundary/equality/boolean mutants and skips comments, imports, and types', () => {
  const src = [
    "import { foo } from './foo.js';",
    '// comment with <= and ===',
    'type Limit = { max: number };',
    'export function inLimit(n, max) {',
    '  if (n <= max && n !== 0) return true;',
    '  return false;',
    '}',
  ].join('\n');
  const mutants = generateMutants(src, 'src/limit.js');
  assert.equal(mutants.length, 2);
  assert.equal(mutants[0].line, 5);
  assert.equal(mutants[0].kind, 'boundary-le-lt');
  assert.match(mutants[0].mutated, /n < max/);
  assert.equal(mutants[1].line, 6);
  assert.equal(mutants[1].kind, 'bool-false');
});

test('runOracleGaps kills caught mutants, reports surviving blind spots, and always restores source', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'oracle-gaps-test-'));
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@local'], { cwd: dir });

    const srcCode = [
      'export function clampMax(n, max) {',
      '  if (n <= max) return n;',
      '  return max;',
      '}',
      '',
    ].join('\n');
    // Weak test only checks n < max and n > max, never n === max (so <= -> < survives!).
    const weakTest = [
      "import assert from 'node:assert/strict';",
      "import { clampMax } from './clamp.mjs';",
      'assert.equal(clampMax(2, 5), 2);',
      'assert.equal(clampMax(9, 5), 5);',
      '',
    ].join('\n');
    // Strong test also checks boundary n === max (actually <= -> < returns max === n, so test exact distinct guard).
    const guardCode = [
      'export function canAccept(count, limit) {',
      '  if (count <= limit) return true;',
      '  return false;',
      '}',
      '',
    ].join('\n');
    const weakGuardTest = [
      "import assert from 'node:assert/strict';",
      "import { canAccept } from './guard.mjs';",
      'assert.equal(canAccept(1, 5), true);',
      'assert.equal(canAccept(6, 5), false);',
      '',
    ].join('\n');
    const strongGuardTest = [
      "import assert from 'node:assert/strict';",
      "import { canAccept } from './guard.mjs';",
      'assert.equal(canAccept(1, 5), true);',
      'assert.equal(canAccept(5, 5), true);',
      'assert.equal(canAccept(6, 5), false);',
      '',
    ].join('\n');

    writeFileSync(path.join(dir, 'clamp.mjs'), srcCode);
    writeFileSync(path.join(dir, 'weak.mjs'), weakTest);
    writeFileSync(path.join(dir, 'guard.mjs'), guardCode);
    writeFileSync(path.join(dir, 'weak-guard.mjs'), weakGuardTest);
    writeFileSync(path.join(dir, 'strong-guard.mjs'), strongGuardTest);
    execFileSync('git', ['add', '-A'], { cwd: dir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });

    const weakRes = runOracleGaps({
      cwd: dir,
      files: ['guard.mjs'],
      cmd: `${process.execPath} weak-guard.mjs`,
    });
    assert.equal(weakRes.ok, false);
    assert.equal(weakRes.survived, 1);
    assert.equal(weakRes.gaps[0].kind, 'boundary-le-lt');
    assert.equal(readFileSync(path.join(dir, 'guard.mjs'), 'utf8'), guardCode);

    const strongRes = runOracleGaps({
      cwd: dir,
      files: ['guard.mjs'],
      cmd: `${process.execPath} strong-guard.mjs`,
    });
    assert.equal(strongRes.ok, true);
    assert.equal(strongRes.survived, 0);
    assert.equal(strongRes.killRate, 100);
    assert.equal(readFileSync(path.join(dir, 'guard.mjs'), 'utf8'), guardCode);

    // Dirty file guard refuses without --allow-dirty.
    writeFileSync(path.join(dir, 'guard.mjs'), `${guardCode}// dirty\n`);
    assert.throws(
      () =>
        runOracleGaps({
          cwd: dir,
          files: ['guard.mjs'],
          cmd: `${process.execPath} strong-guard.mjs`,
        }),
      /Refusing to mutate dirty file/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
