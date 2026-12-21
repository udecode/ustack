import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { escapeRegex, parseJsonSafe } from './collect-shared.mjs';

const MAX_PROMPTS = 40;
const MAX_SCAN_FILES = 160;
const MAX_SUBAGENT_SCAN_FILES = 160;
const MAX_FILE_BYTES = 16 * 1024 * 1024;

const AUTO_PROMPT_RE =
  /^(?:Run `(?:verdict|triage|hygiene)\b|Run (?:focused )?hygiene\b|Assign unowned census|Act as the (?:implementation|research|review|design|test|general) sub-agent|Local CI found |Read \/|SLOT_FREE\b|FRICTION \[|Fresh-context rollover|You are a read-only|You are an ephemeral |Process queued or code-drifted|Judge zbot friction|Manual beta:|Delegated task |Note:\s+Stop on this thread\b|Operator watchdog:|Continue where you left off\.\s+Your last turn was cut short|\[T3 Code:|<t3_code_instructions>|<SYSTEM_MESSAGE>|<task-notification>|Context handoff \()/iu;
const TRIVIAL_REPLY_RE =
  /^(?:go|ok|y|yes|no|n|sure|continue|proceed|done|thanks|thx|ok go|go all|yes go|looks good|lgtm|(?:ok\s+)?[/$]?retro(?:\s+\S+)?)[.!?]*$/iu;
const CORRECTION_RE =
  /\b(?:again|wrong|broken|stuck|miss(?:ed)?|fix|ouch|wtf|is that true|did you test|not working|not catching|not shared|fail(?:ed|ing)?|timeout|stale|duplicate|too slow|bloat|repeat(?:ed)?|never|still\s+(?:broken|failing|red|stuck|orange|missing|here|there|not|slow|shows?|happening|don'?t|dont)|why\s+(?:did|is|was|are|still|not|didn'?t|wasn'?t|isn'?t|can'?t\s+you)|stop\s+(?:using|doing|running|spawning|sending|creating|looping|retrying|editing|touching)|don'?t\s+(?!know\b|mind\b|we\b|need\s+to\b))\b/iu;
const ASSISTANT_HANDOFF_RE =
  /📦\s*\[|https:\/\/diffshub\.com\/[^\s)]+\/commit\/[0-9a-f]+|\(\[?[0-9a-f]{7,40}\]?\(<https:\/\/github\.com\/[^\s>]+\/commit\/[0-9a-f]+>\)\)/u;
const HARNESS_PREFIX_ONLY_RE = /^\/(?:plan|default|fast)\s*$/iu;
const HARNESS_BLOCK_RE =
  /<(t3_code_instructions|SYSTEM_MESSAGE|t3_context|assistant_citations|runtime_info|ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|system-reminder|task-notification|CONTEXT_SUMMARY)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gu;
const SUBAGENT_TRANSCRIPT_HEAD_RE =
  /Act as the (?:implementation|research|review|design|test|general) sub-agent for this task\.|You are an ephemeral (?:aswap|operator|pinned-\w+) |Read (?:and (?:follow|execute) )?`?\/[^\s`]+\/(?:docs\/plans\/artifacts|pstack\/skills\/poteto-mode|providers\/antigravity)\//u;
const TRANSPORT_PROMPT_KEYS = new Set(['inbox:update', 'operator:slot-free', 't3:context-handoff', 't3:delegated-task-result']);

const AUTO_KEY_RULES = [
  [/^Continue where you left off\.\s+Your last turn was cut short/iu, () => 't3:auto-resume'],
  [/^SLOT_FREE\b/iu, () => 'operator:slot-free'],
  [/^INBOX_UPDATE\b/iu, () => 'inbox:update'],
  [/^FRICTION \[([^\]]+)\]/iu, (m) => `operator:friction(${m[1].toLowerCase()})`],
  [/^FRICTION \[/iu, () => 'operator:friction(general)'],
  [/^You are an ephemeral (?:operator|pinned-\w+) rollover helper/iu, () => 'aswap:roll-daemon'],
  [/^You are an ephemeral aswap failover helper/iu, () => 'aswap:failover'],
  [/^Operator watchdog:/iu, () => 'aswap:operator-revive'],
  [/^Delegated task node:delegated-task:/iu, () => 't3:delegated-task-result'],
  [/^Execute CEO sprint card\b/iu, (_m, s) => { const c = s.match(/`([^`]+)`/u)?.[1]; return c ? `ceo:card(${c})` : 'ceo:card'; }],
  [/^Local CI found /iu, (_m, s) => { const st = s.match(/\bstep[s]?\s+`?([a-z0-9_-]+)`?/iu)?.[1]; return st ? `local-ci:fix(${st})` : 'local-ci:fix'; }],
  [/^Read [^\s]+\/\.agents\/skills\/operator\/SKILL\.md/iu, () => 'operator:watch-start'],
  [/^Read (?:and (?:follow|execute)\b[^/`]* )?`?\/[^\s`]+\/(?:docs\/plans\/artifacts|pstack\/skills\/poteto-mode|providers\/antigravity)\//iu, () => 'pstack:subagent-brief'],
  [/^Process (?:queued or )?code-drifted/iu, () => 'triage:drift-or-queue'],
  [/^Judge zbot friction/iu, () => 'zbot:friction-judge'],
  [/^Run `(verdict|triage|hygiene)\b([^`]*)`/iu, (m) => `auto:${m[1].toLowerCase()}`],
  [/\b((?:ceo|parity|ui-polish|video|substrate):[a-z0-9:_-]+)/iu, (m) => `dispatch:${m[1].toLowerCase()}`],
];

const OWNER_REPEAT_THEMES = [
  { re: /\b(?:did(?:n't| we)? miss|anything else|you sure all|still red|keep red|next \$retro|\$retro next|rebase then \$retro|are we #1)\b/iu, theme: 'manual-convergence-loop' },
  { re: /\b(?:no-prose|improve the gate|gates? for|slow down dev|for each landing|seconds\b.*\bminutes)\b/iu, theme: 'gate-not-prose-fast-land' },
  { correctionOnly: true, re: /\b(?:not my taste|be delusional|keep it simple|too verbose|monkeypatch)\b/iu, theme: 'taste-and-simplicity-pushback' },
  { re: /\b(?:got stuck|logged out|keychain|fix for next time)\b/iu, theme: 'recurring-ops-friction' },
];

const extractClaudeText = (content) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.filter((p) => p?.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('\n')
      : '';

export function cleanUserText(raw) {
  if (typeof raw !== 'string') return '';
  const hadHarness = /<(?:t3_code_instructions|SYSTEM_MESSAGE)\b/u.test(raw);
  const inner = raw.match(/<user_request>([\s\S]*?)<\/user_request>/u) ?? raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/u);
  const text = (inner ? inner[1] : raw)
    .replace(HARNESS_BLOCK_RE, '')
    .replace(/<\/?(?:USER_REQUEST|user_request)>/gu, '')
    .replace(/\[(?:Response|Thread|Image):(?:[^[\]]|\[[^\]]*\])*?;\s*ref=[^\]]+\]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  return hadHarness && HARNESS_PREFIX_ONLY_RE.test(text) ? '' : text;
}

export const classifyHumanPrompt = (text) => (!text ? 'empty' : TRIVIAL_REPLY_RE.test(text) ? 'approval' : CORRECTION_RE.test(text) ? 'correction' : 'request');
export const classifyPrompt = (text) => (!text ? 'empty' : AUTO_PROMPT_RE.test(text) || ASSISTANT_HANDOFF_RE.test(text) ? 'automated' : classifyHumanPrompt(text));

export function automatedPromptKey(text) {
  let s = String(text ?? '').trim().replace(/^\[T3 Code:[^\]]*\]\s*/iu, '');
  if (/^Context handoff \(/iu.test(s)) return 't3:context-handoff';
  s = s.replace(/^Act as the (?:implementation|research|review|design|test|general) sub-agent for this task\.\s*/iu, '');
  for (const [re, toKey] of AUTO_KEY_RULES) {
    const m = s.match(re);
    if (m) return toKey(m, s);
  }
  return s.replace(/[0-9a-f]{7,40}/giu, '<sha>').replace(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/giu, '<uuid>').replace(/\d{4}-\d{2}-\d{2}T[0-9:.Z+-]+/gu, '<ts>').slice(0, 72);
}

function loadFullUserContents(sourceFile, neededSteps) {
  const map = new Map();
  if (!sourceFile || neededSteps.size === 0) return map;
  const fullPath = path.join(path.dirname(sourceFile), 'transcript_full.jsonl');
  if (!existsSync(fullPath)) return map;
  let fullText;
  try {
    const st = statSync(fullPath);
    if (!st.isFile() || st.size > MAX_FILE_BYTES * 4) return map;
    fullText = readFileSync(fullPath, 'utf-8');
  } catch {
    return map;
  }
  for (const line of fullText.split('\n')) {
    if (!line.includes('"USER_INPUT"')) continue;
    const row = parseJsonSafe(line);
    if (row && neededSteps.has(row.step_index) && typeof row.content === 'string') map.set(row.step_index, row.content);
  }
  return map;
}

function collectAssistantPrefixes(text, runtime, prefixes) {
  const needle = runtime === 'antigravity' ? '"PLANNER_RESPONSE"' : runtime === 'claude' ? '"type":"assistant"' : '"agent_message"';
  for (const line of text.split('\n')) {
    if (!line.includes(needle)) continue;
    const row = parseJsonSafe(line);
    if (!row) continue;
    const raw =
      runtime === 'antigravity' && row.type === 'PLANNER_RESPONSE'
        ? typeof row.content === 'string' ? row.content : ''
        : runtime === 'claude' && row.type === 'assistant'
          ? extractClaudeText(row.message?.content ?? row.content)
          : runtime === 'codex' && row.type === 'event_msg' && row.payload?.type === 'agent_message'
            ? String(row.payload.message ?? '')
            : '';
    const normalized = raw.replace(/\s+/gu, ' ').trim();
    if (normalized.length >= 50) prefixes.add(normalized.slice(0, 60));
  }
}

function threadIdForSourceFile(sourceFile, runtime) {
  if (!sourceFile) return runtime;
  if (runtime === 'antigravity') {
    const match = sourceFile.match(/\/brain\/([^/]+)\//u);
    if (match?.[1]) return `antigravity:${match[1]}`;
  }
  const stem = path.basename(sourceFile, path.extname(sourceFile));
  return `${runtime}:${stem && stem !== 'transcript' ? stem : path.basename(path.dirname(sourceFile))}`;
}

export function extractPromptsFromJsonl(text, { assistantPrefixes = null, includeAutomated = false, runtime, sinceMs, sourceFile } = {}) {
  const needle = runtime === 'antigravity' ? '"USER_INPUT"' : runtime === 'claude' ? '"type":"user"' : '"user_message"';
  const candidates = [];
  const truncatedSteps = new Set();
  let firstUserCandidate = null;
  for (const line of text.split('\n')) {
    if (!line.includes(needle)) continue;
    const row = parseJsonSafe(line);
    if (!row) continue;
    let raw = '';
    let ts = Number.NaN;
    let isTruncated = false;
    if (runtime === 'antigravity') {
      if (row.type !== 'USER_INPUT' || row.source !== 'USER_EXPLICIT' || ['assistant', 'model', 'system'].includes(row.role)) continue;
      raw = typeof row.content === 'string' ? row.content : '';
      ts = Date.parse(row.created_at ?? '');
      isTruncated = Array.isArray(row.truncated_fields) && row.truncated_fields.includes('content') && Number.isInteger(row.step_index);
    } else if (runtime === 'claude') {
      if (row.type !== 'user' || row.role === 'assistant' || row.message?.role === 'assistant' || row.isMeta || row.isCompactSummary) continue;
      raw = extractClaudeText(row.message?.content ?? row.content);
      ts = Date.parse(row.timestamp ?? '');
    } else if (runtime === 'codex') {
      if (row.type !== 'event_msg' || row.payload?.type !== 'user_message' || row.payload?.role === 'assistant') continue;
      raw = String(row.payload.message ?? '');
      ts = Date.parse(row.timestamp ?? '');
    }
    const candidate = { raw, stepIndex: row.step_index, ts };
    if (firstUserCandidate === null) {
      firstUserCandidate = candidate;
      if (isTruncated) truncatedSteps.add(row.step_index);
    }
    if (Number.isFinite(sinceMs) && Number.isFinite(ts) && ts < sinceMs) continue;
    if (isTruncated) truncatedSteps.add(row.step_index);
    candidates.push(candidate);
  }
  const fullByStep = runtime === 'antigravity' ? loadFullUserContents(sourceFile, truncatedSteps) : new Map();
  const out = [];
  for (const c of candidates) {
    const cleaned = cleanUserText(fullByStep.get(c.stepIndex) ?? c.raw);
    if (assistantPrefixes && cleaned.length >= 50 && assistantPrefixes.has(cleaned.slice(0, 60))) continue;
    const kind = classifyPrompt(cleaned);
    if (kind === 'empty' || (kind === 'automated' && !includeAutomated)) continue;
    out.push({
      at: Number.isFinite(c.ts) ? new Date(c.ts).toISOString() : null,
      kind,
      runtime,
      source: sourceFile ? path.basename(path.dirname(sourceFile)) : runtime,
      text: cleaned.slice(0, 260),
      thread: threadIdForSourceFile(sourceFile, runtime),
    });
  }
  return out;
}

function listRecentTranscripts(home, sinceMs) {
  const files = [];
  const push = (file, runtime) => {
    try {
      const st = statSync(file);
      if (st.isFile() && st.mtimeMs >= sinceMs) files.push({ file, mtimeMs: st.mtimeMs, runtime, size: st.size });
    } catch {}
  };
  const agyRoots = [path.join(home, '.gemini/antigravity/brain')];
  const t3Providers = path.join(home, '.t3/userdata/providers/antigravity');
  if (existsSync(t3Providers)) {
    for (const e of readdirSync(t3Providers, { withFileTypes: true })) {
      if (e.isDirectory()) agyRoots.push(path.join(t3Providers, e.name, 'antigravity-acp/brain'));
    }
  }
  for (const root of agyRoots) {
    if (!existsSync(root)) continue;
    for (const e of readdirSync(root, { withFileTypes: true })) {
      if (e.isDirectory()) push(path.join(root, e.name, '.system_generated/logs/transcript.jsonl'), 'antigravity');
    }
  }
  const claudeProjects = path.join(home, '.claude/projects');
  if (existsSync(claudeProjects)) {
    for (const proj of readdirSync(claudeProjects, { withFileTypes: true })) {
      if (!proj.isDirectory()) continue;
      const dir = path.join(claudeProjects, proj.name);
      for (const f of readdirSync(dir)) if (f.endsWith('.jsonl')) push(path.join(dir, f), 'claude');
    }
  }
  const codexSessions = path.join(home, '.codex/sessions');
  if (existsSync(codexSessions)) {
    const walk = (dir, depth = 0) => {
      if (depth > 4) return;
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, depth + 1);
        else if (e.name.endsWith('.jsonl')) push(full, 'codex');
      }
    };
    walk(codexSessions);
  }
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export function summarizeOwnerRepeatThemes(entries) {
  const buckets = new Map();
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry.kind !== 'correction' && entry.kind !== 'request') continue;
    const threadKey = entry.thread || (entry.source && entry.source !== 'logs' ? entry.source : `entry:${i}`);
    for (const { correctionOnly, re, theme } of OWNER_REPEAT_THEMES) {
      if ((correctionOnly && entry.kind !== 'correction') || !re.test(entry.text)) continue;
      const cur = buckets.get(theme) ?? { entryCount: 0, samples: [], theme, threads: new Set() };
      cur.entryCount += 1;
      cur.threads.add(threadKey);
      if (cur.samples.length < 3) cur.samples.push(entry.text.slice(0, 140));
      buckets.set(theme, cur);
    }
  }
  return [...buckets.values()]
    .map((b) => ({ count: b.threads.size, entryCount: b.entryCount, samples: b.samples, theme: b.theme }))
    .filter((b) => b.count >= 2)
    .sort((a, b) => b.count - a.count || b.entryCount - a.entryCount || a.theme.localeCompare(b.theme));
}

export function summarizeAutomatedPrompts(entries) {
  const clusters = new Map();
  let transportTotal = 0;
  const transportByKey = {};
  for (const e of entries) {
    const key = automatedPromptKey(e.text);
    if (TRANSPORT_PROMPT_KEYS.has(key)) {
      transportTotal += 1;
      transportByKey[key] = (transportByKey[key] ?? 0) + 1;
      continue;
    }
    const cur = clusters.get(key) ?? { count: 0, key, lastAt: null, sample: e.text.slice(0, 140), sources: new Set() };
    cur.count += 1;
    if (e.source) cur.sources.add(e.source);
    if (e.at && (!cur.lastAt || e.at > cur.lastAt)) cur.lastAt = e.at;
    clusters.set(key, cur);
  }
  const byTemplate = [...clusters.values()]
    .map((c) => ({ count: c.count, distinctSources: c.sources.size, key: c.key, lastAt: c.lastAt, sample: c.sample }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
  return {
    byTemplate: byTemplate.slice(0, 12),
    repeats: byTemplate.filter((c) => c.count >= 2).slice(0, 10),
    total: entries.length,
    transportByKey,
    transportTotal,
    uniqueTemplates: clusters.size,
  };
}

function readHeadUtf8(file, buf) {
  let fd;
  try {
    fd = openSync(file, 'r');
    return buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).toString('utf-8');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const sqlLiteral = (v) => `'${String(v).replace(/'/gu, "''")}'`;

function queryT3SqliteJson(dbPath, sql) {
  const res = spawnSync('sqlite3', ['-readonly', '-json', dbPath, sql], { encoding: 'utf-8', maxBuffer: 64 << 20, timeout: 15_000 });
  if (res.status !== 0 || res.error) return null;
  const raw = (res.stdout ?? '').trim();
  return raw ? parseJsonSafe(raw, null) : [];
}

function dedupePromptEntries(entries) {
  const deduped = [];
  const lastSeen = new Map();
  for (const entry of [...entries].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))) {
    const key = `${entry.kind}\0${(entry.text ?? '').toLowerCase().trim()}`;
    const ts = entry.at ? Date.parse(entry.at) : Number.NaN;
    const prevTs = lastSeen.get(key);
    if (Number.isFinite(ts) && Number.isFinite(prevTs) && Math.abs(prevTs - ts) <= 60_000) continue;
    if (Number.isFinite(ts)) lastSeen.set(key, ts);
    deduped.push(entry);
  }
  return deduped;
}

function buildPromptSummary(human, automated, extra) {
  const deduped = dedupePromptEntries(human);
  const counts = { approval: 0, correction: 0, request: 0 };
  for (const entry of deduped) counts[entry.kind] = (counts[entry.kind] ?? 0) + 1;
  return {
    automated: summarizeAutomatedPrompts(automated),
    counts,
    recentCorrections: deduped.filter((e) => e.kind === 'correction').slice(0, MAX_PROMPTS),
    recentRequests: deduped.filter((e) => e.kind === 'request').slice(0, 20),
    repeatThemes: summarizeOwnerRepeatThemes(deduped),
    ...extra(deduped),
  };
}

export function loadT3SqlitePrompts(targetRoot, { dbPath, sinceMs } = {}) {
  if (!dbPath || !existsSync(dbPath)) return null;
  const resolved = path.resolve(targetRoot);
  let realResolved = resolved;
  try { realResolved = realpathSync(resolved); } catch {}
  const rootIn = [...new Set([resolved, realResolved].map((p) => p.replace(/\/+$/u, '')))].map(sqlLiteral).join(', ');
  const projects = queryT3SqliteJson(dbPath, `SELECT project_id AS projectId FROM projection_projects WHERE deleted_at IS NULL AND rtrim(workspace_root, '/') IN (${rootIn});`);
  const projectIn = (Array.isArray(projects) ? projects : []).map((p) => p?.projectId).filter((id) => typeof id === 'string' && id).map(sqlLiteral).join(', ');
  if (!projectIn) return null;

  const sinceIso = Number.isFinite(sinceMs) ? new Date(sinceMs).toISOString() : '1970-01-01T00:00:00.000Z';
  const rows = queryT3SqliteJson(
    dbPath,
    `SELECT m.message_id AS messageId, m.thread_id AS threadId, m.created_at AS createdAt, t.default_provider AS provider,
      json_extract(m.payload_json, '$.createdBy') AS createdBy,
      json_extract(m.payload_json, '$.creationSource') AS creationSource,
      json_extract(m.payload_json, '$.notification.source.kind') AS notifKind,
      CASE WHEN json_extract(m.payload_json, '$.delegatedCompletion') IS NOT NULL THEN 1 ELSE 0 END AS hasDelegated,
      substr(COALESCE(json_extract(m.payload_json, '$.text'), ''), 1, 600) AS text
    FROM orchestration_v2_projection_threads t JOIN orchestration_v2_projection_messages m ON m.thread_id = t.thread_id
    WHERE t.project_id IN (${projectIn}) AND t.updated_at >= ${sqlLiteral(sinceIso)} AND m.role = 'user' AND m.created_at >= ${sqlLiteral(sinceIso)} AND json_valid(m.payload_json)
    ORDER BY m.created_at DESC;`
  );
  if (!Array.isArray(rows)) return null;

  const human = [];
  const automated = [];
  const seenIds = new Set();
  const threadIds = new Set();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    if (row.messageId) {
      if (seenIds.has(row.messageId)) continue;
      seenIds.add(row.messageId);
    }
    if (row.threadId) threadIds.add(row.threadId);
    const cleaned = cleanUserText(typeof row.text === 'string' ? row.text : '');
    if (!cleaned) continue;
    const base = {
      at: typeof row.createdAt === 'string' ? row.createdAt : null,
      creationSource: row.creationSource ?? null,
      messageId: row.messageId ?? null,
      runtime: row.provider ?? 't3',
      text: cleaned.slice(0, 260),
      thread: row.threadId ? `t3:${row.threadId}` : 't3',
    };
    if (row.createdBy === 'user' && (row.creationSource === 'web' || row.creationSource === 'mobile') && !row.notifKind && !row.hasDelegated) {
      const kind = classifyHumanPrompt(cleaned);
      if (kind !== 'empty') human.push({ ...base, kind, source: row.creationSource });
    } else {
      automated.push({ ...base, createdBy: row.createdBy ?? null, kind: 'automated', source: row.threadId ?? row.provider ?? 't3' });
    }
  }
  return buildPromptSummary(human, automated, (deduped) => ({
    matchedThreads: threadIds.size,
    source: 't3-sqlite',
    totalAutomatedMessages: automated.length,
    totalHumanMessages: deduped.length,
  }));
}

export function collectOwnerPrompts(targetRoot, { home = homedir(), sinceMs, t3DbPath } = {}) {
  const matcher = new RegExp(`(?:[/-]${escapeRegex(path.basename(targetRoot))})(?:[/\\\\"'\\s,.:;)]|$)`, 'u');
  const transcripts = listRecentTranscripts(home, sinceMs);
  const dbPath =
    t3DbPath !== undefined
      ? t3DbPath
      : process.env.RETRO_T3_DB ?? path.join(home === homedir() && process.env.T3CODE_HOME ? process.env.T3CODE_HOME : path.join(home, '.t3'), 'userdata', 'statev2.sqlite');
  const sqliteResult = loadT3SqlitePrompts(targetRoot, { dbPath, sinceMs });
  const usageFiles = [];
  const headBuf = Buffer.allocUnsafe(12_000);

  if (sqliteResult) {
    for (const { file, runtime, size } of transcripts) {
      if (!matcher.test(file)) {
        const head = readHeadUtf8(file, headBuf);
        if (head === null || !matcher.test(head)) continue;
      }
      usageFiles.push({ file, runtime, size });
    }
    return { ...sqliteResult, matchedFiles: [], matchedTranscripts: sqliteResult.matchedThreads, totalMatchedTranscripts: usageFiles.length, usageFiles };
  }

  const all = [];
  const automated = [];
  const matched = [];
  const assistantPrefixes = new Set();
  let humanScanned = 0;
  let autoScanned = 0;
  for (const { file, runtime, size } of transcripts) {
    const fileMatched = matcher.test(file);
    const needPrompts = size <= MAX_FILE_BYTES && (humanScanned < MAX_SCAN_FILES || autoScanned < MAX_SUBAGENT_SCAN_FILES);
    const head = !fileMatched || needPrompts ? readHeadUtf8(file, headBuf) : null;
    if ((!fileMatched || needPrompts) && head === null) continue;
    if (!fileMatched && !matcher.test(head)) continue;
    const usageEntry = { file, runtime, size };
    usageFiles.push(usageEntry);
    if (!needPrompts) continue;
    if (SUBAGENT_TRANSCRIPT_HEAD_RE.test(head)) {
      if (autoScanned >= MAX_SUBAGENT_SCAN_FILES) continue;
      autoScanned += 1;
    } else {
      if (humanScanned >= MAX_SCAN_FILES) continue;
      humanScanned += 1;
    }
    let text;
    try { text = readFileSync(file, 'utf-8'); } catch { continue; }
    usageEntry.text = text;
    matched.push({ file, runtime, text });
    collectAssistantPrefixes(text, runtime, assistantPrefixes);
  }
  for (const { file, runtime, text } of matched) {
    for (const entry of extractPromptsFromJsonl(text, { assistantPrefixes, includeAutomated: true, runtime, sinceMs, sourceFile: file })) {
      (entry.kind === 'automated' ? automated : all).push(entry);
    }
  }
  return buildPromptSummary(all, automated, () => ({
    matchedFiles: matched,
    matchedTranscripts: matched.length,
    source: 'transcripts-fallback',
    totalMatchedTranscripts: usageFiles.length,
    usageFiles,
  }));
}
