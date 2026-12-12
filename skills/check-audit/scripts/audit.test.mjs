import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { auditRepo, formatText } from './audit.mjs';

const write = (root, rel, content) => {
  const full = path.join(root, rel);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
};

test('auditRepo reports landing, hooks, scripts, baselines, and events', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'check-audit-'));
  try {
    write(
      root,
      '.agents/pstack.json',
      JSON.stringify({
        landChecks: ['node tooling/scripts/used.mjs land'],
        generated: [
          { command: 'pnpm gen:a', paths: ['a.ts'], always: true },
          { command: 'pnpm gen:b', paths: ['b.ts'] },
        ],
      })
    );
    write(
      root,
      'tooling/scripts/check.mjs',
      'const steps = [{ name: "a", land: true }, { name: "b", land: true }, { name: "c", audit: true }, { name: "d", optIn: "--audit" }];\n'
    );
    write(root, 'tooling/scripts/used.mjs', 'console.log("ok");\n');
    write(root, 'tooling/scripts/pkg-used.mjs', 'console.log("pkg");\n');
    write(root, 'tooling/scripts/app-used.mjs', 'console.log("app");\n');
    write(root, 'tooling/scripts/dead.sh', '#!/bin/sh\necho dead\n');
    write(
      root,
      'packages/core/package.json',
      JSON.stringify({ scripts: { build: 'node ../../tooling/scripts/pkg-used.mjs' } })
    );
    write(
      root,
      'apps/web/tests/setup.ts',
      "import '../../../tooling/scripts/app-used.mjs';\n"
    );
    write(
      root,
      'tooling/scripts/orphan.mjs',
      `${'// line\n'.repeat(610)}const SERVER = /Claude\\.app\\/Contents\\/Helpers\\/disclaimer/;\n`
    );
    write(
      root,
      '.agents/hooks.json',
      JSON.stringify({
        hooks: {
          PreToolUse: [{ command: 'node tooling/scripts/used.mjs' }],
          Stop: [
            { command: 'node tooling/scripts/missing.mjs' },
            { command: 'D="$HOME/.agents/skills/pstack-doctor/scripts/doctor.mjs"; node "$D"' },
          ],
        },
      })
    );
    write(
      root,
      '.codex/hooks.json',
      JSON.stringify({
        hooks: {
          Stop: [{ hooks: [{ command: 'node tooling/scripts/used.mjs' }] }],
        },
      })
    );
    write(
      root,
      'tooling/scripts/demo-baseline.json',
      JSON.stringify(Array.from({ length: 105 }, (_, i) => `f-${i}`))
    );
    write(
      root,
      'tooling/scripts/nested-baseline.json',
      JSON.stringify({
        'rule/a': {
          'packages/a.ts': Array.from({ length: 60 }, (_, i) => `a-${i}`),
          'packages/b.ts': Array.from({ length: 55 }, (_, i) => `b-${i}`),
        },
      })
    );
    const now = Date.parse('2026-12-01T12:00:00Z');
    write(
      root,
      'events.jsonl',
      [
        JSON.stringify({ at: '2026-11-30T10:00:00Z', kind: 'green' }),
        JSON.stringify({ at: '2026-11-30T11:00:00Z', kind: 'red', step: 'lint' }),
        JSON.stringify({ at: '2026-11-30T12:00:00Z', kind: 'flake', step: 'lint' }),
        JSON.stringify({ at: '2026-10-01T10:00:00Z', kind: 'red', step: 'old' }),
      ].join('\n')
    );

    const result = auditRepo(root, {
      eventsPath: path.join(root, 'events.jsonl'),
      nowMs: now,
    });

    assert.equal(result.landing.landChecks.length, 1);
    assert.equal(result.landing.landSteps, 2);
    assert.equal(result.landing.auditSteps, 2);
    assert.equal(result.landing.alwaysGenerated.length, 1);
    assert.equal(result.landing.largeBaselines.length, 2);
    assert.equal(
      result.landing.largeBaselines.find((b) => b.path === 'tooling/scripts/nested-baseline.json')
        ?.entries,
      115
    );
    const orphanPaths = result.scripts.orphans.map((o) => o.path);
    assert.equal(orphanPaths.includes('tooling/scripts/orphan.mjs'), true);
    assert.equal(orphanPaths.includes('tooling/scripts/dead.sh'), true);
    assert.equal(orphanPaths.includes('tooling/scripts/pkg-used.mjs'), false);
    assert.equal(orphanPaths.includes('tooling/scripts/app-used.mjs'), false);
    assert.equal(result.scripts.oversized[0].path, 'tooling/scripts/orphan.mjs');
    assert.equal(result.scripts.retired[0].path, 'tooling/scripts/orphan.mjs');
    assert.equal(result.hooks.missingScripts.length, 1);
    assert.equal(result.hooks.missingScripts[0].ref, 'tooling/scripts/missing.mjs');
    assert.deepEqual(result.hooks.parityGaps, [
      { file: '.codex/hooks.json', missingEvent: 'PreToolUse', runtime: 'codex' },
    ]);
    assert.deepEqual(result.events.counts, { flake: 1, green: 1, other: 0, red: 1 });
    assert.deepEqual(result.events.topFailingSteps, [{ count: 2, step: 'lint' }]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test('auditRepo flags heavy or unscoped land: true steps and ignores fast affected static checks', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'check-audit-heavy-'));
  try {
    write(
      root,
      'tooling/scripts/check.mjs',
      `const steps = [
  {
    name: 'fast-static',
    land: true,
    run: 'node tooling/scripts/check-foo.mjs',
    affected: (files) => files.some((f) => f.endsWith('.ts')),
  },
  {
    name: 'slow-tests',
    land: true,
    run: 'bun test',
    affected: source,
  },
  {
    name: 'slow-build',
    land: true,
    run: 'pnpm --filter app vite build',
    affected: (files) => {
      return files.some((f) => f.startsWith('apps/'));
    },
  },
  {
    name: 'unscoped-static',
    land: true,
    run: 'node tooling/scripts/check-bar.mjs',
  },
  {
    name: 'async-tests',
    land: false,
    run: 'bun test && playwright test',
  },
];
`
    );

    const result = auditRepo(root);
    const byName = Object.fromEntries(
      result.landing.heavyLandSteps.map((step) => [step.name, step])
    );

    assert.equal(result.landing.landSteps, 4);
    assert.deepEqual(
      result.landing.heavyLandSteps.map((step) => step.name),
      ['slow-tests', 'slow-build', 'unscoped-static']
    );
    assert.equal('fast-static' in byName, false);
    assert.equal('async-tests' in byName, false);
    assert.deepEqual(byName['slow-tests'].reasons, ['heavy command (bun test)']);
    assert.deepEqual(byName['slow-build'].reasons, ['heavy command (vite build)']);
    assert.deepEqual(byName['unscoped-static'].reasons, ['missing affected']);

    const text = formatText(result);
    assert.match(text, /heavy land steps \(3\):/);
    assert.match(text, /slow-tests/);
    assert.match(text, /slow-build/);
    assert.doesNotMatch(text, /fast-static/);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test('auditRepo resolves extensionless relative imports and root configs without substring collisions', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'check-audit-imports-'));
  try {
    write(
      root,
      'package.json',
      JSON.stringify({
        scripts: {
          run: 'bun scripts/entry.ts',
          allowlist: 'bun scripts/enforce-allowlist.ts',
        },
      })
    );
    write(
      root,
      'vitest.config.ts',
      "export default { test: { setupFiles: ['./scripts/vitest-setup.ts'] } };\n"
    );
    write(
      root,
      'scripts/entry.ts',
      [
        "import {",
        "  helperValue,",
        "} from './shared-helper';",
        "const { runSub } = await import('./sub/worker');",
        "export { helperValue, runSub };",
      ].join('\n')
    );
    write(root, 'scripts/enforce-allowlist.ts', 'console.log("allowlist");\n');
    write(root, 'scripts/shared-helper.ts', 'export const helperValue = 1;\n');
    write(
      root,
      'scripts/sub/worker.ts',
      "import { helperValue } from '../shared-helper';\nexport const runSub = () => helperValue;\n"
    );
    write(root, 'scripts/vitest-setup.ts', 'globalThis.ok = true;\n');
    write(root, 'scripts/sub/list.ts', 'console.log("dead nested list");\n');
    write(root, 'scripts/dead-only-tested.ts', 'export const x = 1;\n');
    write(
      root,
      'scripts/dead-only-tested.tooling.test.ts',
      "import { x } from './dead-only-tested';\nconsole.log(x);\n"
    );
    write(root, 'scripts/fixtures/mock-env.mjs', 'export const mock = true;\n');

    const result = auditRepo(root);
    const orphanPaths = result.scripts.orphans.map((o) => o.path);

    assert.equal(orphanPaths.includes('scripts/shared-helper.ts'), false);
    assert.equal(orphanPaths.includes('scripts/sub/worker.ts'), false);
    assert.equal(orphanPaths.includes('scripts/vitest-setup.ts'), false);
    assert.equal(orphanPaths.includes('scripts/fixtures/mock-env.mjs'), false);
    assert.equal(orphanPaths.includes('scripts/sub/list.ts'), true);
    assert.equal(orphanPaths.includes('scripts/dead-only-tested.ts'), true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
