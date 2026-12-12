#!/usr/bin/env node
// Deterministic telemetry collector for the out-of-the-loop /retro skill.
// Gathers owner prompts/corrections, git/queue yield, cross-repo launchd glue,
// step timings, and sibling ustack scanner summaries in one JSON payload.

import { execFileSync, spawnSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  collectImpossibleList,
  readRetroHistory,
  recordRetroRun,
  snapshotMetrics,
  summarizeRetroHistory,
} from './history.mjs';
import { collectProductSignals } from './product.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILLS_ROOT = path.resolve(HERE, '../..');
const DEFAULT_DAYS = 7;
const MAX_PROMPTS = 40;
const MAX_SCAN_FILES = 160;
const MAX_SUBAGENT_SCAN_FILES = 160;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const STREAM_CHUNK_BYTES = 512 * 1024;
const MAX_STREAM_LINE_BYTES = 32 * 1024 * 1024;
const CMD_TIMEOUT_MS = 20_000;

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

const runCmd = (cmd, args, { cwd, env, timeout = CMD_TIMEOUT_MS } = {}) => {
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf-8',
    ...(env ? { env } : {}),
    maxBuffer: 16 << 20,
    timeout,
  });
  return { error: res.error?.code || res.error?.message || null, ok: res.status === 0 && !res.error, stderr: (res.stderr ?? '').trim(), stdout: (res.stdout ?? '').trim(), timedOut: res.error?.code === 'ETIMEDOUT' };
};

const readJsonSafe = (file, fallback = null) => {
  if (!existsSync(file)) return fallback;
  try { return JSON.parse(readFileSync(file, 'utf-8')); } catch { return fallback; }
};

const parseJsonSafe = (text, fallback = null) => {
  try { return JSON.parse(text); } catch { return fallback; }
};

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

const numOrZero = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

const USAGE_LINE_NEEDLES = {
  antigravity: '"PLANNER_RESPONSE"',
  claude: '"usage"',
  codex: 'token_count',
};
const USAGE_LINE_NEEDLE_BUFS = {
  antigravity: Buffer.from(USAGE_LINE_NEEDLES.antigravity),
  claude: Buffer.from(USAGE_LINE_NEEDLES.claude),
  codex: Buffer.from(USAGE_LINE_NEEDLES.codex),
};

function createUsageAccumulator(runtime, sinceMs = Number.NaN) {
  let bestCodex = null;
  let codexTurns = 0;
  const byKey = new Map();
  let seq = 0;

  return {
    feedLine(line) {
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        return;
      }
      if (runtime === 'codex') {
        if (row.type !== 'event_msg' || row.payload?.type !== 'token_count') return;
        const ts = Date.parse(row.timestamp ?? '');
        if (Number.isFinite(sinceMs) && Number.isFinite(ts) && ts < sinceMs) return;
        const u = row.payload?.info?.total_token_usage;
        if (!u || typeof u !== 'object') return;
        const rawInput = numOrZero(u.input_tokens);
        const cached = numOrZero(u.cached_input_tokens);
        const cacheWrite = numOrZero(u.cache_write_input_tokens);
        const uncachedInput = Math.max(0, rawInput - cached - cacheWrite);
        const output = numOrZero(u.output_tokens);
        const curTotal = numOrZero(u.total_tokens) || rawInput + output;
        if (!bestCodex || curTotal >= bestCodex.totalTokens) {
          bestCodex = {
            cachedInputTokens: cached,
            cacheWriteTokens: cacheWrite,
            inputTokens: uncachedInput,
            outputTokens: output,
            reasoningTokens: numOrZero(u.reasoning_output_tokens),
            totalTokens: curTotal,
          };
        }
        codexTurns += 1;
      } else if (runtime === 'claude') {
        if (row.type !== 'assistant') return;
        const u = row.message?.usage;
        if (!u || typeof u !== 'object') return;
        const ts = Date.parse(row.timestamp ?? '');
        if (Number.isFinite(sinceMs) && Number.isFinite(ts) && ts < sinceMs) return;
        const key = row.message?.id || row.requestId || row.uuid || `seq:${seq++}`;
        const entry = {
          cachedInputTokens: numOrZero(u.cache_read_input_tokens),
          cacheWriteTokens: numOrZero(u.cache_creation_input_tokens),
          inputTokens: numOrZero(u.input_tokens),
          outputTokens: numOrZero(u.output_tokens),
          reasoningTokens: numOrZero(u.output_tokens_details?.thinking_tokens),
        };
        const prev = byKey.get(key);
        if (!prev || entry.outputTokens >= prev.outputTokens) {
          byKey.set(key, entry);
        }
      } else if (runtime === 'antigravity') {
        if (row.type !== 'PLANNER_RESPONSE') return;
        const ts = Date.parse(row.created_at ?? '');
        if (Number.isFinite(sinceMs) && Number.isFinite(ts) && ts < sinceMs) return;
        if (typeof row.input_tokens !== 'number' && typeof row.output_tokens !== 'number') {
          return;
        }
        const key = Number.isInteger(row.step_index) ? `step:${row.step_index}` : `seq:${seq++}`;
        byKey.set(key, {
          cachedInputTokens: numOrZero(row.cache_read_tokens),
          cacheWriteTokens: numOrZero(row.cache_write_tokens),
          inputTokens: numOrZero(row.input_tokens),
          outputTokens: numOrZero(row.output_tokens),
          reasoningTokens: numOrZero(row.thinking_tokens ?? row.reasoning_tokens),
        });
      }
    },
    finish() {
      let inputTokens = 0;
      let cachedInputTokens = 0;
      let cacheWriteTokens = 0;
      let outputTokens = 0;
      let reasoningTokens = 0;
      let totalTokens = 0;
      let turns = 0;
      let hasUsage = false;

      if (runtime === 'codex') {
        if (bestCodex) {
          hasUsage = true;
          turns = codexTurns;
          ({
            cachedInputTokens,
            cacheWriteTokens,
            inputTokens,
            outputTokens,
            reasoningTokens,
            totalTokens,
          } = bestCodex);
        }
      } else if (runtime === 'claude' || runtime === 'antigravity') {
        for (const u of byKey.values()) {
          hasUsage = true;
          turns += 1;
          inputTokens += u.inputTokens;
          cachedInputTokens += u.cachedInputTokens;
          cacheWriteTokens += u.cacheWriteTokens;
          outputTokens += u.outputTokens;
          reasoningTokens += u.reasoningTokens;
        }
        totalTokens = inputTokens + cachedInputTokens + cacheWriteTokens + outputTokens;
      }

      return {
        cachedInputTokens,
        cacheWriteTokens,
        hasUsage,
        inputTokens,
        outputTokens,
        reasoningTokens,
        runtime,
        totalTokens,
        turns,
        uncachedPlusOutputTokens: Math.max(0, totalTokens - cachedInputTokens),
      };
    },
  };
}

function scanFileMatchingLines(file, needleBuf, onLine, { chunkBuf, maxLineBytes = MAX_STREAM_LINE_BYTES } = {}) {
  const buf = chunkBuf ?? Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
  let fd;
  let truncated = false;
  try {
    fd = openSync(file, 'r');
    let carry = Buffer.alloc(0);
    let skippingLongLine = false;
    const overlap = Math.max(0, needleBuf.length - 1);
    while (true) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      let slice = buf.subarray(0, n);
      if (skippingLongLine) {
        const combined = carry.length > 0 ? Buffer.concat([carry, slice]) : slice;
        const firstNl = combined.indexOf(10);
        if (firstNl === -1) {
          if (combined.indexOf(needleBuf) !== -1) truncated = true;
          carry = overlap > 0 && combined.length > overlap
            ? Buffer.from(combined.subarray(combined.length - overlap))
            : Buffer.from(combined);
          continue;
        }
        if (combined.subarray(0, firstNl).indexOf(needleBuf) !== -1) truncated = true;
        skippingLongLine = false;
        carry = Buffer.alloc(0);
        slice = combined.subarray(firstNl + 1);
        if (slice.length === 0) continue;
      }
      const data = carry.length > 0 ? Buffer.concat([carry, slice]) : slice;
      const lastNl = data.lastIndexOf(10);
      if (lastNl === -1) {
        if (data.length > maxLineBytes) {
          if (data.indexOf(needleBuf) !== -1) truncated = true;
          skippingLongLine = true;
          carry = overlap > 0 ? Buffer.from(data.subarray(data.length - overlap)) : Buffer.alloc(0);
        } else {
          carry = Buffer.from(data);
        }
        continue;
      }
      const complete = data.subarray(0, lastNl);
      let searchPos = 0;
      while (searchPos < complete.length) {
        const hit = complete.indexOf(needleBuf, searchPos);
        if (hit === -1) break;
        const prevNl = complete.lastIndexOf(10, hit);
        const lineStart = prevNl === -1 ? 0 : prevNl + 1;
        const nextNl = complete.indexOf(10, hit);
        const lineEnd = nextNl === -1 ? complete.length : nextNl;
        onLine(complete.subarray(lineStart, lineEnd).toString('utf-8'));
        if (nextNl === -1) break;
        searchPos = nextNl + 1;
      }
      carry = lastNl + 1 < data.length ? Buffer.from(data.subarray(lastNl + 1)) : Buffer.alloc(0);
    }
    if (!skippingLongLine && carry.length > 0 && carry.indexOf(needleBuf) !== -1) {
      onLine(carry.toString('utf-8'));
    }
  } catch {
    return { readFailed: true, truncated };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return { readFailed: false, truncated };
}

/**
 * Extract idempotent per-session token usage from a transcript JSONL string.
 * Codex token_count is cumulative (take terminal/max counter once);
 * Claude assistant rows dedupe by message.id/requestId;
 * Antigravity PLANNER_RESPONSE rows dedupe by step_index.
 */
