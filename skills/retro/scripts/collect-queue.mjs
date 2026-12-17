import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  collectLocalCiEvents,
  deriveActiveLocalCiReds,
  foldLocalCiAttributionUpdates,
  LOCAL_CI_FULL_GREEN_REF,
  LOCAL_CI_PACKAGES_GREEN_REF,
  LOCAL_CI_WWW_GREEN_REF,
  readLocalCiEventStream,
  summarizePerfGateHealth,
} from './collect-local-ci.mjs';
import { parseJsonSafe, readJsonSafe, runCmd } from './collect-shared.mjs';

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

export function collectLaunchAgents(mainRoot, home) {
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
