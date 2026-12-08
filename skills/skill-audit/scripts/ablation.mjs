#!/usr/bin/env node
// Agent-facing prose inventory and protected-ops classifier for skill-audit.
// Separates protected-ops (factory/CI/release/triage/specs) from ablatable-coding prose
// so manual /no-prose passes never strip operational guardrails.
// Usage:
//   ablation.mjs inventory <target> [--json]

import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKIP_DIRS = new Set(['.git', '.git-private', '.next', 'build', 'coverage', 'dist', 'node_modules']);
const PROTECTED_SKILL_RE =
  /^(?:aswap|ceo|check-audit|cleanup|dump|issue-harvester|maintainer|notify|operator|passwords|pstack-doctor|relapse|release-lanes|resume-failed|retro|skill-audit|start|sync-pstack|sync-templates|team|triage|verdict)$/u;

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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [sub, ...rest] = process.argv.slice(2);
  const json = rest.includes('--json');
  const target = rest.find((arg) => !arg.startsWith('--')) ?? '.';
  if (sub === 'inventory') {
    const inv = inventoryProse(target);
    process.stdout.write(json ? `${JSON.stringify(inv, null, 2)}\n` : formatInventory(inv));
  } else {
    process.stderr.write('Usage: ablation.mjs inventory <target> [--json]\n');
    process.exit(2);
  }
}