export function extractUsageFromJsonl(text, { runtime, sinceMs = Number.NaN } = {}) {
  const acc = createUsageAccumulator(runtime, sinceMs);
  const needle = USAGE_LINE_NEEDLES[runtime];
  if (needle && typeof text === 'string') {
    for (const line of text.split('\n')) {
      if (!line || !line.includes(needle)) continue;
      acc.feedLine(line);
    }
  }
  return acc.finish();
}

/** Stream-extract idempotent per-session token usage from any size JSONL file with bounded memory. */
export function extractUsageFromFile(
  file,
  { chunkBuf, maxLineBytes = MAX_STREAM_LINE_BYTES, runtime, sinceMs = Number.NaN } = {}
) {
  const acc = createUsageAccumulator(runtime, sinceMs);
  const needleBuf = USAGE_LINE_NEEDLE_BUFS[runtime];
  if (!needleBuf) {
    return { ...acc.finish(), readFailed: false, truncated: false };
  }
  const { readFailed, truncated } = scanFileMatchingLines(
    file,
    needleBuf,
    (line) => acc.feedLine(line),
    { chunkBuf, maxLineBytes }
  );
  return { ...acc.finish(), readFailed, truncated };
}

export function summarizeAgentUsage(
  matchedTranscripts,
  {
    commits = [],
    greenCommits = new Set(),
    retries = 0,
    sampled = false,
    sinceMs = Number.NaN,
    skippedOversizedFiles = 0,
  } = {}
) {
  const makeBucket = () => ({
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    sessionsScanned: 0,
    sessionsWithUsage: 0,
    totalTokens: 0,
    uncachedPlusOutputTokens: 0,
  });
  const providers = {
    antigravity: makeBucket(),
    claude: makeBucket(),
    codex: makeBucket(),
  };
  const landedSessionIds = new Set();
  for (const commit of commits) {
    if (!commit?.session) continue;
    landedSessionIds.add(commit.session);
  }

  let totalSkippedOversized = Math.max(0, Number(skippedOversizedFiles) || 0);
  const streamBuf = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);

  for (const item of matchedTranscripts) {
    const bucket = providers[item.runtime];
    if (!bucket) continue;
    bucket.sessionsScanned += 1;
    let u;
    if (typeof item.text === 'string') {
      u = extractUsageFromJsonl(item.text, { runtime: item.runtime, sinceMs });
    } else if (typeof item.file === 'string') {
      u = extractUsageFromFile(item.file, { chunkBuf: streamBuf, runtime: item.runtime, sinceMs });
      if (u.truncated || u.readFailed) totalSkippedOversized += 1;
    } else {
      continue;
    }
    if (!u.hasUsage) continue;
    bucket.sessionsWithUsage += 1;
    bucket.inputTokens += u.inputTokens;
    bucket.cachedInputTokens += u.cachedInputTokens;
    bucket.cacheWriteTokens += u.cacheWriteTokens;
    bucket.outputTokens += u.outputTokens;
    bucket.reasoningTokens += u.reasoningTokens;
    bucket.totalTokens += u.totalTokens;
    bucket.uncachedPlusOutputTokens += u.uncachedPlusOutputTokens;
  }

  const usageSampled = Boolean(sampled || totalSkippedOversized > 0);
  const totals = {
    cachedInputTokens: 0,
    cacheHitPct: null,
    cacheWriteTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    sessionsScanned: 0,
    sessionsWithUsage: 0,
    skippedOversizedFiles: totalSkippedOversized,
    totalTokens: 0,
    uncachedPlusOutputTokens: 0,
    usageSampled,
    usdSpend: null,
  };
  for (const p of Object.values(providers)) {
    totals.sessionsScanned += p.sessionsScanned;
    totals.sessionsWithUsage += p.sessionsWithUsage;
    totals.inputTokens += p.inputTokens;
    totals.cachedInputTokens += p.cachedInputTokens;
    totals.cacheWriteTokens += p.cacheWriteTokens;
    totals.outputTokens += p.outputTokens;
    totals.reasoningTokens += p.reasoningTokens;
    totals.totalTokens += p.totalTokens;
    totals.uncachedPlusOutputTokens += p.uncachedPlusOutputTokens;
  }
  const inputDenominator =
    totals.inputTokens + totals.cachedInputTokens + totals.cacheWriteTokens;
  if (inputDenominator > 0) {
    totals.cacheHitPct = Math.round((totals.cachedInputTokens * 1000) / inputDenominator) / 10;
  }

  const landedCommits = commits.length;
  const verifiedGreenCommits = commits.filter((c) => greenCommits.has(c.sha)).length;
  const unverifiedLandedCommits = landedCommits - verifiedGreenCommits;
  return {
    byProvider: providers,
    outcomes: {
      landedCommits,
      landedSessions: landedSessionIds.size,
      retries,
      tokensPerLandedCommit:
        !usageSampled && landedCommits > 0 && totals.totalTokens > 0
          ? Math.round(totals.totalTokens / landedCommits)
          : null,
      tokensPerVerifiedGreenCommit:
        !usageSampled && verifiedGreenCommits > 0 && totals.totalTokens > 0
          ? Math.round(totals.totalTokens / verifiedGreenCommits)
          : null,
      unverifiedLandedCommits,
      verifiedGreenCommits,
    },
    totals,
  };
}

function collectCommitOutcomes(targetRoot, days, localCiGreen) {
  const res = runCmd(
    'git',
    ['log', `--since=${days} days ago`, '--format=%H%x1f%b%x1e'],
    { cwd: targetRoot }
  );
  const commits = [];
  if (res.ok && res.stdout) {
    for (const record of res.stdout.split('\x1e')) {
      const trimmed = record.trim();
      if (!trimmed) continue;
      const [sha, body = ''] = trimmed.split('\x1f');
      if (!sha) continue;
      const sessionMatch = body.match(/^Session:\s*(.+)$/mu);
      commits.push({
        session: sessionMatch ? sessionMatch[1].trim() : null,
        sha: sha.trim(),
      });
    }
  }
  const greenCommits = new Set();
  if (localCiGreen && commits.length > 0) {
    const greenRes = runCmd(
      'git',
      ['rev-list', `--since=${days} days ago`, localCiGreen],
      { cwd: targetRoot }
    );
    if (greenRes.ok && greenRes.stdout) {
      for (const sha of greenRes.stdout.split('\n')) {
        if (sha.trim()) greenCommits.add(sha.trim());
      }
    }
  }
  return { commits, greenCommits };
}

export function summarizeGitLog(rawLog, rawNumstat = '') {
  const types = {};
  let total = 0;
  let reverts = 0;
  for (const line of rawLog.split('\n').filter(Boolean)) {
    total += 1;
    const subj = line.replace(/^[0-9a-f]+\s+/u, '');
    if (/^revert\b/iu.test(subj)) reverts += 1;
    const m = subj.match(/^([a-z]+)(?:\([^)]*\))?!?:/iu);
    const kind = m ? m[1].toLowerCase() : 'other';
    types[kind] = (types[kind] ?? 0) + 1;
  }

  const dirs = new Map();
  for (const line of rawNumstat.split('\n')) {
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const segs = parts[2].split('/');
    const area = segs.length >= 2 ? `${segs[0]}/${segs[1]}` : segs[0];
    dirs.set(area, (dirs.get(area) ?? 0) + 1);
  }
  const hotAreas = [...dirs.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([area, touches]) => ({ area, touches }));
  return { hotAreas, reverts, total, types };
}

const CHURN_NOISE_RE =
  /(?:^|\/)(?:__registry__|generated|public\/r|changelog|dist|build|\.next|node_modules)\/|(?:^|\/)docs\/plans\/|(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock)$/u;

export function collectLongWindowChurn(repoRoot, days = 30) {
  const counts = new Map();
  const scanRepo = (gitArgs, prefix = '') => {
    const res = runCmd(
      'git',
      [...gitArgs, 'log', `--since=${days} days ago`, '--no-merges', '--name-only', '--format='],
      { cwd: repoRoot }
    );
    if (!res.ok || !res.stdout) return;
    for (const raw of res.stdout.split('\n')) {
      const file = raw.trim();
      if (!file || CHURN_NOISE_RE.test(file)) continue;
      const key = prefix ? `${prefix}${file}` : file;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  };
  scanRepo([]);
  const privDir = path.join(repoRoot, '.git-private');
  if (existsSync(privDir)) {
    scanRepo(['--git-dir', privDir], '[private] ');
  }
  const log = runCmd(
    'git',
    ['log', `--since=${days} days ago`, '--no-merges', '--format=%h %s'],
    { cwd: repoRoot }
  );
  const summary = summarizeGitLog(log.stdout, '');
  const topChurnFiles = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 15)
    .map(([file, touches]) => ({ file, touches }));
  return {
    days,
    reverts: summary.reverts,
    topChurnFiles,
    total: summary.total,
    types: summary.types,
  };
}

function collectGitYield(repoRoot, days, lastRetroMs = null) {
  const log = runCmd('git', ['log', `--since=${days} days ago`, '--no-merges', '--format=%h %s'], { cwd: repoRoot });
  const stat = runCmd('git', ['log', `--since=${days} days ago`, '--no-merges', '--numstat', '--format='], { cwd: repoRoot });
  const wt = runCmd('git', ['worktree', 'list', '--porcelain'], { cwd: repoRoot });
  const worktrees = wt.ok
    ? wt.stdout.split('\n\n').filter(Boolean).map((block) => {
        const wtPath = block.match(/^worktree (.+)$/mu)?.[1] ?? '';
        return { missing: wtPath ? !existsSync(wtPath) : false, path: wtPath };
      })
    : [];
  let sinceLastRetro = null;
  if (Number.isFinite(lastRetroMs)) {
    const sinceIso = new Date(lastRetroMs).toISOString();
    const recentLog = runCmd(
      'git',
      ['log', `--since=${sinceIso}`, '--no-merges', '--format=%h %s'],
      { cwd: repoRoot }
    );
    const recentSummary = summarizeGitLog(recentLog.stdout, '');
    sinceLastRetro = {
      reverts: recentSummary.reverts,
      since: sinceIso,
      total: recentSummary.total,
      types: recentSummary.types,
    };
  }
  return {
    ...summarizeGitLog(log.stdout, stat.stdout),
    longWindow30d: collectLongWindowChurn(repoRoot, Math.max(30, days)),
    missingWorktrees: worktrees.filter((w) => w.missing).map((w) => w.path),
    ...(sinceLastRetro ? { sinceLastRetro } : {}),
    worktreeCount: worktrees.length,
  };
}

