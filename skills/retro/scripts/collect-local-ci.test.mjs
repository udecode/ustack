import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  classifyPrompt,
  collectCheckTimings,
  collectLocalCiEvents,
  collectQueueAndThreads,
  computeConvergenceOverrides,
  computeOnNextRedWindow,
  deriveActiveLocalCiReds,
  findStalledClaims,
  foldLocalCiAttributionUpdates,
  readLocalCiEventStream,
  summarizeAutomatedPrompts,
  summarizeOwnerRepeatThemes,
  summarizePerfGateHealth,
} from './collect.mjs';
import {
  detectRetroRelapses,
  parseCutsArg,
  summarizeRetroHistory,
} from './history.mjs';

test('collectCheckTimings excludes covered cache hits, ranks heaviest by totalSec, splits run modes, and filters transport prompts', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'retro-steps-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const now = Date.now();
  const iso = new Date(now - 60_000).toISOString();
  writeFileSync(
    path.join(dir, 'plate-check-steps.jsonl'),
    [
      JSON.stringify({ at: iso, covered: 'passed 2m ago', landing: true, step: 'www' }),
      JSON.stringify({ at: iso, exit: 0, landing: true, seconds: 100, step: 'www' }),
      JSON.stringify({ at: iso, exit: 0, landing: true, seconds: 120, step: 'www' }),
      JSON.stringify({ at: iso, exit: 1, landing: false, run: '2026-12-06-ci', seconds: 20, step: 'core-audits', worktree: 'local-ci' }),
      JSON.stringify({ at: iso, exit: 0, landing: false, run: '2026-12-06-ci', seconds: 20, step: 'core-audits', worktree: 'local-ci' }),
    ].join('\n') + '\n'
  );
  const timings = collectCheckTimings(dir, now - 86_400_000, now);
  assert.equal(timings.covered, 1);
  assert.equal(timings.runs, 4);
  assert.equal(timings.truncated, false);
  assert.equal(timings.heaviest[0].step, 'www');
  assert.equal(timings.heaviest[0].avgSec, 110);
  assert.equal(timings.heaviest[0].totalSec, 220);
  assert.equal(timings.heaviest[0].landRuns, 2);
  assert.equal(timings.mostFailing[0].step, 'core-audits');
  assert.equal(timings.mostFailing[0].failRatePct, 50);
  assert.equal(timings.mostFailing[0].localCiFails, 1);
  assert.equal(timings.byMode.land.runs, 2);
  assert.equal(timings.byMode.localCi.runs, 2);

  const prompts = summarizeAutomatedPrompts([
    { at: iso, source: 'a', text: '[T3 Code: agent] SLOT_FREE [card]' },
    { at: iso, source: 'a', text: 'Delegated task node:delegated-task:123 finished' },
    { at: iso, source: 'a', text: 'Context handoff (full_thread_summary): Provider context handoff. Thread: mcp:123' },
    { at: iso, source: 'b', text: 'FRICTION [tooling]: broken check' },
    { at: iso, source: 'c', text: '[T3 Code: agent] Act as the implementation sub-agent for this task. Local CI found step `lint` failing' },
  ]);
  assert.equal(prompts.transportTotal, 3);
  assert.equal(prompts.transportByKey['t3:context-handoff'], 1);
  assert.deepEqual(
    prompts.byTemplate.map((entry) => entry.key),
    ['local-ci:fix(lint)', 'operator:friction(tooling)']
  );
});

