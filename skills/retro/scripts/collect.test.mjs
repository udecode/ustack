import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  collectCheckTimings,
  collectCodeHealth,
  collectOwnerPrompts,
  collectRetro,
  computeConvergenceOverrides,
  summarizeGitLog,
} from './collect.mjs';
import {
  appendRetroHistory,
  collectImpossibleList,
  parseCutsArg,
  parseLanesArg,
  recordRetroRun,
} from './history.mjs';
import { collectProductSignals } from './product.mjs';

test('summarizeGitLog counts conventional commit types, reverts, and hot areas', () => {
  const log = [
    'aaa1111 feat(ui): add toolbar shortcut',
    'bbb2222 fix(sync): guard null anchor',
    'ccc3333 fix(sync): retry failed lease',
    'ddd4444 Revert "feat(ui): bad toggle"',
    'eee5555 chore(tooling): bump pin',
  ].join('\n');
  const numstat = [
    '10\t2\tpackages/core/src/sync.ts',
    '5\t1\tpackages/core/src/lease.ts',
    '3\t0\tapps/www/src/toolbar.tsx',
  ].join('\n');
  const summary = summarizeGitLog(log, numstat);
  assert.equal(summary.total, 5);
  assert.equal(summary.reverts, 1);
  assert.deepEqual(summary.types, { chore: 1, feat: 1, fix: 2, other: 1 });
  assert.deepEqual(summary.hotAreas[0], { area: 'packages/core', touches: 2 });
});