const CHECK_STEPS_MAX_BYTES = 16 * 1024 * 1024;

function stepRunMode(row) {
  if (row.worktree === 'local-ci' || row.run) return 'localCi';
  if (row.landing === true) return 'land';
  return 'dev';
}

function recordStepTiming(bucket, row) {
  const step = row.step ?? 'unknown';
  const mode = stepRunMode(row);
  const cur = bucket.byStep.get(step) ?? {
    byMode: { dev: { fails: 0, runs: 0, totalSec: 0 }, land: { fails: 0, runs: 0, totalSec: 0 }, localCi: { fails: 0, runs: 0, totalSec: 0 } },
    covered: 0,
    fails: 0,
    maxSec: 0,
    runs: 0,
    totalSec: 0,
  };
  if (row.covered) {
    cur.covered += 1;
    bucket.covered += 1;
    bucket.byStep.set(step, cur);
    return;
  }
  const sec = Number(row.seconds ?? 0) || 0;
  const failed = Number(row.exit ?? 0) !== 0;
  cur.runs += 1;
  cur.totalSec += sec;
  if (sec > cur.maxSec) cur.maxSec = sec;
  if (failed) cur.fails += 1;
  const m = cur.byMode[mode];
  m.runs += 1;
  m.totalSec += sec;
  if (failed) m.fails += 1;
  bucket.totalSec += sec;
  bucket.byMode[mode].runs += 1;
  bucket.byMode[mode].totalSec += sec;
  if (failed) bucket.byMode[mode].fails += 1;
  bucket.byStep.set(step, cur);
}

function makeTimingBucket() {
  return {
    byMode: {
      dev: { fails: 0, runs: 0, totalSec: 0 },
      land: { fails: 0, runs: 0, totalSec: 0 },
      localCi: { fails: 0, runs: 0, totalSec: 0 },
    },
    byStep: new Map(),
    covered: 0,
    totalSec: 0,
  };
}

function summarizeStepTimings(bucket) {
  let runs = 0;
  const rows = [];
  for (const [step, s] of bucket.byStep.entries()) {
    if (s.runs === 0) continue;
    runs += s.runs;
    rows.push({
      avgSec: Math.round((s.totalSec / s.runs) * 10) / 10,
      covered: s.covered,
      failRatePct: Math.round((s.fails / s.runs) * 1000) / 10,
      fails: s.fails,
      landFails: s.byMode.land.fails,
      landRuns: s.byMode.land.runs,
      landSec: Math.round(s.byMode.land.totalSec),
      localCiFails: s.byMode.localCi.fails,
      localCiRuns: s.byMode.localCi.runs,
      maxSec: Math.round(s.maxSec * 10) / 10,
      runs: s.runs,
      step,
      totalSec: Math.round(s.totalSec),
    });
  }
  const byMode = Object.fromEntries(
    Object.entries(bucket.byMode).map(([k, v]) => [
      k,
      { fails: v.fails, hours: Math.round((v.totalSec / 3600) * 100) / 100, runs: v.runs, totalSec: Math.round(v.totalSec) },
    ])
  );
  return {
    byMode,
    covered: bucket.covered,
    executedHours: Math.round((bucket.totalSec / 3600) * 100) / 100,
    heaviest: [...rows].sort((a, b) => b.totalSec - a.totalSec).slice(0, 8),
    mostFailing: rows
      .filter((r) => r.fails > 0)
      .sort((a, b) => b.fails - a.fails || b.failRatePct - a.failRatePct)
      .slice(0, 8),
    runs,
    slowest: [...rows].sort((a, b) => b.avgSec - a.avgSec).slice(0, 8),
    totalSec: Math.round(bucket.totalSec),
  };
}

function readTailInfo(file, maxBytes = 4 * 1024 * 1024) {
  const st = statSync(file);
  if (st.size <= maxBytes) {
    return { sizeBytes: st.size, text: readFileSync(file, 'utf-8'), truncated: false };
  }
  const start = st.size - maxBytes;
  const buf = Buffer.allocUnsafe(maxBytes);
  const fd = openSync(file, 'r');
  let bytesRead = 0;
  try {
    bytesRead = readSync(fd, buf, 0, maxBytes, start);
  } finally {
    closeSync(fd);
  }
  const text = buf.subarray(0, bytesRead).toString('utf-8');
  const firstNl = text.indexOf('\n');
  return {
    sizeBytes: st.size,
    text: firstNl === -1 ? '' : text.slice(firstNl + 1),
    truncated: true,
  };
}

export function collectCheckTimings(
  commonDir,
  sinceMs,
  now = Date.now(),
  sinceLastRetroMs = null
) {
  const file = path.join(commonDir, 'plate-check-steps.jsonl');
  if (!existsSync(file)) return null;
  const since24h = now - 86_400_000;
  const fullBucket = makeTimingBucket();
  const last24hBucket = makeTimingBucket();
  const sinceLastRetroBucket =
    Number.isFinite(sinceLastRetroMs) ? makeTimingBucket() : null;
  const tail = readTailInfo(file, CHECK_STEPS_MAX_BYTES);
  let oldestMs = Number.POSITIVE_INFINITY;
  let newestMs = Number.NEGATIVE_INFINITY;
  for (const line of tail.text.split('\n')) {
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    const ts = Date.parse(row.at ?? '');
    if (Number.isFinite(ts)) {
      if (ts < oldestMs) oldestMs = ts;
      if (ts > newestMs) newestMs = ts;
      if (ts < sinceMs) continue;
    }
    recordStepTiming(fullBucket, row);
    if (Number.isFinite(ts) && ts >= since24h) {
      recordStepTiming(last24hBucket, row);
    }
    if (sinceLastRetroBucket && Number.isFinite(ts) && ts >= sinceLastRetroMs) {
      recordStepTiming(sinceLastRetroBucket, row);
    }
  }
  const full = summarizeStepTimings(fullBucket);
  const windowHours =
    Number.isFinite(oldestMs) && Number.isFinite(newestMs) && newestMs >= oldestMs
      ? Math.round(((newestMs - oldestMs) / 3_600_000) * 10) / 10
      : null;
  return {
    byMode: full.byMode,
    covered: full.covered,
    executedHours: full.executedHours,
    heaviest: full.heaviest,
    last24h: summarizeStepTimings(last24hBucket),
    mostFailing: full.mostFailing,
    newestAt: Number.isFinite(newestMs) ? new Date(newestMs).toISOString() : null,
    oldestAt: Number.isFinite(oldestMs) ? new Date(oldestMs).toISOString() : null,
    runs: full.runs,
    sinceLastRetro: sinceLastRetroBucket
      ? {
          ...summarizeStepTimings(sinceLastRetroBucket),
          sinceAt: new Date(sinceLastRetroMs).toISOString(),
        }
      : null,
    sizeBytes: tail.sizeBytes,
    slowest: full.slowest,
    totalSec: full.totalSec,
    truncated: tail.truncated,
    windowHours,
  };
}

const LOCAL_CI_RUN_KINDS = new Set(['flake', 'green', 'passed', 'red']);
const isDeployStep = (step) =>
  typeof step === 'string' && (step.startsWith('deploy-') || step.startsWith('sync-template-'));
const isPerfStep = (step) => step === 'cross-editor-perf-gate';

export function deriveActiveLocalCiReds(state, events, isAncestor = () => false) {
  const active = new Map();
  for (const event of events) {
    if (!event || event.dry || event.offNext || !LOCAL_CI_RUN_KINDS.has(event.kind)) continue;
    if (event.kind === 'green') {
      for (const step of [...active.keys()]) {
        if (!isDeployStep(step) && !isPerfStep(step)) active.delete(step);
      }
    } else if (event.kind === 'passed' || event.kind === 'flake') {
      if (event.step) active.delete(event.step);
    } else if (event.kind === 'red') {
      if (event.step) active.set(event.step, event);
    }
  }
  const passed = state?.passed ?? {};
  for (const [step, event] of [...active]) {
    const passedTip = passed[step];
    if (passedTip && event.tip && passedTip !== event.tip && isAncestor(event.tip, passedTip)) {
      active.delete(step);
    }
  }
  return [...active.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([step, event]) => ({
      kind: event.kind,
      since: event.redSince ?? event.at ?? null,
      step,
      tip: event.tip ? String(event.tip).slice(0, 10) : null,
    }));
}

export function summarizePerfGateHealth(events, sinceMs, activeReds = []) {
  let deferred = 0;
  let passed = 0;
  let red = 0;
  let lastPassedAt = null;
  let lastDeferredAt = null;
  for (const event of events ?? []) {
    if (!event || event.dry || event.offNext) continue;
    if (event.kind === 'passed' && isPerfStep(event.step)) {
      if (!lastPassedAt || String(event.at ?? '') > lastPassedAt) lastPassedAt = event.at ?? null;
    }
    const ts = Date.parse(event.at ?? event.ts ?? '');
    if (!Number.isFinite(ts) || ts < sinceMs) continue;
    if (event.kind === 'perf-deferred' || (isPerfStep(event.step) && event.kind === 'deferred')) {
      deferred += 1;
      if (!lastDeferredAt || String(event.at ?? '') > lastDeferredAt) lastDeferredAt = event.at ?? null;
    } else if (event.kind === 'passed' && isPerfStep(event.step)) {
      passed += 1;
    } else if (event.kind === 'red' && isPerfStep(event.step)) {
      red += 1;
    }
  }
  const activeRed = activeReds.some((r) => isPerfStep(r.step));
  const starved = deferred > 0 && passed === 0;
  return {
    activeRed,
    deferred,
    lastDeferredAt,
    lastPassedAt,
    passed,
    red,
    starved,
    status: activeRed ? 'red' : starved ? 'starved' : passed > 0 ? 'healthy' : 'idle',
  };
}

