import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
import { appendRetroHistory, collectImpossibleList, parseCutsArg, parseLanesArg, recordRetroRun } from './history.mjs';
import { collectProductSignals } from './product.mjs';
import { agyInput, commitFile, initGitRepo, tmpDir, writeFile, writeHealthStub, writeJsonl } from './retro-test-support.mjs';

test('summarizeGitLog counts conventional commit types, reverts, and hot areas', () => {
  const summary = summarizeGitLog(
    [
      'aaa1111 feat(ui): add toolbar shortcut',
      'bbb2222 fix(sync): guard null anchor',
      'ccc3333 fix(sync): retry failed lease',
      'ddd4444 Revert "feat(ui): bad toggle"',
      'eee5555 chore(tooling): bump pin',
      'fff6666 fix(platejs): revert broken widget',
      '9997777 fix(www): align Table I/O Revert test',
    ].join('\n'),
    ['10\t2\tpackages/core/src/sync.ts', '5\t1\tpackages/core/src/lease.ts', '3\t0\tapps/www/src/toolbar.tsx'].join('\n')
  );
  assert.deepEqual([summary.total, summary.reverts, summary.types, summary.hotAreas[0]], [7, 2, { chore: 1, feat: 1, fix: 4, other: 1 }, { area: 'packages/core', touches: 2 }]);
});

test('collectRetro runs end-to-end on a minimal repo with transcripts, timings, and launch agents', (t) => {
  const base = tmpDir(t, 'ustack-retro-');
  const repo = initGitRepo(path.join(base, 'demo-app'), 'main');
  const fakeHome = path.join(base, 'home');
  commitFile(repo, 'index.js', 'export const x = 1;\n', 'feat(core): init');

  const nowIso = new Date().toISOString();
  writeJsonl(path.join(repo, '.git/plate-check-steps.jsonl'), [
    { at: new Date(Date.now() - 2 * 86_400_000).toISOString(), exit: 1, seconds: 500, step: 'plite-test' },
    { at: nowIso, exit: 0, seconds: 12.4, step: 'typecheck' },
    { at: nowIso, exit: 1, seconds: 42.1, step: 'browser' },
  ]);

  const txDir = path.join(fakeHome, '.gemini/antigravity/brain/conv-1/.system_generated/logs');
  const assistantReply = 'Landing the updated brief now. Yes, baked all of it into the queued brief and landed it without errors.';
  writeJsonl(path.join(txDir, 'transcript.jsonl'), [
    { cwd: repo, type: 'SESSION_INIT' },
    { content: assistantReply, created_at: nowIso, source: 'MODEL', step_index: 1, type: 'PLANNER_RESPONSE' },
    agyInput(`<USER_REQUEST>\n${assistantReply}\n</USER_REQUEST>`, nowIso, { step_index: 2 }),
    agyInput('<USER_REQUEST>\n/plan <t3_code_instructions>\n## Truncated boilerplate', nowIso, { step_index: 3, truncated_fields: ['content'] }),
    agyInput('<USER_REQUEST>\nwhy is browser test still failing?\n</USER_REQUEST>', nowIso, { step_index: 4 }),
  ]);
  writeJsonl(path.join(txDir, 'transcript_full.jsonl'), [
    agyInput('<USER_REQUEST>\n/plan <t3_code_instructions>\nrules\n</t3_code_instructions>\n<user_request>\n[T3 Code: the agent sent this]\nAct as the review sub-agent.\n</user_request>\n</USER_REQUEST>', nowIso, { step_index: 3 }),
  ]);

  const prompts = collectOwnerPrompts(repo, { home: fakeHome, sinceMs: Date.now() - 86_400_000 });
  assert.deepEqual([prompts.matchedTranscripts, prompts.counts.correction, prompts.counts.request, prompts.recentCorrections[0].text], [1, 1, 0, 'why is browser test still failing?']);

  const report = collectRetro(repo, { days: 3, home: fakeHome, includeExternal: false, includeScanners: false });
  assert.deepEqual(
    [
      report.git.total,
      report.git.types.feat,
      report.ownerPrompts.counts.correction,
      report.stepTimings.slowest[0].step,
      report.stepTimings.last24h.slowest[0].step,
      report.stepTimings.last24h.mostFailing[0].step,
      report.stepTimings.last24h.runs,
      report.stepTimings.runs,
      report.history.priorRuns,
      report.agentUsage.outcomes.verifiedGreenCommits,
      report.agentUsage.outcomes.unverifiedLandedCommits,
    ],
    [1, 1, 1, 'plite-test', 'browser', 'browser', 2, 3, 0, null, null]
  );
  assert.equal(collectCheckTimings(path.join(repo, '.git'), Date.now() - 3 * 86_400_000).last24h.slowest[0].step, 'browser');

  appendRetroHistory(path.join(repo, '.git'), {
    at: '2026-11-30T10:00:00.000Z',
    cuts: [{ commit: 'abc123', id: 'cut-1', status: 'executed', title: 'Cut 1' }, { id: 'cut-2', reason: 'not needed', status: 'dropped', title: 'Cut 2' }],
    days: 3,
    metrics: { commits: 5, corrections: 4, worktrees: 10 },
  });
  const second = collectRetro(repo, { days: 3, home: fakeHome, includeExternal: false, includeScanners: false });
  assert.deepEqual(
    [second.history.priorRuns, second.history.deltas.corrections.delta, second.history.deltas.worktrees.delta, second.history.priorCuts.executed[0].id, second.history.priorCuts.dropped[0].id],
    [1, -3, -9, 'cut-1', 'cut-2']
  );
});

