import assert from 'node:assert/strict';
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
import { agyInput, claudeUsage, codexUsage, initGitRepo, jsonl, seedT3PromptDb, tmpDir, writeFile, writeJsonl } from './retro-test-support.mjs';

test('cleanUserText and classifyPrompt strip wrappers and separate corrections, approvals, and automated prompts', () => {
  const wrapped = `<USER_REQUEST>\n<t3_code_instructions>\n## Long harness rules\n</t3_code_instructions>\n<user_request>\nwhy did dispatch run stale code again?\n</user_request><runtime_info>Antigravity</runtime_info>\n</USER_REQUEST>`;
  assert.equal(cleanUserText(wrapped), 'why did dispatch run stale code again?');
  assert.equal(classifyPrompt(cleanUserText(wrapped)), 'correction');

  for (const [text, expected] of [
    ['go', 'approval'],
    ['ok $retro again', 'approval'],
    ['/retro', 'approval'],
    ['Run `verdict pricing-launch` per `.agents/playbooks/verdict.md`.', 'automated'],
    ['Delegated task node:delegated-task:abc finished', 'automated'],
    ['[T3 Code: the agent in T3 thread "mcp:1" sent this message, not the user.] SLOT_FREE', 'automated'],
    ['<t3_code_instructions> truncated prefix', 'automated'],
    ['<task-notification> background task failed', 'automated'],
    ['Context handoff (full_thread_summary): Provider context handoff why failed', 'automated'],
    ['add a dark mode toggle to settings', 'request'],
    ['Landing the updated brief now. Fixed it.\n- 📦 [plate-private: chore(ceo): update](https://diffshub.com/udecode/plate-private/commit/870cc097c)', 'automated'],
  ]) assert.equal(classifyPrompt(text), expected);

  assert.equal(cleanUserText('<task-notification>\nwhy failed\n</task-notification>'), '');
  assert.equal(cleanUserText('<USER_REQUEST>\n/plan <t3_code_instructions>\n## T3 Code interaction mode: Plan\nInvestigate with read-only actions'), '');
  assert.equal(cleanUserText('<SYSTEM_MESSAGE>\n[Message] background task finished\n'), '');
});

test('extractPromptsFromJsonl extracts human prompts across Antigravity, Claude, and Codex formats and respects sinceMs', () => {
  const nowIso = '2026-12-01T18:00:00.000Z';
  const sinceMs = Date.parse('2026-12-01T00:00:00Z');
  const agyOut = extractPromptsFromJsonl(
    jsonl([
      agyInput('<USER_REQUEST>\nold prompt should drop\n</USER_REQUEST>', '2026-11-20T10:00:00Z'),
      agyInput('<USER_REQUEST>\nRun `verdict ui` per `.agents/playbooks/verdict.md`.\n</USER_REQUEST>', '2026-12-01T12:00:00Z'),
      agyInput('<USER_REQUEST>\nstill broken, clean all stale paths\n</USER_REQUEST>', '2026-12-01T15:00:00Z'),
    ]),
    { runtime: 'antigravity', sinceMs }
  );
  assert.deepEqual([agyOut.length, agyOut[0].kind, agyOut[0].text], [1, 'correction', 'still broken, clean all stale paths']);

  const claudeOut = extractPromptsFromJsonl(
    jsonl([
      { isMeta: true, message: { content: 'meta' }, timestamp: '2026-12-01T14:00:00Z', type: 'user' },
      { message: { content: 'why did assistant reply leak?', role: 'assistant' }, timestamp: '2026-12-01T14:15:00Z', type: 'user' },
      { message: { content: 'why did assistant type leak?', role: 'assistant' }, timestamp: '2026-12-01T14:20:00Z', type: 'assistant' },
      { message: { content: [{ text: 'build a new retro skill', type: 'text' }] }, timestamp: '2026-12-01T14:30:00Z', type: 'user' },
    ]),
    { runtime: 'claude', sinceMs }
  );
  assert.deepEqual([claudeOut.length, claudeOut[0].kind], [1, 'request']);

  const codexOut = extractPromptsFromJsonl(
    jsonl([
      { payload: { message: 'why did agent message leak?', type: 'agent_message' }, timestamp: nowIso, type: 'event_msg' },
      { payload: { message: 'fix duplicate workers again', type: 'user_message' }, timestamp: nowIso, type: 'event_msg' },
    ]),
    { runtime: 'codex', sinceMs }
  );
  assert.deepEqual([codexOut.length, codexOut[0].kind], [1, 'correction']);
});

