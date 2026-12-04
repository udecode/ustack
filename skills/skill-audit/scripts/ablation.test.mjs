import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  blindAblation,
  classifyProsePath,
  cleanupAblation,
  inventoryProse,
  prepareAblation,
  sanitizeDiff,
  scoreAblation,
} from './ablation.mjs';

function makeTempRepo() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'skill-audit-ablation-'));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@local'], { cwd: dir });

  mkdirSync(path.join(dir, '.agents/rules'), { recursive: true });
  mkdirSync(path.join(dir, '.agents/pstack/rules'), { recursive: true });
  mkdirSync(path.join(dir, 'docs/vision'), { recursive: true });
  mkdirSync(path.join(dir, 'docs/plans/topics'), { recursive: true });
  mkdirSync(path.join(dir, 'src'), { recursive: true });

  writeFileSync(path.join(dir, 'AGENTS.md'), 'See `CODING_STANDARDS.md` and `docs/vision/plate.md`.\n');
  writeFileSync(path.join(dir, 'CODING_STANDARDS.md'), 'x'.repeat(12_000));
  writeFileSync(path.join(dir, 'docs/vision/plate.md'), 'y'.repeat(15_000));
  writeFileSync(path.join(dir, '.agents/rules/plate-ui.mdc'), '# plate-ui\n');
  writeFileSync(path.join(dir, '.agents/rules/operator.mdc'), '# operator\n');
  writeFileSync(path.join(dir, '.agents/pstack/rules/land.md'), '# land\n');
  writeFileSync(path.join(dir, 'docs/plans/topics/ceo-queue.json'), '{}\n');
  writeFileSync(path.join(dir, 'src/app.ts'), 'export const value = 1;\n');

  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });
  return dir;
}

test('classifyProsePath separates protected-ops from ablatable-coding', () => {
  assert.equal(classifyProsePath('.agents/rules/operator.mdc'), 'protected-ops');
  assert.equal(classifyProsePath('.agents/skills/ceo/SKILL.md'), 'protected-ops');
  assert.equal(classifyProsePath('.agents/pstack/rules/land.md'), 'protected-ops');
  assert.equal(classifyProsePath('docs/plans/topics/ui.md'), 'protected-ops');
  assert.equal(classifyProsePath('docs/editor-behavior/markdown-editing-spec.md'), 'protected-ops');

  assert.equal(classifyProsePath('AGENTS.md'), 'ablatable-coding');
  assert.equal(classifyProsePath('CODING_STANDARDS.md'), 'ablatable-coding');
  assert.equal(classifyProsePath('docs/vision/plate.md'), 'ablatable-coding');
  assert.equal(classifyProsePath('.agents/rules/plate-ui.mdc'), 'ablatable-coding');
});

