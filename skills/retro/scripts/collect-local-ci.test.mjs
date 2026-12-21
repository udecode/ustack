import assert from 'node:assert/strict';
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
import { detectRetroRelapses, parseCutsArg, summarizeRetroHistory } from './history.mjs';
import { commitFile, git, initGitRepo, tmpDir, writeFile, writeJsonl } from './retro-test-support.mjs';

test('collectCheckTimings excludes covered cache hits, ranks heaviest by totalSec, splits run modes, and filters transport prompts', (t) => {
  const dir = tmpDir(t, 'retro-steps-');
  const now = Date.now();
  const iso = new Date(now - 60_000).toISOString();
  writeJsonl(path.join(dir, 'plate-check-steps.jsonl'), [
    { at: iso, covered: 'passed 2m ago', landing: true, step: 'www' },
    { at: iso, exit: 0, landing: true, seconds: 100, step: 'www' },
    { at: iso, exit: 0, landing: true, seconds: 120, step: 'www' },
    { at: iso, exit: 1, landing: false, run: '2026-12-06-ci', seconds: 20, step: 'core-audits', worktree: 'local-ci' },
    { at: iso, exit: 0, landing: false, run: '2026-12-06-ci', seconds: 20, step: 'core-audits', worktree: 'local-ci' },
  ]);
  const timings = collectCheckTimings(dir, now - 86_400_000, now);
  assert.deepEqual([timings.covered, timings.runs, timings.truncated], [1, 4, false]);
  assert.deepEqual([timings.heaviest[0].step, timings.heaviest[0].avgSec, timings.heaviest[0].totalSec, timings.heaviest[0].landRuns], ['www', 110, 220, 2]);
  assert.deepEqual([timings.mostFailing[0].step, timings.mostFailing[0].failRatePct, timings.mostFailing[0].localCiFails], ['core-audits', 50, 1]);
  assert.deepEqual([timings.byMode.land.runs, timings.byMode.localCi.runs], [2, 2]);

  const prompts = summarizeAutomatedPrompts([
    { at: iso, source: 'a', text: '[T3 Code: agent] SLOT_FREE [card]' },
    { at: iso, source: 'a', text: 'Delegated task node:delegated-task:123 finished' },
    { at: iso, source: 'a', text: 'Context handoff (full_thread_summary): Provider context handoff. Thread: mcp:123' },
    { at: iso, source: 'b', text: 'FRICTION [tooling]: broken check' },
    { at: iso, source: 'c', text: '[T3 Code: agent] Act as the implementation sub-agent for this task. Local CI found step `lint` failing' },
  ]);
  assert.equal(prompts.transportTotal, 3);
  assert.equal(prompts.transportByKey['t3:context-handoff'], 1);
  assert.deepEqual(prompts.byTemplate.map((e) => e.key), ['local-ci:fix(lint)', 'operator:friction(tooling)']);
});

test('collectCheckTimings computes sinceLastRetro window without pre-fix outliers', (t) => {
  const dir = tmpDir(t, 'retro-since-last-');
  const now = Date.parse('2026-12-07T12:00:00Z');
  const lastRetroMs = Date.parse('2026-12-07T00:00:00Z');
  writeJsonl(path.join(dir, 'plate-check-steps.jsonl'), [
    { at: '2026-12-06T20:00:00Z', exit: 'interrupted', seconds: 3500, step: 'test-slow-tooling-ops' },
    { at: '2026-12-07T08:00:00Z', exit: 0, seconds: 50, step: 'test-slow-tooling-ops' },
    { at: '2026-12-07T10:00:00Z', exit: 0, seconds: 70, step: 'test-slow-tooling-ops' },
  ]);
  const timings = collectCheckTimings(dir, now - 7 * 86_400_000, now, lastRetroMs);
  assert.deepEqual([timings.runs, timings.heaviest[0].avgSec], [3, 1206.7]);
  assert.deepEqual([timings.sinceLastRetro.runs, timings.sinceLastRetro.sinceAt, timings.sinceLastRetro.heaviest[0].avgSec], [2, '2026-12-07T00:00:00.000Z', 60]);
});

test('findStalledClaims flags silent claimed running threads while ignoring active children, pinned threads, and terminal runs', () => {
  const now = Date.parse('2026-12-07T18:00:00.000Z');
  const claims = { 't-active': 'triage:core', 't-child-active': 'video:film', 't-done': 'triage:done', 't-pinned': 'operator', 't-stalled': 'triage:ui' };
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
  assert.deepEqual([stalled[0].threadId, stalled[0].claim, stalled[0].silentMinutes, stalled[0].latestRunId], ['t-stalled', 'triage:ui', 415, 'r-1']);
});

