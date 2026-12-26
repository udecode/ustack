import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import path from 'node:path';

import { MAX_STREAM_LINE_BYTES, parseJsonSafe, round1, round2, scanFileLines } from './collect-shared.mjs';

const optionalImport = async (rel) => {
  try { return await import(new URL(rel, import.meta.url).href); } catch { return null; }
};
const repoStepsMod = await optionalImport('../../../../tooling/scripts/check/steps.mjs');
const repoRulesMod = await optionalImport('../../../../tooling/scripts/local-ci-rules.mjs');
const defaultLiveCheckSteps = repoStepsMod?.liveCheckSteps ?? null;

const CHECK_STEPS_MAX_BYTES = 16 * 1024 * 1024;
const LOCAL_CI_RUN_KINDS = new Set(['flake', 'green', 'passed', 'red']);
const LOCAL_CI_EVENT_FIELDS = [
  'at', 'attribution', 'attributionUpdate', 'commit', 'culprit', 'dry', 'event', 'head', 'kind',
  'known', 'offNext', 'privateTip', 'range', 'redSince', 'refs', 'sha', 'step', 'tip', 'ts', 'type', 'wake',
];

export const LOCAL_CI_FULL_GREEN_REF = 'refs/pstack/local-ci-green';
export const LOCAL_CI_PACKAGES_GREEN_REF = 'refs/pstack/local-ci-green-packages';
export const LOCAL_CI_WWW_GREEN_REF = 'refs/pstack/local-ci-green-www';

const isDeployStep = (step) => typeof step === 'string' && (step.startsWith('deploy-') || step.startsWith('sync-template-'));
const isPerfStep = (step) => step === 'cross-editor-perf-gate';
const isStickyStep = (step) => isDeployStep(step) || isPerfStep(step);
const eventTs = (e) => Date.parse(e?.at ?? e?.ts ?? '');
const eventKind = (e) => e?.kind ?? e?.event ?? e?.type ?? 'unknown';
const eventTip = (e) => e?.tip ?? e?.sha ?? e?.head ?? e?.commit ?? '';
const isRealRunEvent = (e) => Boolean(e && !e.dry && !e.offNext && LOCAL_CI_RUN_KINDS.has(e.kind));

const makeModeMap = () => ({ dev: { fails: 0, runs: 0, totalSec: 0 }, land: { fails: 0, runs: 0, totalSec: 0 }, localCi: { fails: 0, runs: 0, totalSec: 0 } });
const makeTimingBucket = () => ({ byMode: makeModeMap(), byStep: new Map(), covered: 0, totalSec: 0 });
const stepRunMode = (row) => {
  if (
    row.worktree === 'local-ci' ||
    row.run ||
    row.mode === 'ci' ||
    row.mode === 'local-ci' ||
    row.mode === 'localCi'
  ) {
    return 'localCi';
  }
  if (row.mode === 'land' || row.landing === true) {
    return 'land';
  }
  return 'dev';
};

function recordStepTiming(bucket, row) {
  const step = row.step ?? 'unknown';
  const cur = bucket.byStep.get(step) ?? { byMode: makeModeMap(), covered: 0, fails: 0, maxSec: 0, runs: 0, totalSec: 0 };
  bucket.byStep.set(step, cur);
  if (row.covered) {
    cur.covered += 1;
    bucket.covered += 1;
    return;
  }
  const mode = stepRunMode(row);
  const sec = Number(row.seconds ?? 0) || 0;
  const failed = Number(row.exit ?? 0) !== 0;
  cur.runs += 1;
  cur.totalSec += sec;
  if (sec > cur.maxSec) cur.maxSec = sec;
  if (failed) cur.fails += 1;
  bucket.totalSec += sec;
  for (const target of [cur.byMode[mode], bucket.byMode[mode]]) {
    target.runs += 1;
    target.totalSec += sec;
    if (failed) target.fails += 1;
  }
}

