import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseJsonSafe, runCmd } from './collect-shared.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILLS_ROOT = path.resolve(HERE, '../..');

export function collectSiblingScanners(targetRoot) {
  const out = {};
  const runScanner = (rel, extraArgs = [], timeout = 90_000) => {
    const full = path.join(SKILLS_ROOT, rel);
    if (!existsSync(full)) return null;
    const res = runCmd(process.execPath, [full, targetRoot, '--json', ...extraArgs], { timeout });
    if (!res.ok) return { _failed: { error: res.error || res.stderr.split('\n')[0] || 'failed', timedOut: Boolean(res.timedOut) } };
    return parseJsonSafe(res.stdout) ?? { _failed: { error: 'invalid-json', timedOut: false } };
  };
  const check = runScanner('check-audit/scripts/audit.mjs', [], 60_000);
  if (check?._failed) out.checkAudit = check._failed;
  else if (check) {
    out.checkAudit = {
      alwaysGen: (check.landing?.alwaysGenerated ?? []).length,
      events: check.events?.counts ?? null,
      landChecks: (check.landing?.landChecks ?? []).length,
      missingHookScripts: (check.hooks?.missingScripts ?? []).length,
      oversizedScripts: (check.scripts?.oversized ?? []).length,
      parityGaps: (check.hooks?.parityGaps ?? []).length,
      topFailingSteps: (check.events?.topFailingSteps ?? []).slice(0, 6),
      zeroCallerScripts: (check.scripts?.orphans ?? check.scripts?.zeroCaller ?? []).length,
    };
  }
  const skill = runScanner('skill-audit/scripts/audit.mjs', ['--no-usage'], 60_000);
  if (skill?._failed) out.skillAudit = skill._failed;
  else if (skill) {
    const sb = skill.sizeBudgets;
    out.skillAudit = {
      overBudget: Array.isArray(sb?.over) ? sb.over.length : Array.isArray(sb) ? sb.filter((b) => b.over || (b.bytes && b.max && b.bytes > b.max)).length : 0,
      overlaps: (skill.overlaps ?? []).length,
      oversizedScripts: (skill.oversizedScripts ?? []).length,
      retiredRefs: (skill.retiredRefs ?? []).length,
      unmarkedRules: Array.isArray(skill.unmarkedRules) ? skill.unmarkedRules.length : 0,
    };
  }
  const doctorPaths = [
    path.join(targetRoot, '.agents/skills/pstack-doctor/scripts/doctor.mjs'),
    path.join(SKILLS_ROOT, 'pstack-doctor/scripts/doctor.mjs'),
  ];
  const doctorScript = doctorPaths.find((p) => existsSync(p));
  if (doctorScript) {
    const res = runCmd(process.execPath, [doctorScript, 'facts', '--json', '--no-record'], {
      cwd: targetRoot,
      timeout: 60_000,
    });
    if (!res.ok) {
      out.pstackDoctor = {
        error: res.error || res.stderr.split('\n')[0] || 'failed',
        timedOut: Boolean(res.timedOut),
      };
    } else {
      const parsed = parseJsonSafe(res.stdout);
      if (Array.isArray(parsed)) {
        const flagged = parsed.filter((s) => Array.isArray(s?.flags) && s.flags.length > 0);
        out.pstackDoctor = {
          flagged: flagged.length,
          sessions: parsed.length,
          topFlags: flagged.slice(0, 8).map((s) => ({
            ageHours: s.ageHours ?? null,
            flags: s.flags,
            id: s.id ?? null,
            title: (s.title ?? '').slice(0, 80),
          })),
        };
      } else {
        out.pstackDoctor = { error: 'invalid-json', timedOut: false };
      }
    }
  }
  return out;
}