test('deriveActiveLocalCiReds mirrors local-ci active red tracking and bare retro replies classify as approval', () => {
  for (const s of ['Retro again', 'retro', 'ok retro']) assert.equal(classifyPrompt(s), 'approval');
  const events = [
    { at: '2026-12-08T10:00:00Z', kind: 'red', step: 'entrypoint-graph', tip: 'aaa1111111' },
    { at: '2026-12-08T10:05:00Z', kind: 'red', step: 'deploy-space', tip: 'aaa1111111' },
    { at: '2026-12-08T10:06:00Z', kind: 'red', step: 'sync-template-paper', tip: 'aaa1111111' },
    { at: '2026-12-08T10:10:00Z', kind: 'red', step: 'cli-test', tip: 'aaa1111111' },
    { at: '2026-12-08T10:15:00Z', kind: 'passed', step: 'cli-test', tip: 'bbb2222222' },
    { at: '2026-12-08T10:20:00Z', dry: true, kind: 'red', step: 'ignored-dry', tip: 'bbb2222222' },
    { at: '2026-12-08T10:22:00Z', kind: 'red', step: 'plite-bridge', tip: 'aaa1111111' },
    { at: '2026-12-08T10:23:00Z', kind: 'red', step: 'autoformat-rules', tip: 'aaa1111111' },
    { at: '2026-12-08T10:25:00Z', kind: 'red', step: 'already-fixed', tip: 'aaa1111111' },
  ];
  const validSteps = new Set(['already-fixed', 'cli-test', 'deploy-space', 'entrypoint-graph', 'sync-template-paper']);
  const active = deriveActiveLocalCiReds({ passed: { 'already-fixed': 'ccc3333333' } }, events, (anc, desc) => anc === 'aaa1111111' && desc === 'ccc3333333', { validSteps });
  assert.deepEqual(active.map((r) => r.step), ['deploy-space', 'entrypoint-graph', 'sync-template-paper']);
  const afterGreen = deriveActiveLocalCiReds({}, [...events, { at: '2026-12-08T10:30:00Z', kind: 'green', tip: 'ddd4444444' }], () => false, { validSteps });
  assert.deepEqual(afterGreen.map((r) => r.step), ['deploy-space', 'sync-template-paper'], 'green clears routine steps but keeps deploy and template-sync reds until they pass');
});

test('collectRetro derives localCi reds, greenBehindCommits, targetRoot dispatch, and mainPrivateBehind warning', (t) => {
  const base = tmpDir(t, 'retro-localci-');
  const mainRepo = initGitRepo(path.join(base, 'main'));
  const wtRepo = path.join(base, 'wt');
  writeFile(path.join(mainRepo, 'tooling/scripts/dispatch.mjs'), `console.log(JSON.stringify({ queue: [{ id: 'stale-main' }] }));\n`);
  git(mainRepo, ['add', '.']);
  const c1 = commitFile(mainRepo, 'README.md', 'v1\n', 'c1');
  const c2 = commitFile(mainRepo, 'README.md', 'v2\n', 'c2');
  git(mainRepo, ['update-ref', 'refs/remotes/origin/next', c2]);
  git(mainRepo, ['worktree', 'add', '-q', '-b', 'feat/wt', wtRepo]);
  writeFile(path.join(wtRepo, 'tooling/scripts/dispatch.mjs'), `console.log(JSON.stringify({ queue: [{ id: 'fresh-wt-1' }, { id: 'fresh-wt-2' }] }));\n`);

  const privGit = path.join(mainRepo, '.git-private');
  const privWork = path.join(base, 'priv-work');
  git(base, ['init', '-q', '--bare', path.join(base, 'priv.git')]);
  git(base, ['init', '-q', '--separate-git-dir', privGit, privWork]);
  git(privWork, ['config', 'user.email', 'test@example.com']);
  git(privWork, ['config', 'user.name', 'Test']);
  git(privWork, ['checkout', '-q', '-b', 'next']);
  const p1 = commitFile(privWork, 'p.txt', '1\n', 'p1');
  const p2 = commitFile(privWork, 'p.txt', '2\n', 'p2');
  git(base, ['--git-dir', privGit, 'update-ref', 'refs/remotes/origin/next', p2]);
  git(base, ['--git-dir', privGit, 'update-ref', 'refs/heads/next', p1]);

  const ciDir = path.join(mainRepo, '.git/plate-local-ci');
  writeFile(path.join(ciDir, 'state.json'), JSON.stringify({ green: c1, passed: {}, tip: c2 }));
  writeJsonl(path.join(ciDir, 'events.jsonl'), [{ at: new Date().toISOString(), kind: 'red', step: 'entrypoint-graph', tip: c2 }]);

  const queue = collectQueueAndThreads(mainRepo, wtRepo, path.join(mainRepo, '.git'), path.join(base, 'home'), Date.now() - 7 * 86_400_000, { includeT3: false });
  assert.equal(queue.dispatch.queueCount, 2, 'prefers targetRoot dispatch over stale mainRoot copy');
  assert.deepEqual(queue.localCi.red, ['entrypoint-graph']);
  assert.equal(queue.localCi.greenBehindCommits, 1);
  assert.equal(queue.mainPrivateBehind, 1);
  assert.ok(queue.warnings.some((w) => w.includes('1 commits behind')));
});