function summarizeStepTimings(bucket) {
  let runs = 0;
  const rows = [];
  for (const [step, s] of bucket.byStep.entries()) {
    if (s.runs === 0) continue;
    runs += s.runs;
    rows.push({
      avgSec: round1(s.totalSec / s.runs),
      covered: s.covered,
      failRatePct: round1((s.fails / s.runs) * 100),
      fails: s.fails,
      landFails: s.byMode.land.fails,
      landRuns: s.byMode.land.runs,
      landSec: Math.round(s.byMode.land.totalSec),
      localCiFails: s.byMode.localCi.fails,
      localCiRuns: s.byMode.localCi.runs,
      maxSec: round1(s.maxSec),
      runs: s.runs,
      step,
      totalSec: Math.round(s.totalSec),
    });
  }
  const byMode = Object.fromEntries(
    Object.entries(bucket.byMode).map(([k, v]) => [k, { fails: v.fails, hours: round2(v.totalSec / 3600), runs: v.runs, totalSec: Math.round(v.totalSec) }])
  );
  return {
    byMode,
    covered: bucket.covered,
    executedHours: round2(bucket.totalSec / 3600),
    heaviest: [...rows].sort((a, b) => b.totalSec - a.totalSec).slice(0, 8),
    mostFailing: rows.filter((r) => r.fails > 0).sort((a, b) => b.fails - a.fails || b.failRatePct - a.failRatePct).slice(0, 8),
    runs,
    slowest: [...rows].sort((a, b) => b.avgSec - a.avgSec).slice(0, 8),
    totalSec: Math.round(bucket.totalSec),
  };
}

function readTailInfo(file, maxBytes = 4 * 1024 * 1024) {
  const st = statSync(file);
  if (st.size <= maxBytes) return { sizeBytes: st.size, text: readFileSync(file, 'utf-8'), truncated: false };
  const buf = Buffer.allocUnsafe(maxBytes);
  const fd = openSync(file, 'r');
  let bytesRead = 0;
  try {
    bytesRead = readSync(fd, buf, 0, maxBytes, st.size - maxBytes);
  } finally {
    closeSync(fd);
  }
  const text = buf.subarray(0, bytesRead).toString('utf-8');
  const firstNl = text.indexOf('\n');
  return { sizeBytes: st.size, text: firstNl === -1 ? '' : text.slice(firstNl + 1), truncated: true };
}

export function collectCheckTimings(commonDir, sinceMs, now = Date.now(), sinceLastRetroMs = null) {
  const file = path.join(commonDir, 'plate-check-steps.jsonl');
  if (!existsSync(file)) return null;
  const since24h = now - 86_400_000;
  const fullBucket = makeTimingBucket();
  const last24hBucket = makeTimingBucket();
  const sinceLastRetroBucket = Number.isFinite(sinceLastRetroMs) ? makeTimingBucket() : null;
  const tail = readTailInfo(file, CHECK_STEPS_MAX_BYTES);
  let oldestMs = Number.POSITIVE_INFINITY;
  let newestMs = Number.NEGATIVE_INFINITY;
  for (const line of tail.text.split('\n')) {
    if (!line.trim()) continue;
    const row = parseJsonSafe(line);
    if (!row) continue;
    const ts = Date.parse(row.at ?? '');
    if (Number.isFinite(ts)) {
      if (ts < oldestMs) oldestMs = ts;
      if (ts > newestMs) newestMs = ts;
      if (ts < sinceMs) continue;
    }
    recordStepTiming(fullBucket, row);
    if (Number.isFinite(ts) && ts >= since24h) recordStepTiming(last24hBucket, row);
    if (sinceLastRetroBucket && Number.isFinite(ts) && ts >= sinceLastRetroMs) recordStepTiming(sinceLastRetroBucket, row);
  }
  const full = summarizeStepTimings(fullBucket);
  return {
    ...full,
    last24h: summarizeStepTimings(last24hBucket),
    newestAt: Number.isFinite(newestMs) ? new Date(newestMs).toISOString() : null,
    oldestAt: Number.isFinite(oldestMs) ? new Date(oldestMs).toISOString() : null,
    sinceLastRetro: sinceLastRetroBucket ? { ...summarizeStepTimings(sinceLastRetroBucket), sinceAt: new Date(sinceLastRetroMs).toISOString() } : null,
    sizeBytes: tail.sizeBytes,
    truncated: tail.truncated,
    windowHours: Number.isFinite(oldestMs) && Number.isFinite(newestMs) && newestMs >= oldestMs ? round1((newestMs - oldestMs) / 3_600_000) : null,
  };
}