test('collectRetro runs end-to-end on a minimal repo with transcripts, timings, and launch agents', (t) => {
  const base = mkdtempSync(path.join(tmpdir(), 'ustack-retro-'));
  t.after(() => rmSync(base, { force: true, recursive: true }));

  const repo = path.join(base, 'demo-app');
  const fakeHome = path.join(base, 'home');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(path.join(repo, 'index.js'), 'export const x = 1;\n');
  execFileSync('git', ['add', 'index.js'], { cwd: repo });
  execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'feat(core): init'],
    { cwd: repo }
  );

  // Seed check-steps timing log with both stale (>24h) slow runs and recent (<24h) fast runs.
  const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000).toISOString();
  writeFileSync(
    path.join(repo, '.git/plate-check-steps.jsonl'),
    [
      JSON.stringify({ at: twoDaysAgo, exit: 1, seconds: 500, step: 'plite-test' }),
      JSON.stringify({ at: new Date().toISOString(), exit: 0, seconds: 12.4, step: 'typecheck' }),
      JSON.stringify({ at: new Date().toISOString(), exit: 1, seconds: 42.1, step: 'browser' }),
    ].join('\n') + '\n'
  );

  // Seed a matching Antigravity transcript under fakeHome, including:
  // - a truncated USER_INPUT whose full transcript_full.jsonl holds an automated subagent brief
  // - a PLANNER_RESPONSE echoed later as USER_INPUT (relayed assistant reply)
  const txDir = path.join(fakeHome, '.gemini/antigravity/brain/conv-1/.system_generated/logs');
  mkdirSync(txDir, { recursive: true });
  const assistantReply = 'Landing the updated brief now. Yes, baked all of it into the queued brief and landed it without errors.';
  writeFileSync(
    path.join(txDir, 'transcript.jsonl'),
    [
      JSON.stringify({ cwd: repo, type: 'SESSION_INIT' }),
      JSON.stringify({
        content: assistantReply,
        created_at: new Date().toISOString(),
        source: 'MODEL',
        step_index: 1,
        type: 'PLANNER_RESPONSE',
      }),
      JSON.stringify({
        content: `<USER_REQUEST>\n${assistantReply}\n</USER_REQUEST>`,
        created_at: new Date().toISOString(),
        source: 'USER_EXPLICIT',
        step_index: 2,
        type: 'USER_INPUT',
      }),
      JSON.stringify({
        content: '<USER_REQUEST>\n/plan <t3_code_instructions>\n## Truncated boilerplate',
        created_at: new Date().toISOString(),
        source: 'USER_EXPLICIT',
        step_index: 3,
        truncated_fields: ['content'],
        type: 'USER_INPUT',
      }),
      JSON.stringify({
        content: '<USER_REQUEST>\nwhy is browser test still failing?\n</USER_REQUEST>',
        created_at: new Date().toISOString(),
        source: 'USER_EXPLICIT',
        step_index: 4,
        type: 'USER_INPUT',
      }),
    ].join('\n') + '\n'
  );
  writeFileSync(
    path.join(txDir, 'transcript_full.jsonl'),
    JSON.stringify({
      content: '<USER_REQUEST>\n/plan <t3_code_instructions>\nrules\n</t3_code_instructions>\n<user_request>\n[T3 Code: the agent sent this]\nAct as the review sub-agent.\n</user_request>\n</USER_REQUEST>',
      created_at: new Date().toISOString(),
      source: 'USER_EXPLICIT',
      step_index: 3,
      type: 'USER_INPUT',
    }) + '\n'
  );

  const prompts = collectOwnerPrompts(repo, {
    home: fakeHome,
    sinceMs: Date.now() - 86_400_000,
  });
  assert.equal(prompts.matchedTranscripts, 1);
  assert.equal(prompts.counts.correction, 1);
  assert.equal(prompts.counts.request, 0);
  assert.equal(prompts.recentCorrections[0].text, 'why is browser test still failing?');

  const report = collectRetro(repo, {
    days: 3,
    home: fakeHome,
    includeExternal: false,
    includeScanners: false,
  });
  assert.equal(report.git.total, 1);
  assert.equal(report.git.types.feat, 1);
  assert.equal(report.ownerPrompts.counts.correction, 1);
  assert.equal(report.stepTimings.slowest[0].step, 'plite-test');
  assert.equal(report.stepTimings.last24h.slowest[0].step, 'browser');
  assert.equal(report.stepTimings.last24h.mostFailing[0].step, 'browser');
  assert.equal(report.stepTimings.last24h.runs, 2);
  assert.equal(report.stepTimings.runs, 3);
  assert.equal(report.history.priorRuns, 0);
  assert.equal(collectCheckTimings(path.join(repo, '.git'), Date.now() - 3 * 86_400_000).last24h.slowest[0].step, 'browser');

  // Recording a prior retro run populates deltas and priorCuts on the next run.
  appendRetroHistory(path.join(repo, '.git'), {
    at: '2026-11-30T10:00:00.000Z',
    cuts: [
      { commit: 'abc123', id: 'cut-1', status: 'executed', title: 'Cut 1' },
      { id: 'cut-2', reason: 'not needed', status: 'dropped', title: 'Cut 2' },
    ],
    days: 3,
    metrics: { commits: 5, corrections: 4, worktrees: 10 },
  });
  const second = collectRetro(repo, {
    days: 3,
    home: fakeHome,
    includeExternal: false,
    includeScanners: false,
  });
  assert.equal(second.history.priorRuns, 1);
  assert.equal(second.history.deltas.corrections.delta, -3);
  assert.equal(second.history.deltas.worktrees.delta, -9);
  assert.equal(second.history.priorCuts.executed[0].id, 'cut-1');
  assert.equal(second.history.priorCuts.dropped[0].id, 'cut-2');
});