test('collectImpossibleList tracks open capability walls and flags stale models after a lead upgrade', (t) => {
  const dir = tmpDir(t, 'retro-impossible-');
  assert.deepEqual(collectImpossibleList(dir), { currentLeadModel: null, dueRerun: [], exists: false, open: [], openCount: 0, path: 'docs/plans/impossible.tsv' });
  writeFile(path.join(dir, 'AGENTS.md'), 'Antigravity in T3 Code leads on `gemini-4-neon @high`.\n');
  writeFile(
    path.join(dir, 'docs/plans/impossible.tsv'),
    [
      'id\ttask\tfailing_check\tmodel\tdate\tstatus\tnote',
      'ime-split\tKorean IME mid-composition split\tbrowser-ime\tgemini-3-pro\t2026-10-12\topen\tretry on next model',
      'canvas-zoom\tSubpixel stroke align\tvisual-qa\tgemini-4-neon\t2026-12-01\topen\tcurrent model',
      'old-win\tSolved case\tunit\tgemini-3-pro\t2026-09-01\tresolved\tdone',
    ].join('\n') + '\n'
  );
  const res = collectImpossibleList(dir);
  assert.deepEqual([res.exists, res.currentLeadModel, res.openCount, res.dueRerun.map((r) => r.id)], [true, 'gemini-4-neon', 2, ['ime-split']]);
});

test('parseCutsArg and recordRetroRun fail fast on malformed cuts and persist lane ids', (t) => {
  const dir = tmpDir(t, 'retro-record-');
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
    stepTimings: { last24h: { executedHours: 4.5, heaviest: [{ step: 'www', totalSec: 9000 }] }, slowest: [{ avgSec: 120, step: 'www' }] },
  };
  const file = recordRetroRun(dir, report, JSON.stringify([{ commit: 'abc123', id: 'cut-a', status: 'executed', title: 'Cut A' }]), ['buyer-funnel', 'build-compute']);
  const saved = JSON.parse(execFileSync('tail', ['-n', '1', file], { encoding: 'utf-8' }));
  assert.deepEqual([saved.cuts.length, saved.lanes, saved.metrics.localCiReds, saved.metrics.heaviestStep24h, saved.metrics.executedStepHours24h], [1, ['buyer-funnel', 'build-compute'], 2, 'www', 4.5]);
});

test('collectCodeHealth preserves workflowHealth diagnostics from health-snapshot.mjs', (t) => {
  const dir = tmpDir(t, 'retro-workflow-health-');
  const workflowHealth = {
    brokenBranches: [{ consecutiveFailures: 6, headBranch: 'main', staleHours: 329.1, workflowName: 'Deploy' }],
    failedRuns: 4,
    failures: [{ conclusion: 'failure', name: 'CI' }],
    mainDeploy: { consecutiveFailures: 6, headBranch: 'main', lastSuccessSha: '875b32eff7', staleDays: 13.7, staleHours: 329.1, workflowName: 'Deploy' },
    maxConsecutiveFailures: 6,
    startupFailures: 0,
  };
  const deployLag = {
    available: true,
    maxRelevantBehind: 13,
    missingCount: 0,
    staleKeys: [],
    targets: [{ commitsBehind: 13, consecutiveFailures: 6, deployedSha: '875b32eff7', missing: false, name: 'platejsOrg', relevantCommitsBehind: 13, url: 'https://platejs.org' }],
  };
  writeHealthStub(dir, {
    demos: { totalDemos: 10 },
    deployLag,
    signals: {
      deployLagMaxRelevantBehind: 13,
      mainDeployConsecutiveFailures: 6,
      mainDeployStaleHours: 329.1,
      workflowFailedRuns: 4,
      workflowMaxConsecutiveFailures: 6,
      workflowStartupFailures: 0,
    },
    workflowHealth,
  });
  const health = collectCodeHealth(dir, 7);
  assert.deepEqual(
    [
      health.source,
      health.signals.workflowFailedRuns,
      health.signals.workflowMaxConsecutiveFailures,
      health.signals.mainDeployConsecutiveFailures,
      health.signals.mainDeployStaleHours,
      health.workflowHealth,
      health.deployLag,
    ],
    ['health-snapshot', 4, 6, 6, 329.1, workflowHealth, deployLag]
  );
});