test('collectCheckTimings computes sinceLastRetro window without pre-fix outliers', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'retro-since-last-'));
  const now = Date.parse('2026-12-07T12:00:00Z');
  const lastRetroMs = Date.parse('2026-12-07T00:00:00Z');
  writeFileSync(
    path.join(dir, 'plate-check-steps.jsonl'),
    [
      JSON.stringify({ at: '2026-12-06T20:00:00Z', exit: 'interrupted', seconds: 3500, step: 'test-slow-tooling-ops' }),
      JSON.stringify({ at: '2026-12-07T08:00:00Z', exit: 0, seconds: 50, step: 'test-slow-tooling-ops' }),
      JSON.stringify({ at: '2026-12-07T10:00:00Z', exit: 0, seconds: 70, step: 'test-slow-tooling-ops' }),
    ].join('\n') + '\n'
  );
  const timings = collectCheckTimings(dir, now - 7 * 86_400_000, now, lastRetroMs);
  assert.equal(timings.runs, 3);
  assert.equal(timings.heaviest[0].avgSec, 1206.7);
  assert.equal(timings.sinceLastRetro.runs, 2);
  assert.equal(timings.sinceLastRetro.sinceAt, '2026-12-07T00:00:00.000Z');
  assert.equal(timings.sinceLastRetro.heaviest[0].avgSec, 60);
});

test('findStalledClaims flags silent claimed running threads while ignoring active children, pinned threads, and terminal runs', () => {
  const now = Date.parse('2026-12-07T18:00:00.000Z');
  const claims = {
    't-active': 'triage:core',
    't-child-active': 'video:film',
    't-done': 'triage:done',
    't-pinned': 'operator',
    't-stalled': 'triage:ui',
  };
  const threads = [
    { latestRunId: 'r-1', pinned: false, providerInstanceId: 'KI', status: 'running', threadId: 't-stalled', title: 'Triage fix ui', updatedAt: '2026-12-07T11:05:00.000Z' },
    { latestRunId: 'r-2', pinned: false, providerInstanceId: 'GU', status: 'running', threadId: 't-active', title: 'Triage fix core', updatedAt: '2026-12-07T17:40:00.000Z' },
    { latestRunId: 'r-3', pinned: true, providerInstanceId: 'GU', status: 'running', threadId: 't-pinned', title: 'operator', updatedAt: '2026-12-07T10:00:00.000Z' },
    { latestRunId: 'r-4', pinned: false, providerInstanceId: 'GU', status: 'completed', threadId: 't-done', title: 'Done', updatedAt: '2026-12-07T10:00:00.000Z' },
    { latestRunId: 'r-5', pinned: false, providerInstanceId: 'GU', status: 'running', threadId: 't-child-active', title: 'Parent with live child', updatedAt: '2026-12-07T15:00:00.000Z' },
    { parentThreadId: 't-child-active', status: 'running', threadId: 't-child-1', title: 'Child', updatedAt: '2026-12-07T17:50:00.000Z' },
  ];
  const stalled = findStalledClaims(threads, claims, now);
  assert.equal(stalled.length, 1);
  assert.equal(stalled[0].threadId, 't-stalled');
  assert.equal(stalled[0].claim, 'triage:ui');
  assert.equal(stalled[0].silentMinutes, 415);
  assert.equal(stalled[0].latestRunId, 'r-1');
});

