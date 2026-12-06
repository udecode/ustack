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
  const events = report.scanners?.checkAudit?.events ?? null;
  const ch = report.codeHealth?.signals ?? {};
  return {
    commits: report.git?.total ?? 0,
    corrections: report.ownerPrompts?.counts?.correction ?? 0,
    deleteToAddPct: ch.deleteToAddPct ?? null,
    demoCount: ch.demoCount ?? null,
    distTotalMb: ch.distTotalMb ?? null,
    feat: report.git?.types?.feat ?? 0,
    fix: report.git?.types?.fix ?? 0,
    fixToRefactorRatio: ch.fixToRefactorRatio ?? null,
    giantTotalCount: ch.giantTotalCount ?? null,
    impossibleDueRerun: report.impossible?.dueRerun?.length ?? 0,
    impossibleOpen: report.impossible?.openCount ?? 0,
    knipTotal: ch.knipTotal ?? null,
    localCiFlakes: events?.flake ?? null,
    localCiGreens: events?.green ?? null,
    localCiReds: events?.red ?? null,
    nonRegistryTemplateGlueCount: ch.nonRegistryTemplateGlueCount ?? null,
    oversizedScripts: report.scanners?.checkAudit?.oversizedScripts ?? null,
    pliteInternalBridges: ch.pliteInternalBridges ?? null,
    reverts: report.git?.reverts ?? 0,
    slowestAvgSec: slowest?.avgSec ?? null,
    slowestStep: slowest?.step ?? null,
    substrateUndisposedHacks: ch.substrateUndisposedHacks ?? null,
    worktrees: report.git?.worktreeCount ?? 0,
  };
}

const numDelta = (now, prev) =>
  typeof now === 'number' && typeof prev === 'number'
    ? Math.round((now - prev) * 10) / 10
    : null;

export function summarizeRetroHistory(currentMetrics, history) {
  if (!history.length) {
    return {
      deltas: null,
      lastRunAt: null,
      priorCuts: { deferred: [], dropped: [], executed: [] },
      priorRuns: 0,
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
    'knipTotal',
    'localCiGreens',
    'localCiReds',
    'nonRegistryTemplateGlueCount',
    'oversizedScripts',
    'pliteInternalBridges',
    'slowestAvgSec',
    'substrateUndisposedHacks',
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
        title: cut.title ?? cut.id,
      });
    }
  }

  const priorCuts = { deferred: [], dropped: [], executed: [] };
  for (const cut of latestById.values()) {
    if (cut.status === 'executed') priorCuts.executed.push(cut);
    else if (cut.status === 'deferred') priorCuts.deferred.push(cut);
    else if (cut.status === 'dropped') priorCuts.dropped.push(cut);
  }

  return {
    deltas,
    lastRunAt: last.at ?? null,
    priorCuts,
    priorRuns: history.length,
  };
}

export function appendRetroHistory(commonDir, entry) {
  const file = historyPathFor(commonDir);
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(entry)}\n`);
  return file;
}

export function recordRetroRun(commonDir, report, cutsJson) {
  let cuts = [];
  if (cutsJson) {
    try {
      const parsed = JSON.parse(cutsJson);
      if (Array.isArray(parsed)) cuts = parsed;
    } catch {
      cuts = [];
    }
  }
  return appendRetroHistory(commonDir, {
    at: report.collectedAt,
    cuts,
    days: report.days,
    metrics: snapshotMetrics(report),
  });
}