test('summarizeOwnerRepeatThemes counts distinct threads, perf reds decay after 24h with starved status, and history flags regressed cut targets', () => {
  assert.deepEqual(
    summarizeOwnerRepeatThemes([
      { kind: 'correction', text: 'not my taste at all', thread: 'antigravity:thread-1' },
      { kind: 'correction', text: 'still not my taste, keep it simple', thread: 'antigravity:thread-1' },
      { kind: 'correction', text: 'too verbose again', thread: 'antigravity:thread-1' },
    ]),
    [],
    'multiple messages in one thread must not count as a cross-thread repeat theme'
  );

  const multiThread = summarizeOwnerRepeatThemes([
    { kind: 'correction', text: 'not my taste at all', thread: 'antigravity:thread-1' },
    { kind: 'correction', text: 'keep it simple', thread: 'antigravity:thread-2' },
    { kind: 'request', text: 'be delusional please', thread: 'antigravity:thread-3' },
  ]);
  assert.deepEqual([multiThread.length, multiThread[0].count, multiThread[0].entryCount], [1, 2, 2]);

  const nowMs = Date.parse('2026-12-09T10:00:00Z');
  const perfEvents = [
    { at: '2026-12-08T04:30:00Z', kind: 'red', step: 'cross-editor-perf-gate', tip: 'aaa1111111' },
    { at: '2026-12-09T08:00:00Z', kind: 'perf-deferred', step: 'cross-editor-perf-gate', tip: 'bbb2222222' },
  ];
  const active = deriveActiveLocalCiReds({}, perfEvents, () => false);
  assert.deepEqual(active.map((r) => r.step), ['cross-editor-perf-gate']);
  const perfHealth = summarizePerfGateHealth(perfEvents, nowMs - 7 * 86_400_000, active);
  assert.deepEqual([perfHealth.status, perfHealth.starved, perfHealth.deferred, perfHealth.passed], ['red', true, 1, 0]);
  assert.equal(summarizePerfGateHealth(perfEvents.slice(1), nowMs - 7 * 86_400_000, []).status, 'starved');

  assert.throws(() => parseCutsArg('[{"id":"c1","status":"executed","target":{"metric":"slowestAvgSec","op":"!=","value":10}}]'), /target: expected/);
  const parsed = parseCutsArg('[{"id":"r11-cut4","status":"executed","target":{"metric":"slowestAvgSec","op":"<=","value":20}}]');
  assert.equal(parsed[0].target.metric, 'slowestAvgSec');
  const summary = summarizeRetroHistory({ slowestAvgSec: 55 }, [{ at: '2026-12-08T23:00:00Z', cuts: parsed, metrics: { slowestAvgSec: 18 } }]);
  assert.deepEqual([summary.regressedCuts.length, summary.regressedCuts[0].id, summary.regressedCuts[0].actual, summary.regressedCuts[0].target], [1, 'r11-cut4', 55, 20]);
});

test('computeOnNextRedWindow honors per-step passed events and excludes deploy/perf while priorLanes tracks fresh/stale status', () => {
  const win = computeOnNextRedWindow(
    [
      { at: '2026-12-09T01:00:00Z', kind: 'red', step: 'deploy-space', tip: 'a1' },
      { at: '2026-12-09T01:30:00Z', kind: 'red', step: 'cross-editor-perf-gate', tip: 'a1' },
      { at: '2026-12-09T02:00:00Z', kind: 'red', step: 'plitejs-test-core', tip: 'a1' },
      { at: '2026-12-09T03:00:00Z', kind: 'passed', step: 'plitejs-test-core', tip: 'a2' },
      { at: '2026-12-09T08:00:00Z', kind: 'red', step: 'api-reference', tip: 'a3' },
    ],
    Date.parse('2026-12-09T00:00:00Z'),
    Date.parse('2026-12-09T10:00:00Z')
  );
  assert.deepEqual([win.onNextRedMinutes, win.onNextOngoingRedMinutes, win.onNextRedPct, win.onNextRedStretchesOver30m], [180, 120, 30, 2]);

  const hist = summarizeRetroHistory({ onNextRedPct: 30 }, [
    { at: new Date(Date.now() - 2 * 3_600_000).toISOString(), lanes: ['fresh-lane'], metrics: {} },
    { at: new Date(Date.now() - 48 * 3_600_000).toISOString(), lanes: ['stale-lane'], metrics: {} },
  ]);
  assert.equal(hist.priorLanes.find((l) => l.lane === 'fresh-lane')?.status, 'fresh');
  assert.equal(hist.priorLanes.find((l) => l.lane === 'stale-lane')?.status, 'stale');
});