test('collectImpossibleList tracks open capability walls and flags stale models after a lead upgrade', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'retro-impossible-'));
  try {
    assert.deepEqual(collectImpossibleList(dir), {
      currentLeadModel: null,
      dueRerun: [],
      exists: false,
      open: [],
      openCount: 0,
      path: 'docs/plans/impossible.tsv',
    });

    writeFileSync(
      path.join(dir, 'AGENTS.md'),
      'Antigravity in T3 Code leads on `gemini-4-neon @high`.\n'
    );
    mkdirSync(path.join(dir, 'docs/plans'), { recursive: true });
    writeFileSync(
      path.join(dir, 'docs/plans/impossible.tsv'),
      [
        'id\ttask\tfailing_check\tmodel\tdate\tstatus\tnote',
        'ime-split\tKorean IME mid-composition split\tbrowser-ime\tgemini-3-pro\t2026-10-12\topen\tretry on next model',
        'canvas-zoom\tSubpixel stroke align\tvisual-qa\tgemini-4-neon\t2026-12-01\topen\tcurrent model',
        'old-win\tSolved case\tunit\tgemini-3-pro\t2026-09-01\tresolved\tdone',
      ].join('\n') + '\n'
    );

    const res = collectImpossibleList(dir);
    assert.equal(res.exists, true);
    assert.equal(res.currentLeadModel, 'gemini-4-neon');
    assert.equal(res.openCount, 2);
    assert.deepEqual(
      res.dueRerun.map((r) => r.id),
      ['ime-split']
    );
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test('parseCutsArg and recordRetroRun fail fast on malformed cuts and persist lane ids', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'retro-record-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));

  assert.throws(() => parseCutsArg('{bad json'), /Invalid --cuts JSON/);
  assert.throws(() => parseCutsArg('{}'), /expected a JSON array/);
  assert.throws(() => parseCutsArg('[{"id":"a","status":"bogus"}]'), /expected executed\|deferred\|dropped/);
  assert.deepEqual(parseLanesArg('build,buyer,ops'), ['build', 'buyer', 'ops']);
  assert.deepEqual(parseLanesArg('["build","ops"]'), ['build', 'ops']);

  const report = {
    collectedAt: '2026-12-06T22:00:00.000Z',
    days: 7,
    git: { reverts: 0, total: 10, types: { feat: 4, fix: 6 }, worktreeCount: 2 },
    queue: { localCiEvents: { counts: { flake: 1, green: 5, red: 2 } } },
    stepTimings: {
      last24h: {
        executedHours: 4.5,
        heaviest: [{ step: 'www', totalSec: 9000 }],
      },
      slowest: [{ avgSec: 120, step: 'www' }],
    },
  };
  const file = recordRetroRun(
    dir,
    report,
    JSON.stringify([{ commit: 'abc123', id: 'cut-a', status: 'executed', title: 'Cut A' }]),
    ['buyer-funnel', 'build-compute']
  );
  const saved = JSON.parse(execFileSync('tail', ['-n', '1', file], { encoding: 'utf-8' }));
  assert.equal(saved.cuts.length, 1);
  assert.deepEqual(saved.lanes, ['buyer-funnel', 'build-compute']);
  assert.equal(saved.metrics.localCiReds, 2);
  assert.equal(saved.metrics.heaviestStep24h, 'www');
  assert.equal(saved.metrics.executedStepHours24h, 4.5);
});

test('collectCodeHealth preserves workflowHealth diagnostics from health-snapshot.mjs', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'retro-workflow-health-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const scriptDir = path.join(dir, 'tooling/scripts/ceo');
  mkdirSync(scriptDir, { recursive: true });
  writeFileSync(
    path.join(scriptDir, 'health-snapshot.mjs'),
    `console.log(JSON.stringify({
      demos: { totalDemos: 10 },
      signals: { workflowFailedRuns: 4, workflowStartupFailures: 0 },
      workflowHealth: { failedRuns: 4, startupFailures: 0, failures: [{ name: 'CI', conclusion: 'failure' }] }
    }));\n`
  );

  const health = collectCodeHealth(dir, 7);
  assert.equal(health.source, 'health-snapshot');
  assert.equal(health.signals.workflowFailedRuns, 4);
  assert.deepEqual(health.workflowHealth, {
    failedRuns: 4,
    failures: [{ conclusion: 'failure', name: 'CI' }],
    startupFailures: 0,
  });
});

