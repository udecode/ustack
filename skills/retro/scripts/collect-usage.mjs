import { MAX_STREAM_LINE_BYTES, STREAM_CHUNK_BYTES, parseJsonSafe, round1, scanFileLines } from './collect-shared.mjs';

const numOrZero = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
const USAGE_LINE_NEEDLES = { antigravity: '"PLANNER_RESPONSE"', claude: '"usage"', codex: 'token_count' };
const USAGE_LINE_NEEDLE_BUFS = Object.fromEntries(Object.entries(USAGE_LINE_NEEDLES).map(([k, v]) => [k, Buffer.from(v)]));
const TOKEN_KEYS = ['inputTokens', 'cachedInputTokens', 'cacheWriteTokens', 'outputTokens', 'reasoningTokens', 'totalTokens', 'uncachedPlusOutputTokens'];
const addTokens = (dst, src, keys = TOKEN_KEYS) => { for (const k of keys) dst[k] += src[k]; };

function createUsageAccumulator(runtime, sinceMs = Number.NaN) {
  let bestCodex = null;
  let codexTurns = 0;
  const byKey = new Map();
  let seq = 0;
  const inWindow = (rawTs) => {
    const ts = Date.parse(rawTs ?? '');
    return !(Number.isFinite(sinceMs) && Number.isFinite(ts) && ts < sinceMs);
  };

  return {
    feedLine(line) {
      const row = parseJsonSafe(line);
      if (!row) return;
      if (runtime === 'codex') {
        if (row.type !== 'event_msg' || row.payload?.type !== 'token_count' || !inWindow(row.timestamp)) return;
        const u = row.payload?.info?.total_token_usage;
        if (!u || typeof u !== 'object') return;
        const rawInput = numOrZero(u.input_tokens);
        const cached = numOrZero(u.cached_input_tokens);
        const cacheWrite = numOrZero(u.cache_write_input_tokens);
        const output = numOrZero(u.output_tokens);
        const curTotal = numOrZero(u.total_tokens) || rawInput + output;
        if (!bestCodex || curTotal >= bestCodex.totalTokens) {
          bestCodex = {
            cachedInputTokens: cached,
            cacheWriteTokens: cacheWrite,
            inputTokens: Math.max(0, rawInput - cached - cacheWrite),
            outputTokens: output,
            reasoningTokens: numOrZero(u.reasoning_output_tokens),
            totalTokens: curTotal,
          };
        }
        codexTurns += 1;
      } else if (runtime === 'claude') {
        if (row.type !== 'assistant' || !inWindow(row.timestamp)) return;
        const u = row.message?.usage;
        if (!u || typeof u !== 'object') return;
        const key = row.message?.id || row.requestId || row.uuid || `seq:${seq++}`;
        const entry = {
          cachedInputTokens: numOrZero(u.cache_read_input_tokens),
          cacheWriteTokens: numOrZero(u.cache_creation_input_tokens),
          inputTokens: numOrZero(u.input_tokens),
          outputTokens: numOrZero(u.output_tokens),
          reasoningTokens: numOrZero(u.output_tokens_details?.thinking_tokens),
        };
        const prev = byKey.get(key);
        if (!prev || entry.outputTokens >= prev.outputTokens) byKey.set(key, entry);
      } else if (runtime === 'antigravity') {
        if (row.type !== 'PLANNER_RESPONSE' || !inWindow(row.created_at)) return;
        if (typeof row.input_tokens !== 'number' && typeof row.output_tokens !== 'number') return;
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
      const out = {
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        hasUsage: false,
        inputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        runtime,
        totalTokens: 0,
        turns: 0,
        uncachedPlusOutputTokens: 0,
      };
      if (runtime === 'codex' && bestCodex) {
        Object.assign(out, bestCodex, { hasUsage: true, turns: codexTurns });
      } else if (runtime === 'claude' || runtime === 'antigravity') {
        for (const u of byKey.values()) {
          out.hasUsage = true;
          out.turns += 1;
          addTokens(out, u, TOKEN_KEYS.slice(0, 5));
        }
        out.totalTokens = out.inputTokens + out.cachedInputTokens + out.cacheWriteTokens + out.outputTokens;
      }
      out.uncachedPlusOutputTokens = Math.max(0, out.totalTokens - out.cachedInputTokens);
      return out;
    },
  };
}

export function extractUsageFromJsonl(text, { runtime, sinceMs = Number.NaN } = {}) {
  const acc = createUsageAccumulator(runtime, sinceMs);
  const needle = USAGE_LINE_NEEDLES[runtime];
  if (needle && typeof text === 'string') {
    for (const line of text.split('\n')) if (line && line.includes(needle)) acc.feedLine(line);
  }
  return acc.finish();
}

export function extractUsageFromFile(file, { chunkBuf, maxLineBytes = MAX_STREAM_LINE_BYTES, runtime, sinceMs = Number.NaN } = {}) {
  const acc = createUsageAccumulator(runtime, sinceMs);
  const needleBuf = USAGE_LINE_NEEDLE_BUFS[runtime];
  if (!needleBuf) return { ...acc.finish(), readFailed: false, truncated: false };
  const { readFailed, truncated } = scanFileLines(file, (line) => acc.feedLine(line), { chunkBuf, maxLineBytes, needleBuf });
  return { ...acc.finish(), readFailed, truncated };
}

export function summarizeAgentUsage(
  matchedTranscripts,
  { commits = [], greenCommits = new Set(), retries = 0, sampled = false, sinceMs = Number.NaN, skippedOversizedFiles = 0 } = {}
) {
  const makeBucket = () => ({
    cachedInputTokens: 0, cacheWriteTokens: 0, inputTokens: 0, outputTokens: 0, reasoningTokens: 0,
    sessionsScanned: 0, sessionsWithUsage: 0, totalTokens: 0, uncachedPlusOutputTokens: 0,
  });
  const providers = { antigravity: makeBucket(), claude: makeBucket(), codex: makeBucket() };
  const landedSessionIds = new Set(commits.map((c) => c?.session).filter(Boolean));
  let totalSkippedOversized = Math.max(0, Number(skippedOversizedFiles) || 0);
  const streamBuf = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);

  for (const item of matchedTranscripts) {
    const bucket = providers[item.runtime];
    if (!bucket) continue;
    bucket.sessionsScanned += 1;
    let u;
    if (typeof item.text === 'string') u = extractUsageFromJsonl(item.text, { runtime: item.runtime, sinceMs });
    else if (typeof item.file === 'string') {
      u = extractUsageFromFile(item.file, { chunkBuf: streamBuf, runtime: item.runtime, sinceMs });
      if (u.truncated || u.readFailed) totalSkippedOversized += 1;
    } else continue;
    if (!u.hasUsage) continue;
    bucket.sessionsWithUsage += 1;
    addTokens(bucket, u);
  }

  const usageSampled = Boolean(sampled || totalSkippedOversized > 0);
  const totals = { ...makeBucket(), cacheHitPct: null, skippedOversizedFiles: totalSkippedOversized, usageSampled, usdSpend: null };
  for (const p of Object.values(providers)) {
    totals.sessionsScanned += p.sessionsScanned;
    totals.sessionsWithUsage += p.sessionsWithUsage;
    addTokens(totals, p);
  }
  const denom = totals.inputTokens + totals.cachedInputTokens + totals.cacheWriteTokens;
  if (denom > 0) totals.cacheHitPct = round1((totals.cachedInputTokens * 100) / denom);

  const landedCommits = commits.length;
  const hasGreenTracking = greenCommits instanceof Set;
  const verifiedGreenCommits = hasGreenTracking
    ? commits.filter((c) => greenCommits.has(c.sha)).length
    : null;
  const perCommit = (n) => (!usageSampled && n > 0 && totals.totalTokens > 0 ? Math.round(totals.totalTokens / n) : null);
  return {
    byProvider: providers,
    outcomes: {
      landedCommits,
      landedSessions: landedSessionIds.size,
      retries,
      tokensPerLandedCommit: perCommit(landedCommits),
      tokensPerVerifiedGreenCommit: hasGreenTracking ? perCommit(verifiedGreenCommits) : null,
      unverifiedLandedCommits: hasGreenTracking ? landedCommits - verifiedGreenCommits : null,
      verifiedGreenCommits,
    },
    totals,
  };
}