const LOCAL_CI_EVENT_FIELDS = [
  'at',
  'attribution',
  'attributionUpdate',
  'commit',
  'culprit',
  'dry',
  'event',
  'head',
  'kind',
  'known',
  'offNext',
  'privateTip',
  'range',
  'redSince',
  'refs',
  'sha',
  'step',
  'tip',
  'ts',
  'type',
  'wake',
];

const LOCAL_CI_FULL_GREEN_REF = 'refs/pstack/local-ci-green';
const LOCAL_CI_PACKAGES_GREEN_REF = 'refs/pstack/local-ci-green-packages';
const LOCAL_CI_WWW_GREEN_REF = 'refs/pstack/local-ci-green-www';

function scanFileLines(file, onLine, { chunkBuf, maxLineBytes = MAX_STREAM_LINE_BYTES } = {}) {
  const buf = chunkBuf ?? Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
  let fd;
  let truncated = false;
  try {
    fd = openSync(file, 'r');
    let carry = Buffer.alloc(0);
    let skippingLongLine = false;
    while (true) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      let slice = buf.subarray(0, n);
      if (skippingLongLine) {
        const firstNl = slice.indexOf(10);
        if (firstNl === -1) continue;
        skippingLongLine = false;
        slice = slice.subarray(firstNl + 1);
        if (slice.length === 0) continue;
      }
      const data = carry.length > 0 ? Buffer.concat([carry, slice]) : slice;
      const lastNl = data.lastIndexOf(10);
      if (lastNl === -1) {
        if (data.length > maxLineBytes) {
          truncated = true;
          skippingLongLine = true;
          carry = Buffer.alloc(0);
        } else {
          carry = Buffer.from(data);
        }
        continue;
      }
      let start = 0;
      while (start <= lastNl) {
        const nextNl = data.indexOf(10, start);
        if (nextNl === -1 || nextNl > lastNl) break;
        const lineLen = nextNl - start;
        if (lineLen > maxLineBytes) {
          truncated = true;
        } else if (lineLen > 0) {
          onLine(data.subarray(start, nextNl).toString('utf-8'));
        }
        start = nextNl + 1;
      }
      carry = lastNl + 1 < data.length ? Buffer.from(data.subarray(lastNl + 1)) : Buffer.alloc(0);
    }
    if (!skippingLongLine && carry.length > 0) {
      if (carry.length > maxLineBytes) truncated = true;
      else onLine(carry.toString('utf-8'));
    }
  } catch {
    return { readFailed: true, truncated: true };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return { readFailed: false, truncated };
}

export function readLocalCiEventStream(commonDir, { maxLineBytes = MAX_STREAM_LINE_BYTES } = {}) {
  const file = path.join(commonDir, 'plate-local-ci/events.jsonl');
  if (!existsSync(file)) return null;
  let sizeBytes = 0;
  try {
    sizeBytes = statSync(file).size;
  } catch {
    return null;
  }
  const rows = [];
  let oldestMs = Number.POSITIVE_INFINITY;
  let newestMs = Number.NEGATIVE_INFINITY;
  const { readFailed, truncated } = scanFileLines(
    file,
    (line) => {
      if (!line.trim()) return;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== 'object') return;
      const compact = {};
      for (const key of LOCAL_CI_EVENT_FIELDS) {
        if (parsed[key] !== undefined) compact[key] = parsed[key];
      }
      const ts = Date.parse(compact.at ?? compact.ts ?? '');
      if (Number.isFinite(ts)) {
        if (ts < oldestMs) oldestMs = ts;
        if (ts > newestMs) newestMs = ts;
      }
      rows.push(compact);
    },
    { maxLineBytes }
  );
  return {
    coveredFrom: Number.isFinite(oldestMs) ? new Date(oldestMs).toISOString() : null,
    coveredTo: Number.isFinite(newestMs) ? new Date(newestMs).toISOString() : null,
    rows,
    sizeBytes,
    truncated: Boolean(truncated || readFailed),
  };
}

const isLegacyAttributionFollowup = (row, prevPending) => {
  if (!prevPending || row.kind !== 'red') return false;
  if (!row.attribution || row.attribution === 'pending') return false;
  if (
    row.redSince &&
    (row.redSince === prevPending.at || row.redSince === prevPending.redSince)
  ) {
    return true;
  }
  const prevTs = Date.parse(prevPending.at ?? prevPending.ts ?? '');
  const curTs = Date.parse(row.at ?? row.ts ?? '');
  return (
    Number.isFinite(prevTs) &&
    Number.isFinite(curTs) &&
    curTs >= prevTs &&
    curTs - prevTs <= 30 * 60_000
  );
};

export function foldLocalCiAttributionUpdates(rows) {
  const folded = [];
  const openRedByKey = new Map();
  const pendingRedByKey = new Map();
  const foldedUpdateTimestamps = [];

  const clearStep = (step) => {
    if (!step) return;
    for (const [k, idx] of [...openRedByKey]) {
      if (folded[idx]?.step === step) openRedByKey.delete(k);
    }
    for (const [k, idx] of [...pendingRedByKey]) {
      if (folded[idx]?.step === step) pendingRedByKey.delete(k);
    }
  };

  for (const row of rows ?? []) {
    if (!row || typeof row !== 'object') continue;
    const kind = row.kind ?? row.event ?? row.type ?? 'unknown';
    if (kind === 'green') {
      for (const [k, idx] of [...openRedByKey]) {
        const s = folded[idx]?.step;
        if (!isDeployStep(s) && !isPerfStep(s)) openRedByKey.delete(k);
      }
      for (const [k, idx] of [...pendingRedByKey]) {
        const s = folded[idx]?.step;
        if (!isDeployStep(s) && !isPerfStep(s)) pendingRedByKey.delete(k);
      }
      folded.push(row);
      continue;
    }
    if (kind === 'passed' || kind === 'flake') {
      clearStep(row.step);
      folded.push(row);
      continue;
    }
    if (kind !== 'red') {
      folded.push(row);
      continue;
    }

    const tip = row.tip ?? row.sha ?? row.head ?? row.commit ?? '';
    const step = row.step ?? '';
    const key = `${row.dry ? 'dry' : 'real'}|${row.offNext ? 'off' : 'next'}|${tip}|${step}`;
    const existingIdx = row.attributionUpdate
      ? openRedByKey.get(key)
      : pendingRedByKey.has(key) && isLegacyAttributionFollowup(row, folded[pendingRedByKey.get(key)])
        ? pendingRedByKey.get(key)
        : undefined;

    if (existingIdx !== undefined || row.attributionUpdate) {
      foldedUpdateTimestamps.push(Date.parse(row.at ?? row.ts ?? ''));
      if (existingIdx !== undefined) {
        const orig = folded[existingIdx];
        folded[existingIdx] = {
          ...orig,
          ...(row.attribution ? { attribution: row.attribution } : {}),
          ...(row.culprit !== undefined ? { culprit: row.culprit } : {}),
          ...(row.range !== undefined ? { range: row.range } : {}),
          at: orig.at ?? row.at,
          redSince: orig.redSince ?? row.redSince,
        };
        if (row.attribution && row.attribution !== 'pending') {
          pendingRedByKey.delete(key);
        }
      }
      continue;
    }

    const nextIdx = folded.length;
    folded.push(row);
    if (tip && step) {
      openRedByKey.set(key, nextIdx);
      if (row.attribution === 'pending') pendingRedByKey.set(key, nextIdx);
      else pendingRedByKey.delete(key);
    }
  }

  return {
    foldedCount: foldedUpdateTimestamps.length,
    foldedUpdateTimestamps,
    rows: folded,
  };
}

export function computeOnNextRedWindow(events, sinceMs, nowMs = Date.now()) {
  const windowMs = Math.max(1, nowMs - sinceMs);
  const active = new Set();
  let windowRedMs = 0;
  let stretchStart = null;
  let stretchesOver30m = 0;
  let maxStretchMin = 0;

  const sorted = [...(events ?? [])]
    .map((e) => ({ event: e, ts: Date.parse(e?.at ?? e?.ts ?? '') }))
    .filter((row) => Number.isFinite(row.ts) && row.ts <= nowMs)
    .sort((a, b) => a.ts - b.ts);

  const closeStretch = (endTs) => {
    if (stretchStart === null) return;
    const clippedStart = Math.max(stretchStart, sinceMs);
    if (endTs > clippedStart) {
      const durMs = endTs - clippedStart;
      windowRedMs += durMs;
      const mins = Math.round(durMs / 60_000);
      if (mins >= 30) stretchesOver30m += 1;
      if (mins > maxStretchMin) maxStretchMin = mins;
    }
    stretchStart = null;
  };

  for (const { event, ts } of sorted) {
    if (!event || event.dry || event.offNext || !LOCAL_CI_RUN_KINDS.has(event.kind)) continue;
    const step = event.step;
    if (step && (isDeployStep(step) || isPerfStep(step))) continue;
    const wasRed = active.size > 0;
    if (event.kind === 'green') {
      active.clear();
    } else if (event.kind === 'passed') {
      if (step) active.delete(step);
    } else if (event.kind === 'red' || event.kind === 'flake') {
      if (step) active.add(step);
    }
    const isRed = active.size > 0;
    if (!wasRed && isRed) stretchStart = ts;
    else if (wasRed && !isRed) closeStretch(ts);
  }
  const ongoingRedMinutes =
    stretchStart !== null && nowMs > Math.max(stretchStart, sinceMs)
      ? Math.round((nowMs - Math.max(stretchStart, sinceMs)) / 60_000)
      : 0;
  closeStretch(nowMs);
  const onNextRedMinutes = Math.round(windowRedMs / 60_000);
  const onNextRedPct = Math.round((windowRedMs / windowMs) * 1000) / 10;
  return {
    onNextMaxRedStretchMin: maxStretchMin,
    onNextOngoingRedMinutes: ongoingRedMinutes,
    onNextRedMinutes,
    onNextRedPct,
    onNextRedStretchesOver30m: stretchesOver30m,
  };
}

