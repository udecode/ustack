import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import path from 'node:path';

import { MAX_STREAM_LINE_BYTES, STREAM_CHUNK_BYTES } from './collect-shared.mjs';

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
    byMode: {
      dev: { fails: 0, runs: 0, totalSec: 0 },
      land: { fails: 0, runs: 0, totalSec: 0 },
      localCi: { fails: 0, runs: 0, totalSec: 0 },
    },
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

export const LOCAL_CI_FULL_GREEN_REF = 'refs/pstack/local-ci-green';
export const LOCAL_CI_PACKAGES_GREEN_REF = 'refs/pstack/local-ci-green-packages';
export const LOCAL_CI_WWW_GREEN_REF = 'refs/pstack/local-ci-green-www';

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
