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
import { parseJsonSafe, readJsonSafe, round1, runCmd } from './collect-shared.mjs';

export const STALLED_CLAIM_MS = 60 * 60 * 1000;
const AUTO_TITLE_RE = /^(?:⚡\s*aswap|🥔|🔴|⚪|Local CI|Triage|Hygiene|Friction|Verdict|CEO)/iu;

function summarizeAutomatedThreads(threads, sinceMs) {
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
      zeroYieldOrFailed.push({ createdAt: t.createdAt ?? null, items: t.itemCount ?? 0, provider: t.providerInstanceId ?? null, status: t.status ?? null, title: t.title ?? '' });
    }
  }
  return {
    automatedThreadsInWindow: inWindow.length,
    duplicateTitles: [...byTitle.values()].filter((x) => x.count >= 2).sort((a, b) => b.count - a.count).slice(0, 10),
    zeroYieldOrFailed: zeroYieldOrFailed.slice(0, 10),
  };
}

export function findStalledClaims(threads, claims, nowMs = Date.now(), thresholdMs = STALLED_CLAIM_MS) {
  if (!Array.isArray(threads) || !claims || typeof claims !== 'object') return [];
  const childActivity = new Map();
  for (const t of threads) {
    if (!t?.parentThreadId) continue;
    const ms = Date.parse(t.updatedAt ?? '');
    if (Number.isFinite(ms) && ms > (childActivity.get(t.parentThreadId) ?? 0)) childActivity.set(t.parentThreadId, ms);
  }
  const stalled = [];
  for (const t of threads) {
    if (!t || t.parentThreadId || t.archived || t.pinned || !claims[t.threadId]) continue;
    if (t.status !== 'running' && t.status !== 'starting') continue;
    const selfMs = Date.parse(t.updatedAt ?? '');
    if (!Number.isFinite(selfMs)) continue;
    const silentMs = nowMs - Math.max(selfMs, childActivity.get(t.threadId) ?? 0);
    if (silentMs < thresholdMs) continue;
    stalled.push({
      claim: claims[t.threadId],
      latestRunId: t.latestRunId ?? null,
      pendingBackgroundTasks: Array.isArray(t.pendingBackgroundTasks) ? t.pendingBackgroundTasks.length : 0,
      provider: t.providerInstanceId ?? 'unknown',
      silentMinutes: Math.round(silentMs / 60_000),
      status: t.status,
      threadId: t.threadId,
      title: t.title ?? '',
      updatedAt: t.updatedAt,
    });
  }
  return stalled.sort((a, b) => b.silentMinutes - a.silentMinutes);
}

function inspectGreenCommit(mainRoot, tipRef, sha) {
  if (!sha || typeof sha !== 'string') return null;
  const behindRes = runCmd('git', ['--no-optional-locks', 'rev-list', '--count', `${sha}..${tipRef}`], { cwd: mainRoot });
  const tsRes = runCmd('git', ['--no-optional-locks', 'show', '-s', '--format=%ct', sha], { cwd: mainRoot });
  return {
    ageHours: tsRes.ok && /^\d+$/u.test(tsRes.stdout) ? round1((Date.now() - Number(tsRes.stdout) * 1000) / 3_600_000) : null,
    behindCommits: behindRes.ok && /^\d+$/u.test(behindRes.stdout) ? Number(behindRes.stdout) : null,
    fullSha: sha,
    sha: sha.slice(0, 10),
  };
}

const stripFullSha = (info) => (info ? { ageHours: info.ageHours, behindCommits: info.behindCommits, sha: info.sha } : null);
const hasPushDrift = (local, remote, isAncestor) =>
  Boolean(local && remote && local.fullSha !== remote.fullSha && isAncestor(remote.fullSha, local.fullSha));

