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
  collectOwnerPrompts,
  computeConvergenceOverrides,
  deriveActiveLocalCiReds,
  extractPromptsFromJsonl,
  extractUsageFromFile,
  extractUsageFromJsonl,
  loadT3SqlitePrompts,
  summarizeAgentUsage,
  summarizeOwnerRepeatThemes,
} from './collect.mjs';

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
