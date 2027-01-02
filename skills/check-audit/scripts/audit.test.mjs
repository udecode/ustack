import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { auditRepo, formatText } from './audit.mjs';

const makeRepo = (prefix, files) => {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content));
  }
  return root;
};

test('auditRepo reports landing, hooks, scripts, baselines, and events', () => {
  const root = makeRepo('check-audit-', {
    '.agents/pstack.json': { landChecks: ['node tooling/scripts/used.mjs land'], generated: [{ command: 'pnpm gen:a', paths: ['a.ts'], always: true }, { command: 'pnpm gen:b', paths: ['b.ts'] }] },
    'tooling/scripts/check.mjs': 'const steps = [{ name: "a", land: true }, { name: "b", land: true }, { name: "c", audit: true }, { name: "d", optIn: "--audit" }];\n',
    'tooling/scripts/used.mjs': 'console.log("ok");\n',
    'tooling/scripts/pkg-used.mjs': 'console.log("pkg");\n',
    'tooling/scripts/app-used.mjs': 'console.log("app");\n',
    'tooling/scripts/dead.sh': '#!/bin/sh\necho dead\n',
    'packages/core/package.json': { scripts: { build: 'node ../../tooling/scripts/pkg-used.mjs' } },
    'apps/web/tests/setup.ts': "import '../../../tooling/scripts/app-used.mjs';\n",
    'tooling/scripts/orphan.mjs': `${'// line\n'.repeat(610)}const SERVER = /Claude\\.app\\/Contents\\/Helpers\\/disclaimer/;\n`,
    '.agents/hooks.json': { hooks: { PreToolUse: [{ command: 'node tooling/scripts/used.mjs' }], Stop: [{ command: 'node tooling/scripts/missing.mjs' }, { command: 'D="$HOME/.agents/skills/pstack-doctor/scripts/doctor.mjs"; node "$D"' }] } },
    '.codex/hooks.json': { hooks: { Stop: [{ hooks: [{ command: 'node tooling/scripts/used.mjs' }] }] } },
    'tooling/scripts/demo-baseline.json': Array.from({ length: 105 }, (_, i) => `f-${i}`),
    'tooling/scripts/nested-baseline.json': { 'rule/a': { 'packages/a.ts': Array.from({ length: 60 }, (_, i) => `a-${i}`), 'packages/b.ts': Array.from({ length: 55 }, (_, i) => `b-${i}`) } },
    'events.jsonl': [
      { at: '2026-11-30T10:00:00Z', kind: 'green' },
      { at: '2026-11-30T11:00:00Z', kind: 'red', step: 'lint' },
      { at: '2026-11-30T12:00:00Z', kind: 'flake', step: 'lint' },
      { at: '2026-10-01T10:00:00Z', kind: 'red', step: 'old' },
    ].map(JSON.stringify).join('\n'),
  });
  try {
    const r = auditRepo(root, { eventsPath: path.join(root, 'events.jsonl'), nowMs: Date.parse('2026-12-01T12:00:00Z') });
    assert.deepEqual([r.landing.landChecks.length, r.landing.landSteps, r.landing.auditSteps, r.landing.alwaysGenerated.length, r.landing.largeBaselines.length], [1, 2, 2, 1, 2]);
    assert.equal(r.landing.largeBaselines.find((b) => b.path === 'tooling/scripts/nested-baseline.json')?.entries, 115);
    const orphans = r.scripts.orphans.map((o) => o.path);
    assert.deepEqual(['tooling/scripts/orphan.mjs', 'tooling/scripts/dead.sh', 'tooling/scripts/pkg-used.mjs', 'tooling/scripts/app-used.mjs'].map((p) => orphans.includes(p)), [true, true, false, false]);
    assert.deepEqual([r.scripts.oversized[0].path, r.scripts.retired[0].path], ['tooling/scripts/orphan.mjs', 'tooling/scripts/orphan.mjs']);
    assert.deepEqual([r.hooks.missingScripts.length, r.hooks.missingScripts[0].ref], [1, 'tooling/scripts/missing.mjs']);
    assert.deepEqual(r.hooks.parityGaps, [{ file: '.codex/hooks.json', missingEvent: 'PreToolUse', runtime: 'codex' }]);
    assert.deepEqual(r.events.counts, { flake: 1, green: 1, other: 0, red: 1 });
    assert.deepEqual(r.events.topFailingSteps, [{ count: 2, step: 'lint' }]);
  } finally { rmSync(root, { force: true, recursive: true }); }
});