export function collectCodeHealth(
  targetRoot,
  days,
  { runner = runCmd, timeoutMs = 90_000 } = {}
) {
  const plateHealth = path.join(targetRoot, 'tooling/scripts/ceo/health-snapshot.mjs');
  let healthError = null;
  if (existsSync(plateHealth)) {
    const res = runner(process.execPath, [plateHealth, '--days', String(Math.max(days, 14)), '--json'], {
      cwd: targetRoot,
      timeout: timeoutMs,
    });
    if (res.ok && res.stdout) {
      const parsed = parseJsonSafe(res.stdout);
      if (parsed?.signals) {
        return {
          deliveryBytes: parsed.deliveryBytes ?? null,
          demos: { totalDemos: parsed.demos?.totalDemos ?? 0 },
          deployLag: parsed.deployLag ?? null,
          directoryBursts: parsed.directoryBursts
            ? {
                bursts: Array.isArray(parsed.directoryBursts.bursts)
                  ? parsed.directoryBursts.bursts.slice(0, 12)
                  : [],
                days: parsed.directoryBursts.days ?? null,
                topDirs: Array.isArray(parsed.directoryBursts.topDirs)
                  ? parsed.directoryBursts.topDirs.slice(0, 10)
                  : [],
              }
            : null,
          dist: parsed.dist ?? null,
          giantTop: (parsed.giantFiles?.top ?? []).slice(0, 8),
          gitState: parsed.gitState ?? null,
          healthError: null,
          hostLoad: parsed.hostLoad ?? null,
          knip: parsed.knip ?? null,
          securityKernel: parsed.securityKernel ?? null,
          signals: parsed.signals,
          source: 'health-snapshot',
          status: 'ok',
          substrateUndisposed: (parsed.substrateDisposition?.undisposed ?? []).map((r) => ({
            hacks: r.hacks.map((h) => `${h.file} (${h.lines})`),
            id: r.id,
            rank: r.rank,
          })),
          templateGlueTop: (parsed.templateGlue ?? []).slice(0, 8),
          unsafeInternalsProbes: Array.isArray(parsed.unsafeInternalsProbes)
            ? parsed.unsafeInternalsProbes.slice(0, 20)
            : [],
          workflowHealth: parsed.workflowHealth ?? null,
        };
      }
      healthError = {
        error: 'invalid-json',
        reason: 'invalid-json',
        stderr: (res.stderr ?? '').slice(0, 300),
        timedOut: false,
      };
    } else {
      healthError = {
        error: res.error || 'nonzero-exit',
        reason: res.timedOut ? 'timeout' : 'exec-failed',
        stderr: (res.stderr ?? '').slice(0, 300),
        timedOut: Boolean(res.timedOut),
      };
    }
  }
  const statRes = runner('git', ['log', `--since=${Math.max(days, 14)} days ago`, '--numstat', '--pretty=format:'], {
    cwd: targetRoot,
  });
  let linesAdded = 0;
  let linesDeleted = 0;
  if (statRes.ok && statRes.stdout) {
    for (const line of statRes.stdout.split('\n')) {
      const parts = line.split('\t');
      const add = Number(parts[0]);
      const del = Number(parts[1]);
      if (Number.isFinite(add)) linesAdded += add;
      if (Number.isFinite(del)) linesDeleted += del;
    }
  }
  return {
    healthError,
    signals: {
      deleteToAddPct: linesAdded > 0 ? Math.round((linesDeleted * 1000) / linesAdded) / 10 : null,
      netLines: linesAdded - linesDeleted,
    },
    source: 'git-fallback',
    status: healthError ? 'degraded' : 'fallback',
  };
}