test('deriveActiveLocalCiReds mirrors local-ci active red tracking and bare retro replies classify as approval', () => {
  assert.equal(classifyPrompt('Retro again'), 'approval');
  assert.equal(classifyPrompt('retro'), 'approval');
  assert.equal(classifyPrompt('ok retro'), 'approval');

  const events = [
    { at: '2026-12-08T10:00:00Z', kind: 'red', step: 'entrypoint-graph', tip: 'aaa1111111' },
    { at: '2026-12-08T10:05:00Z', kind: 'red', step: 'deploy-space', tip: 'aaa1111111' },
    { at: '2026-12-08T10:06:00Z', kind: 'red', step: 'sync-template-paper', tip: 'aaa1111111' },
    { at: '2026-12-08T10:10:00Z', kind: 'red', step: 'cli-test', tip: 'aaa1111111' },
    { at: '2026-12-08T10:15:00Z', kind: 'passed', step: 'cli-test', tip: 'bbb2222222' },
    { at: '2026-12-08T10:20:00Z', dry: true, kind: 'red', step: 'ignored-dry', tip: 'bbb2222222' },
    { at: '2026-12-08T10:25:00Z', kind: 'red', step: 'already-fixed', tip: 'aaa1111111' },
  ];
  const active = deriveActiveLocalCiReds(
    { passed: { 'already-fixed': 'ccc3333333' } },
    events,
    (anc, desc) => anc === 'aaa1111111' && desc === 'ccc3333333'
  );
  assert.deepEqual(
    active.map((r) => r.step),
    ['deploy-space', 'entrypoint-graph', 'sync-template-paper']
  );

  const afterGreen = deriveActiveLocalCiReds(
    {},
    [...events, { at: '2026-12-08T10:30:00Z', kind: 'green', tip: 'ddd4444444' }],
    () => false
  );
  assert.deepEqual(
    afterGreen.map((r) => r.step),
    ['deploy-space', 'sync-template-paper'],
    'green clears routine steps but keeps deploy and template-sync reds until they pass'
  );
});

test('collectRetro derives localCi reds, greenBehindCommits, targetRoot dispatch, and mainPrivateBehind warning', (t) => {
  const base = mkdtempSync(path.join(tmpdir(), 'retro-localci-'));
  t.after(() => rmSync(base, { force: true, recursive: true }));
  const mainRepo = path.join(base, 'main');
  const wtRepo = path.join(base, 'wt');
  const privRemote = path.join(base, 'priv.git');
  mkdirSync(mainRepo, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'next'], { cwd: mainRepo });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: mainRepo });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: mainRepo });
  writeFileSync(path.join(mainRepo, 'README.md'), 'v1\n');
  mkdirSync(path.join(mainRepo, 'tooling/scripts'), { recursive: true });
  writeFileSync(
    path.join(mainRepo, 'tooling/scripts/dispatch.mjs'),
    `console.log(JSON.stringify({ queue: [{ id: 'stale-main' }] }));\n`
  );
  execFileSync('git', ['add', '.'], { cwd: mainRepo });
  execFileSync('git', ['commit', '-q', '-m', 'c1'], { cwd: mainRepo });
  const c1 = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: mainRepo, encoding: 'utf-8' }).trim();

  writeFileSync(path.join(mainRepo, 'README.md'), 'v2\n');
  execFileSync('git', ['add', 'README.md'], { cwd: mainRepo });
  execFileSync('git', ['commit', '-q', '-m', 'c2'], { cwd: mainRepo });
  const c2 = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: mainRepo, encoding: 'utf-8' }).trim();
  execFileSync('git', ['update-ref', 'refs/remotes/origin/next', c2], { cwd: mainRepo });

  execFileSync('git', ['worktree', 'add', '-q', '-b', 'feat/wt', wtRepo], { cwd: mainRepo });
  writeFileSync(
    path.join(wtRepo, 'tooling/scripts/dispatch.mjs'),
    `console.log(JSON.stringify({ queue: [{ id: 'fresh-wt-1' }, { id: 'fresh-wt-2' }] }));\n`
  );

  // Set up stale .git-private in mainRepo (HEAD 1 commit behind origin/next).
  const privGit = path.join(mainRepo, '.git-private');
  execFileSync('git', ['init', '-q', '--bare', privRemote]);
  execFileSync('git', ['init', '-q', '--separate-git-dir', privGit, path.join(base, 'priv-work')]);
  const privWork = path.join(base, 'priv-work');
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: privWork });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: privWork });
  execFileSync('git', ['checkout', '-q', '-b', 'next'], { cwd: privWork });
  writeFileSync(path.join(privWork, 'p.txt'), '1\n');
  execFileSync('git', ['add', 'p.txt'], { cwd: privWork });
  execFileSync('git', ['commit', '-q', '-m', 'p1'], { cwd: privWork });
  const p1 = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: privWork, encoding: 'utf-8' }).trim();
  writeFileSync(path.join(privWork, 'p.txt'), '2\n');
  execFileSync('git', ['add', 'p.txt'], { cwd: privWork });
  execFileSync('git', ['commit', '-q', '-m', 'p2'], { cwd: privWork });
  const p2 = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: privWork, encoding: 'utf-8' }).trim();
  execFileSync('git', ['--git-dir', privGit, 'update-ref', 'refs/remotes/origin/next', p2]);
  execFileSync('git', ['--git-dir', privGit, 'update-ref', 'refs/heads/next', p1]);

  const ciDir = path.join(mainRepo, '.git/plate-local-ci');
  mkdirSync(ciDir, { recursive: true });
  writeFileSync(path.join(ciDir, 'state.json'), JSON.stringify({ green: c1, passed: {}, tip: c2 }));
  writeFileSync(
    path.join(ciDir, 'events.jsonl'),
    JSON.stringify({ at: new Date().toISOString(), kind: 'red', step: 'entrypoint-graph', tip: c2 }) + '\n'
  );

  const queue = collectQueueAndThreads(
    mainRepo,
    wtRepo,
    path.join(mainRepo, '.git'),
    path.join(base, 'home'),
    Date.now() - 7 * 86_400_000,
    { includeT3: false }
  );
  assert.equal(queue.dispatch.queueCount, 2, 'prefers targetRoot dispatch over stale mainRoot copy');
  assert.deepEqual(queue.localCi.red, ['entrypoint-graph']);
  assert.equal(queue.localCi.greenBehindCommits, 1);
  assert.equal(queue.mainPrivateBehind, 1);
  assert.ok(queue.warnings.some((w) => w.includes('1 commits behind')));
});