export function collectLocalCiEvents(
  commonDir,
  sinceMs,
  nowMs = Date.now(),
  preloadedRows = null,
  lastRetroMs = null
) {
  let stream;
  if (Array.isArray(preloadedRows)) {
    let oldestMs = Number.POSITIVE_INFINITY;
    let newestMs = Number.NEGATIVE_INFINITY;
    for (const r of preloadedRows) {
      const ts = Date.parse(r?.at ?? r?.ts ?? '');
      if (Number.isFinite(ts)) {
        if (ts < oldestMs) oldestMs = ts;
        if (ts > newestMs) newestMs = ts;
      }
    }
    stream = {
      coveredFrom: Number.isFinite(oldestMs) ? new Date(oldestMs).toISOString() : null,
      coveredTo: Number.isFinite(newestMs) ? new Date(newestMs).toISOString() : null,
      rows: preloadedRows,
      sizeBytes: null,
      truncated: false,
    };
  } else if (preloadedRows && Array.isArray(preloadedRows.rows)) {
    stream = preloadedRows;
  } else {
    stream = readLocalCiEventStream(commonDir);
  }
  if (!stream) return null;

  const { foldedUpdateTimestamps, rows } = foldLocalCiAttributionUpdates(stream.rows);
  const countFoldedIn = (startMs, endMs = nowMs) =>
    foldedUpdateTimestamps.filter(
      (ts) => Number.isFinite(ts) && ts >= startMs && ts <= endMs
    ).length;

  const counts = {};
  const redTips = new Set();
  let redStart = null;
  let redMinutes = 0;
  let redStretchesOver30m = 0;
  let maxRedStretchMin = 0;
  for (const r of rows) {
    const ts = Date.parse(r.at ?? r.ts ?? '');
    if (!Number.isFinite(ts) || ts < sinceMs) continue;
    const kind = r.kind ?? r.event ?? r.type ?? 'unknown';
    counts[kind] = (counts[kind] ?? 0) + 1;
    if (kind === 'red') {
      const tip = r.tip ?? r.sha ?? r.head ?? r.commit;
      if (tip) redTips.add(String(tip));
      if (redStart === null) redStart = ts;
    } else if (kind === 'green' && redStart !== null) {
      const mins = Math.round((ts - redStart) / 60_000);
      redMinutes += mins;
      if (mins >= 30) redStretchesOver30m += 1;
      if (mins > maxRedStretchMin) maxRedStretchMin = mins;
      redStart = null;
    }
  }
  let ongoingRedMinutes = 0;
  if (redStart !== null && nowMs > redStart) {
    ongoingRedMinutes = Math.round((nowMs - redStart) / 60_000);
    redMinutes += ongoingRedMinutes;
    if (ongoingRedMinutes >= 30) redStretchesOver30m += 1;
    if (ongoingRedMinutes > maxRedStretchMin) maxRedStretchMin = ongoingRedMinutes;
  }
  const onNext = computeOnNextRedWindow(rows, sinceMs, nowMs);
  let sinceLastRetro = null;
  if (Number.isFinite(lastRetroMs) && lastRetroMs > sinceMs && lastRetroMs < nowMs) {
    const recentCounts = {};
    const recentRedTips = new Set();
    for (const r of rows) {
      const ts = Date.parse(r.at ?? r.ts ?? '');
      if (!Number.isFinite(ts) || ts < lastRetroMs || ts > nowMs) continue;
      const kind = r.kind ?? r.event ?? r.type ?? 'unknown';
      recentCounts[kind] = (recentCounts[kind] ?? 0) + 1;
      if (kind === 'red') {
        const tip = r.tip ?? r.sha ?? r.head ?? r.commit;
        if (tip) recentRedTips.add(String(tip));
      }
    }
    sinceLastRetro = {
      counts: recentCounts,
      distinctRedTips: recentRedTips.size,
      foldedAttributionUpdates: countFoldedIn(lastRetroMs, nowMs),
      since: new Date(lastRetroMs).toISOString(),
      ...computeOnNextRedWindow(rows, lastRetroMs, nowMs),
    };
  }
  const longWindowDays = Math.max(30, Math.round((nowMs - sinceMs) / 86_400_000));
  const longSinceMs = nowMs - longWindowDays * 86_400_000;
  const redStepsLong = new Map();
  let totalReds30d = 0;
  for (const r of rows) {
    const ts = Date.parse(r.at ?? r.ts ?? '');
    if (!Number.isFinite(ts) || ts < longSinceMs || ts > nowMs) continue;
    const kind = r.kind ?? r.event ?? r.type ?? 'unknown';
    if (kind !== 'red') continue;
    totalReds30d += 1;
    const step = r.step ?? 'unknown';
    const cur = redStepsLong.get(step) ?? { reds: 0, step, tips: new Set() };
    cur.reds += 1;
    const tip = r.tip ?? r.sha ?? r.head ?? r.commit;
    if (tip) cur.tips.add(String(tip));
    redStepsLong.set(step, cur);
  }
  const topRedSteps30d = [...redStepsLong.values()]
    .sort((a, b) => b.reds - a.reds || b.tips.size - a.tips.size || a.step.localeCompare(b.step))
    .slice(0, 10)
    .map(({ reds, step, tips }) => ({ distinctTips: tips.size, reds, step }));
  return {
    counts,
    coveredFrom: stream.coveredFrom ?? null,
    coveredTo: stream.coveredTo ?? null,
    distinctRedTips: redTips.size,
    foldedAttributionUpdates: countFoldedIn(sinceMs, nowMs),
    longWindow30d: {
      coveredFrom: stream.coveredFrom ?? null,
      days: longWindowDays,
      foldedAttributionUpdates: countFoldedIn(longSinceMs, nowMs),
      topRedSteps: topRedSteps30d,
      totalReds: totalReds30d,
    },
    maxRedStretchMin,
    ongoingRedMinutes,
    redMinutes,
    redStretchesOver30m,
    sizeBytes: stream.sizeBytes ?? null,
    truncated: Boolean(stream.truncated),
    ...(sinceLastRetro ? { sinceLastRetro } : {}),
    ...onNext,
  };
}

function summarizeAutomatedThreads(threads, sinceMs) {
  const AUTO_TITLE_RE = /^(?:⚡\s*aswap|🥔|🔴|⚪|Local CI|Triage|Hygiene|Friction|Verdict|CEO)/iu;
  const inWindow = threads.filter((t) => {
    if (t.parentThreadId) return false;
    const ts = Date.parse(t.createdAt ?? t.updatedAt ?? '');
    return Number.isFinite(ts) && ts >= sinceMs && (t.createdBy === 'agent' || AUTO_TITLE_RE.test((t.title ?? '').trim()));
  });
  const byTitle = new Map();
  const zeroYieldOrFailed = [];
  for (const t of inWindow) {
    const title = String(t.title ?? '').replace(/^[🥔🔴⚪🟠⏳]\s*/u, '').replace(/\s*\(\d+\/\d+\)\s*$/u, '').trim();
    const cur = byTitle.get(title) ?? { count: 0, statuses: [], title };
    cur.count += 1;
    cur.statuses.push(t.status ?? 'unknown');
    byTitle.set(title, cur);
    const failed = ['failed', 'error', 'interrupted'].includes(t.status);
    const lowItemDone = (t.settled || t.status === 'completed') && Number(t.itemCount ?? 0) <= 12 && /^⚡\s*aswap/iu.test(t.title ?? '');
    if (failed || lowItemDone) {
      zeroYieldOrFailed.push({
        createdAt: t.createdAt ?? null,
        items: t.itemCount ?? 0,
        provider: t.providerInstanceId ?? null,
        status: t.status ?? null,
        title: t.title ?? '',
      });
    }
  }
  return {
    automatedThreadsInWindow: inWindow.length,
    duplicateTitles: [...byTitle.values()].filter((x) => x.count >= 2).sort((a, b) => b.count - a.count).slice(0, 10),
    zeroYieldOrFailed: zeroYieldOrFailed.slice(0, 10),
  };
}

export const STALLED_CLAIM_MS = 60 * 60 * 1000;

export function findStalledClaims(threads, claims, nowMs = Date.now(), thresholdMs = STALLED_CLAIM_MS) {
  if (!Array.isArray(threads) || !claims || typeof claims !== 'object') return [];
  const childActivityByParent = new Map();
  for (const thread of threads) {
    if (!thread?.parentThreadId) continue;
    const ms = Date.parse(thread.updatedAt ?? '');
    if (!Number.isFinite(ms)) continue;
    const prev = childActivityByParent.get(thread.parentThreadId) ?? 0;
    if (ms > prev) childActivityByParent.set(thread.parentThreadId, ms);
  }
  const stalled = [];
  for (const thread of threads) {
    if (!thread || thread.parentThreadId || thread.archived || thread.pinned) continue;
    const claim = claims[thread.threadId];
    if (!claim) continue;
    if (thread.status !== 'running' && thread.status !== 'starting') continue;
    const selfMs = Date.parse(thread.updatedAt ?? '');
    if (!Number.isFinite(selfMs)) continue;
    const latestMs = Math.max(selfMs, childActivityByParent.get(thread.threadId) ?? 0);
    const silentMs = nowMs - latestMs;
    if (silentMs < thresholdMs) continue;
    stalled.push({
      claim,
      latestRunId: thread.latestRunId ?? null,
      pendingBackgroundTasks: Array.isArray(thread.pendingBackgroundTasks) ? thread.pendingBackgroundTasks.length : 0,
      provider: thread.providerInstanceId ?? 'unknown',
      silentMinutes: Math.round(silentMs / 60_000),
      status: thread.status,
      threadId: thread.threadId,
      title: thread.title ?? '',
      updatedAt: thread.updatedAt,
    });
  }
  return stalled.sort((a, b) => b.silentMinutes - a.silentMinutes);
}