export function computeConvergenceOverrides(report, priorHistory = []) {
  const overrides = [];
  if (report.codeHealth?.status === 'degraded') {
    overrides.push({
      detail: `health-snapshot failed (${report.codeHealth.healthError?.reason ?? 'unknown'}) and fell back to git-only metrics`,
      id: 'degraded-health-sensor',
      severity: 'block',
    });
  }
  if (report.mode !== 'product' && report.scanners && typeof report.scanners === 'object') {
    for (const [name, result] of Object.entries(report.scanners)) {
      if (result && typeof result === 'object' && result.error) {
        overrides.push({
          detail: `${name} scanner failed (${result.timedOut ? 'timeout' : result.error})`,
          id: `degraded-scanner:${name}`,
          severity: 'block',
        });
      }
    }
  }
  const delivery = report.codeHealth?.deliveryBytes;
  const activeReds = Array.isArray(report.queue?.localCi?.red)
    ? report.queue.localCi.red
    : [];
  const bundleRedSteps = activeReds.filter(
    (step) => step === 'consumer-bundle-budget' || step === 'consumer-bundle-packages'
  );
  if (bundleRedSteps.length > 0) {
    overrides.push({
      detail: `Local CI bundle budget check is red (${bundleRedSteps.join(', ')})`,
      id: 'consumer-bundle-budget-red',
      severity: 'block',
    });
  }
  if (delivery?.status === 'stale') {
    overrides.push({
      detail: `deliveryBytes stale (${delivery.staleReason ?? 'unknown'}): measured at ${delivery.commit ?? 'unknown'}, HEAD ${delivery.headCommit ?? 'unknown'}`,
      id: 'stale-delivery-bytes',
      severity: 'block',
    });
  }
  const prevRow = [...priorHistory].reverse().find((row) => row?.metrics);
  if (delivery && prevRow?.metrics) {
    for (const key of ['pliteCoreGzipKb', 'pliteReactGzipKb', 'plateReactGzipKb', 'spaceDocPreloadGzipKb']) {
      const cur = delivery[key];
      const prev = prevRow.metrics[key];
      if (typeof cur === 'number' && typeof prev === 'number' && cur - prev >= 10) {
        overrides.push({
          detail: `${key} grew by +${Math.round((cur - prev) * 10) / 10} KB (${prev} -> ${cur} KB)`,
          id: `delivery-bytes-regression:${key}`,
          severity: 'block',
        });
      }
    }
  }
  const releaseRef = report.queue?.localCi?.greenRefs?.releaseRef;
  const greenAgeHours =
    typeof releaseRef?.ageHours === 'number'
      ? releaseRef.ageHours
      : report.queue?.localCi?.greenAgeHours;
  const greenBehindCommits =
    typeof releaseRef?.ageHours === 'number'
      ? releaseRef.behindCommits
      : report.queue?.localCi?.greenBehindCommits;
  const greenRefLabel = releaseRef?.ref ?? 'local-ci-green';
  if (
    typeof greenAgeHours === 'number' &&
    greenAgeHours >= 24 &&
    (typeof greenBehindCommits !== 'number' || greenBehindCommits > 0)
  ) {
    overrides.push({
      detail: `Local CI release green ref (${greenRefLabel}) has not advanced for ${greenAgeHours}h (>= 24h stall threshold)`,
      id: 'green-ref-stalled',
      severity: 'block',
    });
  }
  return overrides;
}

export function collectCheckAuditOnly(targetRoot) {
  const full = path.join(SKILLS_ROOT, 'check-audit/scripts/audit.mjs');
  if (!existsSync(full)) return {};
  const res = runCmd(process.execPath, [full, targetRoot, '--json'], { timeout: 60_000 });
  const check = res.ok ? parseJsonSafe(res.stdout) : null;
  if (!check) return {};
  return {
    checkAudit: {
      alwaysGen: (check.landing?.alwaysGenerated ?? []).length,
      events: check.events?.counts ?? null,
      landChecks: (check.landing?.landChecks ?? []).length,
      missingHookScripts: (check.hooks?.missingScripts ?? []).length,
      oversizedScripts: (check.scripts?.oversized ?? []).length,
      parityGaps: (check.hooks?.parityGaps ?? []).length,
      topFailingSteps: (check.events?.topFailingSteps ?? []).slice(0, 6),
      zeroCallerScripts: (check.scripts?.orphans ?? check.scripts?.zeroCaller ?? []).length,
    },
  };
}