test('collectProductSignals reports missing parity ledgers, native selects, README export drift, and missing mobile Playwright projects', (t) => {
  const dir = tmpDir(t, 'retro-product-');
  for (const [rel, content] of [
    ['docs/plans/topics/space-parity.md', '# Space parity\n\n**Status:** `active`\n'],
    ['private-apps/space/tooling/sync-manifest.json', '{}'],
    ['private-apps/space/src/app.tsx', 'export const App = () => <div />;\n'],
    ['private-apps/space/src/registry/ui/calendar.tsx', "import * as CalendarPrimitive from '@ui-sdk/react/calendar';\nexport const Calendar = () => <select />;\n"],
    ['private-apps/agent/src/components/model.tsx', 'export const Picker = () => <NativeSelect><option>x</option></NativeSelect>;\n'],
    ['private-apps/agent/src/components/native-select.tsx', 'export const NativeSelect = () => <select />;\n'],
    ['packages/demo-pkg/package.json', JSON.stringify({ exports: { '.': './dist/index.js', './react': './dist/react.js' }, name: 'demo-pkg', version: '1.0.0' })],
    ['packages/demo-pkg/dist/index.d.ts', 'export declare function createEditor(): void;\n'],
    ['packages/demo-pkg/README.md', "```ts\nimport { createEditor, missingThing } from 'demo-pkg';\nimport 'demo-pkg/react';\nimport 'demo-pkg/ghost';\n```\n"],
    ['apps/www/playwright.config.ts', "export default { projects: [{ name: 'chromium' }, { name: 'webkit' }] };\n"],
    ['apps/browser-harness/playwright.config.ts', "export default { projects: [{ name: 'chromium' }, { name: 'mobile' }] };\n"],
  ]) writeFile(path.join(dir, rel), content);

  const product = collectProductSignals(dir);
  assert.deepEqual(product.flagshipApps.missingParityLedgers, ['agent']);
  assert.deepEqual(product.flagshipApps.missingUiSync, ['agent']);
  assert.deepEqual(product.flagshipApps.nativeSelectHits, [{ app: 'agent', count: 1, file: 'private-apps/agent/src/components/model.tsx' }]);
  assert.deepEqual([product.readmeExports.packagesWithDrift.length, product.readmeExports.packagesWithDrift[0].missingSubpaths, product.readmeExports.packagesWithDrift[0].missingNamedImports], [1, ['demo-pkg/ghost'], ['missingThing']]);
  assert.deepEqual(product.browserProjects.missingMobileConfigs, ['apps/www/playwright.config.ts']);

  const retro = collectRetro(dir, { includeExternal: false, product: true });
  assert.deepEqual([retro.mode, retro.scanners, retro.product], ['product', {}, product]);
});

test('recordRetroRun persists ownerRepeatThemes and validates resolvesThemes on cuts', (t) => {
  const dir = tmpDir(t, 'retro-themes-');
  for (const bad of ['"bad"', '["ok","  "]', '[42]']) {
    assert.throws(() => parseCutsArg(`[{"id":"c1","status":"executed","resolvesThemes":${bad}}]`), /resolvesThemes: expected an array of non-empty strings/);
  }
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
      { commit: 'aaa1111', id: 'add-prose-ratchet', resolvesThemes: ['gate-not-prose-fast-land'], status: 'executed', title: 'Add prose ratchet' },
      { commit: 'bbb2222', id: 'manual-convergence-loop', status: 'executed', title: 'Automate convergence' },
      { id: 'defer-stalled', reason: 'next sprint', resolvesThemes: ['stalled-claims'], status: 'deferred', title: 'Defer stalled claims' },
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
  const base = tmpDir(t, 'retro-health-');
  writeHealthStub(base, {
    demos: { totalDemos: 5 },
    directoryBursts: { bursts: [{ dir: 'packages/plitejs/src/core', net: 2000 }], days: 7, topDirs: [{ dir: 'packages/plitejs/src/core', net: 2000 }] },
    gitState: { mergedLocalBranches: 12, privateWorktreeOrphans: 3, refsTotal: 500 },
    signals: { deleteToAddPct: 40 },
    unsafeInternalsProbes: [{ file: 'packages/platejs/src/a.ts', matches: ['Function.prototype.toString'] }],
  });
  const out = collectCodeHealth(base, 7);
  assert.deepEqual([out.source, out.directoryBursts?.bursts.length, out.unsafeInternalsProbes?.length, out.gitState?.privateWorktreeOrphans], ['health-snapshot', 1, 1, 3]);
});

