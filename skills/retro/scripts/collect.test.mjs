import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  automatedPromptKey,
  classifyHumanPrompt,
  classifyPrompt,
  cleanUserText,
  collectCheckTimings,
  collectCodeHealth,
  collectLocalCiEvents,
  collectOwnerPrompts,
  collectQueueAndThreads,
  collectRetro,
  computeConvergenceOverrides,
  computeOnNextRedWindow,
  deriveActiveLocalCiReds,
  extractPromptsFromJsonl,
  extractUsageFromFile,
  extractUsageFromJsonl,
  findStalledClaims,
  foldLocalCiAttributionUpdates,
  loadT3SqlitePrompts,
  readLocalCiEventStream,
  summarizeAgentUsage,
  summarizeAutomatedPrompts,
  summarizeGitLog,
  summarizeOwnerRepeatThemes,
  summarizePerfGateHealth,
} from './collect.mjs';
import {
  appendRetroHistory,
  collectImpossibleList,
  detectRetroRelapses,
  parseCutsArg,
  parseLanesArg,
  recordRetroRun,
  summarizeRetroHistory,
} from './history.mjs';
import { collectProductSignals } from './product.mjs';

test('cleanUserText and classifyPrompt strip wrappers and separate corrections, approvals, and automated prompts', () => {
  const wrapped = `<USER_REQUEST>
<t3_code_instructions>
## Long harness rules
</t3_code_instructions>
<user_request>
why did dispatch run stale code again?
</user_request><runtime_info>Antigravity</runtime_info>
</USER_REQUEST>`;
  assert.equal(cleanUserText(wrapped), 'why did dispatch run stale code again?');
  assert.equal(classifyPrompt(cleanUserText(wrapped)), 'correction');

  assert.equal(classifyPrompt('go'), 'approval');
  assert.equal(classifyPrompt('ok $retro again'), 'approval');
  assert.equal(classifyPrompt('/retro'), 'approval');
  assert.equal(classifyPrompt('Run `verdict pricing-launch` per `.agents/playbooks/verdict.md`.'), 'automated');
  assert.equal(classifyPrompt('Delegated task node:delegated-task:abc finished'), 'automated');
  assert.equal(classifyPrompt('[T3 Code: the agent in T3 thread "mcp:1" sent this message, not the user.] SLOT_FREE'), 'automated');
  assert.equal(classifyPrompt('<t3_code_instructions> truncated prefix'), 'automated');
  assert.equal(classifyPrompt('<task-notification> background task failed'), 'automated');
  assert.equal(
    classifyPrompt('Context handoff (full_thread_summary): Provider context handoff why failed'),
    'automated'
  );
  assert.equal(cleanUserText('<task-notification>\nwhy failed\n</task-notification>'), '');
  assert.equal(classifyPrompt('add a dark mode toggle to settings'), 'request');

  // Truncated unclosed <t3_code_instructions> and <SYSTEM_MESSAGE> wrappers strip cleanly.
  assert.equal(
    cleanUserText('<USER_REQUEST>\n/plan <t3_code_instructions>\n## T3 Code interaction mode: Plan\nInvestigate with read-only actions'),
    ''
  );
  assert.equal(
    cleanUserText('<SYSTEM_MESSAGE>\n[Message] background task finished\n'),
    ''
  );
  // Forwarded assistant hand-back with diffshub commit link is treated as automated, not owner correction.
  assert.equal(
    classifyPrompt(
      'Landing the updated brief now. Fixed it.\n- 📦 [plate-private: chore(ceo): update](https://diffshub.com/udecode/plate-private/commit/870cc097c)'
    ),
    'automated'
  );
});