test('collectProductSignals reports missing parity ledgers, native selects, README export drift, and missing mobile Playwright projects', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'retro-product-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));

  mkdirSync(path.join(dir, 'docs/plans/topics'), { recursive: true });
  writeFileSync(
    path.join(dir, 'docs/plans/topics/space-parity.md'),
    '# Space parity\n\n**Status:** `active`\n'
  );
  mkdirSync(path.join(dir, 'private-apps/space/.plate-ui-sync'), { recursive: true });
  writeFileSync(path.join(dir, 'private-apps/space/.plate-ui-sync/last-sync.json'), '{}');
  mkdirSync(path.join(dir, 'private-apps/space/src/registry/ui'), { recursive: true });
  writeFileSync(path.join(dir, 'private-apps/space/src/app.tsx'), 'export const App = () => <div />;\n');
  writeFileSync(
    path.join(dir, 'private-apps/space/src/registry/ui/calendar.tsx'),
    "import * as CalendarPrimitive from '@ui-sdk/react/calendar';\nexport const Calendar = () => <select />;\n"
  );

  mkdirSync(path.join(dir, 'private-apps/agent/src/components'), { recursive: true });
  writeFileSync(
    path.join(dir, 'private-apps/agent/src/components/model.tsx'),
    'export const Picker = () => <NativeSelect><option>x</option></NativeSelect>;\n'
  );
  writeFileSync(
    path.join(dir, 'private-apps/agent/src/components/native-select.tsx'),
    'export const NativeSelect = () => <select />;\n'
  );

  mkdirSync(path.join(dir, 'packages/demo-pkg/dist'), { recursive: true });
  writeFileSync(
    path.join(dir, 'packages/demo-pkg/package.json'),
    JSON.stringify({
      exports: { '.': './dist/index.js', './react': './dist/react.js' },
      name: 'demo-pkg',
      version: '1.0.0',
    })
  );
  writeFileSync(
    path.join(dir, 'packages/demo-pkg/dist/index.d.ts'),
    'export declare function createEditor(): void;\n'
  );
  writeFileSync(
    path.join(dir, 'packages/demo-pkg/README.md'),
    "```ts\nimport { createEditor, missingThing } from 'demo-pkg';\nimport 'demo-pkg/react';\nimport 'demo-pkg/ghost';\n```\n"
  );

  mkdirSync(path.join(dir, 'apps/www'), { recursive: true });
  writeFileSync(
    path.join(dir, 'apps/www/playwright.config.ts'),
    "export default { projects: [{ name: 'chromium' }, { name: 'webkit' }] };\n"
  );
  mkdirSync(path.join(dir, 'apps/plite'), { recursive: true });
  writeFileSync(
    path.join(dir, 'apps/plite/playwright.config.ts'),
    "export default { projects: [{ name: 'chromium' }, { name: 'mobile' }] };\n"
  );

  const product = collectProductSignals(dir);
  assert.deepEqual(product.flagshipApps.missingParityLedgers, ['agent']);
  assert.deepEqual(product.flagshipApps.missingUiSync, ['agent']);
  assert.deepEqual(product.flagshipApps.nativeSelectHits, [
    { app: 'agent', count: 1, file: 'private-apps/agent/src/components/model.tsx' },
  ]);
  assert.equal(product.readmeExports.packagesWithDrift.length, 1);
  assert.deepEqual(product.readmeExports.packagesWithDrift[0].missingSubpaths, ['demo-pkg/ghost']);
  assert.deepEqual(product.readmeExports.packagesWithDrift[0].missingNamedImports, ['missingThing']);
  assert.deepEqual(product.browserProjects.missingMobileConfigs, ['apps/www/playwright.config.ts']);

  const retro = collectRetro(dir, { includeExternal: false, product: true });
  assert.equal(retro.mode, 'product');
  assert.deepEqual(retro.scanners, {});
  assert.deepEqual(retro.product, product);
});