test('summarizeOwnerRepeatThemes counts distinct threads, perf reds decay after 24h with starved status, and history flags regressed cut targets', () => {
  const singleThread = summarizeOwnerRepeatThemes([
    { kind: 'correction', text: 'not my taste at all', thread: 'antigravity:thread-1' },
    { kind: 'correction', text: 'still not my taste, keep it simple', thread: 'antigravity:thread-1' },
    { kind: 'correction', text: 'too verbose again', thread: 'antigravity:thread-1' },
  ]);
  assert.deepEqual(singleThread, [], 'multiple messages in one thread must not count as a cross-thread repeat theme');

  const multiThread = summarizeOwnerRepeatThemes([
    { kind: 'correction', text: 'not my taste at all', thread: 'antigravity:thread-1' },
    { kind: 'correction', text: 'keep it simple', thread: 'antigravity:thread-2' },
    { kind: 'request', text: 'be delusional please', thread: 'antigravity:thread-3' },
  ]);
  assert.equal(multiThread.length, 1);
  assert.equal(multiThread[0].count, 2);
  assert.equal(multiThread[0].entryCount, 2);

  const nowMs = Date.parse('2026-12-09T10:00:00Z');
  const perfEvents = [
    { at: '2026-12-08T04:30:00Z', kind: 'red', step: 'cross-editor-perf-gate', tip: 'aaa1111111' },
    { at: '2026-12-09T08:00:00Z', kind: 'perf-deferred', step: 'cross-editor-perf-gate', tip: 'bbb2222222' },
  ];
  const active = deriveActiveLocalCiReds({}, perfEvents, () => false);
  assert.deepEqual(active.map((r) => r.step), ['cross-editor-perf-gate'], 'perf red stays active until passed, matching local-ci-events');
  const perfHealth = summarizePerfGateHealth(perfEvents, nowMs - 7 * 86_400_000, active);
  assert.equal(perfHealth.status, 'red');
  assert.equal(perfHealth.starved, true);
  assert.equal(perfHealth.deferred, 1);
  assert.equal(perfHealth.passed, 0);
  const starvedOnly = summarizePerfGateHealth(perfEvents.slice(1), nowMs - 7 * 86_400_000, []);
  assert.equal(starvedOnly.status, 'starved');

  assert.throws(
    () => parseCutsArg('[{"id":"c1","status":"executed","target":{"metric":"slowestAvgSec","op":"!=","value":10}}]'),
    /target: expected/
  );
  const parsed = parseCutsArg('[{"id":"r11-cut4","status":"executed","target":{"metric":"slowestAvgSec","op":"<=","value":20}}]');
  assert.equal(parsed[0].target.metric, 'slowestAvgSec');

  const summary = summarizeRetroHistory(
    { slowestAvgSec: 55 },
    [{ at: '2026-12-08T23:00:00Z', cuts: parsed, metrics: { slowestAvgSec: 18 } }]
  );
  assert.equal(summary.regressedCuts.length, 1);
  assert.equal(summary.regressedCuts[0].id, 'r11-cut4');
  assert.equal(summary.regressedCuts[0].actual, 55);
  assert.equal(summary.regressedCuts[0].target, 20);
});