test('extractPromptsFromJsonl extracts human prompts across Antigravity, Claude, and Codex formats and respects sinceMs', () => {
  const now = Date.parse('2026-12-01T18:00:00Z');
  const sinceMs = Date.parse('2026-12-01T00:00:00Z');

  const agy = [
    JSON.stringify({
      content: '<USER_REQUEST>\nold prompt should drop\n</USER_REQUEST>',
      created_at: '2026-11-20T10:00:00Z',
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
    }),
    JSON.stringify({
      content: '<USER_REQUEST>\nRun `verdict ui` per `.agents/playbooks/verdict.md`.\n</USER_REQUEST>',
      created_at: '2026-12-01T12:00:00Z',
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
    }),
    JSON.stringify({
      content: '<USER_REQUEST>\nstill broken, clean all stale paths\n</USER_REQUEST>',
      created_at: '2026-12-01T15:00:00Z',
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
    }),
  ].join('\n');

  const agyOut = extractPromptsFromJsonl(agy, { runtime: 'antigravity', sinceMs });
  assert.equal(agyOut.length, 1);
  assert.equal(agyOut[0].kind, 'correction');
  assert.equal(agyOut[0].text, 'still broken, clean all stale paths');

  const claude = [
    JSON.stringify({ isMeta: true, message: { content: 'meta' }, timestamp: '2026-12-01T14:00:00Z', type: 'user' }),
    JSON.stringify({ message: { content: 'why did assistant reply leak?', role: 'assistant' }, timestamp: '2026-12-01T14:15:00Z', type: 'user' }),
    JSON.stringify({ message: { content: 'why did assistant type leak?', role: 'assistant' }, timestamp: '2026-12-01T14:20:00Z', type: 'assistant' }),
    JSON.stringify({ message: { content: [{ text: 'build a new retro skill', type: 'text' }] }, timestamp: '2026-12-01T14:30:00Z', type: 'user' }),
  ].join('\n');
  const claudeOut = extractPromptsFromJsonl(claude, { runtime: 'claude', sinceMs });
  assert.equal(claudeOut.length, 1);
  assert.equal(claudeOut[0].kind, 'request');

  const codex = [
    JSON.stringify({
      payload: { message: 'why did agent message leak?', type: 'agent_message' },
      timestamp: new Date(now).toISOString(),
      type: 'event_msg',
    }),
    JSON.stringify({
      payload: { message: 'fix duplicate workers again', type: 'user_message' },
      timestamp: new Date(now).toISOString(),
      type: 'event_msg',
    }),
  ].join('\n');
  const codexOut = extractPromptsFromJsonl(codex, { runtime: 'codex', sinceMs });
  assert.equal(codexOut.length, 1);
  assert.equal(codexOut[0].kind, 'correction');
});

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

