import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseJsonSafe, round1, runCmd } from './collect-shared.mjs';

const SKILLS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const summarizeCheckAudit = (check) => ({
  alwaysGen: (check.landing?.alwaysGenerated ?? []).length,
  events: check.events?.counts ?? null,
  landChecks: (check.landing?.landChecks ?? []).length,
  missingHookScripts: (check.hooks?.missingScripts ?? []).length,
  oversizedScripts: (check.scripts?.oversized ?? []).length,
  parityGaps: (check.hooks?.parityGaps ?? []).length,
  topFailingSteps: (check.events?.topFailingSteps ?? []).slice(0, 6),
  zeroCallerScripts: (check.scripts?.orphans ?? check.scripts?.zeroCaller ?? []).length,
});

function runScanner(full, args, opts = {}) {
  if (!existsSync(full)) return null;
  const res = runCmd(process.execPath, [full, ...args], { timeout: 60_000, ...opts });
  if (!res.ok) return { _failed: { error: res.error || res.stderr.split('\n')[0] || 'failed', timedOut: Boolean(res.timedOut) } };
  return parseJsonSafe(res.stdout) ?? { _failed: { error: 'invalid-json', timedOut: false } };
}

export function collectSiblingScanners(targetRoot) {
  const out = {};
  const check = runScanner(path.join(SKILLS_ROOT, 'check-audit/scripts/audit.mjs'), [targetRoot, '--json']);
  if (check) out.checkAudit = check._failed ?? summarizeCheckAudit(check);

  const skill = runScanner(path.join(SKILLS_ROOT, 'skill-audit/scripts/audit.mjs'), [targetRoot, '--json', '--no-usage']);
  if (skill) {
    const sb = skill.sizeBudgets;
    out.skillAudit = skill._failed ?? {
      overBudget: Array.isArray(sb?.over) ? sb.over.length : Array.isArray(sb) ? sb.filter((b) => b.over || (b.bytes && b.max && b.bytes > b.max)).length : 0,
      overlaps: (skill.overlaps ?? []).length,
      oversizedScripts: (skill.oversizedScripts ?? []).length,
      retiredRefs: (skill.retiredRefs ?? []).length,
      unmarkedRules: Array.isArray(skill.unmarkedRules) ? skill.unmarkedRules.length : 0,
    };
  }

  const doctorScript = [path.join(targetRoot, '.agents/skills/pstack-doctor/scripts/doctor.mjs'), path.join(SKILLS_ROOT, 'pstack-doctor/scripts/doctor.mjs')].find(existsSync);
  if (doctorScript) {
    const parsed = runScanner(doctorScript, ['facts', '--json', '--no-record'], { cwd: targetRoot });
    if (parsed?._failed) out.pstackDoctor = parsed._failed;
    else if (Array.isArray(parsed)) {
      const flagged = parsed.filter((s) => Array.isArray(s?.flags) && s.flags.length > 0);
      out.pstackDoctor = {
        flagged: flagged.length,
        sessions: parsed.length,
        topFlags: flagged.slice(0, 8).map((s) => ({ ageHours: s.ageHours ?? null, flags: s.flags, id: s.id ?? null, title: (s.title ?? '').slice(0, 80) })),
      };
    } else out.pstackDoctor = { error: 'invalid-json', timedOut: false };
  }
  return out;
}

export function collectCheckAuditOnly(targetRoot) {
  const check = runScanner(path.join(SKILLS_ROOT, 'check-audit/scripts/audit.mjs'), [targetRoot, '--json']);
  return check && !check._failed ? { checkAudit: summarizeCheckAudit(check) } : {};
}