test('computeOnNextRedWindow honors per-step passed events and excludes deploy/perf while priorLanes tracks fresh/stale status', () => {
  const sinceMs = Date.parse('2026-12-09T00:00:00Z');
  const nowMs = Date.parse('2026-12-09T10:00:00Z');
  const events = [
    { at: '2026-12-09T01:00:00Z', kind: 'red', step: 'deploy-space', tip: 'a1' },
    { at: '2026-12-09T01:30:00Z', kind: 'red', step: 'cross-editor-perf-gate', tip: 'a1' },
    { at: '2026-12-09T02:00:00Z', kind: 'red', step: 'plitejs-test-core', tip: 'a1' },
    { at: '2026-12-09T03:00:00Z', kind: 'passed', step: 'plitejs-test-core', tip: 'a2' },
    { at: '2026-12-09T08:00:00Z', kind: 'red', step: 'api-reference', tip: 'a3' },
  ];
  const win = computeOnNextRedWindow(events, sinceMs, nowMs);
  assert.equal(win.onNextRedMinutes, 180, '1h cleared stretch + 2h ongoing stretch, excluding deploy/perf');
  assert.equal(win.onNextOngoingRedMinutes, 120);
  assert.equal(win.onNextRedPct, 30);
  assert.equal(win.onNextRedStretchesOver30m, 2);

  const hist = summarizeRetroHistory(
    { onNextRedPct: 30 },
    [
      { at: new Date(Date.now() - 2 * 3_600_000).toISOString(), lanes: ['fresh-lane'], metrics: {} },
      { at: new Date(Date.now() - 48 * 3_600_000).toISOString(), lanes: ['stale-lane'], metrics: {} },
    ]
  );
  assert.equal(hist.priorLanes.find((l) => l.lane === 'fresh-lane')?.status, 'fresh');
  assert.equal(hist.priorLanes.find((l) => l.lane === 'stale-lane')?.status, 'stale');
});

