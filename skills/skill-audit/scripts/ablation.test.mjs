import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { classifyProsePath, inventoryProse } from './ablation.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ablation.mjs');

function makeTempRepo() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'skill-audit-ablation-'));
  mkdirSync(path.join(dir, '.agents/rules'), { recursive: true });
  mkdirSync(path.join(dir, '.agents/pstack/rules'), { recursive: true });
  mkdirSync(path.join(dir, 'docs/vision'), { recursive: true });
  mkdirSync(path.join(dir, 'docs/plans/topics'), { recursive: true });

  writeFileSync(path.join(dir, 'AGENTS.md'), 'See `CODING_STANDARDS.md` and `docs/vision/plate.md`.\n');
  writeFileSync(path.join(dir, 'CODING_STANDARDS.md'), 'x'.repeat(12_000));
  writeFileSync(path.join(dir, 'docs/vision/plate.md'), 'y'.repeat(15_000));
  writeFileSync(path.join(dir, '.agents/rules/plate-ui.mdc'), '# plate-ui\n');
  writeFileSync(path.join(dir, '.agents/rules/operator.mdc'), '# operator\n');
  writeFileSync(path.join(dir, '.agents/pstack/rules/land.md'), '# land\n');
  writeFileSync(path.join(dir, 'docs/plans/topics/ceo-queue.json'), '{}\n');
  return dir;
}

test('classifyProsePath separates protected-ops from ablatable-coding', () => {
  assert.equal(classifyProsePath('.agents/rules/operator.mdc'), 'protected-ops');
  assert.equal(classifyProsePath('.agents/skills/ceo/SKILL.md'), 'protected-ops');
  assert.equal(classifyProsePath('.agents/skills/dump/SKILL.md'), 'protected-ops');
  assert.equal(classifyProsePath('.agents/pstack/rules/land.md'), 'protected-ops');
  assert.equal(classifyProsePath('docs/plans/topics/ui.md'), 'protected-ops');
  assert.equal(classifyProsePath('docs/editor-behavior/markdown-editing-spec.md'), 'protected-ops');

  assert.equal(classifyProsePath('AGENTS.md'), 'ablatable-coding');
  assert.equal(classifyProsePath('CODING_STANDARDS.md'), 'ablatable-coding');
  assert.equal(classifyProsePath('docs/vision/plate.md'), 'ablatable-coding');
  assert.equal(classifyProsePath('.agents/rules/plate-ui.mdc'), 'ablatable-coding');
});

test('inventoryProse separates buckets, flags context bombs, and serves CLI --json', () => {
  const repo = makeTempRepo();
  try {
    const inv = inventoryProse(repo);
    assert.equal(inv.alwaysOnRoot.files, 1);
    assert.ok(inv.protectedOps.items.some((i) => i.path === '.agents/rules/operator.mdc'));
    assert.ok(inv.protectedOps.items.some((i) => i.path === '.agents/pstack/rules/land.md'));
    assert.ok(inv.ablatableCoding.items.some((i) => i.path === 'docs/vision/plate.md'));
    assert.equal(inv.contextBombs.length, 2);
    assert.equal(inv.contextBombs[0].path, 'docs/vision/plate.md');

    const cliOut = JSON.parse(execFileSync('node', [SCRIPT, 'inventory', repo, '--json'], { encoding: 'utf8' }));
    assert.equal(cliOut.contextBombs.length, 2);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