test('automatedPrompts separates T3 auto-resumes and automated briefs from human corrections', () => {
  const now = new Date().toISOString();
  const jsonl = [
    JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', created_at: now, content: 'Continue where you left off. Your last turn was cut short, so a command may still be running.' }),
    JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', created_at: now, content: 'You are an ephemeral operator rollover helper. Execute this single command.' }),
    JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', created_at: now, content: 'You are an ephemeral operator rollover helper. Execute this single command.' }),
    JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', created_at: now, content: 'why is the queue still empty?' }),
  ].join('\n');

  const humanOnly = extractPromptsFromJsonl(jsonl, { runtime: 'antigravity' });
  assert.equal(humanOnly.length, 1);
  assert.equal(humanOnly[0].kind, 'correction');

  const all = extractPromptsFromJsonl(jsonl, { includeAutomated: true, runtime: 'antigravity' });
  const auto = all.filter((e) => e.kind === 'automated');
  assert.equal(auto.length, 3);
  assert.equal(classifyPrompt('Continue where you left off. Your last turn was cut short'), 'automated');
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

test('automatedPromptKey collapses pstack brief paths and summarizeOwnerRepeatThemes clusters repeated steering', () => {
  assert.equal(
    automatedPromptKey('[T3 Code: agent] Act as the review sub-agent for this task. Read and follow `/Users/zbeyens/.t3/worktrees/plate/t3-abc/docs/plans/artifacts/x/brief.md`'),
    'pstack:subagent-brief'
  );
  assert.equal(
    automatedPromptKey('Read /Users/zbeyens/.gemini/config/plugins/pstack/skills/poteto-mode/workflows/panel.md'),
    'pstack:subagent-brief'
  );
  const themes = summarizeOwnerRepeatThemes([
    { kind: 'correction', text: 'anything else we did miss?' },
    { kind: 'request', text: 'rebase then $retro' },
    { kind: 'correction', text: 'ok so we first miss a no-prose gate for landings' },
    { kind: 'correction', text: 'dont forget we dont want to slow down dev for each landing - seconds not minutes' },
    { kind: 'approval', text: 'go all' },
  ]);
  assert.deepEqual(
    themes.map((t) => ({ count: t.count, theme: t.theme })),
    [
      { count: 2, theme: 'gate-not-prose-fast-land' },
      { count: 2, theme: 'manual-convergence-loop' },
    ]
  );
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

test('classifyPrompt drops HHF/strategy/stop-notice false positives, collectOwnerPrompts dedupes rapid retries, and collectCheckTimings exposes landFails', (t) => {
  assert.equal(classifyPrompt('hhf bold bet, what would you change in our model?'), 'request');
  assert.equal(classifyPrompt('should we show iframes in docs?'), 'request');
  assert.equal(classifyPrompt('harsh honest feedback on pricing'), 'request');
  assert.equal(classifyPrompt('can we cut those names to be clean as space, dont mind down time'), 'request');
  assert.equal(classifyPrompt('Note: Stop on this thread also stopped these delegated tasks before they finished.'), 'automated');
  assert.equal(classifyPrompt('wow it was not shared to zbot ? why ? $correct'), 'correction');
  assert.equal(classifyPrompt('ok selection with mouse is quite broken, did you test ?'), 'correction');
  assert.equal(classifyPrompt('nice. why still orange here'), 'correction');
  assert.equal(classifyPrompt('i dont like rocket emoji, a more neutral one?'), 'correction');

  const base = mkdtempSync(path.join(tmpdir(), 'retro-dedupe-'));
  t.after(() => rmSync(base, { force: true, recursive: true }));
  const repo = path.join(base, 'repo');
  const fakeHome = path.join(base, 'home');
  const logDir = path.join(fakeHome, '.gemini/antigravity/brain/conv-1/.system_generated/logs');
  mkdirSync(repo, { recursive: true });
  mkdirSync(logDir, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });

  const now = Date.now();
  const t1 = new Date(now - 10_000).toISOString();
  const t2 = new Date(now - 7_000).toISOString();
  const t3 = new Date(now - 180_000).toISOString();
  writeFileSync(
    path.join(logDir, 'transcript.jsonl'),
    [
      JSON.stringify({ cwd: repo, type: 'SESSION_INIT' }),
      JSON.stringify({ content: '<USER_REQUEST>\ni dont like rocket emoji\n</USER_REQUEST>', created_at: t1, source: 'USER_EXPLICIT', type: 'USER_INPUT' }),
      JSON.stringify({ content: '<USER_REQUEST>\ni dont like rocket emoji\n</USER_REQUEST>', created_at: t2, source: 'USER_EXPLICIT', type: 'USER_INPUT' }),
      JSON.stringify({ content: '<USER_REQUEST>\ni dont like rocket emoji\n</USER_REQUEST>', created_at: t3, source: 'USER_EXPLICIT', type: 'USER_INPUT' }),
    ].join('\n')
  );
  const prompts = collectOwnerPrompts(repo, { home: fakeHome, sinceMs: now - 86_400_000 });
  assert.equal(prompts.counts.correction, 2, 'duplicates within 60s collapse while older retries remain');

  const timingsPath = path.join(repo, '.git', 'plate-check-steps.jsonl');
  writeFileSync(
    timingsPath,
    [
      JSON.stringify({ at: t1, exit: 1, landing: true, seconds: 80, step: 'www' }),
      JSON.stringify({ at: t2, exit: 0, landing: true, seconds: 70, step: 'www' }),
      JSON.stringify({ at: t3, exit: 0, run: 'ci-1', seconds: 90, step: 'www', worktree: 'local-ci' }),
    ].join('\n') + '\n'
  );
  const timings = collectCheckTimings(path.join(repo, '.git'), now - 86_400_000, now);
  const wwwRow = timings.heaviest.find((r) => r.step === 'www');
  assert.equal(wwwRow?.landFails, 1);
  assert.equal(wwwRow?.localCiFails, 0);
  assert.equal(wwwRow?.fails, 1);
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
            status: 'stale',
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
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test('extractUsageFromJsonl is idempotent on cumulative/duplicate events and summarizeAgentUsage joins verified landings', () => {
  const codexLines = [
    JSON.stringify({
      payload: {
        info: {
          total_token_usage: {
            cached_input_tokens: 1000,
            cache_write_input_tokens: 0,
            input_tokens: 5000,
            output_tokens: 200,
            reasoning_output_tokens: 50,
            total_tokens: 5200,
          },
        },
        type: 'token_count',
      },
      timestamp: '2026-12-09T10:00:00Z',
      type: 'event_msg',
    }),
    JSON.stringify({
      payload: {
        info: {
          total_token_usage: {
            cached_input_tokens: 4000,
            cache_write_input_tokens: 0,
            input_tokens: 10000,
            output_tokens: 600,
            reasoning_output_tokens: 150,
            total_tokens: 10600,
          },
        },
        type: 'token_count',
      },
      timestamp: '2026-12-09T10:05:00Z',
      type: 'event_msg',
    }),
  ];
  const once = extractUsageFromJsonl(codexLines.join('\n'), { runtime: 'codex' });
  const replayed = extractUsageFromJsonl([...codexLines, ...codexLines].join('\n'), { runtime: 'codex' });
  assert.deepEqual(replayed.totalTokens, once.totalTokens);
  assert.equal(once.totalTokens, 10600);
  assert.equal(once.reasoningTokens, 150);

  const claudeText = [
    JSON.stringify({
      message: {
        id: 'msg_1',
        usage: {
          cache_creation_input_tokens: 500,
          cache_read_input_tokens: 2000,
          input_tokens: 10,
          output_tokens: 100,
          output_tokens_details: { thinking_tokens: 20 },
        },
      },
      timestamp: '2026-12-09T10:00:00Z',
      type: 'assistant',
    }),
    JSON.stringify({
      message: {
        id: 'msg_1',
        usage: {
          cache_creation_input_tokens: 500,
          cache_read_input_tokens: 2000,
          input_tokens: 10,
          output_tokens: 180,
          output_tokens_details: { thinking_tokens: 40 },
        },
      },
      timestamp: '2026-12-09T10:00:01Z',
      type: 'assistant',
    }),
  ].join('\n');
  const claudeOnce = extractUsageFromJsonl(claudeText, { runtime: 'claude' });
  const claudeReplayed = extractUsageFromJsonl(`${claudeText}\n${claudeText}`, { runtime: 'claude' });
  assert.equal(claudeOnce.outputTokens, 180);
  assert.equal(claudeOnce.totalTokens, 2690);
  assert.equal(claudeReplayed.totalTokens, claudeOnce.totalTokens);

  const agyText = [
    JSON.stringify({
      cache_read_tokens: 3000,
      created_at: '2026-12-09T10:00:00Z',
      input_tokens: 4000,
      output_tokens: 300,
      step_index: 3,
      type: 'PLANNER_RESPONSE',
    }),
    JSON.stringify({
      cache_read_tokens: 3000,
      created_at: '2026-12-09T10:00:01Z',
      input_tokens: 4000,
      output_tokens: 300,
      step_index: 3,
      type: 'PLANNER_RESPONSE',
    }),
  ].join('\n');
  const agy = extractUsageFromJsonl(agyText, { runtime: 'antigravity' });
  assert.equal(agy.totalTokens, 7300);

  const summary = summarizeAgentUsage(
    [
      { file: '/tmp/sess-a.jsonl', runtime: 'codex', sessionId: 'sess-a', text: codexLines.join('\n') },
      { file: '/tmp/sess-b.jsonl', runtime: 'claude', sessionId: 'sess-b', text: claudeText },
    ],
    {
      commits: [
        { session: 'mcp:sess-a', sha: 'sha1' },
        { session: 'mcp:sess-other', sha: 'sha2' },
      ],
      greenCommits: new Set(['sha1']),
      retries: 3,
    }
  );
  assert.equal(summary.totals.sessionsWithUsage, 2);
  assert.equal(summary.totals.inputTokens, 6010);
  assert.equal(summary.totals.cachedInputTokens, 6000);
  assert.equal(summary.totals.totalTokens, 13290);
  assert.equal(summary.totals.uncachedPlusOutputTokens, 7290);
  assert.equal(summary.byProvider.codex.uncachedPlusOutputTokens, 6600);
  assert.equal(summary.byProvider.claude.uncachedPlusOutputTokens, 690);
  assert.equal(summary.totals.skippedOversizedFiles, 0);
  assert.equal(summary.totals.usageSampled, false);
  assert.equal(summary.totals.usdSpend, null);
  assert.equal(summary.outcomes.landedCommits, 2);
  assert.equal(summary.outcomes.verifiedGreenCommits, 1);
  assert.equal(summary.outcomes.unverifiedLandedCommits, 1);
  assert.equal(summary.outcomes.retries, 3);
  assert.equal(summary.outcomes.tokensPerLandedCommit, 6645);
  assert.equal(summary.outcomes.tokensPerVerifiedGreenCommit, 13290);

  // Sampled or skipped oversized transcripts suppress misleading per-commit ratios.
  const sampled = summarizeAgentUsage(
    [{ file: '/tmp/sess-a.jsonl', runtime: 'codex', text: codexLines.join('\n') }],
    { commits: [{ sha: 'sha1' }], greenCommits: new Set(['sha1']), skippedOversizedFiles: 1 }
  );
  assert.equal(sampled.totals.usageSampled, true);
  assert.equal(sampled.totals.skippedOversizedFiles, 1);
  assert.equal(sampled.outcomes.tokensPerLandedCommit, null);
  assert.equal(sampled.outcomes.tokensPerVerifiedGreenCommit, null);
});

test('cleanUserText strips T3 quote prefixes and assistant_citations, and collectOwnerPrompts prefers structural T3 SQLite over transcript fallback', (t) => {
  const quotedApproval =
    '[Response: agents-write is live and still broken, did we miss a gate?; ref=response_msg-123] go all';
  assert.equal(cleanUserText(quotedApproval), 'go all');
  assert.equal(classifyPrompt(cleanUserText(quotedApproval)), 'approval');
  assert.equal(classifyHumanPrompt('fix the white border top overflow'), 'correction');

  const quotedThreadAndImage =
    'ship this [Thread: still red on next (5/7); ref=thread_abc-1] [Image: broken-err.png; ref=image_def-2]<assistant_citations>[{"title":"still broken"}]</assistant_citations>';
  assert.equal(cleanUserText(quotedThreadAndImage), 'ship this');
  assert.equal(classifyPrompt(cleanUserText(quotedThreadAndImage)), 'request');

  assert.deepEqual(
    summarizeOwnerRepeatThemes([
      { kind: classifyPrompt(cleanUserText(quotedApproval)), text: cleanUserText(quotedApproval), thread: 't1' },
      { kind: classifyPrompt(cleanUserText(quotedThreadAndImage)), text: cleanUserText(quotedThreadAndImage), thread: 't2' },
    ]),
    []
  );

  // A flake (passing rerun) clears a prior bundle red so convergence is not falsely blocked.
  const flakeCleared = deriveActiveLocalCiReds({}, [
    { at: '2026-12-09T10:00:00Z', kind: 'red', step: 'consumer-bundle-budget', tip: 'aaaa1111' },
    { at: '2026-12-09T10:05:00Z', kind: 'flake', step: 'consumer-bundle-budget', tip: 'aaaa1111' },
  ]);
  assert.deepEqual(flakeCleared, []);
  const overridesAfterFlake = computeConvergenceOverrides(
    {
      codeHealth: { deliveryBytes: { staleReason: 'sha-behind', status: 'baseline' }, status: 'ok' },
      queue: { localCi: { greenAgeHours: 1, greenBehindCommits: 0, red: flakeCleared.map((r) => r.step) } },
    },
    []
  );
  assert.deepEqual(overridesAfterFlake, []);

  // Streaming usage extraction works without loading full file into prompt scan and handles chunk boundaries.
  const base = mkdtempSync(path.join(tmpdir(), 'retro-stream-usage-'));
  t.after(() => rmSync(base, { force: true, recursive: true }));
  const sinceMs = Date.parse('2026-12-05T00:00:00Z');
  const streamFile = path.join(base, 'large-transcript.jsonl');
  const paddingLine = JSON.stringify({ payload: 'x'.repeat(20_000), type: 'TOOL_RESULT' });
  const usageRows = [
    paddingLine,
    paddingLine,
    JSON.stringify({
      cache_read_tokens: 1500,
      cache_write_tokens: 200,
      created_at: '2026-12-09T10:00:00Z',
      input_tokens: 300,
      output_tokens: 100,
      step_index: 1,
      type: 'PLANNER_RESPONSE',
    }),
    paddingLine,
    JSON.stringify({
      cache_read_tokens: 2500,
      cache_write_tokens: 0,
      created_at: '2026-12-09T10:05:00Z',
      input_tokens: 400,
      output_tokens: 200,
      step_index: 2,
      type: 'PLANNER_RESPONSE',
    }),
  ];
  writeFileSync(streamFile, `${usageRows.join('\n')}\n`);
  const streamed = extractUsageFromFile(streamFile, {
    chunkBuf: Buffer.allocUnsafe(4096),
    runtime: 'antigravity',
    sinceMs,
  });
  assert.equal(streamed.readFailed, false);
  assert.equal(streamed.truncated, false);
  assert.equal(streamed.totalTokens, 5200);
  assert.equal(streamed.uncachedPlusOutputTokens, 1200);

  // Uncapped collectOwnerPrompts captures usageFiles beyond the 160+160 prompt scan cap (fallback when no sqlite DB).
  const repo = path.join(base, 'demo-uncapped');
  const fakeHome = path.join(base, 'home');
  mkdirSync(repo, { recursive: true });
  const claudeDir = path.join(fakeHome, '.claude/projects/-tmp-demo-uncapped');
  mkdirSync(claudeDir, { recursive: true });
  const nowIso = new Date().toISOString();
  const sampleClaude = JSON.stringify({
    message: {
      id: 'm1',
      usage: { cache_creation_input_tokens: 50, cache_read_input_tokens: 100, input_tokens: 20, output_tokens: 30 },
    },
    timestamp: nowIso,
    type: 'assistant',
  });
  for (let i = 0; i < 165; i += 1) {
    writeFileSync(path.join(claudeDir, `sess-${i}.jsonl`), `${sampleClaude}\n`);
  }
  const collected = collectOwnerPrompts(repo, { home: fakeHome, sinceMs: Date.now() - 86_400_000 });
  assert.equal(collected.source, 'transcripts-fallback');
  assert.equal(collected.matchedTranscripts, 160, 'prompt scan stays capped at MAX_SCAN_FILES');
  assert.equal(collected.totalMatchedTranscripts, 165, 'usage scan is uncapped across all matched transcripts');
  const uncappedUsage = summarizeAgentUsage(collected.usageFiles, {
    commits: [{ sha: 'c1' }],
    greenCommits: new Set(['c1']),
    sinceMs: Date.now() - 86_400_000,
  });
  assert.equal(uncappedUsage.totals.sessionsScanned, 165);
  assert.equal(uncappedUsage.totals.sessionsWithUsage, 165);
  assert.equal(uncappedUsage.totals.totalTokens, 165 * 200);
  assert.equal(uncappedUsage.totals.uncachedPlusOutputTokens, 165 * 100);
  assert.equal(uncappedUsage.totals.usageSampled, false);
  assert.equal(uncappedUsage.outcomes.tokensPerLandedCommit, 165 * 200);

  // Structural T3 SQLite owner attribution separates genuine web/mobile human prompts
  // from Pandora system/agent prompts while keeping transcript-based usage intact.
  const dbDir = path.join(fakeHome, '.t3/userdata');
  mkdirSync(dbDir, { recursive: true });
  const dbPath = path.join(dbDir, 'statev2.sqlite');
  const sqlSeed = `
    CREATE TABLE projection_projects (
      project_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      workspace_root TEXT NOT NULL,
      deleted_at TEXT
    );
    CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      default_provider TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_messages (
      message_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      role TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
    INSERT INTO projection_projects VALUES ('proj-1', 'demo-uncapped', '${repo.replace(/'/gu, "''")}', NULL);
    INSERT INTO projection_projects VALUES ('proj-other', 'other', '/tmp/other-repo', NULL);
    INSERT INTO orchestration_v2_projection_threads VALUES ('t-human', 'proj-1', 'Main', 'LE', '${nowIso}', '${nowIso}', '{}');
    INSERT INTO orchestration_v2_projection_threads VALUES ('t-pandora', 'proj-1', 'Pandora', 'LE', '${nowIso}', '${nowIso}', '{}');
    INSERT INTO orchestration_v2_projection_threads VALUES ('t-other', 'proj-other', 'Other', 'LE', '${nowIso}', '${nowIso}', '{}');
    INSERT INTO orchestration_v2_projection_messages VALUES (
      'm-human-1', 't-human', 'user', '${nowIso}', '${nowIso}',
      '{"createdBy":"user","creationSource":"web","text":"fix the white border top overflow"}'
    );
    INSERT INTO orchestration_v2_projection_messages VALUES (
      'm-human-2', 't-human', 'user', '${nowIso}', '${nowIso}',
      '{"createdBy":"user","creationSource":"mobile","text":"how is perf going?"}'
    );
    INSERT INTO orchestration_v2_projection_messages VALUES (
      'm-human-notif', 't-human', 'user', '${nowIso}', '${nowIso}',
      '{"createdBy":"user","creationSource":"web","notification":{"source":{"kind":"system"}},"text":"Resumed thread why broken"}'
    );
    INSERT INTO orchestration_v2_projection_messages VALUES (
      'm-legacy-import', 't-human', 'user', '${nowIso}', '${nowIso}',
      '{"createdBy":"user","creationSource":"server","text":"legacy imported why broken"}'
    );
    INSERT INTO orchestration_v2_projection_messages VALUES (
      'm-pandora-sys', 't-pandora', 'user', '${nowIso}', '${nowIso}',
      '{"createdBy":"system","creationSource":"server","text":"Stop pasting Milestone 1 fixes into createEditor — that is why it is broken."}'
    );
    INSERT INTO orchestration_v2_projection_messages VALUES (
      'm-pandora-agent', 't-pandora', 'user', '${nowIso}', '${nowIso}',
      '{"createdBy":"agent","creationSource":"mcp","text":"You are the read-only Dynamic External Architecture Scout for round 28. NEVER edit files."}'
    );
    INSERT INTO orchestration_v2_projection_messages VALUES (
      'm-other-proj', 't-other', 'user', '${nowIso}', '${nowIso}',
      '{"createdBy":"user","creationSource":"web","text":"other project broken prompt"}'
    );
  `;
  execFileSync('sqlite3', [dbPath, sqlSeed]);

  const sqliteOnly = loadT3SqlitePrompts(repo, {
    dbPath,
    sinceMs: Date.now() - 86_400_000,
  });
  assert.equal(sqliteOnly?.source, 't3-sqlite');
  assert.equal(sqliteOnly?.counts.correction, 1);
  assert.equal(sqliteOnly?.counts.request, 1);
  assert.equal(sqliteOnly?.recentCorrections[0].text, 'fix the white border top overflow');
  assert.equal(sqliteOnly?.recentRequests[0].text, 'how is perf going?');
  assert.equal(sqliteOnly?.totalAutomatedMessages, 4);

  const fromCollect = collectOwnerPrompts(repo, { home: fakeHome, sinceMs: Date.now() - 86_400_000 });
  assert.equal(fromCollect.source, 't3-sqlite');
  assert.equal(fromCollect.counts.correction, 1);
  assert.equal(fromCollect.recentCorrections.length, 1);
  assert.equal(fromCollect.recentCorrections[0].text, 'fix the white border top overflow');
  assert.equal(fromCollect.totalMatchedTranscripts, 165, 'keeps transcript usage files intact in sqlite mode');
  const usageFromSqliteMode = summarizeAgentUsage(fromCollect.usageFiles, {
    commits: [{ sha: 'c1' }],
    greenCommits: new Set(['c1']),
    sinceMs: Date.now() - 86_400_000,
  });
  assert.equal(usageFromSqliteMode.totals.totalTokens, 165 * 200);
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