test('detectRetroRelapses scans all-time history and collectLocalCiEvents exposes sinceLastRetro + 30d horizons', () => {
  const relapses = detectRetroRelapses([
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
  ]);
  const cleanup = relapses.find((r) => r.domain === 'cleanup-worktrees');
  const billing = relapses.find((r) => r.domain === 'topic:billing');
  assert.deepEqual([cleanup?.cutCount, cleanup?.runCount, cleanup?.escalation, cleanup?.firstAt], [3, 3, 'attack-the-premise', '2026-10-01T10:00:00Z']);
  assert.deepEqual([billing?.cutCount, billing?.runCount], [3, 3]);

  const nowMs = Date.parse('2026-12-09T12:00:00Z');
  const ci = collectLocalCiEvents(
    '/unused',
    nowMs - 7 * 86_400_000,
    nowMs,
    [
      { at: '2026-11-20T09:00:00Z', kind: 'red', step: 'legacy-step', tip: 'old1' },
      { at: '2026-11-21T09:00:00Z', kind: 'red', step: 'legacy-step', tip: 'old2' },
      { at: '2026-12-09T08:00:00Z', kind: 'red', step: 'pre-cut-step', tip: 'pre1' },
      { at: '2026-12-09T09:00:00Z', kind: 'passed', step: 'pre-cut-step', tip: 'pre2' },
      { at: '2026-12-09T11:00:00Z', kind: 'red', step: 'post-cut-step', tip: 'post1' },
    ],
    Date.parse('2026-12-09T10:00:00Z')
  );
  assert.equal(ci.counts.red, 2);
  assert.deepEqual([ci.sinceLastRetro?.counts?.red, ci.sinceLastRetro?.distinctRedTips, ci.sinceLastRetro?.since], [1, 1, '2026-12-09T10:00:00.000Z']);
  assert.equal(ci.longWindow30d.topRedSteps.find((s) => s.step === 'legacy-step')?.reds, 2);
  assert.deepEqual([ci.longWindow30d.totalReds, ci.truncated], [4, false]);
});

test('readLocalCiEventStream streams >4 MiB events.jsonl without truncation and folds attribution updates', (t) => {
  const dir = tmpDir(t, 'retro-ci-stream-');
  const nowMs = Date.parse('2026-12-12T12:00:00.000Z');
  const earlyAt = '2026-11-18T08:00:00.000Z';
  const legacyPendingAt = '2026-12-10T11:35:18.000Z';
  const recentAt = '2026-12-12T04:13:21.000Z';
  const padPayload = 'p'.repeat(45_000);
  const rows = [
    { at: earlyAt, kind: 'red', step: 'early-step', tip: 'tip-early' },
    ...Array.from({ length: 105 }, (_, i) => ({ at: '2026-12-01T10:00:00.000Z', kind: 'passed', output: padPayload, step: 'pad-step', tip: `tip-pad-${i}` })),
    { at: legacyPendingAt, attribution: 'pending', kind: 'red', redSince: legacyPendingAt, step: 'lint-baseline', tip: 'tip-leg' },
    { at: '2026-12-10T11:37:00.000Z', attribution: 'complete', culprit: 'culp-leg', kind: 'red', redSince: legacyPendingAt, step: 'lint-baseline', tip: 'tip-leg' },
    { at: recentAt, attribution: 'pending', kind: 'red', redSince: recentAt, step: 'lint-baseline', tip: 'tip-rec' },
    { at: '2026-12-12T04:15:25.000Z', attribution: 'complete', attributionUpdate: true, culprit: 'culp-rec', kind: 'red', redSince: recentAt, step: 'lint-baseline', tip: 'tip-rec' },
    { at: '2026-12-12T05:00:00.000Z', kind: 'passed', step: 'lint-baseline', tip: 'tip-pass' },
    { at: '2026-12-12T06:00:00.000Z', attribution: 'pending', kind: 'red', step: 'lint-baseline', tip: 'tip-third' },
    { at: '2026-12-12T06:02:00.000Z', attribution: 'budget-exceeded', attributionUpdate: true, kind: 'red', step: 'lint-baseline', tip: 'tip-third' },
  ];
  writeJsonl(path.join(dir, 'plate-local-ci/events.jsonl'), rows);

  const stream = readLocalCiEventStream(dir);
  assert.ok(stream.sizeBytes > 4 * 1024 * 1024);
  assert.deepEqual([stream.truncated, stream.coveredFrom, stream.coveredTo], [false, earlyAt, '2026-12-12T06:02:00.000Z']);

  const folded = foldLocalCiAttributionUpdates(stream.rows);
  const foldedLintReds = folded.rows.filter((r) => r.kind === 'red' && r.step === 'lint-baseline');
  assert.deepEqual([folded.foldedCount, foldedLintReds.length, foldedLintReds[0].culprit, foldedLintReds[1].culprit], [3, 3, 'culp-leg', 'culp-rec']);

  const ci = collectLocalCiEvents(dir, nowMs - 7 * 86_400_000, nowMs);
  assert.deepEqual([ci.truncated, ci.coveredFrom, ci.counts.red, ci.foldedAttributionUpdates, ci.longWindow30d.totalReds], [false, earlyAt, 3, 3, 4]);
  assert.equal(ci.longWindow30d.topRedSteps.find((s) => s.step === 'early-step')?.reds, 1);
  assert.equal(ci.longWindow30d.topRedSteps.find((s) => s.step === 'lint-baseline')?.reds, 3);
});