test('collectCodeHealth surfaces degraded timeout errors and computeConvergenceOverrides flags blind spots', (t) => {
  const dir = tmpDir(t, 'retro-degraded-');
  writeFile(path.join(dir, 'tooling/scripts/ceo/health-snapshot.mjs'), '// stub\n');
  const degraded = collectCodeHealth(dir, 7, {
    runner: (cmd) =>
      cmd === process.execPath
        ? { error: 'ETIMEDOUT', ok: false, stderr: 'timed out', stdout: '', timedOut: true }
        : { error: null, ok: true, stderr: '', stdout: '10\t2\tfoo.ts\n', timedOut: false },
  });
  assert.deepEqual([degraded.source, degraded.status, degraded.healthError?.reason, degraded.healthError?.timedOut], ['git-fallback', 'degraded', 'timeout', true]);

  const ids = computeConvergenceOverrides(
    {
      codeHealth: { ...degraded, deliveryBytes: { commit: 'aaa111', headCommit: 'bbb222', plateReactGzipKb: 1137.2, staleReason: 'sha-behind', status: 'baseline' } },
      queue: { localCi: { greenAgeHours: 6, greenBehindCommits: 67, red: [] }, localCiEvents: { onNextRedPct: 68.6 } },
    },
    [{ metrics: { plateReactGzipKb: 1102.6 } }]
  ).map((o) => o.id);
  assert.ok(ids.includes('degraded-health-sensor') && ids.includes('delivery-bytes-regression:plateReactGzipKb'));
  for (const absent of ['stale-delivery-bytes', 'high-on-next-red-pct', 'green-ref-lag', 'green-ref-stalled']) assert.ok(!ids.includes(absent));

  assert.deepEqual(
    computeConvergenceOverrides({
      codeHealth: { deliveryBytes: { commit: 'aaa111', headCommit: 'bbb222', staleReason: 'age', status: 'stale' }, status: 'ok' },
      queue: { localCi: { greenAgeHours: 2, greenBehindCommits: 1, red: ['consumer-bundle-budget'] } },
    }).map((o) => o.id),
    ['consumer-bundle-budget-red', 'stale-delivery-bytes']
  );
  assert.deepEqual(computeConvergenceOverrides({ codeHealth: { status: 'ok' }, queue: { localCi: { greenAgeHours: 48, greenBehindCommits: 0 } } }), []);
  assert.deepEqual(computeConvergenceOverrides({ codeHealth: { status: 'ok' }, queue: { localCi: { greenAgeHours: 28, greenBehindCommits: 12 } } }).map((o) => o.id), ['green-ref-stalled']);

  const scannerCrash = computeConvergenceOverrides({
    codeHealth: { status: 'ok' },
    mode: 'factory',
    queue: { localCi: { greenAgeHours: 1, greenBehindCommits: 0, red: [] } },
    scanners: { checkAudit: { alwaysGen: 0 }, pstackDoctor: { error: '<--- Last few GCs --->', timedOut: false }, skillAudit: { error: 'ETIMEDOUT', timedOut: true } },
  });
  assert.deepEqual(scannerCrash.map((o) => o.id), ['degraded-scanner:pstackDoctor', 'degraded-scanner:skillAudit']);
  assert.match(scannerCrash[1].detail, /timeout/u);

  assert.deepEqual(computeConvergenceOverrides({ codeHealth: { status: 'ok' }, mode: 'factory', queue: { localCi: { greenAgeHours: 1, greenBehindCommits: 0, red: [] } }, scanners: {} }), []);
  assert.deepEqual(computeConvergenceOverrides({ codeHealth: { status: 'ok' }, mode: 'product', queue: { localCi: { greenAgeHours: 1, greenBehindCommits: 0, red: [] } }, scanners: { pstackDoctor: { error: 'crash', timedOut: false } } }), []);
});