function readRemoteGreenRefs(mainRoot) {
  if (!runCmd('git', ['--no-optional-locks', 'remote', 'get-url', 'origin'], { cwd: mainRoot, timeout: 5_000 }).ok) {
    return { error: null, hasOrigin: false, refs: {} };
  }
  const res = runCmd(
    'git',
    ['--no-optional-locks', 'ls-remote', 'origin', LOCAL_CI_FULL_GREEN_REF, LOCAL_CI_PACKAGES_GREEN_REF, LOCAL_CI_WWW_GREEN_REF],
    { cwd: mainRoot, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, timeout: 10_000 }
  );
  if (!res.ok) return { error: res.stderr.split('\n')[0] || res.error || 'ls-remote failed', hasOrigin: true, refs: {} };
  const refs = {};
  for (const line of res.stdout.split('\n')) {
    const [sha, ref] = line.trim().split(/\s+/u);
    if (sha && ref) refs[ref] = sha;
  }
  return { error: null, hasOrigin: true, refs };
}

export function collectQueueAndThreads(mainRoot, targetRoot, commonDir, home, sinceMs, { includeT3 = true, lastRetroMs = null } = {}) {
  const out = {};
  const warnings = [];
  const dispatchRoot = [targetRoot, mainRoot].find((r) => existsSync(path.join(r, 'tooling/scripts/dispatch.mjs'))) ?? null;
  if (dispatchRoot) {
    const res = runCmd(process.execPath, [path.join(dispatchRoot, 'tooling/scripts/dispatch.mjs'), '--queue', '--json'], { cwd: dispatchRoot, timeout: 60_000 });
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

  const configuredBranch = readJsonSafe(path.join(mainRoot, '.agents/pstack.json'))?.branch;
  const resolveTrunkRef = (gitPrefix = []) => {
    const candidates = [
      typeof configuredBranch === 'string' && configuredBranch.trim() ? `origin/${configuredBranch.trim()}` : null,
      'origin/main',
      'origin/next',
    ].filter((ref, idx, all) => ref && all.indexOf(ref) === idx);
    for (const ref of candidates) {
      if (runCmd('git', ['--no-optional-locks', ...gitPrefix, 'rev-parse', '--verify', '--quiet', ref], { cwd: mainRoot }).ok) return ref;
    }
    return null;
  };

  const privDir = path.join(mainRoot, '.git-private');
  if (existsSync(privDir)) {
    const privTrunk = resolveTrunkRef(['--git-dir', privDir]);
    if (privTrunk) {
      const privBehindRes = runCmd('git', ['--no-optional-locks', '--git-dir', privDir, 'rev-list', '--count', `HEAD..${privTrunk}`], { cwd: mainRoot });
      if (privBehindRes.ok && /^\d+$/u.test(privBehindRes.stdout)) {
        const behind = Number(privBehindRes.stdout);
        out.mainPrivateBehind = behind;
        if (behind > 0) warnings.push(`main checkout .git-private HEAD is ${behind} commits behind ${privTrunk}`);
      }
    }
  }

  const localCiStream = readLocalCiEventStream(commonDir);
  const localCiRows = localCiStream ? foldLocalCiAttributionUpdates(localCiStream.rows).rows : null;
  const localCiState = readJsonSafe(path.join(commonDir, 'plate-local-ci/state.json'));
  if (localCiState) {
    const ancestorCache = new Map();
    const isAncestor = (anc, desc) => {
      if (anc === desc) return true;
      const key = `${anc}:${desc}`;
      if (!ancestorCache.has(key)) ancestorCache.set(key, runCmd('git', ['--no-optional-locks', 'merge-base', '--is-ancestor', anc, desc], { cwd: mainRoot }).ok);
      return ancestorCache.get(key);
    };
    const activeReds = localCiRows ? deriveActiveLocalCiReds(localCiState, localCiRows, isAncestor) : [];
    const tipRef = resolveTrunkRef() ?? 'HEAD';
    const remoteInfo = readRemoteGreenRefs(mainRoot);
    const lane = (ref, localSha, trackDrift) => {
      const local = inspectGreenCommit(mainRoot, tipRef, localSha ?? null);
      const remote = inspectGreenCommit(mainRoot, tipRef, remoteInfo.refs[ref] ?? null);
      const pushDrift = trackDrift ? hasPushDrift(local, remote, isAncestor) : false;
      if (pushDrift) warnings.push(`${ref} on origin (${remote.sha}) lags local state (${local.sha}); green-ref push may have failed`);
      return { localInfo: local, remoteInfo: remote, summary: { local: stripFullSha(local), ...(trackDrift ? { pushDrift } : {}), ref, remote: stripFullSha(remote) } };
    };
    const full = lane(LOCAL_CI_FULL_GREEN_REF, localCiState.green, true);
    const packages = lane(LOCAL_CI_PACKAGES_GREEN_REF, localCiState.greenLanes?.packages, true);
    const www = lane(LOCAL_CI_WWW_GREEN_REF, localCiState.greenLanes?.www, false);
    const releaseRef = packages.remoteInfo
      ? { ...stripFullSha(packages.remoteInfo), ref: LOCAL_CI_PACKAGES_GREEN_REF }
      : full.remoteInfo
        ? { ...stripFullSha(full.remoteInfo), ref: LOCAL_CI_FULL_GREEN_REF }
        : null;
    out.localCi = {
      green: full.localInfo?.sha ?? null,
      greenAgeHours: full.localInfo?.ageHours ?? null,
      greenBehindCommits: full.localInfo?.behindCommits ?? null,
      greenRefs: { full: full.summary, packages: packages.summary, releaseRef, remoteCheckError: remoteInfo.error, www: www.summary },
      perfGate: summarizePerfGateHealth(localCiRows, sinceMs, activeReds),
      red: activeReds.map((e) => e.step),
      redDetails: activeReds,
      tip: localCiState.tip?.slice(0, 10) ?? null,
    };
  }

  const t3Res = includeT3 ? runCmd('t3', ['thread', 'list', '--project', mainRoot, '--json']) : null;
  const t3Parsed = t3Res?.ok ? parseJsonSafe(t3Res.stdout) : null;
  if (t3Parsed) {
    const allThreads = Array.isArray(t3Parsed) ? t3Parsed : (t3Parsed.threads ?? []);
    const claims = readJsonSafe(path.join(commonDir, 'plate-local-ci/dispatch-claims.json')) ?? {};
    const top = allThreads.filter((t) => !t.parentThreadId && !t.archived);
    const activeByProvider = {};
    let runningCount = 0;
    for (const t of top) {
      if (['running', 'waiting', 'queued'].includes(t.status)) {
        runningCount += 1;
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
      orangeWaiting: top.filter((t) => !t.settled && (t.title ?? '').trimStart().startsWith('🟠')).map((t) => t.title),
      runningCount,
      stalledClaims: findStalledClaims(allThreads, claims),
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
    if (!content.includes(repoName) && !/(?:aswap|cleanup|ustack|zstack|pstack)/iu.test(label) && !paths.some((p) => /(?:aswap|cleanup|ustack|zstack|pstack)/iu.test(p))) {
      continue;
    }
    const logPath = content.match(/<key>StandardErrorPath<\/key>\s*<string>([^<]+)<\/string>/u)?.[1];
    let recentErrors = [];
    if (logPath && existsSync(logPath)) {
      try {
        recentErrors = readFileSync(logPath, 'utf-8')
          .split('\n')
          .slice(-60)
          .filter((l) => /(?:\berror\b|\bfatal\b|cannot find|\benoent\b|\bfailed\b)/iu.test(l.replace(/"[a-zA-Z]*[Ff]ail[a-zA-Z]*":\s*0\b/gu, '')))
          .slice(-5);
      } catch {}
    }
    results.push({ label, missingPaths: paths.filter((p) => !p.endsWith('.log') && !existsSync(p)), recentErrors, state: statusMap.get(label) ?? null });
  }
  return results;
}
