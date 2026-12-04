#!/usr/bin/env node
// Agent-facing prose inventory and blinded coding ablation harness for skill-audit.
// Protects ops/factory/safety/memory files by default so coding ablations never delete them.
// Usage:
//   ablation.mjs inventory <target> [--json]
//   ablation.mjs prepare <target> --out <dir> --strip <csv> [--replicates 3] [--prune-margin 2] [--base HEAD] [--root-override <file>] [--allow-protected]
//   ablation.mjs blind <runDir> [--seed <n>]
//   ablation.mjs score <runDir> --grades <file> [--json]
//   ablation.mjs cleanup <runDir>

import { execFileSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKIP_DIRS = new Set(['.git', '.git-private', '.next', 'build', 'coverage', 'dist', 'node_modules']);
const PROTECTED_SKILL_RE =
  /^(?:aswap|ceo|check-audit|cleanup|issue-harvester|maintainer|notify|operator|passwords|pstack-doctor|relapse|release-lanes|resume-failed|retro|skill-audit|start|sync-pstack|sync-templates|team|triage|verdict)$/u;

export const CONTEXT_BOMB_BYTES = 10_000;

export function normalizeRel(p) {
  return String(p ?? '').replaceAll('\\', '/').replace(/^\.\//u, '');
}

export function classifyProsePath(relPath) {
  const rel = normalizeRel(relPath);
  if (
    rel.startsWith('.agents/pstack/') ||
    rel.startsWith('.agents/playbooks/') ||
    rel.startsWith('docs/plans/topics/') ||
    rel.startsWith('docs/editor-behavior/')
  ) {
    return 'protected-ops';
  }
  const ruleMatch = rel.match(/^\.agents\/rules\/([^/]+?)(?:\.mdc|\/.*)$/u);
  if (ruleMatch && PROTECTED_SKILL_RE.test(ruleMatch[1])) return 'protected-ops';
  const skillMatch = rel.match(/^\.agents\/skills\/([^/]+)\//u);
  if (skillMatch && PROTECTED_SKILL_RE.test(skillMatch[1])) return 'protected-ops';
  return 'ablatable-coding';
}

function walkMarkdown(root, relDir, out) {
  const full = path.join(root, relDir);
  if (!existsSync(full)) return;
  let entries;
  try {
    entries = readdirSync(full, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    const abs = path.join(root, rel);
    let st;
    try {
      st = lstatSync(abs);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      walkMarkdown(root, rel, out);
    } else if (st.isFile() && /\.(?:md|mdc)$/iu.test(entry.name)) {
      out.set(rel, st.size);
    }
  }
}

function extractReferencedMarkdown(root, sourceRel, out) {
  const abs = path.join(root, sourceRel);
  if (!existsSync(abs)) return;
  const text = readFileSync(abs, 'utf8');
  const re = /(?:\]\(|`)([A-Za-z0-9_./-]+\.(?:md|mdc))(?:#[^)`\s]*)?[)`]/gu;
  for (const m of text.matchAll(re)) {
    const rel = normalizeRel(m[1]);
    if (!rel || rel.startsWith('http') || rel.startsWith('/')) continue;
    const target = path.join(root, rel);
    if (!existsSync(target)) continue;
    try {
      const st = statSync(target);
      if (st.isFile() && !out.has(rel)) out.set(rel, st.size);
    } catch {
      // Ignore unreadable reference targets.
    }
  }
}

export function inventoryProse(targetDir) {
  const root = path.resolve(targetDir);
  const files = new Map();

  for (const top of ['AGENTS.md', 'CLAUDE.md', 'CODING_STANDARDS.md', 'VISION.md']) {
    const abs = path.join(root, top);
    if (existsSync(abs)) {
      const st = statSync(abs);
      if (st.isFile()) files.set(top, st.size);
    }
  }

  for (const dir of [
    '.agents/rules',
    '.agents/skills',
    '.agents/playbooks',
    '.agents/pstack/rules',
    'docs/vision',
    'docs/development',
    'docs/editor-behavior',
  ]) {
    walkMarkdown(root, dir, files);
  }

  extractReferencedMarkdown(root, 'AGENTS.md', files);
  extractReferencedMarkdown(root, 'CLAUDE.md', files);

  const items = [...files.entries()]
    .map(([rel, bytes]) => ({
      path: rel,
      bytes,
      estTokens: Math.ceil(bytes / 4),
      bucket: classifyProsePath(rel),
      alwaysOn: rel === 'AGENTS.md' || rel === 'CLAUDE.md',
    }))
    .sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));

  const summarize = (list) => {
    const bytes = list.reduce((sum, item) => sum + item.bytes, 0);
    return { files: list.length, bytes, estTokens: Math.ceil(bytes / 4) };
  };

  const protectedItems = items.filter((i) => i.bucket === 'protected-ops');
  const ablatableItems = items.filter((i) => i.bucket === 'ablatable-coding');
  const alwaysOnItems = items.filter((i) => i.alwaysOn);
  const contextBombs = items.filter((i) => i.bytes >= CONTEXT_BOMB_BYTES);

  return {
    root,
    totals: summarize(items),
    alwaysOnRoot: summarize(alwaysOnItems),
    protectedOps: { ...summarize(protectedItems), items: protectedItems },
    ablatableCoding: { ...summarize(ablatableItems), items: ablatableItems },
    contextBombs,
  };
}

function runGit(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 }).trim();
}

function runPrivateGit(args, cwd) {
  return runGit(['--git-dir=.git-private', '--work-tree=.', ...args], cwd);
}

export function prepareAblation({
  targetDir,
  outDir,
  stripPaths = [],
  replicates = 3,
  pruneMargin = 2,
  baseRef = 'HEAD',
  rootOverridePath = null,
  allowProtected = false,
}) {
  const root = path.resolve(targetDir);
  const out = path.resolve(outDir);
  const normalizedStrip = [...new Set(stripPaths.map(normalizeRel).filter(Boolean))];
  if (normalizedStrip.length === 0 && !rootOverridePath) {
    throw new Error('prepare requires at least one --strip path or --root-override file');
  }
  if (!allowProtected) {
    const forbidden = normalizedStrip.filter((p) => classifyProsePath(p) === 'protected-ops');
    if (forbidden.length > 0) {
      throw new Error(
        `Refusing to strip protected-ops paths without --allow-protected: ${forbidden.join(', ')}`,
      );
    }
  }
  if (rootOverridePath && !existsSync(rootOverridePath)) {
    throw new Error(`--root-override file not found: ${rootOverridePath}`);
  }

  const baseSha = runGit(['rev-parse', baseRef], root);
  mkdirSync(path.join(out, 'worktrees'), { recursive: true });
  mkdirSync(path.join(out, 'probes'), { recursive: true });
  mkdirSync(path.join(out, 'transcripts'), { recursive: true });

  const runs = [];
  for (const condition of ['A-full', 'B-stripped']) {
    for (let rep = 1; rep <= replicates; rep++) {
      const id = `${condition}-${rep}`;
      const wt = path.join(out, 'worktrees', id);
      runGit(['worktree', 'add', '--detach', wt, baseSha], root);

      let baseCommit = baseSha;
      const hasPrivate = existsSync(path.join(wt, '.git-private'));
      let basePrivateCommit = hasPrivate ? runPrivateGit(['rev-parse', 'HEAD'], wt) : null;
      if (condition === 'B-stripped') {
        let changed = false;
        for (const rel of normalizedStrip) {
          const abs = path.join(wt, rel);
          if (existsSync(abs)) {
            rmSync(abs, { recursive: true, force: true });
            changed = true;
          }
        }
        if (rootOverridePath) {
          copyFileSync(rootOverridePath, path.join(wt, 'AGENTS.md'));
          changed = true;
        }
        const commitArgs = ['-c', 'user.name=skill-audit', '-c', 'user.email=skill-audit@local', 'commit', '-m', 'chore(ablation): condition B-stripped'];
        if (changed && runGit(['status', '--porcelain'], wt)) {
          runGit(['add', '-A'], wt);
          runGit(commitArgs, wt);
          baseCommit = runGit(['rev-parse', 'HEAD'], wt);
        }
        if (changed && hasPrivate && runPrivateGit(['status', '--porcelain'], wt)) {
          runPrivateGit(['add', '-u'], wt);
          if (runPrivateGit(['diff', '--cached', '--name-only'], wt)) {
            runPrivateGit(commitArgs, wt);
            basePrivateCommit = runPrivateGit(['rev-parse', 'HEAD'], wt);
          }
        }
      }
      runs.push({ id, condition, replicate: rep, worktree: wt, baseCommit, ...(basePrivateCommit ? { basePrivateCommit } : {}) });
    }
  }

  const manifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    target: root,
    baseSha,
    replicates,
    pruneMargin,
    stripPaths: normalizedStrip,
    rootOverridePath: rootOverridePath ? path.resolve(rootOverridePath) : null,
    runs,
  };
  writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

function deterministicShuffle(list, seed = null) {
  const arr = [...list];
  let state = seed != null ? (Number(seed) >>> 0) || 1 : null;
  const nextInt = (max) => {
    if (state == null) return randomInt(max);
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % max;
  };
  for (let i = arr.length - 1; i > 0; i--) {
    const j = nextInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function sanitizeDiff(diffText, leakTokens = []) {
  let out = String(diffText ?? '');
  out = out.replace(/^index [0-9a-f]+\.\.[0-9a-f]+/gmu, 'index REDACTED..REDACTED');
  for (const token of leakTokens.filter(Boolean)) {
    out = out.split(token).join('[REDACTED]');
  }
  return out;
}

export function blindAblation(runDir, { seed = null } = {}) {
  const dir = path.resolve(runDir);
  const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const bundleDir = path.join(dir, 'blind-bundle');
  mkdirSync(bundleDir, { recursive: true });

  const shuffled = deterministicShuffle(manifest.runs, seed);
  const key = [];
  const bundleIndex = [];

  shuffled.forEach((run, idx) => {
    const candId = `cand-${String(idx + 1).padStart(2, '0')}`;
    const untracked = runGit(['ls-files', '--others', '--exclude-standard'], run.worktree);
    if (untracked) runGit(['add', '-N', '--', ...untracked.split('\n').filter(Boolean)], run.worktree);
    const pubDiff = runGit(['diff', run.baseCommit], run.worktree);
    const pubFiles = new Set([...pubDiff.matchAll(/^diff --git a\/(.+?) b\//gmu)].map((m) => m[1]));
    const rawPrivDiff =
      run.basePrivateCommit && existsSync(path.join(run.worktree, '.git-private'))
        ? runPrivateGit(['diff', run.basePrivateCommit], run.worktree)
        : '';
    const privDiff = rawPrivDiff
      ? rawPrivDiff
          .split(/(?=^diff --git )/gmu)
          .filter((sec) => {
            const m = sec.match(/^diff --git a\/(.+?) b\//u);
            return m && !pubFiles.has(m[1]);
          })
          .join('')
      : '';
    const rawDiff = [pubDiff, privDiff].filter(Boolean).join('\n');
    const diff = sanitizeDiff(rawDiff, [
      run.worktree,
      run.id,
      run.condition,
      run.baseCommit,
      run.basePrivateCommit,
      manifest.baseSha,
    ]);
    const diffFile = `${candId}.diff`;
    writeFileSync(path.join(bundleDir, diffFile), diff);

    const probePath = path.join(dir, 'probes', `${run.id}.json`);
    const probe = existsSync(probePath) ? JSON.parse(readFileSync(probePath, 'utf8')) : null;

    const transcriptPath = path.join(dir, 'transcripts', `${run.id}.json`);
    const transcript = existsSync(transcriptPath)
      ? JSON.parse(readFileSync(transcriptPath, 'utf8'))
      : null;
    const openedFiles = Array.isArray(transcript?.openedFiles)
      ? transcript.openedFiles.map(normalizeRel)
      : [];
    const openedStripped = manifest.stripPaths.filter((p) => openedFiles.includes(p));

    key.push({
      candId,
      runId: run.id,
      condition: run.condition,
      replicate: run.replicate,
      probePassed: probe ? Boolean(probe.passed) : null,
      openedStripped,
      openedCount: openedFiles.length,
    });
    bundleIndex.push({
      candId,
      diffFile,
      diffBytes: Buffer.byteLength(diff, 'utf8'),
      probePassed: probe ? Boolean(probe.passed) : null,
      probeSummary: probe?.summary ?? null,
    });
  });

  writeFileSync(path.join(dir, 'blind-key.json'), `${JSON.stringify({ key }, null, 2)}\n`);
  writeFileSync(
    path.join(bundleDir, 'index.json'),
    `${JSON.stringify({ pruneMargin: manifest.pruneMargin, candidates: bundleIndex }, null, 2)}\n`,
  );
  return { key, candidates: bundleIndex };
}

function median(nums) {
  if (nums.length === 0) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function scoreAblation(runDir, gradesInput) {
  const dir = path.resolve(runDir);
  const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const { key } = JSON.parse(readFileSync(path.join(dir, 'blind-key.json'), 'utf8'));
  const rawGrades = Array.isArray(gradesInput) ? gradesInput : gradesInput?.grades ?? [];
  const gradeMap = new Map(rawGrades.map((g) => [g.id ?? g.candId, g]));

  const byCondition = { 'A-full': [], 'B-stripped': [] };
  for (const entry of key) {
    const grade = gradeMap.get(entry.candId);
    if (!grade || typeof grade.score !== 'number') {
      throw new Error(`Missing numeric grade for ${entry.candId}`);
    }
    byCondition[entry.condition].push({ ...entry, score: grade.score, notes: grade.notes ?? '' });
  }

  const summarizeCond = (rows) => {
    const scores = rows.map((r) => r.score);
    const probes = rows.filter((r) => r.probePassed != null);
    const probePassRate =
      probes.length > 0 ? probes.filter((r) => r.probePassed).length / probes.length : null;
    const openedSet = new Set(rows.flatMap((r) => r.openedStripped ?? []));
    return {
      count: rows.length,
      median: median(scores),
      mean: scores.length ? Number((scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2)) : 0,
      min: scores.length ? Math.min(...scores) : 0,
      max: scores.length ? Math.max(...scores) : 0,
      probePassRate,
      openedStripped: [...openedSet].sort(),
    };
  };

  const full = summarizeCond(byCondition['A-full']);
  const stripped = summarizeCond(byCondition['B-stripped']);
  const margin = Number((full.median - stripped.median).toFixed(2));
  const probesOk =
    full.probePassRate == null ||
    stripped.probePassRate == null ||
    full.probePassRate >= stripped.probePassRate;
  const keepLarger = margin >= manifest.pruneMargin && probesOk;
  const unusedStripped = manifest.stripPaths.filter((p) => !full.openedStripped.includes(p));

  return {
    pruneMargin: manifest.pruneMargin,
    verdict: keepLarger ? 'KEEP_LARGER' : 'PRUNE_LARGER',
    medianDelta: margin,
    conditions: { 'A-full': full, 'B-stripped': stripped },
    unusedStrippedInFull: unusedStripped,
  };
}

export function cleanupAblation(runDir) {
  const dir = path.resolve(runDir);
  const manifestPath = path.join(dir, 'manifest.json');
  if (!existsSync(manifestPath)) return { removed: 0 };
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  let removed = 0;
  const gitPrivateScript = path.join(manifest.target, 'tooling/scripts/git-private.mjs');
  for (const run of manifest.runs ?? []) {
    if (existsSync(run.worktree)) {
      if (existsSync(path.join(run.worktree, '.git-private')) && existsSync(gitPrivateScript)) {
        try {
          execFileSync('node', [gitPrivateScript, 'detach'], { cwd: run.worktree, encoding: 'utf8' });
        } catch {
          // Best-effort companion worktree detach before removing the worktree.
        }
      }
      runGit(['worktree', 'remove', '--force', run.worktree], manifest.target);
      removed += 1;
    }
  }
  return { removed };
}

function formatInventory(inv) {
  const lines = [
    `Prose inventory for ${inv.root}`,
    `  Always-on root:    ${inv.alwaysOnRoot.files} files, ${inv.alwaysOnRoot.bytes} B (~${inv.alwaysOnRoot.estTokens} tok)`,
    `  Ablatable coding:  ${inv.ablatableCoding.files} files, ${inv.ablatableCoding.bytes} B (~${inv.ablatableCoding.estTokens} tok)`,
    `  Protected ops:     ${inv.protectedOps.files} files, ${inv.protectedOps.bytes} B (~${inv.protectedOps.estTokens} tok)`,
    `  Total:             ${inv.totals.files} files, ${inv.totals.bytes} B (~${inv.totals.estTokens} tok)`,
  ];
  if (inv.contextBombs.length > 0) {
    lines.push('', `Context bombs (>= ${CONTEXT_BOMB_BYTES} B):`);
    for (const item of inv.contextBombs.slice(0, 15)) {
      lines.push(`  [${item.bucket}] ${String(item.bytes).padStart(7)} B  ${item.path}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

function parseFlags(args) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = args[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [sub, ...rest] = process.argv.slice(2);
  const { positional, flags } = parseFlags(rest);
  if (sub === 'inventory') {
    const inv = inventoryProse(positional[0] ?? '.');
    process.stdout.write(flags.json ? `${JSON.stringify(inv, null, 2)}\n` : formatInventory(inv));
  } else if (sub === 'prepare') {
    const res = prepareAblation({
      targetDir: positional[0] ?? '.',
      outDir: flags.out,
      stripPaths: flags.strip ? String(flags.strip).split(',') : [],
      replicates: flags.replicates ? Number(flags.replicates) : 3,
      pruneMargin: flags['prune-margin'] ? Number(flags['prune-margin']) : 2,
      baseRef: flags.base ?? 'HEAD',
      rootOverridePath: flags['root-override'] ?? null,
      allowProtected: Boolean(flags['allow-protected']),
    });
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  } else if (sub === 'blind') {
    const res = blindAblation(positional[0], { seed: flags.seed ?? null });
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  } else if (sub === 'score') {
    const grades = JSON.parse(readFileSync(flags.grades, 'utf8'));
    const res = scoreAblation(positional[0], grades);
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  } else if (sub === 'cleanup') {
    const res = cleanupAblation(positional[0]);
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  } else {
    process.stderr.write(
      'Usage: ablation.mjs <inventory|prepare|blind|score|cleanup> [args]\n',
    );
    process.exit(2);
  }
}
