import { closeSync, openSync, readSync } from 'node:fs';

import { MAX_STREAM_LINE_BYTES, STREAM_CHUNK_BYTES } from './collect-shared.mjs';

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