test('automatedPrompts separates T3 auto-resumes and automated briefs from human corrections', () => {
  const now = new Date().toISOString();
  const data = jsonl([
    agyInput('Continue where you left off. Your last turn was cut short, so a command may still be running.', now),
    agyInput('You are an ephemeral operator rollover helper. Execute this single command.', now),
    agyInput('You are an ephemeral operator rollover helper. Execute this single command.', now),
    agyInput('why is the queue still empty?', now),
  ]);
  const humanOnly = extractPromptsFromJsonl(data, { runtime: 'antigravity' });
  assert.deepEqual([humanOnly.length, humanOnly[0].kind], [1, 'correction']);
  assert.equal(extractPromptsFromJsonl(data, { includeAutomated: true, runtime: 'antigravity' }).filter((e) => e.kind === 'automated').length, 3);
  assert.equal(classifyPrompt('Continue where you left off. Your last turn was cut short'), 'automated');
});

test('automatedPromptKey collapses pstack brief paths and summarizeOwnerRepeatThemes clusters repeated steering', () => {
  assert.equal(
    automatedPromptKey('[T3 Code: agent] Act as the review sub-agent for this task. Read and follow `/Users/zbeyens/.t3/worktrees/plate/t3-abc/docs/plans/artifacts/x/brief.md`'),
    'pstack:subagent-brief'
  );
  assert.equal(automatedPromptKey('Read /Users/zbeyens/.gemini/config/plugins/pstack/skills/poteto-mode/workflows/panel.md'), 'pstack:subagent-brief');
  const themes = summarizeOwnerRepeatThemes([
    { kind: 'correction', text: 'anything else we did miss?' },
    { kind: 'request', text: 'rebase then $retro' },
    { kind: 'correction', text: 'ok so we first miss a no-prose gate for landings' },
    { kind: 'correction', text: 'dont forget we dont want to slow down dev for each landing - seconds not minutes' },
    { kind: 'approval', text: 'go all' },
  ]);
  assert.deepEqual(
    themes.map((t) => ({ count: t.count, theme: t.theme })),
    [{ count: 2, theme: 'gate-not-prose-fast-land' }, { count: 2, theme: 'manual-convergence-loop' }]
  );
});

test('classifyPrompt drops HHF/strategy/stop-notice false positives, collectOwnerPrompts dedupes rapid retries, and collectCheckTimings exposes landFails', (t) => {
  for (const [text, expected] of [
    ['hhf bold bet, what would you change in our model?', 'request'],
    ['should we show iframes in docs?', 'request'],
    ['harsh honest feedback on pricing', 'request'],
    ['can we cut those names to be clean as space, dont mind down time', 'request'],
    ['Note: Stop on this thread also stopped these delegated tasks before they finished.', 'automated'],
    ['wow it was not shared to zbot ? why ? $correct', 'correction'],
    ['ok selection with mouse is quite broken, did you test ?', 'correction'],
    ['nice. why still orange here', 'correction'],
    ['i dont like rocket emoji, a more neutral one?', 'correction'],
  ]) assert.equal(classifyPrompt(text), expected);

  const base = tmpDir(t, 'retro-dedupe-');
  const repo = initGitRepo(path.join(base, 'repo'), 'main');
  const fakeHome = path.join(base, 'home');
  const now = Date.now();
  const [t1, t2, t3] = [10_000, 7_000, 180_000].map((d) => new Date(now - d).toISOString());
  writeJsonl(path.join(fakeHome, '.gemini/antigravity/brain/conv-1/.system_generated/logs/transcript.jsonl'), [
    { cwd: repo, type: 'SESSION_INIT' },
    agyInput('<USER_REQUEST>\ni dont like rocket emoji\n</USER_REQUEST>', t1),
    agyInput('<USER_REQUEST>\ni dont like rocket emoji\n</USER_REQUEST>', t2),
    agyInput('<USER_REQUEST>\ni dont like rocket emoji\n</USER_REQUEST>', t3),
  ]);
  assert.equal(collectOwnerPrompts(repo, { home: fakeHome, sinceMs: now - 86_400_000 }).counts.correction, 2);

  writeJsonl(path.join(repo, '.git', 'plate-check-steps.jsonl'), [
    { at: t1, exit: 1, landing: true, seconds: 80, step: 'www' },
    { at: t2, exit: 0, landing: true, seconds: 70, step: 'www' },
    { at: t3, exit: 0, run: 'ci-1', seconds: 90, step: 'www', worktree: 'local-ci' },
  ]);
  const wwwRow = collectCheckTimings(path.join(repo, '.git'), now - 86_400_000, now).heaviest.find((r) => r.step === 'www');
  assert.deepEqual([wwwRow?.landFails, wwwRow?.localCiFails, wwwRow?.fails], [1, 0, 1]);
});