test('inventoryProse separates buckets and flags context bombs', () => {
  const repo = makeTempRepo();
  try {
    const inv = inventoryProse(repo);
    assert.equal(inv.alwaysOnRoot.files, 1);
    assert.ok(inv.protectedOps.items.some((i) => i.path === '.agents/rules/operator.mdc'));
    assert.ok(inv.protectedOps.items.some((i) => i.path === '.agents/pstack/rules/land.md'));
    assert.ok(inv.ablatableCoding.items.some((i) => i.path === 'docs/vision/plate.md'));
    assert.equal(inv.contextBombs.length, 2);
    assert.equal(inv.contextBombs[0].path, 'docs/vision/plate.md');
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('prepareAblation refuses protected-ops paths unless --allow-protected', () => {
  const repo = makeTempRepo();
  const out = mkdtempSync(path.join(os.tmpdir(), 'skill-audit-out-'));
  try {
    assert.throws(
      () =>
        prepareAblation({
          targetDir: repo,
          outDir: out,
          stripPaths: ['.agents/rules/operator.mdc', 'docs/vision/plate.md'],
          replicates: 1,
        }),
      /protected-ops/,
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});

test('prepare, blind, score, and cleanup run end-to-end with leak stripping and prune rule', () => {
  const repo = makeTempRepo();
  const out = mkdtempSync(path.join(os.tmpdir(), 'skill-audit-run-'));
  try {
    const manifest = prepareAblation({
      targetDir: repo,
      outDir: out,
      stripPaths: ['CODING_STANDARDS.md', 'docs/vision/plate.md'],
      replicates: 2,
      pruneMargin: 2,
    });
    assert.equal(manifest.runs.length, 4);

    // Condition B worktrees stripped the target docs while keeping protected operator rule.
    const b1 = manifest.runs.find((r) => r.id === 'B-stripped-1');
    const a1 = manifest.runs.find((r) => r.id === 'A-full-1');
    assert.equal(existsSync(path.join(b1.worktree, 'docs/vision/plate.md')), false);
    assert.equal(existsSync(path.join(b1.worktree, '.agents/rules/operator.mdc')), true);
    assert.equal(existsSync(path.join(a1.worktree, 'docs/vision/plate.md')), true);

    // Simulate task edits + probe results + transcripts across all 4 replicates.
    for (const run of manifest.runs) {
      writeFileSync(
        path.join(run.worktree, 'src/app.ts'),
        `export const value = ${run.condition === 'A-full' ? 2 : 3}; // ${run.id}\n`,
      );
      writeFileSync(
        path.join(out, 'probes', `${run.id}.json`),
        JSON.stringify({ passed: true, summary: 'ok' }),
      );
      writeFileSync(
        path.join(out, 'transcripts', `${run.id}.json`),
        JSON.stringify({
          openedFiles: run.condition === 'A-full' ? ['CODING_STANDARDS.md'] : [],
        }),
      );
    }

    const blinded = blindAblation(out, { seed: 42 });
    assert.equal(blinded.candidates.length, 4);
    for (const cand of blinded.candidates) {
      const diff = readFileSync(path.join(out, 'blind-bundle', cand.diffFile), 'utf8');
      assert.doesNotMatch(diff, /A-full|B-stripped/);
      assert.match(diff, /\[REDACTED\]/);
    }

    // Score: B ties or stays within 1 point of A -> fails >= 2 point margin -> PRUNE_LARGER.
    const grades = blinded.key.map((entry) => ({
      id: entry.candId,
      score: entry.condition === 'A-full' ? 8 : 7,
    }));
    const scorecard = scoreAblation(out, grades);
    assert.equal(scorecard.verdict, 'PRUNE_LARGER');
    assert.equal(scorecard.medianDelta, 1);
    assert.deepEqual(scorecard.unusedStrippedInFull, ['docs/vision/plate.md']);

    // If A beats B by >= 2 points with equal probe pass rate -> KEEP_LARGER.
    const gradesKeep = blinded.key.map((entry) => ({
      id: entry.candId,
      score: entry.condition === 'A-full' ? 9 : 7,
    }));
    assert.equal(scoreAblation(out, gradesKeep).verdict, 'KEEP_LARGER');

    const cleaned = cleanupAblation(out);
    assert.equal(cleaned.removed, 4);
    assert.equal(existsSync(b1.worktree), false);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});

test('sanitizeDiff redacts index hashes and leak tokens', () => {
  const clean = sanitizeDiff('index 1234abc..5678def 100644\n+path=/tmp/wt-A-full-1\n', [
    '/tmp/wt-A-full-1',
  ]);
  assert.match(clean, /index REDACTED\.\.REDACTED/);
  assert.match(clean, /\[REDACTED\]/);
});

test('prepareAblation succeeds when stripped/overridden files are ignored by public git', () => {
  const repo = makeTempRepo();
  const out = mkdtempSync(path.join(os.tmpdir(), 'skill-audit-split-'));
  const override = path.join(out, 'root-override.md');
  try {
    execFileSync('git', ['rm', '--cached', 'AGENTS.md'], { cwd: repo });
    writeFileSync(path.join(repo, '.gitignore'), 'AGENTS.md\n');
    execFileSync('git', ['add', '.gitignore'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'ignore AGENTS.md'], { cwd: repo });
    writeFileSync(override, '# minimal\n');
    const manifest = prepareAblation({
      targetDir: repo,
      outDir: out,
      stripPaths: ['CODING_STANDARDS.md'],
      rootOverridePath: override,
      replicates: 1,
    });
    assert.equal(manifest.runs.length, 2);
    const b1 = manifest.runs.find((r) => r.id === 'B-stripped-1');
    assert.equal(readFileSync(path.join(b1.worktree, 'AGENTS.md'), 'utf8'), '# minimal\n');
    cleanupAblation(out);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});