test('detectRetroRelapses scans all-time history and collectLocalCiEvents exposes sinceLastRetro + 30d horizons', () => {
  const history = [
    {
      at: '2026-10-01T10:00:00Z',
      cuts: [
        { commit: 'a1', id: 'r1-cleanup-worktree', status: 'executed', title: 'Fix cleanup worktree drain' },
        { commit: 'a2', id: 'r1-billing-retry', status: 'executed', title: 'Fix billing retry' },
      ],
    },
    {
      at: '2026-11-15T10:00:00Z',
      cuts: [
        { commit: 'a1', id: 'r1-cleanup-worktree', status: 'executed', title: 'Duplicate record should not double count' },
        { commit: 'b1', id: 'r2-cleanup-daemon', status: 'executed', title: 'Prune daemon worktrees' },
        { commit: 'b2', id: 'r2-billing-timeout', status: 'executed', title: 'Fix billing timeout' },
        { id: 'r2-deferred-cleanup', status: 'deferred', title: 'Deferred worktree cleanup' },
      ],
    },
    {
      at: '2026-12-09T10:00:00Z',
      cuts: [
        { commit: 'c1', id: 'r3-worktree-orphan', status: 'executed', title: 'Reap orphan worktrees' },
        { commit: 'c2', id: 'r3-billing-idempotency', status: 'executed', title: 'Fix billing idempotency' },
      ],
    },
  ];
  const relapses = detectRetroRelapses(history);
  const cleanup = relapses.find((r) => r.domain === 'cleanup-worktrees');
  const billing = relapses.find((r) => r.domain === 'topic:billing');
  assert.ok(cleanup, 'built-in domain spans >60d all-time history');
  assert.equal(cleanup.cutCount, 3);
  assert.equal(cleanup.runCount, 3);
  assert.equal(cleanup.escalation, 'attack-the-premise');
  assert.equal(cleanup.firstAt, '2026-10-01T10:00:00Z');
  assert.ok(billing, 'generic topic fallback works for non-Plate domains');
  assert.equal(billing.cutCount, 3);
  assert.equal(billing.runCount, 3);

  const nowMs = Date.parse('2026-12-09T12:00:00Z');
  const sinceMs = nowMs - 7 * 86_400_000;
  const lastRetroMs = Date.parse('2026-12-09T10:00:00Z');
  const events = [
    { at: '2026-11-20T09:00:00Z', kind: 'red', step: 'legacy-step', tip: 'old1' },
    { at: '2026-11-21T09:00:00Z', kind: 'red', step: 'legacy-step', tip: 'old2' },
    { at: '2026-12-09T08:00:00Z', kind: 'red', step: 'pre-cut-step', tip: 'pre1' },
    { at: '2026-12-09T09:00:00Z', kind: 'passed', step: 'pre-cut-step', tip: 'pre2' },
    { at: '2026-12-09T11:00:00Z', kind: 'red', step: 'post-cut-step', tip: 'post1' },
  ];
  const ci = collectLocalCiEvents('/unused', sinceMs, nowMs, events, lastRetroMs);
  assert.equal(ci.counts.red, 2, '7d window excludes November events');
  assert.equal(ci.sinceLastRetro?.counts?.red, 1, 'sinceLastRetro isolates post-cut red only');
  assert.equal(ci.sinceLastRetro?.distinctRedTips, 1);
  assert.equal(ci.sinceLastRetro?.since, '2026-12-09T10:00:00.000Z');
  assert.equal(
    ci.longWindow30d.topRedSteps.find((s) => s.step === 'legacy-step')?.reds,
    2,
    '30d horizon surfaces recurring reds older than 7d'
  );
  assert.equal(ci.longWindow30d.totalReds, 4);
  assert.equal(ci.truncated, false);
});