function fallbackActiveRedEvents(state, events, isAncestor, validSteps) {
  const active = new Map();
  for (const ev of events ?? []) {
    if (!isRealRunEvent(ev)) continue;
    if (ev.kind === 'green') {
      for (const step of [...active.keys()]) if (!isStickyStep(step)) active.delete(step);
    } else if (ev.kind === 'passed' || ev.kind === 'flake') {
      if (ev.step) active.delete(ev.step);
    } else if (ev.kind === 'red' && ev.step && (!validSteps || validSteps.has(ev.step))) {
      active.set(ev.step, ev);
    }
  }
  const passed = state?.passed ?? {};
  for (const [step, ev] of [...active]) {
    const passedTip = passed[step];
    if (passedTip && ev.tip && passedTip !== ev.tip && isAncestor(ev.tip, passedTip)) active.delete(step);
  }
  return active;
}

export function deriveActiveLocalCiReds(
  state,
  events,
  isAncestor = () => false,
  { validSteps = defaultLiveCheckSteps } = {}
) {
  const active = repoRulesMod?.activeRedEvents
    ? repoRulesMod.activeRedEvents(state, events, isAncestor, { validSteps })
    : fallbackActiveRedEvents(state, events, isAncestor, validSteps);
  return [...active.entries()]
    .filter(([, ev]) => ev.kind === 'red')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([step, ev]) => ({ kind: ev.kind, since: ev.redSince ?? ev.at ?? null, step, tip: ev.tip ? String(ev.tip).slice(0, 10) : null }));
}