function inspectGreenCommit(mainRoot, tipRef, sha) {
  if (!sha || typeof sha !== 'string') return null;
  let behindCommits = null;
  let ageHours = null;
  const behindRes = runCmd(
    'git',
    ['--no-optional-locks', 'rev-list', '--count', `${sha}..${tipRef}`],
    { cwd: mainRoot }
  );
  if (behindRes.ok && /^\d+$/u.test(behindRes.stdout)) {
    behindCommits = Number(behindRes.stdout);
  }
  const tsRes = runCmd(
    'git',
    ['--no-optional-locks', 'show', '-s', '--format=%ct', sha],
    { cwd: mainRoot }
  );
  if (tsRes.ok && /^\d+$/u.test(tsRes.stdout)) {
    ageHours = Math.round(((Date.now() - Number(tsRes.stdout) * 1000) / 3_600_000) * 10) / 10;
  }
  return {
    ageHours,
    behindCommits,
    fullSha: sha,
    sha: sha.slice(0, 10),
  };
}

const stripFullSha = (info) =>
  info
    ? { ageHours: info.ageHours, behindCommits: info.behindCommits, sha: info.sha }
    : null;

function readRemoteGreenRefs(mainRoot) {
  const hasOrigin = runCmd(
    'git',
    ['--no-optional-locks', 'remote', 'get-url', 'origin'],
    { cwd: mainRoot, timeout: 5_000 }
  ).ok;
  if (!hasOrigin) return { error: null, hasOrigin: false, refs: {} };
  const res = runCmd(
    'git',
    [
      '--no-optional-locks',
      'ls-remote',
      'origin',
      LOCAL_CI_FULL_GREEN_REF,
      LOCAL_CI_PACKAGES_GREEN_REF,
      LOCAL_CI_WWW_GREEN_REF,
    ],
    {
      cwd: mainRoot,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      timeout: 10_000,
    }
  );
  if (!res.ok) {
    return {
      error: res.stderr.split('\n')[0] || res.error || 'ls-remote failed',
      hasOrigin: true,
      refs: {},
    };
  }
  const refs = {};
  for (const line of res.stdout.split('\n')) {
    const [sha, ref] = line.trim().split(/\s+/u);
    if (sha && ref) refs[ref] = sha;
  }
  return { error: null, hasOrigin: true, refs };
}

export function collectQueueAndThreads(
  mainRoot,
  targetRoot,
  commonDir,
  home,
  sinceMs,
  { includeT3 = true, lastRetroMs = null } = {}
) {
  const out = {};
  const warnings = [];
  const targetDispatch = path.join(targetRoot, 'tooling/scripts/dispatch.mjs');
  const mainDispatch = path.join(mainRoot, 'tooling/scripts/dispatch.mjs');
  const dispatchRoot = existsSync(targetDispatch) ? targetRoot : existsSync(mainDispatch) ? mainRoot : null;
  const dispatchScript = dispatchRoot ? path.join(dispatchRoot, 'tooling/scripts/dispatch.mjs') : null;
  if (dispatchScript) {
    const res = runCmd(process.execPath, [dispatchScript, '--queue', '--json'], { cwd: dispatchRoot, timeout: 60_000 });
    const p = res.ok ? parseJsonSafe(res.stdout) : null;
    out.dispatch = p
      ? {
          activeCount: p.activeCount,
          activeWorkers: p.activeWorkers,
          maxAutoStart: p.maxAutoStart,
          orangeCount: p.orangeCount,
          paused: p.paused,
          providerPool: p.providerPool,
          queueCount: p.queue?.length ?? 0,
          queueHead: (p.queue ?? []).slice(0, 10),
          reason: p.reason,
          sourceRoot: dispatchRoot,
        }
      : { error: res.stderr || res.stdout || 'dispatch --queue failed', sourceRoot: dispatchRoot };
  }

  const privDir = path.join(mainRoot, '.git-private');
  if (existsSync(privDir)) {
    const privBehindRes = runCmd('git', ['--no-optional-locks', '--git-dir', privDir, 'rev-list', '--count', 'HEAD..origin/next'], { cwd: mainRoot });
    if (privBehindRes.ok && /^\d+$/u.test(privBehindRes.stdout)) {
      const behind = Number(privBehindRes.stdout);
      out.mainPrivateBehind = behind;
      if (behind > 0) {
        warnings.push(`main checkout .git-private HEAD is ${behind} commits behind origin/next`);
      }
    }
  }

  const localCiStream = readLocalCiEventStream(commonDir);
  const localCiFolded = localCiStream ? foldLocalCiAttributionUpdates(localCiStream.rows) : null;
  const localCiRows = localCiFolded?.rows ?? null;
  const localCiState = readJsonSafe(path.join(commonDir, 'plate-local-ci/state.json'));
  if (localCiState) {
    const ancestorCache = new Map();
    const isAncestor = (ancestor, descendant) => {
      if (ancestor === descendant) return true;
      const key = `${ancestor}:${descendant}`;
      if (ancestorCache.has(key)) return ancestorCache.get(key);
      const ok = runCmd('git', ['--no-optional-locks', 'merge-base', '--is-ancestor', ancestor, descendant], { cwd: mainRoot }).ok;
      ancestorCache.set(key, ok);
      return ok;
    };
    const activeReds = localCiRows ? deriveActiveLocalCiReds(localCiState, localCiRows, isAncestor) : [];
    const perfGate = summarizePerfGateHealth(localCiRows, sinceMs, activeReds);
    const tipRef = runCmd('git', ['--no-optional-locks', 'rev-parse', '--verify', '--quiet', 'origin/next'], { cwd: mainRoot }).ok
      ? 'origin/next'
      : 'HEAD';
    const fullLocal = inspectGreenCommit(mainRoot, tipRef, localCiState.green ?? null);
    const packagesLocal = inspectGreenCommit(mainRoot, tipRef, localCiState.greenLanes?.packages ?? null);
    const wwwLocal = inspectGreenCommit(mainRoot, tipRef, localCiState.greenLanes?.www ?? null);
    const remoteInfo = readRemoteGreenRefs(mainRoot);
    const fullRemote = inspectGreenCommit(mainRoot, tipRef, remoteInfo.refs[LOCAL_CI_FULL_GREEN_REF] ?? null);
    const packagesRemote = inspectGreenCommit(mainRoot, tipRef, remoteInfo.refs[LOCAL_CI_PACKAGES_GREEN_REF] ?? null);
    const wwwRemote = inspectGreenCommit(mainRoot, tipRef, remoteInfo.refs[LOCAL_CI_WWW_GREEN_REF] ?? null);
    const releaseRef = packagesRemote
      ? { ...stripFullSha(packagesRemote), ref: LOCAL_CI_PACKAGES_GREEN_REF }
      : fullRemote
        ? { ...stripFullSha(fullRemote), ref: LOCAL_CI_FULL_GREEN_REF }
        : null;
    const packagesPushDrift = Boolean(
      packagesLocal &&
        packagesRemote &&
        packagesLocal.fullSha !== packagesRemote.fullSha &&
        isAncestor(packagesRemote.fullSha, packagesLocal.fullSha)
    );
    const fullPushDrift = Boolean(
      fullLocal &&
        fullRemote &&
        fullLocal.fullSha !== fullRemote.fullSha &&
        isAncestor(fullRemote.fullSha, fullLocal.fullSha)
    );
    if (packagesPushDrift) {
      warnings.push(
        `${LOCAL_CI_PACKAGES_GREEN_REF} on origin (${packagesRemote.sha}) lags local state (${packagesLocal.sha}); green-ref push may have failed`
      );
    }
    if (fullPushDrift) {
      warnings.push(
        `${LOCAL_CI_FULL_GREEN_REF} on origin (${fullRemote.sha}) lags local state (${fullLocal.sha}); green-ref push may have failed`
      );
    }
    out.localCi = {
      green: fullLocal?.sha ?? null,
      greenAgeHours: fullLocal?.ageHours ?? null,
      greenBehindCommits: fullLocal?.behindCommits ?? null,
      greenRefs: {
        full: {
          local: stripFullSha(fullLocal),
          pushDrift: fullPushDrift,
          ref: LOCAL_CI_FULL_GREEN_REF,
          remote: stripFullSha(fullRemote),
        },
        packages: {
          local: stripFullSha(packagesLocal),
          pushDrift: packagesPushDrift,
          ref: LOCAL_CI_PACKAGES_GREEN_REF,
          remote: stripFullSha(packagesRemote),
        },
        releaseRef,
        remoteCheckError: remoteInfo.error,
        www: {
          local: stripFullSha(wwwLocal),
          ref: LOCAL_CI_WWW_GREEN_REF,
          remote: stripFullSha(wwwRemote),
        },
      },
      perfGate,
      red: activeReds.map((entry) => entry.step),
      redDetails: activeReds,
      tip: localCiState.tip?.slice(0, 10) ?? null,
    };
  }

  const t3Res = includeT3 ? runCmd('t3', ['thread', 'list', '--project', mainRoot, '--json']) : null;
  const t3Parsed = t3Res?.ok ? parseJsonSafe(t3Res.stdout) : null;
  if (t3Parsed) {
    const allThreads = Array.isArray(t3Parsed) ? t3Parsed : (t3Parsed.threads ?? []);
    const dispatchClaims = readJsonSafe(path.join(commonDir, 'plate-local-ci/dispatch-claims.json')) ?? {};
    const top = allThreads.filter((t) => !t.parentThreadId && !t.archived);
    const activeByProvider = {};
    for (const t of top) {
      if (['running', 'waiting', 'queued'].includes(t.status)) {
        const p = t.providerInstanceId ?? 'unknown';
        activeByProvider[p] = (activeByProvider[p] ?? 0) + 1;
      }
    }
    out.threads = {
      activeByProvider,
      automated: summarizeAutomatedThreads(allThreads, sinceMs),
      highItemThreads: top
        .filter((t) => !t.settled && t.status !== 'completed' && (t.itemCount ?? 0) >= 500)
        .sort((a, b) => (b.itemCount ?? 0) - (a.itemCount ?? 0))
        .slice(0, 8)
        .map((t) => ({ items: t.itemCount, pinned: Boolean(t.pinned), status: t.status, title: t.title })),
      orangeWaiting: top
        .filter((t) => !t.settled && (t.title ?? '').trimStart().startsWith('🟠'))
        .map((t) => t.title),
      runningCount: top.filter((t) => ['running', 'waiting', 'queued'].includes(t.status)).length,
      stalledClaims: findStalledClaims(allThreads, dispatchClaims),
    };
  }
  const localCiEvents = collectLocalCiEvents(commonDir, sinceMs, Date.now(), localCiStream, lastRetroMs);
  if (localCiEvents) out.localCiEvents = localCiEvents;
  if (warnings.length > 0) out.warnings = warnings;

  const aswapBin = path.join(home, '.local/bin/aswap');
  const aswapRes = existsSync(aswapBin) ? runCmd(aswapBin, ['--status', '--json']) : null;
  const aswapParsed = aswapRes?.ok ? parseJsonSafe(aswapRes.stdout) : null;
  if (aswapParsed) {
    out.providers = {
      activeInstanceId: aswapParsed.activeInstanceId ?? null,
      instances: (aswapParsed.instances ?? []).map((i) => ({ id: i.instanceId, manualOnly: Boolean(i.manualOnly), status: i.status })),
    };
  }
  return out;
}