test('readLocalCiEventStream streams >4 MiB events.jsonl without truncation and folds attribution updates', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'retro-ci-stream-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const ciDir = path.join(dir, 'plate-local-ci');
  mkdirSync(ciDir, { recursive: true });

  const nowMs = Date.parse('2026-12-12T12:00:00.000Z');
  const earlyAt = '2026-11-18T08:00:00.000Z';
  const midAt = '2026-12-01T10:00:00.000Z';
  const recentAt = '2026-12-12T04:13:21.000Z';
  const recentUpdateAt = '2026-12-12T04:15:25.000Z';
  const legacyPendingAt = '2026-12-10T11:35:18.000Z';
  const legacyCompleteAt = '2026-12-10T11:37:00.000Z';

  // Write >4.5 MiB so a 4 MiB tail would drop earlyAt.
  const lines = [
    JSON.stringify({ at: earlyAt, kind: 'red', step: 'early-step', tip: 'tip-early' }),
  ];
  const padPayload = 'p'.repeat(45_000);
  for (let i = 0; i < 105; i += 1) {
    lines.push(JSON.stringify({ at: midAt, kind: 'passed', output: padPayload, step: 'pad-step', tip: `tip-pad-${i}` }));
  }
  lines.push(
    // Legacy pending -> complete without attributionUpdate flag: must fold into 1 red.
    JSON.stringify({ at: legacyPendingAt, attribution: 'pending', kind: 'red', redSince: legacyPendingAt, step: 'lint-baseline', tip: 'tip-leg' }),
    JSON.stringify({ at: legacyCompleteAt, attribution: 'complete', culprit: 'culp-leg', kind: 'red', redSince: legacyPendingAt, step: 'lint-baseline', tip: 'tip-leg' }),
    // Modern pending -> attributionUpdate: true: must fold into 1 red.
    JSON.stringify({ at: recentAt, attribution: 'pending', kind: 'red', redSince: recentAt, step: 'lint-baseline', tip: 'tip-rec' }),
    JSON.stringify({ at: recentUpdateAt, attribution: 'complete', attributionUpdate: true, culprit: 'culp-rec', kind: 'red', redSince: recentAt, step: 'lint-baseline', tip: 'tip-rec' }),
    // After passed, a subsequent red on lint-baseline counts as a distinct 3rd incident.
    JSON.stringify({ at: '2026-12-12T05:00:00.000Z', kind: 'passed', step: 'lint-baseline', tip: 'tip-pass' }),
    JSON.stringify({ at: '2026-12-12T06:00:00.000Z', attribution: 'pending', kind: 'red', step: 'lint-baseline', tip: 'tip-third' }),
    JSON.stringify({ at: '2026-12-12T06:02:00.000Z', attribution: 'budget-exceeded', attributionUpdate: true, kind: 'red', step: 'lint-baseline', tip: 'tip-third' })
  );
  writeFileSync(path.join(ciDir, 'events.jsonl'), `${lines.join('\n')}\n`);

  const stream = readLocalCiEventStream(dir);
  assert.ok(stream.sizeBytes > 4 * 1024 * 1024, 'fixture exceeds legacy 4 MiB tail');
  assert.equal(stream.truncated, false);
  assert.equal(stream.coveredFrom, earlyAt);
  assert.equal(stream.coveredTo, '2026-12-12T06:02:00.000Z');

  const folded = foldLocalCiAttributionUpdates(stream.rows);
  assert.equal(folded.foldedCount, 3);
  const foldedLintReds = folded.rows.filter((r) => r.kind === 'red' && r.step === 'lint-baseline');
  assert.equal(foldedLintReds.length, 3);
  assert.equal(foldedLintReds[0].culprit, 'culp-leg');
  assert.equal(foldedLintReds[1].culprit, 'culp-rec');

  const sinceMs = nowMs - 7 * 86_400_000;
  const ci = collectLocalCiEvents(dir, sinceMs, nowMs);
  assert.equal(ci.truncated, false);
  assert.equal(ci.coveredFrom, earlyAt);
  assert.equal(ci.counts.red, 3, '3 lint-baseline incidents, not 6 double-counted rows');
  assert.equal(ci.foldedAttributionUpdates, 3);
  assert.equal(ci.longWindow30d.totalReds, 4, 'includes early-step from byte offset 0 + 3 recent incidents');
  assert.equal(ci.longWindow30d.topRedSteps.find((s) => s.step === 'early-step')?.reds, 1);
  assert.equal(ci.longWindow30d.topRedSteps.find((s) => s.step === 'lint-baseline')?.reds, 3);
});