export function summarizePerfGateHealth(events, sinceMs, activeReds = []) {
  let deferred = 0;
  let passed = 0;
  let red = 0;
  let lastPassedAt = null;
  let lastDeferredAt = null;
  for (const ev of events ?? []) {
    if (!ev || ev.dry || ev.offNext) continue;
    if (ev.kind === 'passed' && isPerfStep(ev.step) && (!lastPassedAt || String(ev.at ?? '') > lastPassedAt)) lastPassedAt = ev.at ?? null;
    const ts = eventTs(ev);
    if (!Number.isFinite(ts) || ts < sinceMs) continue;
    if (ev.kind === 'perf-deferred' || (isPerfStep(ev.step) && ev.kind === 'deferred')) {
      deferred += 1;
      if (!lastDeferredAt || String(ev.at ?? '') > lastDeferredAt) lastDeferredAt = ev.at ?? null;
    } else if (ev.kind === 'passed' && isPerfStep(ev.step)) passed += 1;
    else if (ev.kind === 'red' && isPerfStep(ev.step)) red += 1;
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

function dateBounds(rows) {
  let oldestMs = Number.POSITIVE_INFINITY;
  let newestMs = Number.NEGATIVE_INFINITY;
  for (const r of rows) {
    const ts = eventTs(r);
    if (Number.isFinite(ts)) {
      if (ts < oldestMs) oldestMs = ts;
      if (ts > newestMs) newestMs = ts;
    }
  }
  return {
    coveredFrom: Number.isFinite(oldestMs) ? new Date(oldestMs).toISOString() : null,
    coveredTo: Number.isFinite(newestMs) ? new Date(newestMs).toISOString() : null,
  };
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
  const { readFailed, truncated } = scanFileLines(
    file,
    (line) => {
      if (!line.trim()) return;
      const parsed = parseJsonSafe(line);
      if (!parsed || typeof parsed !== 'object') return;
      const compact = {};
      for (const key of LOCAL_CI_EVENT_FIELDS) if (parsed[key] !== undefined) compact[key] = parsed[key];
      rows.push(compact);
    },
    { maxLineBytes }
  );
  return { ...dateBounds(rows), rows, sizeBytes, truncated: Boolean(truncated || readFailed) };
}

const isLegacyAttributionFollowup = (row, prevPending) => {
  if (!prevPending || row.kind !== 'red' || !row.attribution || row.attribution === 'pending') return false;
  if (row.redSince && (row.redSince === prevPending.at || row.redSince === prevPending.redSince)) return true;
  const [prevTs, curTs] = [eventTs(prevPending), eventTs(row)];
  return Number.isFinite(prevTs) && Number.isFinite(curTs) && curTs >= prevTs && curTs - prevTs <= 30 * 60_000;
};

export function foldLocalCiAttributionUpdates(rows) {
  const folded = [];
  const openRedByKey = new Map();
  const pendingRedByKey = new Map();
  const foldedUpdateTimestamps = [];
  const maps = [openRedByKey, pendingRedByKey];

  for (const row of rows ?? []) {
    if (!row || typeof row !== 'object') continue;
    const kind = eventKind(row);
    if (kind === 'green') {
      for (const m of maps) for (const [k, idx] of [...m]) if (!isStickyStep(folded[idx]?.step)) m.delete(k);
      folded.push(row);
      continue;
    }
    if (kind === 'passed' || kind === 'flake') {
      if (row.step) for (const m of maps) for (const [k, idx] of [...m]) if (folded[idx]?.step === row.step) m.delete(k);
      folded.push(row);
      continue;
    }
    if (kind !== 'red') {
      folded.push(row);
      continue;
    }
    const tip = eventTip(row);
    const step = row.step ?? '';
    const key = `${row.dry ? 'dry' : 'real'}|${row.offNext ? 'off' : 'next'}|${tip}|${step}`;
    const existingIdx = row.attributionUpdate
      ? openRedByKey.get(key)
      : pendingRedByKey.has(key) && isLegacyAttributionFollowup(row, folded[pendingRedByKey.get(key)])
        ? pendingRedByKey.get(key)
        : undefined;
    if (existingIdx !== undefined || row.attributionUpdate) {
      foldedUpdateTimestamps.push(eventTs(row));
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
        if (row.attribution && row.attribution !== 'pending') pendingRedByKey.delete(key);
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
  return { foldedCount: foldedUpdateTimestamps.length, foldedUpdateTimestamps, rows: folded };
}

export function computeOnNextRedWindow(events, sinceMs, nowMs = Date.now()) {
  const windowMs = Math.max(1, nowMs - sinceMs);
  const active = new Set();
  let windowRedMs = 0;
  let stretchStart = null;
  let stretchesOver30m = 0;
  let maxStretchMin = 0;

  const sorted = [...(events ?? [])]
    .map((event) => ({ event, ts: eventTs(event) }))
    .filter((row) => Number.isFinite(row.ts) && row.ts <= nowMs)
    .sort((a, b) => a.ts - b.ts);

  const closeStretch = (endTs) => {
    if (stretchStart === null) return;
    const clipped = Math.max(stretchStart, sinceMs);
    if (endTs > clipped) {
      const durMs = endTs - clipped;
      windowRedMs += durMs;
      const mins = Math.round(durMs / 60_000);
      if (mins >= 30) stretchesOver30m += 1;
      if (mins > maxStretchMin) maxStretchMin = mins;
    }
    stretchStart = null;
  };

  for (const { event, ts } of sorted) {
    if (!isRealRunEvent(event) || (event.step && isStickyStep(event.step))) continue;
    const wasRed = active.size > 0;
    if (event.kind === 'green') active.clear();
    else if (event.kind === 'passed' && event.step) active.delete(event.step);
    else if ((event.kind === 'red' || event.kind === 'flake') && event.step) active.add(event.step);
    const isRed = active.size > 0;
    if (!wasRed && isRed) stretchStart = ts;
    else if (wasRed && !isRed) closeStretch(ts);
  }
  const ongoingRedMinutes = stretchStart !== null && nowMs > Math.max(stretchStart, sinceMs) ? Math.round((nowMs - Math.max(stretchStart, sinceMs)) / 60_000) : 0;
  closeStretch(nowMs);
  return {
    onNextMaxRedStretchMin: maxStretchMin,
    onNextOngoingRedMinutes: ongoingRedMinutes,
    onNextRedMinutes: Math.round(windowRedMs / 60_000),
    onNextRedPct: round1((windowRedMs / windowMs) * 100),
    onNextRedStretchesOver30m: stretchesOver30m,
  };
}

export function collectLocalCiEvents(commonDir, sinceMs, nowMs = Date.now(), preloadedRows = null, lastRetroMs = null) {
  const stream = Array.isArray(preloadedRows)
    ? { ...dateBounds(preloadedRows), rows: preloadedRows, sizeBytes: null, truncated: false }
    : preloadedRows && Array.isArray(preloadedRows.rows)
      ? preloadedRows
      : readLocalCiEventStream(commonDir);
  if (!stream) return null;

  const { foldedUpdateTimestamps, rows } = foldLocalCiAttributionUpdates(stream.rows);
  const countFoldedIn = (startMs, endMs = nowMs) => foldedUpdateTimestamps.filter((ts) => Number.isFinite(ts) && ts >= startMs && ts <= endMs).length;

  const counts = {};
  const redTips = new Set();
  let redStart = null;
  let redMinutes = 0;
  let redStretchesOver30m = 0;
  let maxRedStretchMin = 0;
  const longWindowDays = Math.max(30, Math.round((nowMs - sinceMs) / 86_400_000));
  const longSinceMs = nowMs - longWindowDays * 86_400_000;
  const redStepsLong = new Map();
  let totalReds30d = 0;
  const hasSinceLast = Number.isFinite(lastRetroMs) && lastRetroMs > sinceMs && lastRetroMs < nowMs;
  const recentCounts = {};
  const recentRedTips = new Set();

  for (const r of rows) {
    const ts = eventTs(r);
    if (!Number.isFinite(ts)) continue;
    const kind = eventKind(r);
    const tip = eventTip(r);
    if (ts >= sinceMs) {
      counts[kind] = (counts[kind] ?? 0) + 1;
      if (kind === 'red') {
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
    if (hasSinceLast && ts >= lastRetroMs && ts <= nowMs) {
      recentCounts[kind] = (recentCounts[kind] ?? 0) + 1;
      if (kind === 'red' && tip) recentRedTips.add(String(tip));
    }
    if (ts >= longSinceMs && ts <= nowMs && kind === 'red') {
      totalReds30d += 1;
      const step = r.step ?? 'unknown';
      const cur = redStepsLong.get(step) ?? { reds: 0, step, tips: new Set() };
      cur.reds += 1;
      if (tip) cur.tips.add(String(tip));
      redStepsLong.set(step, cur);
    }
  }
  let ongoingRedMinutes = 0;
  if (redStart !== null && nowMs > redStart) {
    ongoingRedMinutes = Math.round((nowMs - redStart) / 60_000);
    redMinutes += ongoingRedMinutes;
    if (ongoingRedMinutes >= 30) redStretchesOver30m += 1;
    if (ongoingRedMinutes > maxRedStretchMin) maxRedStretchMin = ongoingRedMinutes;
  }
  const topRedSteps = [...redStepsLong.values()]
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
      topRedSteps,
      totalReds: totalReds30d,
    },
    maxRedStretchMin,
    ongoingRedMinutes,
    redMinutes,
    redStretchesOver30m,
    sizeBytes: stream.sizeBytes ?? null,
    truncated: Boolean(stream.truncated),
    ...(hasSinceLast
      ? {
          sinceLastRetro: {
            counts: recentCounts,
            distinctRedTips: recentRedTips.size,
            foldedAttributionUpdates: countFoldedIn(lastRetroMs, nowMs),
            since: new Date(lastRetroMs).toISOString(),
            ...computeOnNextRedWindow(rows, lastRetroMs, nowMs),
          },
        }
      : {}),
    ...computeOnNextRedWindow(rows, sinceMs, nowMs),
  };
}