function collectLaunchAgents(mainRoot, home) {
  const dir = path.join(home, 'Library/LaunchAgents');
  if (!existsSync(dir)) return [];
  const repoName = path.basename(mainRoot);
  const statusMap = new Map();
  const listRes = runCmd('launchctl', ['list']);
  if (listRes.ok) {
    for (const line of listRes.stdout.split('\n').slice(1)) {
      const [pid, exitCode, label] = line.trim().split(/\s+/u);
      if (label) statusMap.set(label, { exitCode: Number(exitCode), pid });
    }
  }

  const results = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.plist')) continue;
    let content;
    try { content = readFileSync(path.join(dir, name), 'utf-8'); } catch { continue; }
    const label = content.match(/<key>Label<\/key>\s*<string>([^<]+)<\/string>/u)?.[1] ?? name;
    const paths = [...content.matchAll(/<string>(\/Users\/[^<:]+)<\/string>/gu)].map((m) => m[1]);
    const matchesManaged =
      content.includes(repoName) ||
      /(?:aswap|cleanup|ustack|zstack|pstack)/iu.test(label) ||
      paths.some((p) => /(?:aswap|cleanup|ustack|zstack|pstack)/iu.test(p));
    if (!matchesManaged) continue;
    const missingPaths = paths.filter((p) => !p.endsWith('.log') && !existsSync(p));
    const logPath = content.match(/<key>StandardErrorPath<\/key>\s*<string>([^<]+)<\/string>/u)?.[1];
    let recentErrors = [];
    if (logPath && existsSync(logPath)) {
      try {
        recentErrors = readFileSync(logPath, 'utf-8').split('\n').slice(-60)
          .filter((l) => /(?:\berror\b|\bfatal\b|cannot find|\benoent\b|\bfailed\b)/iu.test(l.replace(/"[a-zA-Z]*[Ff]ail[a-zA-Z]*":\s*0\b/gu, '')))
          .slice(-5);
      } catch { /* ignore unreadable daemon log */ }
    }
    results.push({ label, missingPaths, recentErrors, state: statusMap.get(label) ?? null });
  }
  return results;
}

function collectSiblingScanners(targetRoot) {
  const out = {};
  const runScanner = (rel, extraArgs = [], timeout = 90_000) => {
    const full = path.join(SKILLS_ROOT, rel);
    if (!existsSync(full)) return null;
    const res = runCmd(process.execPath, [full, targetRoot, '--json', ...extraArgs], { timeout });
    if (!res.ok) return { _failed: { error: res.error || res.stderr.split('\n')[0] || 'failed', timedOut: Boolean(res.timedOut) } };
    return parseJsonSafe(res.stdout) ?? { _failed: { error: 'invalid-json', timedOut: false } };
  };
  const check = runScanner('check-audit/scripts/audit.mjs', [], 60_000);
  if (check?._failed) out.checkAudit = check._failed;
  else if (check) {
    out.checkAudit = {
      alwaysGen: (check.landing?.alwaysGenerated ?? []).length,
      events: check.events?.counts ?? null,
      landChecks: (check.landing?.landChecks ?? []).length,
      missingHookScripts: (check.hooks?.missingScripts ?? []).length,
      oversizedScripts: (check.scripts?.oversized ?? []).length,
      parityGaps: (check.hooks?.parityGaps ?? []).length,
      topFailingSteps: (check.events?.topFailingSteps ?? []).slice(0, 6),
      zeroCallerScripts: (check.scripts?.orphans ?? check.scripts?.zeroCaller ?? []).length,
    };
  }
  const skill = runScanner('skill-audit/scripts/audit.mjs', ['--no-usage'], 60_000);
  if (skill?._failed) out.skillAudit = skill._failed;
  else if (skill) {
    const sb = skill.sizeBudgets;
    out.skillAudit = {
      overBudget: Array.isArray(sb?.over) ? sb.over.length : Array.isArray(sb) ? sb.filter((b) => b.over || (b.bytes && b.max && b.bytes > b.max)).length : 0,
      overlaps: (skill.overlaps ?? []).length,
      oversizedScripts: (skill.oversizedScripts ?? []).length,
      retiredRefs: (skill.retiredRefs ?? []).length,
      unmarkedRules: Array.isArray(skill.unmarkedRules) ? skill.unmarkedRules.length : 0,
    };
  }
  const doctorPaths = [
    path.join(targetRoot, '.agents/skills/pstack-doctor/scripts/doctor.mjs'),
    path.join(SKILLS_ROOT, 'pstack-doctor/scripts/doctor.mjs'),
  ];
  const doctorScript = doctorPaths.find((p) => existsSync(p));
  if (doctorScript) {
    const res = runCmd(process.execPath, [doctorScript, 'facts', '--json', '--no-record'], {
      cwd: targetRoot,
      timeout: 60_000,
    });
    if (!res.ok) {
      out.pstackDoctor = {
        error: res.error || res.stderr.split('\n')[0] || 'failed',
        timedOut: Boolean(res.timedOut),
      };
    } else {
      const parsed = parseJsonSafe(res.stdout);
      if (Array.isArray(parsed)) {
        const flagged = parsed.filter((s) => Array.isArray(s?.flags) && s.flags.length > 0);
        out.pstackDoctor = {
          flagged: flagged.length,
          sessions: parsed.length,
          topFlags: flagged.slice(0, 8).map((s) => ({
            ageHours: s.ageHours ?? null,
            flags: s.flags,
            id: s.id ?? null,
            title: (s.title ?? '').slice(0, 80),
          })),
        };
      } else {
        out.pstackDoctor = { error: 'invalid-json', timedOut: false };
      }
    }
  }
  return out;
}

export function collectCodeHealth(
  targetRoot,
  days,
  { runner = runCmd, timeoutMs = 90_000 } = {}
) {
  const plateHealth = path.join(targetRoot, 'tooling/scripts/ceo/health-snapshot.mjs');
  let healthError = null;
  if (existsSync(plateHealth)) {
    const res = runner(process.execPath, [plateHealth, '--days', String(Math.max(days, 14)), '--json'], {
      cwd: targetRoot,
      timeout: timeoutMs,
    });
    if (res.ok && res.stdout) {
      const parsed = parseJsonSafe(res.stdout);
      if (parsed?.signals) {
        return {
          deliveryBytes: parsed.deliveryBytes ?? null,
          demos: { totalDemos: parsed.demos?.totalDemos ?? 0 },
          deployLag: parsed.deployLag ?? null,
          directoryBursts: parsed.directoryBursts
            ? {
                bursts: Array.isArray(parsed.directoryBursts.bursts)
                  ? parsed.directoryBursts.bursts.slice(0, 12)
                  : [],
                days: parsed.directoryBursts.days ?? null,
                topDirs: Array.isArray(parsed.directoryBursts.topDirs)
                  ? parsed.directoryBursts.topDirs.slice(0, 10)
                  : [],
              }
            : null,
          dist: parsed.dist ?? null,
          giantTop: (parsed.giantFiles?.top ?? []).slice(0, 8),
          gitState: parsed.gitState ?? null,
          healthError: null,
          hostLoad: parsed.hostLoad ?? null,
          knip: parsed.knip ?? null,
          securityKernel: parsed.securityKernel ?? null,
          signals: parsed.signals,
          source: 'health-snapshot',
          status: 'ok',
          substrateUndisposed: (parsed.substrateDisposition?.undisposed ?? []).map((r) => ({
            hacks: r.hacks.map((h) => `${h.file} (${h.lines})`),
            id: r.id,
            rank: r.rank,
          })),
          templateGlueTop: (parsed.templateGlue ?? []).slice(0, 8),
          unsafeInternalsProbes: Array.isArray(parsed.unsafeInternalsProbes)
            ? parsed.unsafeInternalsProbes.slice(0, 20)
            : [],
          workflowHealth: parsed.workflowHealth ?? null,
        };
      }
      healthError = {
        error: 'invalid-json',
        reason: 'invalid-json',
        stderr: (res.stderr ?? '').slice(0, 300),
        timedOut: false,
      };
    } else {
      healthError = {
        error: res.error || 'nonzero-exit',
        reason: res.timedOut ? 'timeout' : 'exec-failed',
        stderr: (res.stderr ?? '').slice(0, 300),
        timedOut: Boolean(res.timedOut),
      };
    }
  }
  const statRes = runner('git', ['log', `--since=${Math.max(days, 14)} days ago`, '--numstat', '--pretty=format:'], {
    cwd: targetRoot,
  });
  let linesAdded = 0;
  let linesDeleted = 0;
  if (statRes.ok && statRes.stdout) {
    for (const line of statRes.stdout.split('\n')) {
      const parts = line.split('\t');
      const add = Number(parts[0]);
      const del = Number(parts[1]);
      if (Number.isFinite(add)) linesAdded += add;
      if (Number.isFinite(del)) linesDeleted += del;
    }
  }
  return {
    healthError,
    signals: {
      deleteToAddPct: linesAdded > 0 ? Math.round((linesDeleted * 1000) / linesAdded) / 10 : null,
      netLines: linesAdded - linesDeleted,
    },
    source: 'git-fallback',
    status: healthError ? 'degraded' : 'fallback',
  };
}