test('collectQueueAndThreads aligns remote local-ci-green-packages ref with beta-release and flags push drift', (t) => {
  const base = mkdtempSync(path.join(tmpdir(), 'retro-green-refs-'));
  t.after(() => rmSync(base, { force: true, recursive: true }));

  const origin = path.join(base, 'origin.git');
  const mainRepo = path.join(base, 'main');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'next', origin]);
  mkdirSync(mainRepo, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'next'], { cwd: mainRepo });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: mainRepo });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: mainRepo });
  execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: mainRepo });

  writeFileSync(path.join(mainRepo, 'a.txt'), '1\n');
  execFileSync('git', ['add', '.'], { cwd: mainRepo });
  execFileSync('git', ['commit', '-q', '-m', 'c1'], {
    cwd: mainRepo,
    env: { ...process.env, GIT_AUTHOR_DATE: '2026-12-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-12-01T00:00:00Z' },
  });
  const c1 = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: mainRepo, encoding: 'utf-8' }).trim();

  writeFileSync(path.join(mainRepo, 'a.txt'), '2\n');
  execFileSync('git', ['add', '.'], { cwd: mainRepo });
  execFileSync('git', ['commit', '-q', '-m', 'c2'], { cwd: mainRepo });
  const c2 = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: mainRepo, encoding: 'utf-8' }).trim();

  execFileSync('git', ['push', '-q', 'origin', 'next'], { cwd: mainRepo });
  // Full ref stays at old c1 while packages lane ref advances to c2.
  execFileSync('git', ['push', '-q', 'origin', `${c1}:refs/pstack/local-ci-green`], { cwd: mainRepo });
  execFileSync('git', ['push', '-q', 'origin', `${c2}:refs/pstack/local-ci-green-packages`], { cwd: mainRepo });

  const ciDir = path.join(mainRepo, '.git/plate-local-ci');
  mkdirSync(ciDir, { recursive: true });
  writeFileSync(
    path.join(ciDir, 'state.json'),
    JSON.stringify({ green: c1, greenLanes: { packages: c2 }, passed: {}, tip: c2 })
  );
  writeFileSync(path.join(ciDir, 'events.jsonl'), '');

  const queue = collectQueueAndThreads(
    mainRepo,
    mainRepo,
    path.join(mainRepo, '.git'),
    path.join(base, 'home'),
    Date.now() - 7 * 86_400_000,
    { includeT3: false }
  );
  assert.equal(queue.localCi.green, c1.slice(0, 10));
  assert.equal(queue.localCi.greenRefs.full.remote.sha, c1.slice(0, 10));
  assert.equal(queue.localCi.greenRefs.packages.remote.sha, c2.slice(0, 10));
  assert.equal(queue.localCi.greenRefs.releaseRef.ref, 'refs/pstack/local-ci-green-packages');
  assert.equal(queue.localCi.greenRefs.releaseRef.sha, c2.slice(0, 10));
  assert.equal(queue.localCi.greenRefs.releaseRef.behindCommits, 0);
  assert.equal(queue.localCi.greenRefs.packages.pushDrift, false);

  // Convergence checks the real release ref (packages) instead of false-blocking on full local green.
  const notStalled = computeConvergenceOverrides({ codeHealth: { status: 'ok' }, queue });
  assert.deepEqual(notStalled, []);

  // Push drift: local state.greenLanes.packages claims c2 while origin still sits at c1.
  execFileSync('git', ['push', '-q', '--force', 'origin', `${c1}:refs/pstack/local-ci-green-packages`], { cwd: mainRepo });
  const drifted = collectQueueAndThreads(
    mainRepo,
    mainRepo,
    path.join(mainRepo, '.git'),
    path.join(base, 'home'),
    Date.now() - 7 * 86_400_000,
    { includeT3: false }
  );
  assert.equal(drifted.localCi.greenRefs.packages.pushDrift, true);
  assert.ok(drifted.warnings.some((w) => w.includes('local-ci-green-packages') && w.includes('lags local state')));
  const stalled = computeConvergenceOverrides({ codeHealth: { status: 'ok' }, queue: drifted });
  assert.equal(stalled.length, 1);
  assert.equal(stalled[0].id, 'green-ref-stalled');
  assert.ok(stalled[0].detail.includes('refs/pstack/local-ci-green-packages'));
});