test('recordRetroRun persists ownerRepeatThemes and validates resolvesThemes on cuts', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'retro-themes-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));

  assert.throws(
    () => parseCutsArg('[{"id":"c1","status":"executed","resolvesThemes":"bad"}]'),
    /resolvesThemes: expected an array of non-empty strings/
  );
  assert.throws(
    () => parseCutsArg('[{"id":"c1","status":"executed","resolvesThemes":["ok","  "]}]'),
    /resolvesThemes: expected an array of non-empty strings/
  );
  assert.throws(
    () => parseCutsArg('[{"id":"c1","status":"executed","resolvesThemes":[42]}]'),
    /resolvesThemes: expected an array of non-empty strings/
  );

  const report = {
    collectedAt: '2026-12-08T10:00:00.000Z',
    days: 7,
    git: { reverts: 0, total: 3, types: { feat: 1, fix: 2 }, worktreeCount: 1 },
    ownerPrompts: {
      counts: { correction: 4 },
      repeatThemes: [
        { count: 3, samples: ['no prose gate'], theme: 'gate-not-prose-fast-land' },
        { count: 2, samples: ['manual loop'], theme: 'manual-convergence-loop' },
        { count: 2, samples: ['stale claim'], theme: 'stalled-claims' },
      ],
    },
  };

  const file = recordRetroRun(
    dir,
    report,
    JSON.stringify([
      {
        commit: 'aaa1111',
        id: 'add-prose-ratchet',
        resolvesThemes: ['gate-not-prose-fast-land'],
        status: 'executed',
        title: 'Add prose ratchet',
      },
      {
        commit: 'bbb2222',
        id: 'manual-convergence-loop',
        status: 'executed',
        title: 'Automate convergence',
      },
      {
        id: 'defer-stalled',
        reason: 'next sprint',
        resolvesThemes: ['stalled-claims'],
        status: 'deferred',
        title: 'Defer stalled claims',
      },
    ])
  );

  const saved = JSON.parse(execFileSync('tail', ['-n', '1', file], { encoding: 'utf-8' }));
  assert.deepEqual(saved.cuts[0].resolvesThemes, ['gate-not-prose-fast-land']);
  assert.deepEqual(saved.ownerRepeatThemes, [
    { count: 3, id: 'gate-not-prose-fast-land', resolved: true },
    { count: 2, id: 'manual-convergence-loop', resolved: true },
    { count: 2, id: 'stalled-claims', resolved: false },
  ]);
});

test('collectCodeHealth preserves directoryBursts, unsafeInternalsProbes, and gitState', (t) => {
  const base = mkdtempSync(path.join(tmpdir(), 'retro-health-'));
  t.after(() => rmSync(base, { force: true, recursive: true }));
  const scriptDir = path.join(base, 'tooling/scripts/ceo');
  mkdirSync(scriptDir, { recursive: true });
  writeFileSync(
    path.join(scriptDir, 'health-snapshot.mjs'),
    `console.log(JSON.stringify({
      demos: { totalDemos: 5 },
      directoryBursts: { bursts: [{ dir: 'packages/plitejs/src/core', net: 2000 }], days: 7, topDirs: [{ dir: 'packages/plitejs/src/core', net: 2000 }] },
      gitState: { mergedLocalBranches: 12, privateWorktreeOrphans: 3, refsTotal: 500 },
      signals: { deleteToAddPct: 40 },
      unsafeInternalsProbes: [{ file: 'packages/platejs/src/a.ts', matches: ['Function.prototype.toString'] }],
    }));\n`
  );
  const out = collectCodeHealth(base, 7);
  assert.equal(out.source, 'health-snapshot');
  assert.equal(out.directoryBursts?.bursts.length, 1);
  assert.equal(out.unsafeInternalsProbes?.length, 1);
  assert.equal(out.gitState?.privateWorktreeOrphans, 3);
});

