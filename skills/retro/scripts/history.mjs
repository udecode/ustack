// Append-only per-repo history ledger at <git-common-dir>/retro-history.jsonl.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { parseJsonSafe, round1 } from './collect-shared.mjs';

export const historyPathFor = (commonDir) => path.join(commonDir, 'retro-history.jsonl');

export function readRetroHistory(commonDir) {
  const file = historyPathFor(commonDir);
  if (!existsSync(file)) return [];
  const rows = [];
  for (const line of readFileSync(file, 'utf-8').split('\n')) {
    const parsed = line.trim() ? parseJsonSafe(line) : null;
    if (parsed && typeof parsed === 'object') rows.push(parsed);
  }
  return rows;
}

export function detectLeadModel(targetRoot) {
  for (const [rel, re] of [
    ['AGENTS.md', /leads on `([^`\s@]+)/u],
    ['.claude/pstack-models.md', /^feature,\s*refactoring:\s*([^\s@,#]+)/mu],
  ]) {
    const file = path.join(targetRoot, rel);
    if (!existsSync(file)) continue;
    const m = readFileSync(file, 'utf-8').match(re);
    if (m) return m[1];
  }
  return null;
}

export function collectImpossibleList(targetRoot) {
  const rel = 'docs/plans/impossible.tsv';
  const file = path.join(targetRoot, rel);
  const currentLeadModel = detectLeadModel(targetRoot);
  if (!existsSync(file)) return { currentLeadModel, dueRerun: [], exists: false, open: [], openCount: 0, path: rel };
  const open = [];
  for (const raw of readFileSync(file, 'utf-8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [id = '', task = '', failingCheck = '', model = '', date = '', status = 'open', note = ''] = line.split('\t');
    if (id.toLowerCase() === 'id' && task.toLowerCase() === 'task') continue;
    if ((status || 'open').trim().toLowerCase() !== 'open') continue;
    open.push({ date: date.trim(), failingCheck: failingCheck.trim(), id: id.trim(), model: model.trim(), note: note.trim(), status: 'open', task: task.trim() });
  }
  const dueRerun = currentLeadModel ? open.filter((row) => row.model && row.model !== currentLeadModel) : [];
  return { currentLeadModel, dueRerun, exists: true, open, openCount: open.length, path: rel };
}

const CODE_HEALTH_SIGNAL_KEYS = [
  'businessPacksFiles', 'businessPacksMb', 'businessTestFiles', 'businessTestMb', 'deleteToAddPct',
  'demoCount', 'distTotalMb', 'fixToRefactorRatio', 'giantTotalCount', 'hostLoad1m', 'hostRunawayCount',
  'knipTotal', 'nonRegistryTemplateGlueCount', 'plateReactGzipKb', 'plateVerifyGiantCount',
  'plateVerifySrcFiles', 'plateVerifySrcLoc', 'plateVerifySrcMb', 'pliteCoreGzipKb',
  'pliteInternalBridges', 'pliteReactGzipKb', 'spaceDocPreloadCount', 'spaceDocPreloadGzipKb',
  'substrateUndisposedHacks', 'unattachedMergedBranches',
];

export function snapshotMetrics(report) {
  const slowest = report.stepTimings?.slowest?.[0] ?? null;
  const heaviest = report.stepTimings?.last24h?.heaviest?.[0] ?? report.stepTimings?.heaviest?.[0] ?? null;
  const events = report.queue?.localCiEvents?.counts ?? report.scanners?.checkAudit?.events ?? null;
  const ch = report.codeHealth?.signals ?? {};
  const usage = report.agentUsage ?? null;
  const metrics = {
    agentCacheHitPct: usage?.totals?.cacheHitPct ?? null,
    agentSessionsWithUsage: usage?.totals?.sessionsWithUsage ?? null,
    agentTokensPerLandedCommit: usage?.outcomes?.tokensPerLandedCommit ?? null,
    agentTotalTokens: usage?.totals?.totalTokens ?? null,
    agentUncachedPlusOutputTokens: usage?.totals?.uncachedPlusOutputTokens ?? null,
    codeHealthDegraded: report.codeHealth?.status === 'degraded',
    commits: report.git?.total ?? 0,
    convergenceOverrideCount: report.convergenceOverrides?.length ?? 0,
    corrections: report.ownerPrompts?.counts?.correction ?? 0,
    deliveryBytesStatus: report.codeHealth?.deliveryBytes?.status ?? null,
    executedStepHours24h: report.stepTimings?.last24h?.executedHours ?? null,
    feat: report.git?.types?.feat ?? 0,
    fix: report.git?.types?.fix ?? 0,
    heaviestStep24h: heaviest?.step ?? null,
    heaviestStepSec24h: heaviest?.totalSec ?? null,
    impossibleDueRerun: report.impossible?.dueRerun?.length ?? 0,
    impossibleOpen: report.impossible?.openCount ?? 0,
    localCiFlakes: events?.flake ?? null,
    localCiGreens: events?.green ?? null,
    localCiReds: events?.red ?? null,
    onNextRedMinutes: report.queue?.localCiEvents?.onNextRedMinutes ?? null,
    onNextRedPct: report.queue?.localCiEvents?.onNextRedPct ?? null,
    oversizedScripts: report.scanners?.checkAudit?.oversizedScripts ?? null,
    perfGatePasses7d: report.queue?.localCi?.perfGate?.passed ?? null,
    reverts: report.git?.reverts ?? 0,
    slowestAvgSec: slowest?.avgSec ?? null,
    slowestStep: slowest?.step ?? null,
    worktrees: report.git?.worktreeCount ?? 0,
  };
  for (const key of CODE_HEALTH_SIGNAL_KEYS) metrics[key] = ch[key] ?? null;
  return metrics;
}

const TARGET_OPS = {
  '<': (a, b) => a < b,
  '<=': (a, b) => a <= b,
  '==': (a, b) => a === b,
  '>': (a, b) => a > b,
  '>=': (a, b) => a >= b,
};

const checkMetricTarget = (actual, target) =>
  typeof actual === 'number' && Number.isFinite(actual) && target && typeof target.value === 'number' && TARGET_OPS[target.op]
    ? TARGET_OPS[target.op](actual, target.value)
    : null;

const numDelta = (now, prev) => (typeof now === 'number' && typeof prev === 'number' ? round1(now - prev) : null);

const RELAPSE_DOMAIN_PATTERNS = [
  ['retro-self', /\b(?:retro|sensor|collect\.mjs|health-snapshot|delivery-sensor|usage-telemetry|history\.mjs|stale-green|retro-self|retro-scan|retro-handoff|retro-recording|retro-collector)\b/iu],
  ['cleanup-worktrees', /\b(?:worktree|cleanup|prune|reaper|daemon|orphan|stale-head-branch)\b/iu],
  ['local-ci', /\b(?:local-ci|attribution|bisect|dispatch|flake|interrupted|log-retention|resume-failed|operator-rollover|operator-watchdog|stalled-dispatch)\b/iu],
  ['www-typecheck-build', /\b(?:www-typecheck|www-cold-typecheck|www-bun-check|tsbuildinfo|www-landing|www-build|www-cache|www-fast-tests)\b/iu],
  ['perf-gate', /\b(?:perf-gate|quiet-perf|cross-editor|perf-starvation)\b/iu],
  ['bundle-size', /\b(?:bundle|preload|lens-leak|first-edit-bytes|consumer-bundle)\b/iu],
  ['test-selection', /\b(?:selector|land-speed|lint-type-aware|package-tests|lint-task|shadow-missed|shadow-paths|value-records)\b/iu],
  ['templates-sync', /\b(?:template-sync|private-apps|private-space|private-paper|private-agent|sync-plate|template-typecheck|template-land|template-helpers)\b/iu],
  ['release-ga', /\b(?:beta\d+|auto-release|ga-cutover|ga-freeze|ga-split|ga-starters|api-reference|release-channel|nodenext)\b/iu],
  ['registry-monolith', /\b(?:registry|drawer|monolith|giant|knip|bridge|security-kernel|untrack-overlays|untrack-registry|untrack-generated|untrack-changelog)\b/iu],
  ['plate-verify', /\b(?:plate-verify|security-proof|catalog-parity|probe-registry|fail-closed|mutation-canary|demo-fixtures|suite-collapse)\b/iu],
];

const STOP_TOKENS = new Set([
  'add', 'all', 'and', 'auto', 'conv', 'conv1', 'conv2', 'conv3', 'cut', 'fix', 'for', 'from', 'gate',
  'hardening', 'more', 'only', 'pass', 'pr1', 'run', 'split', 'step', 'steps', 'test', 'the', 'with',
]);

function domainsForCut(cut) {
  const text = `${cut.id ?? ''} ${cut.title ?? ''} ${cut.label ?? ''}`;
  const matched = RELAPSE_DOMAIN_PATTERNS.filter(([, re]) => re.test(text)).map(([domain]) => domain);
  if (matched.length > 0) return matched;
  const fallback = String(cut.id ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((tok) => tok.length >= 4 && !STOP_TOKENS.has(tok) && !/^(?:r\d+|cut\d+[a-z]?)$/u.test(tok));
  return fallback.length > 0 ? [`topic:${fallback[0]}`] : [];
}

export function detectRetroRelapses(history, { minCuts = 3, minRuns = 2 } = {}) {
  const buckets = new Map();
  const seenCommitCuts = new Set();
  for (let runIdx = 0; runIdx < history.length; runIdx += 1) {
    const run = history[runIdx];
    const runAt = run?.at ?? null;
    for (const cut of Array.isArray(run?.cuts) ? run.cuts : []) {
      if (cut?.status !== 'executed' || !cut?.id) continue;
      if (cut.commit) {
        const dedupeKey = `${cut.id}:${cut.commit}`;
        if (seenCommitCuts.has(dedupeKey)) continue;
        seenCommitCuts.add(dedupeKey);
      }
      for (const domain of domainsForCut(cut)) {
        const cur = buckets.get(domain) ?? { cuts: [], domain, firstAt: runAt, lastAt: runAt, runIndices: new Set() };
        cur.cuts.push({ at: runAt, commit: cut.commit ?? null, id: cut.id, title: cut.title ?? cut.label ?? cut.id });
        cur.runIndices.add(runIdx);
        if (runAt && (!cur.firstAt || runAt < cur.firstAt)) cur.firstAt = runAt;
        if (runAt && (!cur.lastAt || runAt > cur.lastAt)) cur.lastAt = runAt;
        buckets.set(domain, cur);
      }
    }
  }
  return [...buckets.values()]
    .filter((b) => b.cuts.length >= minCuts && b.runIndices.size >= minRuns)
    .map((b) => ({
      cutCount: b.cuts.length,
      domain: b.domain,
      escalation: 'attack-the-premise',
      firstAt: b.firstAt,
      lastAt: b.lastAt,
      recentCuts: b.cuts.slice(-5).map((c) => c.id),
      runCount: b.runIndices.size,
    }))
    .sort((a, b) => b.cutCount - a.cutCount || b.runCount - a.runCount || a.domain.localeCompare(b.domain));
}

const DELTA_KEYS = [
  'commits', 'corrections', 'deleteToAddPct', 'distTotalMb', 'fixToRefactorRatio', 'giantTotalCount',
  'hostLoad1m', 'hostRunawayCount', 'knipTotal', 'localCiGreens', 'localCiReds',
  'nonRegistryTemplateGlueCount', 'onNextRedMinutes', 'onNextRedPct', 'oversizedScripts',
  'perfGatePasses7d', 'plateReactGzipKb', 'pliteCoreGzipKb', 'pliteInternalBridges',
  'pliteReactGzipKb', 'slowestAvgSec', 'spaceDocPreloadCount', 'spaceDocPreloadGzipKb',
  'substrateUndisposedHacks', 'unattachedMergedBranches', 'worktrees',
];

export function summarizeRetroHistory(currentMetrics, history) {
  if (!history.length) {
    return { deltas: null, lastRunAt: null, priorCuts: { deferred: [], dropped: [], executed: [] }, priorRuns: 0, regressedCuts: [], relapseClusters: [] };
  }
  const last = history.at(-1);
  const prev = last.metrics ?? {};
  const deltas = {};
  for (const key of DELTA_KEYS) {
    const d = numDelta(currentMetrics[key], prev[key]);
    if (d !== null) deltas[key] = { before: prev[key], delta: d, now: currentMetrics[key] };
  }
  const latestById = new Map();
  for (const run of history) {
    for (const cut of Array.isArray(run.cuts) ? run.cuts : []) {
      if (!cut?.id || !cut?.status) continue;
      latestById.set(cut.id, {
        at: run.at ?? null,
        commit: cut.commit ?? null,
        id: cut.id,
        reason: cut.reason ?? null,
        status: cut.status,
        ...(cut.target ? { target: cut.target } : {}),
        title: cut.title ?? cut.id,
      });
    }
  }
  const priorCuts = { deferred: [], dropped: [], executed: [] };
  const regressedCuts = [];
  for (const cut of latestById.values()) {
    if (priorCuts[cut.status]) priorCuts[cut.status].push(cut);
    if (cut.status === 'executed' && cut.target?.metric) {
      const actual = currentMetrics[cut.target.metric];
      if (checkMetricTarget(actual, cut.target) === false) {
        regressedCuts.push({ actual, at: cut.at, commit: cut.commit, id: cut.id, metric: cut.target.metric, op: cut.target.op, target: cut.target.value, title: cut.title });
      }
    }
  }
  const nowMs = Date.now();
  const priorLanes = [];
  const seenLanes = new Set();
  for (const run of [...history].reverse()) {
    const runMs = Date.parse(run.at ?? '');
    const ageHours = Number.isFinite(runMs) ? round1((nowMs - runMs) / 3_600_000) : null;
    for (const lane of Array.isArray(run.lanes) ? run.lanes : []) {
      const key = String(lane ?? '').trim();
      if (!key || seenLanes.has(key)) continue;
      seenLanes.add(key);
      priorLanes.push({ ageHours, at: run.at ?? null, lane: key, status: ageHours === null ? 'missing' : ageHours <= 24 ? 'fresh' : 'stale' });
    }
  }
  return { deltas, lastRunAt: last.at ?? null, priorCuts, priorLanes, priorRuns: history.length, regressedCuts, relapseClusters: detectRetroRelapses(history) };
}

const VALID_CUT_STATUSES = new Set(['deferred', 'dropped', 'executed']);

export function parseCutsArg(cutsJson) {
  if (cutsJson == null || cutsJson === '') return [];
  let parsed;
  try { parsed = typeof cutsJson === 'string' ? JSON.parse(cutsJson) : cutsJson; } catch (error) {
    throw new Error(`Invalid --cuts JSON: ${error.message}`);
  }
  if (!Array.isArray(parsed)) throw new Error('Invalid --cuts value: expected a JSON array of cut objects.');
  for (const [i, cut] of parsed.entries()) {
    if (!cut || typeof cut !== 'object' || Array.isArray(cut)) throw new Error(`Invalid --cuts[${i}]: expected an object.`);
    if (!cut.id || typeof cut.id !== 'string') throw new Error(`Invalid --cuts[${i}]: missing string "id".`);
    if (!VALID_CUT_STATUSES.has(cut.status)) throw new Error(`Invalid --cuts[${i}].status (${JSON.stringify(cut.status)}): expected executed|deferred|dropped.`);
    if (cut.resolvesThemes !== undefined && (!Array.isArray(cut.resolvesThemes) || cut.resolvesThemes.some((t) => typeof t !== 'string' || !t.trim()))) {
      throw new Error(`Invalid --cuts[${i}].resolvesThemes: expected an array of non-empty strings.`);
    }
    if (
      cut.target !== undefined &&
      (!cut.target || typeof cut.target !== 'object' || Array.isArray(cut.target) || typeof cut.target.metric !== 'string' || !cut.target.metric.trim() || !TARGET_OPS[cut.target.op] || typeof cut.target.value !== 'number' || !Number.isFinite(cut.target.value))
    ) {
      throw new Error(`Invalid --cuts[${i}].target: expected { metric, op (<=|<|>=|>|==), value }.`);
    }
  }
  return parsed;
}

export function parseLanesArg(lanesArg) {
  if (lanesArg == null || lanesArg === '') return [];
  if (Array.isArray(lanesArg)) return lanesArg.map((v) => String(v ?? '').trim()).filter(Boolean);
  const raw = String(lanesArg).trim();
  if (!raw) return [];
  if (raw.startsWith('[')) {
    let parsed;
    try { parsed = JSON.parse(raw); } catch (error) { throw new Error(`Invalid --lanes JSON: ${error.message}`); }
    if (!Array.isArray(parsed)) throw new Error('Invalid --lanes value: expected a JSON array or comma-separated list.');
    return parsed.map((v) => String(v ?? '').trim()).filter(Boolean);
  }
  return raw.split(',').map((v) => v.trim()).filter(Boolean);
}

export function appendRetroHistory(commonDir, entry) {
  const file = historyPathFor(commonDir);
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(entry)}\n`);
  return file;
}

function snapshotOwnerRepeatThemes(report, cuts) {
  const themes = Array.isArray(report.ownerPrompts?.repeatThemes) ? report.ownerPrompts.repeatThemes : [];
  const resolved = new Set();
  for (const cut of cuts) {
    if (cut.status !== 'executed') continue;
    resolved.add(cut.id);
    if (Array.isArray(cut.resolvesThemes)) for (const t of cut.resolvesThemes) resolved.add(t.trim());
  }
  return themes.filter((t) => t?.theme && typeof t.theme === 'string').map((t) => ({ count: t.count, id: t.theme, resolved: resolved.has(t.theme) }));
}

export function recordRetroRun(commonDir, report, cutsJson, lanesArg = null) {
  const cuts = parseCutsArg(cutsJson);
  const lanes = parseLanesArg(lanesArg);
  return appendRetroHistory(commonDir, {
    at: report.collectedAt,
    cuts,
    days: report.days,
    ...(lanes.length ? { lanes } : {}),
    metrics: snapshotMetrics(report),
    ownerRepeatThemes: snapshotOwnerRepeatThemes(report, cuts),
  });
}
