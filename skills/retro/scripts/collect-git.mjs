import { existsSync } from 'node:fs';
import path from 'node:path';

import { runCmd } from './collect-shared.mjs';

export function collectCommitOutcomes(targetRoot, days, localCiGreen) {
  const res = runCmd(
    'git',
    ['log', `--since=${days} days ago`, '--format=%H%x1f%b%x1e'],
    { cwd: targetRoot }
  );
  const commits = [];
  if (res.ok && res.stdout) {
    for (const record of res.stdout.split('\x1e')) {
      const trimmed = record.trim();
      if (!trimmed) continue;
      const [sha, body = ''] = trimmed.split('\x1f');
      if (!sha) continue;
      const sessionMatch = body.match(/^Session:\s*(.+)$/mu);
      commits.push({
        session: sessionMatch ? sessionMatch[1].trim() : null,
        sha: sha.trim(),
      });
    }
  }
  const greenCommits = new Set();
  if (localCiGreen && commits.length > 0) {
    const greenRes = runCmd(
      'git',
      ['rev-list', `--since=${days} days ago`, localCiGreen],
      { cwd: targetRoot }
    );
    if (greenRes.ok && greenRes.stdout) {
      for (const sha of greenRes.stdout.split('\n')) {
        if (sha.trim()) greenCommits.add(sha.trim());
      }
    }
  }
  return { commits, greenCommits };
}

export function summarizeGitLog(rawLog, rawNumstat = '') {
  const types = {};
  let total = 0;
  let reverts = 0;
  for (const line of rawLog.split('\n').filter(Boolean)) {
    total += 1;
    const subj = line.replace(/^[0-9a-f]+\s+/u, '');
    if (/^revert\b/iu.test(subj)) reverts += 1;
    const m = subj.match(/^([a-z]+)(?:\([^)]*\))?!?:/iu);
    const kind = m ? m[1].toLowerCase() : 'other';
    types[kind] = (types[kind] ?? 0) + 1;
  }

  const dirs = new Map();
  for (const line of rawNumstat.split('\n')) {
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const segs = parts[2].split('/');
    const area = segs.length >= 2 ? `${segs[0]}/${segs[1]}` : segs[0];
    dirs.set(area, (dirs.get(area) ?? 0) + 1);
  }
  const hotAreas = [...dirs.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([area, touches]) => ({ area, touches }));
  return { hotAreas, reverts, total, types };
}

const CHURN_NOISE_RE =
  /(?:^|\/)(?:__registry__|generated|public\/r|changelog|dist|build|\.next|node_modules)\/|(?:^|\/)docs\/plans\/|(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock)$/u;

export function collectLongWindowChurn(repoRoot, days = 30) {
  const counts = new Map();
  const scanRepo = (gitArgs, prefix = '') => {
    const res = runCmd(
      'git',
      [...gitArgs, 'log', `--since=${days} days ago`, '--no-merges', '--name-only', '--format='],
      { cwd: repoRoot }
    );
    if (!res.ok || !res.stdout) return;
    for (const raw of res.stdout.split('\n')) {
      const file = raw.trim();
      if (!file || CHURN_NOISE_RE.test(file)) continue;
      const key = prefix ? `${prefix}${file}` : file;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  };
  scanRepo([]);
  const privDir = path.join(repoRoot, '.git-private');
  if (existsSync(privDir)) {
    scanRepo(['--git-dir', privDir], '[private] ');
  }
  const log = runCmd(
    'git',
    ['log', `--since=${days} days ago`, '--no-merges', '--format=%h %s'],
    { cwd: repoRoot }
  );
  const summary = summarizeGitLog(log.stdout, '');
  const topChurnFiles = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 15)
    .map(([file, touches]) => ({ file, touches }));
  return {
    days,
    reverts: summary.reverts,
    topChurnFiles,
    total: summary.total,
    types: summary.types,
  };
}

export function collectGitYield(repoRoot, days, lastRetroMs = null) {
  const log = runCmd('git', ['log', `--since=${days} days ago`, '--no-merges', '--format=%h %s'], { cwd: repoRoot });
  const stat = runCmd('git', ['log', `--since=${days} days ago`, '--no-merges', '--numstat', '--format='], { cwd: repoRoot });
  const wt = runCmd('git', ['worktree', 'list', '--porcelain'], { cwd: repoRoot });
  const worktrees = wt.ok
    ? wt.stdout.split('\n\n').filter(Boolean).map((block) => {
        const wtPath = block.match(/^worktree (.+)$/mu)?.[1] ?? '';
        return { missing: wtPath ? !existsSync(wtPath) : false, path: wtPath };
      })
    : [];
  let sinceLastRetro = null;
  if (Number.isFinite(lastRetroMs)) {
    const sinceIso = new Date(lastRetroMs).toISOString();
    const recentLog = runCmd(
      'git',
      ['log', `--since=${sinceIso}`, '--no-merges', '--format=%h %s'],
      { cwd: repoRoot }
    );
    const recentSummary = summarizeGitLog(recentLog.stdout, '');
    sinceLastRetro = {
      reverts: recentSummary.reverts,
      since: sinceIso,
      total: recentSummary.total,
      types: recentSummary.types,
    };
  }
  return {
    ...summarizeGitLog(log.stdout, stat.stdout),
    longWindow30d: collectLongWindowChurn(repoRoot, Math.max(30, days)),
    missingWorktrees: worktrees.filter((w) => w.missing).map((w) => w.path),
    ...(sinceLastRetro ? { sinceLastRetro } : {}),
    worktreeCount: worktrees.length,
  };
}