test('collectCodeHealth surfaces degraded timeout errors and computeConvergenceOverrides flags blind spots', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'retro-degraded-'));
  try {
    mkdirSync(path.join(dir, 'tooling/scripts/ceo'), { recursive: true });
    writeFileSync(path.join(dir, 'tooling/scripts/ceo/health-snapshot.mjs'), '// stub\n');

    const degraded = collectCodeHealth(dir, 7, {
      runner: (cmd) => {
        if (cmd === process.execPath) {
          return { error: 'ETIMEDOUT', ok: false, stderr: 'timed out', stdout: '', timedOut: true };
        }
        return { error: null, ok: true, stderr: '', stdout: '10\t2\tfoo.ts\n', timedOut: false };
      },
    });
    assert.equal(degraded.source, 'git-fallback');
    assert.equal(degraded.status, 'degraded');
    assert.equal(degraded.healthError?.reason, 'timeout');
    assert.equal(degraded.healthError?.timedOut, true);

    const shaBehindNotBlocking = computeConvergenceOverrides(
      {
        codeHealth: {
          ...degraded,
          deliveryBytes: {
            commit: 'aaa111',
            headCommit: 'bbb222',
            plateReactGzipKb: 1137.2,
            staleReason: 'sha-behind',
            status: 'baseline',
          },
        },
        queue: {
          localCi: { greenAgeHours: 6, greenBehindCommits: 67, red: [] },
          localCiEvents: { onNextRedPct: 68.6 },
        },
      },
      [{ metrics: { plateReactGzipKb: 1102.6 } }]
    );
    const ids = shaBehindNotBlocking.map((o) => o.id);
    assert.ok(ids.includes('degraded-health-sensor'));
    assert.ok(!ids.includes('stale-delivery-bytes'), 'sha-behind ceiling does not block when consumer-bundle-budget is not red');
    assert.ok(ids.includes('delivery-bytes-regression:plateReactGzipKb'));
    assert.ok(!ids.includes('high-on-next-red-pct'), 'async reds on next are intentional for fast dev');
    assert.ok(!ids.includes('green-ref-lag'), 'commit lag alone does not block fast dev');
    assert.ok(!ids.includes('green-ref-stalled'), 'green advanced 6h ago is not stalled');

    const bundleRedAndAgeStale = computeConvergenceOverrides({
      codeHealth: {
        deliveryBytes: {
          commit: 'aaa111',
          headCommit: 'bbb222',
          staleReason: 'age',
          status: 'stale',
        },
        status: 'ok',
      },
      queue: { localCi: { greenAgeHours: 2, greenBehindCommits: 1, red: ['consumer-bundle-budget'] } },
    });
    assert.deepEqual(
      bundleRedAndAgeStale.map((o) => o.id),
      ['consumer-bundle-budget-red', 'stale-delivery-bytes']
    );

    const quietRepo = computeConvergenceOverrides({
      codeHealth: { status: 'ok' },
      queue: { localCi: { greenAgeHours: 48, greenBehindCommits: 0 } },
    });
    assert.deepEqual(quietRepo, [], 'green at HEAD after a quiet period is not stalled');

    const stalled = computeConvergenceOverrides({
      codeHealth: { status: 'ok' },
      queue: { localCi: { greenAgeHours: 28, greenBehindCommits: 12 } },
    });
    assert.deepEqual(stalled.map((o) => o.id), ['green-ref-stalled']);

    const scannerCrash = computeConvergenceOverrides({
      codeHealth: { status: 'ok' },
      mode: 'factory',
      queue: { localCi: { greenAgeHours: 1, greenBehindCommits: 0, red: [] } },
      scanners: {
        checkAudit: { alwaysGen: 0 },
        pstackDoctor: { error: '<--- Last few GCs --->', timedOut: false },
        skillAudit: { error: 'ETIMEDOUT', timedOut: true },
      },
    });
    assert.deepEqual(
      scannerCrash.map((o) => o.id),
      ['degraded-scanner:pstackDoctor', 'degraded-scanner:skillAudit']
    );
    assert.match(scannerCrash[1].detail, /timeout/u);

    const noScanners = computeConvergenceOverrides({
      codeHealth: { status: 'ok' },
      mode: 'factory',
      queue: { localCi: { greenAgeHours: 1, greenBehindCommits: 0, red: [] } },
      scanners: {},
    });
    assert.deepEqual(noScanners, [], '--no-scanners leaves scanners empty and adds no scanner overrides');

    const productMode = computeConvergenceOverrides({
      codeHealth: { status: 'ok' },
      mode: 'product',
      queue: { localCi: { greenAgeHours: 1, greenBehindCommits: 0, red: [] } },
      scanners: { pstackDoctor: { error: 'crash', timedOut: false } },
    });
    assert.deepEqual(productMode, [], '--product mode excludes sibling scanner overrides');
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
