// Append-only per-repo history ledger for /retro compounding memory.
// Stored at <git-common-dir>/retro-history.jsonl so it stays private,
// survives across worktrees, and never pollutes git history.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const historyPathFor = (commonDir) =>
  path.join(commonDir, 'retro-history.jsonl');

export function readRetroHistory(commonDir) {
  const file = historyPathFor(commonDir);
  if (!existsSync(file)) return [];
  const rows = [];
  for (const line of readFileSync(file, 'utf-8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object') rows.push(parsed);
    } catch {
      // Skip malformed line rather than breaking /retro.
    }
  }
  return rows;
}

export function detectLeadModel(targetRoot) {
  const agents = path.join(targetRoot, 'AGENTS.md');
  if (existsSync(agents)) {
    const text = readFileSync(agents, 'utf-8');
    const match = text.match(/leads on `([^`\s@]+)/u);
    if (match) return match[1];
  }
  const sheet = path.join(targetRoot, '.claude/pstack-models.md');
  if (existsSync(sheet)) {
    const text = readFileSync(sheet, 'utf-8');
    const match = text.match(/^feature,\s*refactoring:\s*([^\s@,#]+)/mu);
    if (match) return match[1];
  }
  return null;
}

export function collectImpossibleList(targetRoot) {
  const rel = 'docs/plans/impossible.tsv';
  const file = path.join(targetRoot, rel);
  const currentLeadModel = detectLeadModel(targetRoot);
  if (!existsSync(file)) {
    return { currentLeadModel, dueRerun: [], exists: false, open: [], openCount: 0, path: rel };
  }
  const open = [];
  for (const raw of readFileSync(file, 'utf-8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [id = '', task = '', failingCheck = '', model = '', date = '', status = 'open', note = ''] = line.split('\t');
    if (id.toLowerCase() === 'id' && task.toLowerCase() === 'task') continue;
    if ((status || 'open').trim().toLowerCase() !== 'open') continue;
    open.push({
      date: date.trim(),
      failingCheck: failingCheck.trim(),
      id: id.trim(),
      model: model.trim(),
      note: note.trim(),
      status: 'open',
      task: task.trim(),
    });
  }
  const dueRerun = currentLeadModel
    ? open.filter((row) => row.model && row.model !== currentLeadModel)
    : [];
  return { currentLeadModel, dueRerun, exists: true, open, openCount: open.length, path: rel };
}

export function snapshotMetrics(report) {
  const slowest = report.stepTimings?.slowest?.[0] ?? null;
  const heaviest = report.stepTimings?.last24h?.heaviest?.[0] ?? report.stepTimings?.heaviest?.[0] ?? null;
  const events = report.queue?.localCiEvents?.counts ?? report.scanners?.checkAudit?.events ?? null;
  const ch = report.codeHealth?.signals ?? {};
  const usage = report.agentUsage ?? null;
  return {
    agentCacheHitPct: usage?.totals?.cacheHitPct ?? null,
    agentSessionsWithUsage: usage?.totals?.sessionsWithUsage ?? null,
    agentTokensPerLandedCommit: usage?.outcomes?.tokensPerLandedCommit ?? null,
    agentTotalTokens: usage?.totals?.totalTokens ?? null,
    agentUncachedPlusOutputTokens: usage?.totals?.uncachedPlusOutputTokens ?? null,
    businessPacksFiles: ch.businessPacksFiles ?? null,
    businessPacksMb: ch.businessPacksMb ?? null,
    businessTestFiles: ch.businessTestFiles ?? null,
    businessTestMb: ch.businessTestMb ?? null,
    codeHealthDegraded: report.codeHealth?.status === 'degraded',
    commits: report.git?.total ?? 0,
    convergenceOverrideCount: report.convergenceOverrides?.length ?? 0,
    corrections: report.ownerPrompts?.counts?.correction ?? 0,
    deleteToAddPct: ch.deleteToAddPct ?? null,
    deliveryBytesStatus: report.codeHealth?.deliveryBytes?.status ?? null,
    demoCount: ch.demoCount ?? null,
    distTotalMb: ch.distTotalMb ?? null,
    executedStepHours24h: report.stepTimings?.last24h?.executedHours ?? null,
    feat: report.git?.types?.feat ?? 0,
    fix: report.git?.types?.fix ?? 0,
    fixToRefactorRatio: ch.fixToRefactorRatio ?? null,
    giantTotalCount: ch.giantTotalCount ?? null,
    heaviestStep24h: heaviest?.step ?? null,
    heaviestStepSec24h: heaviest?.totalSec ?? null,
    hostLoad1m: ch.hostLoad1m ?? null,
    hostRunawayCount: ch.hostRunawayCount ?? null,
    impossibleDueRerun: report.impossible?.dueRerun?.length ?? 0,
    impossibleOpen: report.impossible?.openCount ?? 0,
    knipTotal: ch.knipTotal ?? null,
    localCiFlakes: events?.flake ?? null,
    plateVerifyGiantCount: ch.plateVerifyGiantCount ?? null,
    plateVerifySrcFiles: ch.plateVerifySrcFiles ?? null,
    plateVerifySrcLoc: ch.plateVerifySrcLoc ?? null,
    plateVerifySrcMb: ch.plateVerifySrcMb ?? null,
    localCiGreens: events?.green ?? null,
    localCiReds: events?.red ?? null,
    nonRegistryTemplateGlueCount: ch.nonRegistryTemplateGlueCount ?? null,
    onNextRedMinutes: report.queue?.localCiEvents?.onNextRedMinutes ?? null,
    onNextRedPct: report.queue?.localCiEvents?.onNextRedPct ?? null,
    oversizedScripts: report.scanners?.checkAudit?.oversizedScripts ?? null,
    perfGatePasses7d: report.queue?.localCi?.perfGate?.passed ?? null,
    plateReactGzipKb: ch.plateReactGzipKb ?? null,
    pliteCoreGzipKb: ch.pliteCoreGzipKb ?? null,
    pliteInternalBridges: ch.pliteInternalBridges ?? null,
    pliteReactGzipKb: ch.pliteReactGzipKb ?? null,
    reverts: report.git?.reverts ?? 0,
    slowestAvgSec: slowest?.avgSec ?? null,
    slowestStep: slowest?.step ?? null,
    spaceDocPreloadCount: ch.spaceDocPreloadCount ?? null,
    spaceDocPreloadGzipKb: ch.spaceDocPreloadGzipKb ?? null,
    substrateUndisposedHacks: ch.substrateUndisposedHacks ?? null,
    unattachedMergedBranches: ch.unattachedMergedBranches ?? null,
    worktrees: report.git?.worktreeCount ?? 0,
  };
}

const VALID_TARGET_OPS = new Set(['<=', '<', '>=', '>', '==']);

function checkMetricTarget(actual, target) {
  if (typeof actual !== 'number' || !Number.isFinite(actual)) return null;
  if (!target || typeof target.value !== 'number') return null;
  if (target.op === '<=') return actual <= target.value;
  if (target.op === '<') return actual < target.value;
  if (target.op === '>=') return actual >= target.value;
  if (target.op === '>') return actual > target.value;
  if (target.op === '==') return actual === target.value;
  return null;
}

const numDelta = (now, prev) =>
  typeof now === 'number' && typeof prev === 'number'
    ? Math.round((now - prev) * 10) / 10
    : null;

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
  'add', 'all', 'and', 'auto', 'cut', 'cut1', 'cut2', 'cut3', 'cut4', 'cut5', 'cut6',
  'conv', 'conv1', 'conv2', 'conv3', 'fix', 'for', 'from', 'gate', 'hardening',
  'more', 'only', 'pass', 'pr1', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8',
  'r9', 'r10', 'r11', 'r12', 'r13', 'r14', 'r15', 'r16', 'r17', 'r18', 'r19', 'r20',
  'run', 'split', 'step', 'steps', 'test', 'the', 'with',
]);

function domainsForCut(cut) {
  const text = `${cut.id ?? ''} ${cut.title ?? ''} ${cut.label ?? ''}`;
  const matched = [];
  for (const [domain, re] of RELAPSE_DOMAIN_PATTERNS) {
    if (re.test(text)) matched.push(domain);
  }
  if (matched.length > 0) return matched;
  const fallback = String(cut.id ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((tok) => tok.length >= 4 && !STOP_TOKENS.has(tok) && !/^r\d+$/u.test(tok) && !/^cut\d+[a-z]?$/u.test(tok));
  return fallback.length > 0 ? [`topic:${fallback[0]}`] : [];
}

/**
 * Detect recurring relapse clusters across ALL historical retro runs (not limited to 7d).
 * Flags any domain that received >= 3 executed cuts across >= 2 distinct runs.
 */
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
        const cur = buckets.get(domain) ?? {
          cuts: [],
          domain,
          firstAt: runAt,
          lastAt: runAt,
          runIndices: new Set(),
        };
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

export function summarizeRetroHistory(currentMetrics, history) {
  if (!history.length) {
    return {
      deltas: null,
      lastRunAt: null,
      priorCuts: { deferred: [], dropped: [], executed: [] },
      priorRuns: 0,
      regressedCuts: [],
      relapseClusters: [],
    };
  }
  const last = history.at(-1);
  const prev = last.metrics ?? {};
  const deltas = {};
  for (const key of [
    'commits',
    'corrections',
    'deleteToAddPct',
    'distTotalMb',
    'fixToRefactorRatio',
    'giantTotalCount',
    'hostLoad1m',
    'hostRunawayCount',
    'knipTotal',
    'localCiGreens',
    'localCiReds',
    'nonRegistryTemplateGlueCount',
    'onNextRedMinutes',
    'onNextRedPct',
    'oversizedScripts',
    'perfGatePasses7d',
    'plateReactGzipKb',
    'pliteCoreGzipKb',
    'pliteInternalBridges',
    'pliteReactGzipKb',
    'slowestAvgSec',
    'spaceDocPreloadCount',
    'spaceDocPreloadGzipKb',
    'substrateUndisposedHacks',
    'unattachedMergedBranches',
    'worktrees',
  ]) {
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
    if (cut.status === 'executed') {
      priorCuts.executed.push(cut);
      if (cut.target?.metric) {
        const actual = currentMetrics[cut.target.metric];
        const passed = checkMetricTarget(actual, cut.target);
        if (passed === false) {
          regressedCuts.push({
            actual,
            at: cut.at,
            commit: cut.commit,
            id: cut.id,
            metric: cut.target.metric,
            op: cut.target.op,
            target: cut.target.value,
            title: cut.title,
          });
        }
      }
    } else if (cut.status === 'deferred') priorCuts.deferred.push(cut);
    else if (cut.status === 'dropped') priorCuts.dropped.push(cut);
  }

  const nowMs = Date.now();
  const priorLanes = [];
  const seenLanes = new Set();
  for (const run of [...history].reverse()) {
    const runMs = Date.parse(run.at ?? '');
    const ageHours = Number.isFinite(runMs)
      ? Math.round(((nowMs - runMs) / 3_600_000) * 10) / 10
      : null;
    for (const lane of Array.isArray(run.lanes) ? run.lanes : []) {
      const key = String(lane ?? '').trim();
      if (!key || seenLanes.has(key)) continue;
      seenLanes.add(key);
      priorLanes.push({
        ageHours,
        at: run.at ?? null,
        lane: key,
        status: ageHours === null ? 'missing' : ageHours <= 24 ? 'fresh' : 'stale',
      });
    }
  }

  const relapseClusters = detectRetroRelapses(history);
  return {
    deltas,
    lastRunAt: last.at ?? null,
    priorCuts,
    priorLanes,
    priorRuns: history.length,
    regressedCuts,
    relapseClusters,
  };
}

const VALID_CUT_STATUSES = new Set(['deferred', 'dropped', 'executed']);

export function parseCutsArg(cutsJson) {
  if (cutsJson == null || cutsJson === '') return [];
  let parsed;
  try {
    parsed = typeof cutsJson === 'string' ? JSON.parse(cutsJson) : cutsJson;
  } catch (error) {
    throw new Error(`Invalid --cuts JSON: ${error.message}`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error('Invalid --cuts value: expected a JSON array of cut objects.');
  }
  for (const [index, cut] of parsed.entries()) {
    if (!cut || typeof cut !== 'object' || Array.isArray(cut)) {
      throw new Error(`Invalid --cuts[${index}]: expected an object.`);
    }
    if (!cut.id || typeof cut.id !== 'string') {
      throw new Error(`Invalid --cuts[${index}]: missing string "id".`);
    }
    if (!VALID_CUT_STATUSES.has(cut.status)) {
      throw new Error(
        `Invalid --cuts[${index}].status (${JSON.stringify(cut.status)}): expected executed|deferred|dropped.`
      );
    }
    if (cut.resolvesThemes !== undefined) {
      if (
        !Array.isArray(cut.resolvesThemes) ||
        cut.resolvesThemes.some((theme) => typeof theme !== 'string' || !theme.trim())
      ) {
        throw new Error(
          `Invalid --cuts[${index}].resolvesThemes: expected an array of non-empty strings.`
        );
      }
    }
    if (cut.target !== undefined) {
      if (
        !cut.target ||
        typeof cut.target !== 'object' ||
        Array.isArray(cut.target) ||
        typeof cut.target.metric !== 'string' ||
        !cut.target.metric.trim() ||
        !VALID_TARGET_OPS.has(cut.target.op) ||
        typeof cut.target.value !== 'number' ||
        !Number.isFinite(cut.target.value)
      ) {
        throw new Error(
          `Invalid --cuts[${index}].target: expected { metric, op (<=|<|>=|>|==), value }.`
        );
      }
    }
  }
  return parsed;
}

export function parseLanesArg(lanesArg) {
  if (lanesArg == null || lanesArg === '') return [];
  if (Array.isArray(lanesArg)) {
    return lanesArg.map((v) => String(v ?? '').trim()).filter(Boolean);
  }
  const raw = String(lanesArg).trim();
  if (!raw) return [];
  if (raw.startsWith('[')) {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new Error(`Invalid --lanes JSON: ${error.message}`);
    }
    if (!Array.isArray(parsed)) {
      throw new Error('Invalid --lanes value: expected a JSON array or comma-separated list.');
    }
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
  const themes = Array.isArray(report.ownerPrompts?.repeatThemes)
    ? report.ownerPrompts.repeatThemes
    : [];
  const resolved = new Set();
  for (const cut of cuts) {
    if (cut.status !== 'executed') continue;
    resolved.add(cut.id);
    if (Array.isArray(cut.resolvesThemes)) {
      for (const theme of cut.resolvesThemes) resolved.add(theme.trim());
    }
  }
  return themes
    .filter((t) => t && typeof t.theme === 'string' && t.theme)
    .map((t) => ({
      count: t.count,
      id: t.theme,
      resolved: resolved.has(t.theme),
    }));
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