test('extractUsageFromJsonl is idempotent on cumulative/duplicate events and summarizeAgentUsage joins verified landings', () => {
  const codexText = jsonl([
    codexUsage({ cached_input_tokens: 1000, cache_write_input_tokens: 0, input_tokens: 5000, output_tokens: 200, reasoning_output_tokens: 50, total_tokens: 5200 }, '2026-12-09T10:00:00Z'),
    codexUsage({ cached_input_tokens: 4000, cache_write_input_tokens: 0, input_tokens: 10000, output_tokens: 600, reasoning_output_tokens: 150, total_tokens: 10600 }, '2026-12-09T10:05:00Z'),
  ]);
  const once = extractUsageFromJsonl(codexText, { runtime: 'codex' });
  assert.deepEqual([extractUsageFromJsonl(`${codexText}${codexText}`, { runtime: 'codex' }).totalTokens, once.totalTokens, once.reasoningTokens], [10600, 10600, 150]);

  const claudeText = jsonl([
    claudeUsage('msg_1', { cache_creation_input_tokens: 500, cache_read_input_tokens: 2000, input_tokens: 10, output_tokens: 100, output_tokens_details: { thinking_tokens: 20 } }, '2026-12-09T10:00:00Z'),
    claudeUsage('msg_1', { cache_creation_input_tokens: 500, cache_read_input_tokens: 2000, input_tokens: 10, output_tokens: 180, output_tokens_details: { thinking_tokens: 40 } }, '2026-12-09T10:00:01Z'),
  ]);
  const claudeOnce = extractUsageFromJsonl(claudeText, { runtime: 'claude' });
  assert.deepEqual([claudeOnce.outputTokens, claudeOnce.totalTokens, extractUsageFromJsonl(`${claudeText}${claudeText}`, { runtime: 'claude' }).totalTokens], [180, 2690, 2690]);

  const agyRow = { cache_read_tokens: 3000, created_at: '2026-12-09T10:00:00Z', input_tokens: 4000, output_tokens: 300, step_index: 3, type: 'PLANNER_RESPONSE' };
  assert.equal(extractUsageFromJsonl(jsonl([agyRow, { ...agyRow, created_at: '2026-12-09T10:00:01Z' }]), { runtime: 'antigravity' }).totalTokens, 7300);

  const summary = summarizeAgentUsage(
    [
      { file: '/tmp/sess-a.jsonl', runtime: 'codex', sessionId: 'sess-a', text: codexText },
      { file: '/tmp/sess-b.jsonl', runtime: 'claude', sessionId: 'sess-b', text: claudeText },
    ],
    { commits: [{ session: 'mcp:sess-a', sha: 'sha1' }, { session: 'mcp:sess-other', sha: 'sha2' }], greenCommits: new Set(['sha1']), retries: 3 }
  );
  assert.deepEqual(
    [summary.totals.sessionsWithUsage, summary.totals.inputTokens, summary.totals.cachedInputTokens, summary.totals.totalTokens, summary.totals.uncachedPlusOutputTokens, summary.byProvider.codex.uncachedPlusOutputTokens, summary.byProvider.claude.uncachedPlusOutputTokens, summary.totals.skippedOversizedFiles, summary.totals.usageSampled, summary.totals.usdSpend],
    [2, 6010, 6000, 13290, 7290, 6600, 690, 0, false, null]
  );
  assert.deepEqual(
    [summary.outcomes.landedCommits, summary.outcomes.verifiedGreenCommits, summary.outcomes.unverifiedLandedCommits, summary.outcomes.retries, summary.outcomes.tokensPerLandedCommit, summary.outcomes.tokensPerVerifiedGreenCommit],
    [2, 1, 1, 3, 6645, 13290]
  );

  const sampled = summarizeAgentUsage([{ file: '/tmp/sess-a.jsonl', runtime: 'codex', text: codexText }], {
    commits: [{ sha: 'sha1' }],
    greenCommits: new Set(['sha1']),
    skippedOversizedFiles: 1,
  });
  assert.deepEqual([sampled.totals.usageSampled, sampled.totals.skippedOversizedFiles, sampled.outcomes.tokensPerLandedCommit, sampled.outcomes.tokensPerVerifiedGreenCommit], [true, 1, null, null]);
});