export function collectCodeHealth(targetRoot, days, { runner = runCmd, timeoutMs = 90_000 } = {}) {
  const healthScript = [
    path.join(targetRoot, 'tooling/scripts/ceo/health-snapshot.mjs'),
    path.join(targetRoot, 'scripts/health-snapshot.mjs'),
  ].find(existsSync);
  let healthError = null;
  if (healthScript) {
    const res = runner(process.execPath, [healthScript, '--days', String(Math.max(days, 14)), '--json'], { cwd: targetRoot, timeout: timeoutMs });
    if (res.ok && res.stdout) {
      const p = parseJsonSafe(res.stdout);
      if (p?.signals) {
        return {
          deliveryBytes: p.deliveryBytes ?? null,
          demos: { totalDemos: p.demos?.totalDemos ?? 0 },
          deployLag: p.deployLag ?? null,
          directoryBursts: p.directoryBursts
            ? {
                bursts: Array.isArray(p.directoryBursts.bursts) ? p.directoryBursts.bursts.slice(0, 12) : [],
                days: p.directoryBursts.days ?? null,
                topDirs: Array.isArray(p.directoryBursts.topDirs) ? p.directoryBursts.topDirs.slice(0, 10) : [],
              }
            : null,
          dist: p.dist ?? null,
          giantTop: (p.giantFiles?.top ?? []).slice(0, 8),
          gitState: p.gitState ?? null,
          healthError: null,
          hostLoad: p.hostLoad ?? null,
          knip: p.knip ?? null,
          securityKernel: p.securityKernel ?? null,
          signals: p.signals,
          source: 'health-snapshot',
          status: 'ok',
          substrateUndisposed: (p.substrateDisposition?.undisposed ?? []).map((r) => ({ hacks: r.hacks.map((h) => `${h.file} (${h.lines})`), id: r.id, rank: r.rank })),
          templateGlueTop: (p.templateGlue ?? []).slice(0, 8),
          unsafeInternalsProbes: Array.isArray(p.unsafeInternalsProbes) ? p.unsafeInternalsProbes.slice(0, 20) : [],
          workflowHealth: p.workflowHealth ?? null,
        };
      }
      healthError = { error: 'invalid-json', reason: 'invalid-json', stderr: (res.stderr ?? '').slice(0, 300), timedOut: false };
    } else {
      healthError = { error: res.error || 'nonzero-exit', reason: res.timedOut ? 'timeout' : 'exec-failed', stderr: (res.stderr ?? '').slice(0, 300), timedOut: Boolean(res.timedOut) };
    }
  }
  const statRes = runner('git', ['log', `--since=${Math.max(days, 14)} days ago`, '--numstat', '--pretty=format:'], { cwd: targetRoot });
  let linesAdded = 0;
  let linesDeleted = 0;
  for (const line of (statRes.ok ? statRes.stdout : '').split('\n')) {
    const [add, del] = line.split('\t').map(Number);
    if (Number.isFinite(add)) linesAdded += add;
    if (Number.isFinite(del)) linesDeleted += del;
  }
  return {
    healthError,
    signals: { deleteToAddPct: linesAdded > 0 ? round1((linesDeleted * 100) / linesAdded) : null, netLines: linesAdded - linesDeleted },
    source: 'git-fallback',
    status: healthError ? 'degraded' : 'fallback',
  };
}

export function computeConvergenceOverrides(report, priorHistory = []) {
  const overrides = [];
  const block = (id, detail) => overrides.push({ detail, id, severity: 'block' });
  if (report.codeHealth?.status === 'degraded') {
    block('degraded-health-sensor', `health-snapshot failed (${report.codeHealth.healthError?.reason ?? 'unknown'}) and fell back to git-only metrics`);
  }
  if (report.mode !== 'product' && report.scanners && typeof report.scanners === 'object') {
    for (const [name, result] of Object.entries(report.scanners)) {
      if (result && typeof result === 'object' && result.error) block(`degraded-scanner:${name}`, `${name} scanner failed (${result.timedOut ? 'timeout' : result.error})`);
    }
  }
  const activeReds = Array.isArray(report.queue?.localCi?.red) ? report.queue.localCi.red : [];
  const bundleReds = activeReds.filter((step) => step === 'consumer-bundle-budget' || step === 'consumer-bundle-packages');
  if (bundleReds.length > 0) block('consumer-bundle-budget-red', `Local CI bundle budget check is red (${bundleReds.join(', ')})`);

  const delivery = report.codeHealth?.deliveryBytes;
  if (delivery?.status === 'stale') {
    block('stale-delivery-bytes', `deliveryBytes stale (${delivery.staleReason ?? 'unknown'}): measured at ${delivery.commit ?? 'unknown'}, HEAD ${delivery.headCommit ?? 'unknown'}`);
  }
  const prevRow = [...priorHistory].reverse().find((row) => row?.metrics);
  if (delivery && prevRow?.metrics) {
    for (const key of ['pliteCoreGzipKb', 'pliteReactGzipKb', 'plateReactGzipKb', 'spaceDocPreloadGzipKb']) {
      const [cur, prev] = [delivery[key], prevRow.metrics[key]];
      if (typeof cur === 'number' && typeof prev === 'number' && cur - prev >= 10) {
        block(`delivery-bytes-regression:${key}`, `${key} grew by +${round1(cur - prev)} KB (${prev} -> ${cur} KB)`);
      }
    }
  }
  const releaseRef = report.queue?.localCi?.greenRefs?.releaseRef;
  const hasRelease = typeof releaseRef?.ageHours === 'number';
  const greenAgeHours = hasRelease ? releaseRef.ageHours : report.queue?.localCi?.greenAgeHours;
  const greenBehind = hasRelease ? releaseRef.behindCommits : report.queue?.localCi?.greenBehindCommits;
  if (typeof greenAgeHours === 'number' && greenAgeHours >= 24 && (typeof greenBehind !== 'number' || greenBehind > 0)) {
    block('green-ref-stalled', `Local CI release green ref (${releaseRef?.ref ?? 'local-ci-green'}) has not advanced for ${greenAgeHours}h (>= 24h stall threshold)`);
  }
  return overrides;
}