export function computeConvergenceOverrides(report, priorHistory = []) {
  const overrides = [];
  if (report.codeHealth?.status === 'degraded') {
    overrides.push({
      detail: `health-snapshot failed (${report.codeHealth.healthError?.reason ?? 'unknown'}) and fell back to git-only metrics`,
      id: 'degraded-health-sensor',
      severity: 'block',
    });
  }
  const delivery = report.codeHealth?.deliveryBytes;
  const activeReds = Array.isArray(report.queue?.localCi?.red)
    ? report.queue.localCi.red
    : [];
  const bundleRedSteps = activeReds.filter(
    (step) => step === 'consumer-bundle-budget' || step === 'consumer-bundle-packages'
  );
  if (bundleRedSteps.length > 0) {
    overrides.push({
      detail: `Local CI bundle budget check is red (${bundleRedSteps.join(', ')})`,
      id: 'consumer-bundle-budget-red',
      severity: 'block',
    });
  }
  if (delivery?.status === 'stale' && delivery.staleReason !== 'sha-behind') {
    overrides.push({
      detail: `deliveryBytes stale (${delivery.staleReason ?? 'unknown'}): measured at ${delivery.commit ?? 'unknown'}, HEAD ${delivery.headCommit ?? 'unknown'}`,
      id: 'stale-delivery-bytes',
      severity: 'block',
    });
  }
  const prevRow = [...priorHistory].reverse().find((row) => row?.metrics);
  if (delivery && prevRow?.metrics) {
    for (const key of ['pliteCoreGzipKb', 'pliteReactGzipKb', 'plateReactGzipKb', 'spaceDocPreloadGzipKb']) {
      const cur = delivery[key];
      const prev = prevRow.metrics[key];
      if (typeof cur === 'number' && typeof prev === 'number' && cur - prev >= 10) {
        overrides.push({
          detail: `${key} grew by +${Math.round((cur - prev) * 10) / 10} KB (${prev} -> ${cur} KB)`,
          id: `delivery-bytes-regression:${key}`,
          severity: 'block',
        });
      }
    }
  }
  const releaseRef = report.queue?.localCi?.greenRefs?.releaseRef;
  const greenAgeHours =
    typeof releaseRef?.ageHours === 'number'
      ? releaseRef.ageHours
      : report.queue?.localCi?.greenAgeHours;
  const greenBehindCommits =
    typeof releaseRef?.ageHours === 'number'
      ? releaseRef.behindCommits
      : report.queue?.localCi?.greenBehindCommits;
  const greenRefLabel = releaseRef?.ref ?? 'local-ci-green';
  if (
    typeof greenAgeHours === 'number' &&
    greenAgeHours >= 24 &&
    (typeof greenBehindCommits !== 'number' || greenBehindCommits > 0)
  ) {
    overrides.push({
      detail: `Local CI release green ref (${greenRefLabel}) has not advanced for ${greenAgeHours}h (>= 24h stall threshold)`,
      id: 'green-ref-stalled',
      severity: 'block',
    });
  }
  return overrides;
}

function collectCheckAuditOnly(targetRoot) {
  const full = path.join(SKILLS_ROOT, 'check-audit/scripts/audit.mjs');
  if (!existsSync(full)) return {};
  const res = runCmd(process.execPath, [full, targetRoot, '--json'], { timeout: 60_000 });
  const check = res.ok ? parseJsonSafe(res.stdout) : null;
  if (!check) return {};
  return {
    checkAudit: {
      alwaysGen: (check.landing?.alwaysGenerated ?? []).length,
      events: check.events?.counts ?? null,
      landChecks: (check.landing?.landChecks ?? []).length,
      missingHookScripts: (check.hooks?.missingScripts ?? []).length,
      oversizedScripts: (check.scripts?.oversized ?? []).length,
      parityGaps: (check.hooks?.parityGaps ?? []).length,
      topFailingSteps: (check.events?.topFailingSteps ?? []).slice(0, 6),
      zeroCallerScripts: (check.scripts?.orphans ?? check.scripts?.zeroCaller ?? []).length,
    },
  };
}

export function collectRetro(
  targetArg = '.',
  {
    days = DEFAULT_DAYS,
    home = homedir(),
    includeCheckAuditOnSkip = false,
    includeExternal = true,
    includeScanners = true,
    product = false,
  } = {}
) {
  const resolved = path.resolve(targetArg);
  let mainRoot = resolved;
  let commonDir = path.join(resolved, '.git');
  try {
    commonDir = execFileSync(
      'git',
      ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      { cwd: resolved, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim();
    mainRoot = path.dirname(commonDir);
  } catch {
    // Non-git directory; fall back to resolved path.
  }

  const sinceMs = Date.now() - days * 86_400_000;
  const priorHistory = readRetroHistory(commonDir);
  const lastRetroMs = Date.parse(priorHistory.at(-1)?.at ?? '');
  const promptData = collectOwnerPrompts(mainRoot, { home, sinceMs });
  const { automated: automatedPrompts, matchedFiles, usageFiles, ...ownerPrompts } = promptData;
  const queue = includeExternal
    ? collectQueueAndThreads(mainRoot, resolved, commonDir, home, sinceMs, {
        lastRetroMs: Number.isFinite(lastRetroMs) ? lastRetroMs : null,
      })
    : {};
  const codeHealth = collectCodeHealth(resolved, days);
  const { commits: outcomeCommits, greenCommits } = collectCommitOutcomes(
    resolved,
    days,
    queue.localCi?.green ?? null
  );
  const agentUsage = summarizeAgentUsage(usageFiles ?? matchedFiles ?? [], {
    commits: outcomeCommits,
    greenCommits,
    retries: queue.localCiEvents?.counts?.['resume-failed'] ?? 0,
    sinceMs,
  });
  if (codeHealth.status === 'degraded') {
    queue.warnings = [
      ...(queue.warnings ?? []),
      `codeHealth degraded (${codeHealth.healthError?.reason ?? 'error'}): health-snapshot fell back to git-only metrics`,
    ];
  }
  if (
    codeHealth.deliveryBytes?.status === 'stale' &&
    codeHealth.deliveryBytes.staleReason !== 'sha-behind'
  ) {
    queue.warnings = [
      ...(queue.warnings ?? []),
      `deliveryBytes stale (${codeHealth.deliveryBytes.staleReason ?? 'stale'}): measured at ${codeHealth.deliveryBytes.commit ?? 'unknown'}, HEAD ${codeHealth.deliveryBytes.headCommit ?? 'unknown'}`,
    ];
  }
  const report = {
    agentUsage,
    automatedPrompts: {
      ...automatedPrompts,
      ...(queue.threads?.automated ? { threads: queue.threads.automated } : {}),
      ...(queue.localCiEvents ? { localCiEvents: queue.localCiEvents } : {}),
    },
    collectedAt: new Date().toISOString(),
    codeHealth,
    days,
    git: collectGitYield(
      resolved,
      days,
      Number.isFinite(lastRetroMs) ? lastRetroMs : null
    ),
    impossible: collectImpossibleList(resolved),
    launchAgents: includeExternal ? collectLaunchAgents(mainRoot, home) : [],
    mainRoot,
    mode: product ? 'product' : 'factory',
    ownerPrompts,
    ...(product ? { product: collectProductSignals(resolved) } : {}),
    queue,
    scanners:
      includeScanners && !product
        ? collectSiblingScanners(resolved)
        : includeCheckAuditOnSkip && !product
          ? collectCheckAuditOnly(resolved)
          : {},
    stepTimings: collectCheckTimings(
      commonDir,
      sinceMs,
      Date.now(),
      Number.isFinite(lastRetroMs) ? lastRetroMs : null
    ),
    target: resolved,
  };
  report.convergenceOverrides = computeConvergenceOverrides(report, priorHistory);
  const metrics = snapshotMetrics(report);
  report.history = summarizeRetroHistory(metrics, priorHistory);
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let target = '.';
  let days = DEFAULT_DAYS;
  let cutsJson = null;
  let lanesArg = null;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--days' && args[i + 1]) days = Math.max(1, Number(args[++i]) || DEFAULT_DAYS);
    else if (args[i] === '--cuts' && args[i + 1]) cutsJson = args[++i];
    else if (args[i] === '--lanes' && args[i + 1]) lanesArg = args[++i];
    else if (!args[i].startsWith('-')) target = args[i];
  }
  const product = args.includes('--product');
  const report = collectRetro(target, {
    days,
    includeCheckAuditOnSkip: args.includes('--record'),
    includeScanners: !product && !args.includes('--no-scanners'),
    product,
  });
  if (args.includes('--record')) {
    const commonDir = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: report.target, encoding: 'utf-8' }).trim();
    report.recordedTo = recordRetroRun(commonDir, report, cutsJson, lanesArg);
  }
  console.log(JSON.stringify(report, null, 2));
}
