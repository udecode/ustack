#!/usr/bin/env node
// Deterministic telemetry collector for the out-of-the-loop /retro skill.
// Gathers owner prompts/corrections, git/queue yield, cross-repo launchd glue,
// step timings, and sibling ustack scanner summaries in one JSON payload.

import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { collectCommitOutcomes, collectGitYield } from './collect-git.mjs';
import {
  collectCheckAuditOnly,
  collectCodeHealth,
  collectSiblingScanners,
  computeConvergenceOverrides,
} from './collect-health.mjs';
import { collectCheckTimings } from './collect-local-ci.mjs';
import { collectOwnerPrompts } from './collect-prompts.mjs';
import { collectLaunchAgents, collectQueueAndThreads } from './collect-queue.mjs';
import { summarizeAgentUsage } from './collect-usage.mjs';
import {
  collectImpossibleList,
  readRetroHistory,
  recordRetroRun,
  snapshotMetrics,
  summarizeRetroHistory,
} from './history.mjs';
import { collectProductSignals } from './product.mjs';

export { collectLongWindowChurn, summarizeGitLog } from './collect-git.mjs';
export { collectCodeHealth, computeConvergenceOverrides } from './collect-health.mjs';
export {
  collectCheckTimings,
  collectLocalCiEvents,
  computeOnNextRedWindow,
  deriveActiveLocalCiReds,
  foldLocalCiAttributionUpdates,
  readLocalCiEventStream,
  summarizePerfGateHealth,
} from './collect-local-ci.mjs';
export {
  automatedPromptKey,
  classifyHumanPrompt,
  classifyPrompt,
  cleanUserText,
  collectOwnerPrompts,
  extractPromptsFromJsonl,
  loadT3SqlitePrompts,
  summarizeAutomatedPrompts,
  summarizeOwnerRepeatThemes,
} from './collect-prompts.mjs';
export {
  collectQueueAndThreads,
  findStalledClaims,
  STALLED_CLAIM_MS,
} from './collect-queue.mjs';
export {
  extractUsageFromFile,
  extractUsageFromJsonl,
  summarizeAgentUsage,
} from './collect-usage.mjs';

const DEFAULT_DAYS = 7;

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
  if (codeHealth.deliveryBytes?.status === 'stale') {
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
