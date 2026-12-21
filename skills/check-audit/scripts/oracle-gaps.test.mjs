import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { assertCalibration, assertReached, generateMutants, runOracleGaps } from './oracle-gaps.mjs';

test('assertCalibration requires rejection by the named law and assertReached rejects unreached states', () => {
  assertCalibration('tie-break', 'LAW_ORDER', () => { throw new Error('LAW_ORDER violated: expected [A, B], got [B, A]'); });
  assert.throws(() => assertCalibration('silent-pass', 'LAW_ORDER', () => {}), /corrupted observation was accepted/);
  assert.throws(() => assertCalibration('wrong-law', 'LAW_ORDER', () => { throw new Error('TypeError: undefined is not iterable'); }), /wrong failure/);
  assertReached('boundary-hit', true);
  assert.throws(() => assertReached('boundary-miss', false, '0 tie cases'), /never entered target boundary/);
});

test('generateMutants creates boundary/equality/boolean mutants and skips comments, imports, and types', () => {
  const src = "import { foo } from './foo.js';\n// comment with <= and ===\ntype Limit = { max: number };\nexport function inLimit(n, max) {\n  if (n <= max && n !== 0) return true;\n  return false;\n}";
  const mutants = generateMutants(src, 'src/limit.js');
  assert.equal(mutants.length, 2);
  assert.deepEqual([mutants[0].line, mutants[0].kind], [5, 'boundary-le-lt']);
  assert.match(mutants[0].mutated, /n < max/);
  assert.deepEqual([mutants[1].line, mutants[1].kind], [6, 'bool-false']);
});

test('runOracleGaps kills caught mutants, reports surviving blind spots, and always restores source', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'oracle-gaps-test-'));
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@local'], { cwd: dir });
    const guardCode = 'export function canAccept(count, limit) {\n  if (count <= limit) return true;\n  return false;\n}\n';
    writeFileSync(path.join(dir, 'guard.mjs'), guardCode);
    writeFileSync(path.join(dir, 'weak-guard.mjs'), "import assert from 'node:assert/strict';\nimport { canAccept } from './guard.mjs';\nassert.equal(canAccept(1, 5), true);\nassert.equal(canAccept(6, 5), false);\n");
    writeFileSync(path.join(dir, 'strong-guard.mjs'), "import assert from 'node:assert/strict';\nimport { canAccept } from './guard.mjs';\nassert.equal(canAccept(1, 5), true);\nassert.equal(canAccept(5, 5), true);\nassert.equal(canAccept(6, 5), false);\n");
    execFileSync('git', ['add', '-A'], { cwd: dir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });

    const weakRes = runOracleGaps({ cwd: dir, files: ['guard.mjs'], cmd: `${process.execPath} weak-guard.mjs` });
    assert.deepEqual([weakRes.ok, weakRes.survived, weakRes.gaps[0].kind], [false, 1, 'boundary-le-lt']);
    assert.equal(readFileSync(path.join(dir, 'guard.mjs'), 'utf8'), guardCode);

    const strongRes = runOracleGaps({ cwd: dir, files: ['guard.mjs'], cmd: `${process.execPath} strong-guard.mjs` });
    assert.deepEqual([strongRes.ok, strongRes.survived, strongRes.killRate], [true, 0, 100]);
    assert.equal(readFileSync(path.join(dir, 'guard.mjs'), 'utf8'), guardCode);

    writeFileSync(path.join(dir, 'guard.mjs'), `${guardCode}// dirty\n`);
    assert.throws(() => runOracleGaps({ cwd: dir, files: ['guard.mjs'], cmd: `${process.execPath} strong-guard.mjs` }), /Refusing to mutate dirty file/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
