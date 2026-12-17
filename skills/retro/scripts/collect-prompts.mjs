import { spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { parseJsonSafe } from './collect-shared.mjs';

const MAX_PROMPTS = 40;
const MAX_SCAN_FILES = 160;
const MAX_SUBAGENT_SCAN_FILES = 160;
const MAX_FILE_BYTES = 16 * 1024 * 1024;

// Fallback-only prefix matcher when T3 statev2.sqlite is unavailable.
const AUTO_PROMPT_RE =
  /^(?:Run `(?:verdict|triage|hygiene)\b|Run (?:focused )?hygiene\b|Assign unowned census|Act as the (?:implementation|research|review|design|test|general) sub-agent|Local CI found |Read \/|SLOT_FREE\b|FRICTION \[|Fresh-context rollover|You are a read-only|You are an ephemeral |Process queued or code-drifted|Judge zbot friction|Manual beta:|Delegated task |Note:\s+Stop on this thread\b|Operator watchdog:|Continue where you left off\.\s+Your last turn was cut short|\[T3 Code:|<t3_code_instructions>|<SYSTEM_MESSAGE>|<task-notification>|Context handoff \()/iu;
const TRIVIAL_REPLY_RE =
  /^(?:go|ok|y|yes|no|n|sure|continue|proceed|done|thanks|thx|ok go|go all|yes go|looks good|lgtm|(?:ok\s+)?[/$]?retro(?:\s+\S+)?)[.!?]*$/iu;
const CORRECTION_RE =
  /\b(?:again|wrong|broken|stuck|miss(?:ed)?|fix|ouch|wtf|is that true|did you test|not working|not catching|not shared|fail(?:ed|ing)?|timeout|stale|duplicate|too slow|bloat|repeat(?:ed)?|never|still\s+(?:broken|failing|red|stuck|orange|missing|here|there|not|slow|shows?|happening|don'?t|dont)|why\s+(?:did|is|was|are|still|not|didn'?t|wasn'?t|isn'?t|can'?t\s+you)|stop\s+(?:using|doing|running|spawning|sending|creating|looping|retrying|editing|touching)|don'?t\s+(?!know\b|mind\b|we\b|need\s+to\b))\b/iu;
const ASSISTANT_HANDOFF_RE =
  /📦\s*\[|https:\/\/diffshub\.com\/[^\s)]+\/commit\/[0-9a-f]+|\(\[?[0-9a-f]{7,40}\]?\(<https:\/\/github\.com\/[^\s>]+\/commit\/[0-9a-f]+>\)\)/u;
const HARNESS_PREFIX_ONLY_RE = /^\/(?:plan|default|fast)\s*$/iu;

export function cleanUserText(raw) {
  if (typeof raw !== 'string') return '';
  const hadHarness = /<(?:t3_code_instructions|SYSTEM_MESSAGE)\b/u.test(raw);
  const lower = raw.match(/<user_request>([\s\S]*?)<\/user_request>/u);
  const upper = raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/u);
  let text = lower ? lower[1] : upper ? upper[1] : raw;
  text = text
    .replace(/<t3_code_instructions>[\s\S]*?(?:<\/t3_code_instructions>|$)/gu, '')
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?(?:<\/SYSTEM_MESSAGE>|$)/gu, '')
    .replace(/<t3_context[^>]*>[\s\S]*?(?:<\/t3_context>|$)/gu, '')
    .replace(/<assistant_citations\b[^>]*>[\s\S]*?(?:<\/assistant_citations>|$)/gu, '')
    .replace(/<runtime_info>[\s\S]*?(?:<\/runtime_info>|$)/gu, '')
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?(?:<\/ADDITIONAL_METADATA>|$)/gu, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?(?:<\/USER_SETTINGS_CHANGE>|$)/gu, '')
    .replace(/<system-reminder>[\s\S]*?(?:<\/system-reminder>|$)/gu, '')
    .replace(/<task-notification>[\s\S]*?(?:<\/task-notification>|$)/gu, '')
    .replace(/<CONTEXT_SUMMARY>[\s\S]*?(?:<\/CONTEXT_SUMMARY>|$)/gu, '')
    .replace(/<\/?(?:USER_REQUEST|user_request)>/gu, '')
    .replace(/\[(?:Response|Thread|Image):(?:[^[\]]|\[[^\]]*\])*?;\s*ref=[^\]]+\]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  if (hadHarness && HARNESS_PREFIX_ONLY_RE.test(text)) return '';
  return text;
}

export function classifyHumanPrompt(text) {
  if (!text) return 'empty';
  if (TRIVIAL_REPLY_RE.test(text)) return 'approval';
  if (CORRECTION_RE.test(text)) return 'correction';
  return 'request';
}

export function classifyPrompt(text) {
  if (!text) return 'empty';
  if (AUTO_PROMPT_RE.test(text)) return 'automated';
  if (ASSISTANT_HANDOFF_RE.test(text)) return 'automated';
  return classifyHumanPrompt(text);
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
    if (!line || !line.includes('"USER_INPUT"')) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (neededSteps.has(row.step_index) && typeof row.content === 'string') {
      map.set(row.step_index, row.content);
    }
  }
  return map;
}

function collectAssistantPrefixes(text, runtime, prefixes) {
  for (const line of text.split('\n')) {
    if (!line) continue;
    if (runtime === 'antigravity' && !line.includes('"PLANNER_RESPONSE"')) continue;
    if (runtime === 'claude' && !line.includes('"type":"assistant"')) continue;
    if (runtime === 'codex' && !line.includes('"agent_message"')) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    let raw = '';
    if (runtime === 'antigravity' && row.type === 'PLANNER_RESPONSE') {
      raw = typeof row.content === 'string' ? row.content : '';
    } else if (runtime === 'claude' && row.type === 'assistant') {
      const content = row.message?.content ?? row.content;
      raw =
        typeof content === 'string'
          ? content
          : Array.isArray(content)
            ? content
                .filter((p) => p?.type === 'text' && typeof p.text === 'string')
                .map((p) => p.text)
                .join('\n')
            : '';
    } else if (runtime === 'codex' && row.type === 'event_msg' && row.payload?.type === 'agent_message') {
      raw = String(row.payload.message ?? '');
    }
    const normalized = raw.replace(/\s+/gu, ' ').trim();
    if (normalized.length >= 50) prefixes.add(normalized.slice(0, 60));
  }
}

export function automatedPromptKey(text) {
  let s = String(text ?? '')
    .trim()
    .replace(/^\[T3 Code:[^\]]*\]\s*/iu, '');
  if (/^Context handoff \(/iu.test(s)) return 't3:context-handoff';
  s = s.replace(
    /^Act as the (?:implementation|research|review|design|test|general) sub-agent for this task\.\s*/iu,
    ''
  );
  if (/^Continue where you left off\.\s+Your last turn was cut short/iu.test(s)) return 't3:auto-resume';
  if (/^SLOT_FREE\b/iu.test(s)) return 'operator:slot-free';
  if (/^INBOX_UPDATE\b/iu.test(s)) return 'inbox:update';
  if (/^FRICTION \[/iu.test(s)) {
    const tag = s.match(/^FRICTION \[([^\]]+)\]/iu)?.[1] ?? 'general';
    return `operator:friction(${tag.toLowerCase()})`;
  }
  if (/^You are an ephemeral (?:operator|pinned-\w+) rollover helper/iu.test(s)) return 'aswap:roll-daemon';
  if (/^You are an ephemeral aswap failover helper/iu.test(s)) return 'aswap:failover';
  if (/^Operator watchdog:/iu.test(s)) return 'aswap:operator-revive';
  if (/^Delegated task node:delegated-task:/iu.test(s)) return 't3:delegated-task-result';
  if (/^Execute CEO sprint card\b/iu.test(s)) {
    const card = s.match(/`([^`]+)`/u)?.[1];
    return card ? `ceo:card(${card})` : 'ceo:card';
  }
  if (/^Local CI found /iu.test(s)) {
    const step = s.match(/\bstep[s]?\s+`?([a-z0-9_-]+)`?/iu)?.[1];
    return step ? `local-ci:fix(${step})` : 'local-ci:fix';
  }
  if (/^Read [^\s]+\/\.agents\/skills\/operator\/SKILL\.md/iu.test(s)) return 'operator:watch-start';
  if (/^Read (?:and (?:follow|execute)\b[^/`]* )?`?\/[^\s`]+\/(?:docs\/plans\/artifacts|pstack\/skills\/poteto-mode|providers\/antigravity)\//iu.test(s)) {
    return 'pstack:subagent-brief';
  }
  if (/^Process (?:queued or )?code-drifted/iu.test(s)) return 'triage:drift-or-queue';
  if (/^Judge zbot friction/iu.test(s)) return 'zbot:friction-judge';
  const skillRun = s.match(/^Run `(verdict|triage|hygiene)\b([^`]*)`/iu);
  if (skillRun) return `auto:${skillRun[1].toLowerCase()}`;
  const card = s.match(/\b((?:ceo|parity|ui-polish|video|substrate):[a-z0-9:_-]+)/iu);
  if (card) return `dispatch:${card[1].toLowerCase()}`;
  return s
    .replace(/[0-9a-f]{7,40}/giu, '<sha>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/giu, '<uuid>')
    .replace(/\d{4}-\d{2}-\d{2}T[0-9:.Z+-]+/gu, '<ts>')
    .slice(0, 72);
}

function threadIdForSourceFile(sourceFile, runtime) {
  if (!sourceFile) return runtime;
  if (runtime === 'antigravity') {
    const match = sourceFile.match(/\/brain\/([^/]+)\//u);
    if (match?.[1]) return `antigravity:${match[1]}`;
  }
  const stem = path.basename(sourceFile, path.extname(sourceFile));
  if (stem && stem !== 'transcript') return `${runtime}:${stem}`;
  return `${runtime}:${path.basename(path.dirname(sourceFile))}`;
}

export function extractPromptsFromJsonl(
  text,
  { assistantPrefixes = null, includeAutomated = false, runtime, sinceMs, sourceFile } = {}
) {
  const candidates = [];
  const truncatedSteps = new Set();
  let firstUserCandidate = null;
  for (const line of text.split('\n')) {
    if (!line) continue;
    if (runtime === 'antigravity' && !line.includes('"USER_INPUT"')) continue;
    if (runtime === 'claude' && !line.includes('"type":"user"')) continue;
    if (runtime === 'codex' && !line.includes('"user_message"')) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }

    let raw = '';
    let ts = Number.NaN;
    let isTruncated = false;
    if (runtime === 'antigravity') {
      if (
        row.type !== 'USER_INPUT' ||
        row.source !== 'USER_EXPLICIT' ||
        row.role === 'assistant' ||
        row.role === 'model' ||
        row.role === 'system'
      ) {
        continue;
      }
      raw = typeof row.content === 'string' ? row.content : '';
      ts = Date.parse(row.created_at ?? '');
      isTruncated =
        Array.isArray(row.truncated_fields) &&
        row.truncated_fields.includes('content') &&
        Number.isInteger(row.step_index);
    } else if (runtime === 'claude') {
      if (
        row.type !== 'user' ||
        row.role === 'assistant' ||
        row.message?.role === 'assistant' ||
        row.isMeta ||
        row.isCompactSummary
      ) {
        continue;
      }
      const content = row.message?.content ?? row.content;
      raw =
        typeof content === 'string'
          ? content
          : Array.isArray(content)
            ? content
                .filter((p) => p?.type === 'text' && typeof p.text === 'string')
                .map((p) => p.text)
                .join('\n')
            : '';
      ts = Date.parse(row.timestamp ?? '');
    } else if (runtime === 'codex') {
      if (
        row.type !== 'event_msg' ||
        row.payload?.type !== 'user_message' ||
        row.payload?.role === 'assistant'
      ) {
        continue;
      }
      raw = String(row.payload.message ?? '');
      ts = Date.parse(row.timestamp ?? '');
    }

    const candidate = { raw, stepIndex: row.step_index, ts };
    if (firstUserCandidate === null) {
      firstUserCandidate = candidate;
      if (isTruncated) truncatedSteps.add(row.step_index);
    }
    if (Number.isFinite(sinceMs) && Number.isFinite(ts) && ts < sinceMs) {
      continue;
    }
    if (isTruncated) truncatedSteps.add(row.step_index);
    candidates.push(candidate);
  }

  const fullByStep = runtime === 'antigravity' ? loadFullUserContents(sourceFile, truncatedSteps) : new Map();
  const out = [];
  for (const candidate of candidates) {
    const raw = fullByStep.get(candidate.stepIndex) ?? candidate.raw;
    const cleaned = cleanUserText(raw);
    if (assistantPrefixes && cleaned.length >= 50 && assistantPrefixes.has(cleaned.slice(0, 60))) {
      continue;
    }
    const kind = !cleaned ? 'empty' : classifyPrompt(cleaned);
    if (kind === 'empty') continue;
    if (kind === 'automated' && !includeAutomated) continue;
    out.push({
      at: Number.isFinite(candidate.ts) ? new Date(candidate.ts).toISOString() : null,
      kind,
      runtime,
      source: sourceFile ? path.basename(path.dirname(sourceFile)) : runtime,
      text: cleaned.slice(0, 260),
      thread: threadIdForSourceFile(sourceFile, runtime),
    });
  }
  return out;
}

const listRecentTranscripts = (home, sinceMs) => {
  const files = [];
  const push = (file, runtime) => {
    try {
      const st = statSync(file);
      if (st.isFile() && st.mtimeMs >= sinceMs) {
        files.push({ file, mtimeMs: st.mtimeMs, runtime, size: st.size });
      }
    } catch {
      // Skip unreadable or vanished transcript files.
    }
  };

  const agyRoots = [path.join(home, '.gemini/antigravity/brain')];
  const t3Providers = path.join(home, '.t3/userdata/providers/antigravity');
  if (existsSync(t3Providers)) {
    for (const e of readdirSync(t3Providers, { withFileTypes: true })) {
      if (e.isDirectory()) {
        agyRoots.push(path.join(t3Providers, e.name, 'antigravity-acp/brain'));
      }
    }
  }
  for (const root of agyRoots) {
    if (!existsSync(root)) continue;
    for (const e of readdirSync(root, { withFileTypes: true })) {
      if (e.isDirectory()) {
        push(path.join(root, e.name, '.system_generated/logs/transcript.jsonl'), 'antigravity');
      }
    }
  }

  const claudeProjects = path.join(home, '.claude/projects');
  if (existsSync(claudeProjects)) {
    for (const proj of readdirSync(claudeProjects, { withFileTypes: true })) {
      if (!proj.isDirectory()) continue;
      const dir = path.join(claudeProjects, proj.name);
      for (const f of readdirSync(dir)) {
        if (f.endsWith('.jsonl')) push(path.join(dir, f), 'claude');
      }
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
};

// Fallback-only head matcher when T3 statev2.sqlite is unavailable.
const SUBAGENT_TRANSCRIPT_HEAD_RE =
  /Act as the (?:implementation|research|review|design|test|general) sub-agent for this task\.|You are an ephemeral (?:aswap|operator|pinned-\w+) |Read (?:and (?:follow|execute) )?`?\/[^\s`]+\/(?:docs\/plans\/artifacts|pstack\/skills\/poteto-mode|providers\/antigravity)\//u;

const OWNER_REPEAT_THEMES = [
  {
    re: /\b(?:did(?:n't| we)? miss|anything else|you sure all|still red|keep red|next \$retro|\$retro next|rebase then \$retro|are we #1)\b/iu,
    theme: 'manual-convergence-loop',
  },
  {
    re: /\b(?:no-prose|improve the gate|gates? for|slow down dev|for each landing|seconds\b.*\bminutes)\b/iu,
    theme: 'gate-not-prose-fast-land',
  },
  {
    correctionOnly: true,
    re: /\b(?:not my taste|be delusional|keep it simple|too verbose|monkeypatch)\b/iu,
    theme: 'taste-and-simplicity-pushback',
  },
  {
    re: /\b(?:got stuck|logged out|keychain|fix for next time)\b/iu,
    theme: 'recurring-ops-friction',
  },
];

export function summarizeOwnerRepeatThemes(entries) {
  const buckets = new Map();
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry.kind !== 'correction' && entry.kind !== 'request') continue;
    const threadKey = entry.thread || (entry.source && entry.source !== 'logs' ? entry.source : `entry:${i}`);
    for (const { correctionOnly, re, theme } of OWNER_REPEAT_THEMES) {
      if (correctionOnly && entry.kind !== 'correction') continue;
      if (!re.test(entry.text)) continue;
      const cur = buckets.get(theme) ?? { entryCount: 0, samples: [], theme, threads: new Set() };
      cur.entryCount += 1;
      cur.threads.add(threadKey);
      if (cur.samples.length < 3) cur.samples.push(entry.text.slice(0, 140));
      buckets.set(theme, cur);
    }
  }
  return [...buckets.values()]
    .map((b) => ({
      count: b.threads.size,
      entryCount: b.entryCount,
      samples: b.samples,
      theme: b.theme,
    }))
    .filter((b) => b.count >= 2)
    .sort((a, b) => b.count - a.count || b.entryCount - a.entryCount || a.theme.localeCompare(b.theme));
}

const TRANSPORT_PROMPT_KEYS = new Set([
  'inbox:update',
  'operator:slot-free',
  't3:context-handoff',
  't3:delegated-task-result',
]);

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
    const n = readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).toString('utf-8');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const sqlLiteral = (value) => `'${String(value).replace(/'/gu, "''")}'`;

function resolveT3SqlitePath({ home = homedir(), t3DbPath } = {}) {
  if (t3DbPath !== undefined) return t3DbPath;
  if (process.env.RETRO_T3_DB) return process.env.RETRO_T3_DB;
  const t3Home =
    home === homedir() && process.env.T3CODE_HOME
      ? process.env.T3CODE_HOME
      : path.join(home, '.t3');
  return path.join(t3Home, 'userdata', 'statev2.sqlite');
}

function queryT3SqliteJson(dbPath, sql) {
  const res = spawnSync('sqlite3', ['-readonly', '-json', dbPath, sql], {
    encoding: 'utf-8',
    maxBuffer: 64 << 20,
    timeout: 15_000,
  });
  if (res.status !== 0 || res.error) return null;
  const raw = (res.stdout ?? '').trim();
  if (!raw) return [];
  return parseJsonSafe(raw, null);
}

const isHumanT3MessageRow = (row) =>
  row?.createdBy === 'user' &&
  (row.creationSource === 'web' || row.creationSource === 'mobile') &&
  !row.notifKind &&
  !row.hasDelegated;

function dedupePromptEntries(entries) {
  const sorted = [...entries].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  const deduped = [];
  const lastSeenByKey = new Map();
  for (const entry of sorted) {
    const key = `${entry.kind}\0${(entry.text ?? '').toLowerCase().trim()}`;
    const ts = entry.at ? Date.parse(entry.at) : Number.NaN;
    const prevTs = lastSeenByKey.get(key);
    if (Number.isFinite(ts) && Number.isFinite(prevTs) && Math.abs(prevTs - ts) <= 60_000) {
      continue;
    }
    if (Number.isFinite(ts)) lastSeenByKey.set(key, ts);
    deduped.push(entry);
  }
  return deduped;
}

export function loadT3SqlitePrompts(targetRoot, { dbPath, sinceMs } = {}) {
  if (!dbPath || !existsSync(dbPath)) return null;
  const resolved = path.resolve(targetRoot);
  let realResolved = resolved;
  try {
    realResolved = realpathSync(resolved);
  } catch {
    // Keep resolved path when targetRoot cannot be realpathed.
  }
  const rootCandidates = [...new Set([resolved, realResolved].map((p) => p.replace(/\/+$/u, '')))];
  const rootIn = rootCandidates.map(sqlLiteral).join(', ');
  const projects = queryT3SqliteJson(
    dbPath,
    `SELECT project_id AS projectId
     FROM projection_projects
     WHERE deleted_at IS NULL
       AND rtrim(workspace_root, '/') IN (${rootIn});`
  );
  if (!Array.isArray(projects) || projects.length === 0) return null;

  const projectIn = projects
    .map((p) => p?.projectId)
    .filter((id) => typeof id === 'string' && id.length > 0)
    .map(sqlLiteral)
    .join(', ');
  if (!projectIn) return null;

  const sinceIso = Number.isFinite(sinceMs)
    ? new Date(sinceMs).toISOString()
    : '1970-01-01T00:00:00.000Z';
  const rows = queryT3SqliteJson(
    dbPath,
    `SELECT
       m.message_id AS messageId,
       m.thread_id AS threadId,
       m.created_at AS createdAt,
       t.default_provider AS provider,
       json_extract(m.payload_json, '$.createdBy') AS createdBy,
       json_extract(m.payload_json, '$.creationSource') AS creationSource,
       json_extract(m.payload_json, '$.notification.source.kind') AS notifKind,
       CASE WHEN json_extract(m.payload_json, '$.delegatedCompletion') IS NOT NULL THEN 1 ELSE 0 END AS hasDelegated,
       substr(COALESCE(json_extract(m.payload_json, '$.text'), ''), 1, 600) AS text
     FROM orchestration_v2_projection_threads t
     JOIN orchestration_v2_projection_messages m ON m.thread_id = t.thread_id
     WHERE t.project_id IN (${projectIn})
       AND t.updated_at >= ${sqlLiteral(sinceIso)}
       AND m.role = 'user'
       AND m.created_at >= ${sqlLiteral(sinceIso)}
       AND json_valid(m.payload_json)
     ORDER BY m.created_at DESC;`
  );
  if (!Array.isArray(rows)) return null;

  const human = [];
  const automated = [];
  const seenMessageIds = new Set();
  const threadIds = new Set();

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    if (row.messageId) {
      if (seenMessageIds.has(row.messageId)) continue;
      seenMessageIds.add(row.messageId);
    }
    if (row.threadId) threadIds.add(row.threadId);
    const cleaned = cleanUserText(typeof row.text === 'string' ? row.text : '');
    if (!cleaned) continue;
    const at = typeof row.createdAt === 'string' ? row.createdAt : null;
    const thread = row.threadId ? `t3:${row.threadId}` : 't3';
    if (isHumanT3MessageRow(row)) {
      const kind = classifyHumanPrompt(cleaned);
      if (kind === 'empty') continue;
      human.push({
        at,
        creationSource: row.creationSource,
        kind,
        messageId: row.messageId ?? null,
        runtime: row.provider ?? 't3',
        source: row.creationSource,
        text: cleaned.slice(0, 260),
        thread,
      });
    } else {
      automated.push({
        at,
        createdBy: row.createdBy ?? null,
        creationSource: row.creationSource ?? null,
        kind: 'automated',
        messageId: row.messageId ?? null,
        runtime: row.provider ?? 't3',
        source: row.threadId ?? row.provider ?? 't3',
        text: cleaned.slice(0, 260),
        thread,
      });
    }
  }

  const deduped = dedupePromptEntries(human);
  const counts = { approval: 0, correction: 0, request: 0 };
  for (const entry of deduped) counts[entry.kind] = (counts[entry.kind] ?? 0) + 1;
  return {
    automated: summarizeAutomatedPrompts(automated),
    counts,
    matchedThreads: threadIds.size,
    recentCorrections: deduped.filter((e) => e.kind === 'correction').slice(0, MAX_PROMPTS),
    recentRequests: deduped.filter((e) => e.kind === 'request').slice(0, 20),
    repeatThemes: summarizeOwnerRepeatThemes(deduped),
    source: 't3-sqlite',
    totalAutomatedMessages: automated.length,
    totalHumanMessages: deduped.length,
  };
}

export function collectOwnerPrompts(targetRoot, { home = homedir(), sinceMs, t3DbPath } = {}) {
  const repoName = path.basename(targetRoot);
  const esc = repoName.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const matcher = new RegExp(`(?:[/-]${esc})(?:[/\\\\"'\\s,.:;)]|$)`, 'u');
  const transcripts = listRecentTranscripts(home, sinceMs);
  const sqliteResult = loadT3SqlitePrompts(targetRoot, {
    dbPath: resolveT3SqlitePath({ home, t3DbPath }),
    sinceMs,
  });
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
    return {
      ...sqliteResult,
      matchedFiles: [],
      matchedTranscripts: sqliteResult.matchedThreads,
      totalMatchedTranscripts: usageFiles.length,
      usageFiles,
    };
  }

  const all = [];
  const automated = [];
  const matched = [];
  const assistantPrefixes = new Set();

  let humanScanned = 0;
  let autoScanned = 0;

  for (const { file, runtime, size } of transcripts) {
    const fileMatched = matcher.test(file);
    const needPrompts =
      size <= MAX_FILE_BYTES &&
      (humanScanned < MAX_SCAN_FILES || autoScanned < MAX_SUBAGENT_SCAN_FILES);
    let head = null;
    if (!fileMatched || needPrompts) {
      head = readHeadUtf8(file, headBuf);
      if (head === null) continue;
    }
    if (!fileMatched && !matcher.test(head)) continue;

    const usageEntry = { file, runtime, size };
    usageFiles.push(usageEntry);

    if (!needPrompts) continue;
    const isSubagent = SUBAGENT_TRANSCRIPT_HEAD_RE.test(head);
    if (isSubagent) {
      if (autoScanned >= MAX_SUBAGENT_SCAN_FILES) continue;
      autoScanned += 1;
    } else {
      if (humanScanned >= MAX_SCAN_FILES) continue;
      humanScanned += 1;
    }
    let text;
    try {
      text = readFileSync(file, 'utf-8');
    } catch {
      continue;
    }
    usageEntry.text = text;
    matched.push({ file, runtime, text });
    collectAssistantPrefixes(text, runtime, assistantPrefixes);
  }

  for (const { file, runtime, text } of matched) {
    for (const entry of extractPromptsFromJsonl(text, {
      assistantPrefixes,
      includeAutomated: true,
      runtime,
      sinceMs,
      sourceFile: file,
    })) {
      if (entry.kind === 'automated') automated.push(entry);
      else all.push(entry);
    }
  }

  const deduped = dedupePromptEntries(all);
  const counts = { approval: 0, correction: 0, request: 0 };
  for (const entry of deduped) counts[entry.kind] = (counts[entry.kind] ?? 0) + 1;
  return {
    automated: summarizeAutomatedPrompts(automated),
    counts,
    matchedFiles: matched,
    matchedTranscripts: matched.length,
    recentCorrections: deduped.filter((e) => e.kind === 'correction').slice(0, MAX_PROMPTS),
    recentRequests: deduped.filter((e) => e.kind === 'request').slice(0, 20),
    repeatThemes: summarizeOwnerRepeatThemes(deduped),
    source: 'transcripts-fallback',
    totalMatchedTranscripts: usageFiles.length,
    usageFiles,
  };
}