test('auditRepo flags heavy or unscoped land: true steps and ignores fast affected static checks', () => {
  const root = makeRepo('check-audit-heavy-', {
    'tooling/scripts/check.mjs': `const steps = [
  { name: 'fast-static', land: true, run: 'node tooling/scripts/check-foo.mjs', affected: (files) => files.some((f) => f.endsWith('.ts')) },
  { name: 'fast-manifests', land: true, run: 'pnpm test:manifests', affected: (files) => files.some((f) => f.endsWith('package.json')) },
  { name: 'slow-tests', land: true, run: 'bun test', affected: source },
  { name: 'slow-build', land: true, run: 'pnpm --filter app vite build', affected: (files) => { return files.some((f) => f.startsWith('apps/')); } },
  { name: 'unscoped-static', land: true, run: 'node tooling/scripts/check-bar.mjs' },
  { name: 'async-tests', land: false, run: 'bun test && playwright test' },
];\n`,
  });
  try {
    const r = auditRepo(root);
    const byName = Object.fromEntries(r.landing.heavyLandSteps.map((s) => [s.name, s]));
    assert.equal(r.landing.landSteps, 5);
    assert.deepEqual(r.landing.heavyLandSteps.map((s) => s.name), ['slow-tests', 'slow-build', 'unscoped-static']);
    assert.deepEqual(['fast-static' in byName, 'fast-manifests' in byName, 'async-tests' in byName], [false, false, false]);
    assert.deepEqual(byName['slow-tests'].reasons, ['heavy command (bun test)']);
    assert.deepEqual(byName['slow-build'].reasons, ['heavy command (vite build)']);
    assert.deepEqual(byName['unscoped-static'].reasons, ['missing affected']);
    const text = formatText(r);
    assert.match(text, /heavy land steps \(3\):/); assert.match(text, /slow-tests/); assert.match(text, /slow-build/); assert.doesNotMatch(text, /fast-static/);
  } finally { rmSync(root, { force: true, recursive: true }); }
});

test('auditRepo resolves extensionless relative imports and root configs without substring collisions', () => {
  const root = makeRepo('check-audit-imports-', {
    'package.json': { scripts: { run: 'bun scripts/entry.ts', allowlist: 'bun scripts/enforce-allowlist.ts' } },
    'vitest.config.ts': "export default { test: { setupFiles: ['./scripts/vitest-setup.ts'] } };\n",
    'scripts/entry.ts': "import { helperValue } from './shared-helper';\nconst { runSub } = await import('./sub/worker');\nexport { helperValue, runSub };",
    'scripts/enforce-allowlist.ts': 'console.log("allowlist");\n',
    'scripts/shared-helper.ts': 'export const helperValue = 1;\n',
    'scripts/sub/worker.ts': "import { helperValue } from '../shared-helper';\nexport const runSub = () => helperValue;\n",
    'scripts/vitest-setup.ts': 'globalThis.ok = true;\n',
    'scripts/sub/list.ts': 'console.log("dead nested list");\n',
    'scripts/dead-only-tested.ts': 'export const x = 1;\n',
    'scripts/dead-only-tested.tooling.test.ts': "import { x } from './dead-only-tested';\nconsole.log(x);\n",
    'scripts/fixtures/mock-env.mjs': 'export const mock = true;\n',
  });
  try {
    const orphans = auditRepo(root).scripts.orphans.map((o) => o.path);
    assert.deepEqual(
      ['scripts/shared-helper.ts', 'scripts/sub/worker.ts', 'scripts/vitest-setup.ts', 'scripts/fixtures/mock-env.mjs', 'scripts/sub/list.ts', 'scripts/dead-only-tested.ts'].map((p) => orphans.includes(p)),
      [false, false, false, false, true, true],
    );
  } finally { rmSync(root, { force: true, recursive: true }); }
});

test('auditRepo detects scripts/run-checks.ts and counts check:land steps from package.json', () => {
  const root = makeRepo('check-audit-ellie-', {
    'package.json': { scripts: { 'check:land': 'bun scripts/run-checks.ts typecheck check:prod-guard check:land-speed' } },
    'scripts/run-checks.ts': 'export const STEP_READS = {};\n',
  });
  try {
    const r = auditRepo(root);
    assert.equal(r.landing.checkFile, 'scripts/run-checks.ts');
    assert.equal(r.landing.landSteps, 3);
  } finally { rmSync(root, { force: true, recursive: true }); }
});