test('cleanUserText strips T3 quote prefixes and assistant_citations, and collectOwnerPrompts prefers structural T3 SQLite over transcript fallback', (t) => {
  const quotedApproval = '[Response: agents-write is live and still broken, did we miss a gate?; ref=response_msg-123] go all';
  assert.equal(cleanUserText(quotedApproval), 'go all');
  assert.equal(classifyPrompt(cleanUserText(quotedApproval)), 'approval');
  assert.equal(classifyHumanPrompt('fix the white border top overflow'), 'correction');

  const quotedThreadAndImage = 'ship this [Thread: still red on next (5/7); ref=thread_abc-1] [Image: broken-err.png; ref=image_def-2]<assistant_citations>[{"title":"still broken"}]</assistant_citations>';
  assert.equal(cleanUserText(quotedThreadAndImage), 'ship this');
  assert.equal(classifyPrompt(cleanUserText(quotedThreadAndImage)), 'request');
  assert.deepEqual(
    summarizeOwnerRepeatThemes([
      { kind: classifyPrompt(cleanUserText(quotedApproval)), text: cleanUserText(quotedApproval), thread: 't1' },
      { kind: classifyPrompt(cleanUserText(quotedThreadAndImage)), text: cleanUserText(quotedThreadAndImage), thread: 't2' },
    ]),
    []
  );

  const flakeCleared = deriveActiveLocalCiReds({}, [
    { at: '2026-12-09T10:00:00Z', kind: 'red', step: 'consumer-bundle-budget', tip: 'aaaa1111' },
    { at: '2026-12-09T10:05:00Z', kind: 'flake', step: 'consumer-bundle-budget', tip: 'aaaa1111' },
  ]);
  assert.deepEqual(flakeCleared, []);
  assert.deepEqual(
    computeConvergenceOverrides(
      { codeHealth: { deliveryBytes: { staleReason: 'sha-behind', status: 'baseline' }, status: 'ok' }, queue: { localCi: { greenAgeHours: 1, greenBehindCommits: 0, red: [] } } },
      []
    ),
    []
  );

  const base = tmpDir(t, 'retro-stream-usage-');
  const pad = { payload: 'x'.repeat(20_000), type: 'TOOL_RESULT' };
  const streamFile = writeJsonl(path.join(base, 'large-transcript.jsonl'), [
    pad, pad,
    { cache_read_tokens: 1500, cache_write_tokens: 200, created_at: '2026-12-09T10:00:00Z', input_tokens: 300, output_tokens: 100, step_index: 1, type: 'PLANNER_RESPONSE' },
    pad,
    { cache_read_tokens: 2500, cache_write_tokens: 0, created_at: '2026-12-09T10:05:00Z', input_tokens: 400, output_tokens: 200, step_index: 2, type: 'PLANNER_RESPONSE' },
  ]);
  const streamed = extractUsageFromFile(streamFile, { chunkBuf: Buffer.allocUnsafe(4096), runtime: 'antigravity', sinceMs: Date.parse('2026-12-05T00:00:00Z') });
  assert.deepEqual([streamed.readFailed, streamed.truncated, streamed.totalTokens, streamed.uncachedPlusOutputTokens], [false, false, 5200, 1200]);

  const repo = path.join(base, 'demo-uncapped');
  const fakeHome = path.join(base, 'home');
  const claudeDir = path.join(fakeHome, '.claude/projects/-tmp-demo-uncapped');
  const nowIso = new Date().toISOString();
  const sampleClaude = `${JSON.stringify(claudeUsage('m1', { cache_creation_input_tokens: 50, cache_read_input_tokens: 100, input_tokens: 20, output_tokens: 30 }, nowIso))}\n`;
  for (let i = 0; i < 165; i += 1) writeFile(path.join(claudeDir, `sess-${i}.jsonl`), sampleClaude);
  const sinceMs = Date.now() - 86_400_000;
  const collected = collectOwnerPrompts(repo, { home: fakeHome, sinceMs });
  assert.deepEqual([collected.source, collected.matchedTranscripts, collected.totalMatchedTranscripts], ['transcripts-fallback', 160, 165]);
  const uncappedUsage = summarizeAgentUsage(collected.usageFiles, { commits: [{ sha: 'c1' }], greenCommits: new Set(['c1']), sinceMs });
  assert.deepEqual(
    [uncappedUsage.totals.sessionsScanned, uncappedUsage.totals.sessionsWithUsage, uncappedUsage.totals.totalTokens, uncappedUsage.totals.uncachedPlusOutputTokens, uncappedUsage.totals.usageSampled, uncappedUsage.outcomes.tokensPerLandedCommit],
    [165, 165, 165 * 200, 165 * 100, false, 165 * 200]
  );

  const dbPath = path.join(fakeHome, '.t3/userdata/statev2.sqlite');
  seedT3PromptDb(dbPath, {
    messages: [
      ['m-human-1', 't-human', 'user', nowIso, { createdBy: 'user', creationSource: 'web', text: 'fix the white border top overflow' }],
      ['m-human-2', 't-human', 'user', nowIso, { createdBy: 'user', creationSource: 'mobile', text: 'how is perf going?' }],
      ['m-human-notif', 't-human', 'user', nowIso, { createdBy: 'user', creationSource: 'web', notification: { source: { kind: 'system' } }, text: 'Resumed thread why broken' }],
      ['m-legacy-import', 't-human', 'user', nowIso, { createdBy: 'user', creationSource: 'server', text: 'legacy imported why broken' }],
      ['m-pandora-sys', 't-pandora', 'user', nowIso, { createdBy: 'system', creationSource: 'server', text: 'Stop pasting Milestone 1 fixes into createEditor — that is why it is broken.' }],
      ['m-pandora-agent', 't-pandora', 'user', nowIso, { createdBy: 'agent', creationSource: 'mcp', text: 'You are the read-only Dynamic External Architecture Scout for round 28. NEVER edit files.' }],
      ['m-other-proj', 't-other', 'user', nowIso, { createdBy: 'user', creationSource: 'web', text: 'other project broken prompt' }],
    ],
    projects: [['proj-1', 'demo-uncapped', repo], ['proj-other', 'other', '/tmp/other-repo']],
    threads: [['t-human', 'proj-1', 'Main', 'LE', nowIso], ['t-pandora', 'proj-1', 'Pandora', 'LE', nowIso], ['t-other', 'proj-other', 'Other', 'LE', nowIso]],
  });

  const sqliteOnly = loadT3SqlitePrompts(repo, { dbPath, sinceMs });
  assert.deepEqual(
    [sqliteOnly?.source, sqliteOnly?.counts.correction, sqliteOnly?.counts.request, sqliteOnly?.recentCorrections[0].text, sqliteOnly?.recentRequests[0].text, sqliteOnly?.totalAutomatedMessages],
    ['t3-sqlite', 1, 1, 'fix the white border top overflow', 'how is perf going?', 4]
  );
  const fromCollect = collectOwnerPrompts(repo, { home: fakeHome, sinceMs });
  assert.deepEqual(
    [fromCollect.source, fromCollect.counts.correction, fromCollect.recentCorrections.length, fromCollect.recentCorrections[0].text, fromCollect.totalMatchedTranscripts],
    ['t3-sqlite', 1, 1, 'fix the white border top overflow', 165]
  );
  assert.equal(summarizeAgentUsage(fromCollect.usageFiles, { commits: [{ sha: 'c1' }], greenCommits: new Set(['c1']), sinceMs }).totals.totalTokens, 165 * 200);
});