test('collectQueueAndThreads aligns remote local-ci-green-packages ref with beta-release and flags push drift', (t) => {
  const base = tmpDir(t, 'retro-green-refs-');
  const origin = path.join(base, 'origin.git');
  git(base, ['init', '-q', '--bare', '-b', 'next', origin]);
  const mainRepo = initGitRepo(path.join(base, 'main'));
  git(mainRepo, ['remote', 'add', 'origin', origin]);
  const c1 = commitFile(mainRepo, 'a.txt', '1\n', 'c1', { GIT_AUTHOR_DATE: '2026-12-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-12-01T00:00:00Z' });
  const c2 = commitFile(mainRepo, 'a.txt', '2\n', 'c2');
  git(mainRepo, ['push', '-q', 'origin', 'next']);
  git(mainRepo, ['push', '-q', 'origin', `${c1}:refs/pstack/local-ci-green`]);
  git(mainRepo, ['push', '-q', 'origin', `${c2}:refs/pstack/local-ci-green-packages`]);

  const ciDir = path.join(mainRepo, '.git/plate-local-ci');
  writeFile(path.join(ciDir, 'state.json'), JSON.stringify({ green: c1, greenLanes: { packages: c2 }, passed: {}, tip: c2 }));
  writeFile(path.join(ciDir, 'events.jsonl'), '');

  const runQueue = () => collectQueueAndThreads(mainRepo, mainRepo, path.join(mainRepo, '.git'), path.join(base, 'home'), Date.now() - 7 * 86_400_000, { includeT3: false });
  const queue = runQueue();
  assert.deepEqual(
    [queue.localCi.green, queue.localCi.greenRefs.full.remote.sha, queue.localCi.greenRefs.packages.remote.sha, queue.localCi.greenRefs.releaseRef.ref, queue.localCi.greenRefs.releaseRef.sha, queue.localCi.greenRefs.releaseRef.behindCommits, queue.localCi.greenRefs.packages.pushDrift],
    [c1.slice(0, 10), c1.slice(0, 10), c2.slice(0, 10), 'refs/pstack/local-ci-green-packages', c2.slice(0, 10), 0, false]
  );
  assert.deepEqual(computeConvergenceOverrides({ codeHealth: { status: 'ok' }, queue }), []);

  git(mainRepo, ['push', '-q', '--force', 'origin', `${c1}:refs/pstack/local-ci-green-packages`]);
  const drifted = runQueue();
  assert.equal(drifted.localCi.greenRefs.packages.pushDrift, true);
  assert.ok(drifted.warnings.some((w) => w.includes('local-ci-green-packages') && w.includes('lags local state')));
  const stalled = computeConvergenceOverrides({ codeHealth: { status: 'ok' }, queue: drifted });
  assert.equal(stalled.length, 1);
  assert.equal(stalled[0].id, 'green-ref-stalled');
  assert.ok(stalled[0].detail.includes('refs/pstack/local-ci-green-packages'));
});
