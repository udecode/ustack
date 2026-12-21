#!/usr/bin/env node
// Agent-facing prose inventory and protected-ops classifier. Usage: ablation.mjs inventory <target> [--json]
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKIP_DIRS = new Set(['.git', '.git-private', '.next', 'build', 'coverage', 'dist', 'node_modules']);
const PROTECTED_SKILL_RE = /^(?:aswap|ceo|check-audit|cleanup|dump|issue-harvester|maintainer|notify|operator|passwords|pstack-doctor|relapse|release-lanes|resume-failed|retro|skill-audit|start|sync-pstack|sync-templates|team|triage|verdict)$/u;
export const CONTEXT_BOMB_BYTES = 10_000;

export const normalizeRel = (p) => String(p ?? '').replaceAll('\\', '/').replace(/^\.\//u, '');

export function classifyProsePath(relPath) {
  const rel = normalizeRel(relPath);
  if (/^(?:\.agents\/(?:pstack|playbooks)\/|docs\/(?:plans\/topics|editor-behavior)\/)/u.test(rel)) return 'protected-ops';
  const m = rel.match(/^\.agents\/(?:rules\/([^/]+?)(?:\.mdc|\/.*)|skills\/([^/]+)\/)/u);
  return m && PROTECTED_SKILL_RE.test(m[1] ?? m[2]) ? 'protected-ops' : 'ablatable-coding';
}

function walkMarkdown(root, relDir, out) {
  const full = path.join(root, relDir);
  if (!existsSync(full)) return;
  let entries;
  try { entries = readdirSync(full, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    const rel = relDir ? `${relDir}/${e.name}` : e.name;
    let st;
    try { st = lstatSync(path.join(root, rel)); } catch { continue; }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) walkMarkdown(root, rel, out);
    else if (st.isFile() && /\.(?:md|mdc)$/iu.test(e.name)) out.set(rel, st.size);
  }
}

function extractReferencedMarkdown(root, sourceRel, out) {
  const abs = path.join(root, sourceRel);
  if (!existsSync(abs)) return;
  for (const m of readFileSync(abs, 'utf8').matchAll(/(?:\]\(|`)([A-Za-z0-9_./-]+\.(?:md|mdc))(?:#[^)`\s]*)?[)`]/gu)) {
    const rel = normalizeRel(m[1]);
    if (!rel || rel.startsWith('http') || rel.startsWith('/')) continue;
    try { const st = statSync(path.join(root, rel)); if (st.isFile() && !out.has(rel)) out.set(rel, st.size); } catch {}
  }
}

export function inventoryProse(targetDir) {
  const root = path.resolve(targetDir), files = new Map();
  for (const top of ['AGENTS.md', 'CLAUDE.md', 'CODING_STANDARDS.md', 'VISION.md']) {
    try { const st = statSync(path.join(root, top)); if (st.isFile()) files.set(top, st.size); } catch {}
  }
  for (const dir of ['.agents/rules', '.agents/skills', '.agents/playbooks', '.agents/pstack/rules', 'docs/vision', 'docs/development', 'docs/editor-behavior'])
    walkMarkdown(root, dir, files);
  extractReferencedMarkdown(root, 'AGENTS.md', files);
  extractReferencedMarkdown(root, 'CLAUDE.md', files);

  const items = [...files.entries()]
    .map(([p, bytes]) => ({ path: p, bytes, estTokens: Math.ceil(bytes / 4), bucket: classifyProsePath(p), alwaysOn: p === 'AGENTS.md' || p === 'CLAUDE.md' }))
    .sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));
  const summarize = (list) => { const bytes = list.reduce((s, i) => s + i.bytes, 0); return { files: list.length, bytes, estTokens: Math.ceil(bytes / 4) }; };
  const protectedItems = items.filter((i) => i.bucket === 'protected-ops');
  const ablatableItems = items.filter((i) => i.bucket === 'ablatable-coding');
  return {
    root,
    totals: summarize(items),
    alwaysOnRoot: summarize(items.filter((i) => i.alwaysOn)),
    protectedOps: { ...summarize(protectedItems), items: protectedItems },
    ablatableCoding: { ...summarize(ablatableItems), items: ablatableItems },
    contextBombs: items.filter((i) => i.bytes >= CONTEXT_BOMB_BYTES),
  };
}

function formatInventory(inv) {
  const row = (label, s) => `  ${label.padEnd(18)} ${s.files} files, ${s.bytes} B (~${s.estTokens} tok)`;
  const lines = [`Prose inventory for ${inv.root}`, row('Always-on root:', inv.alwaysOnRoot), row('Ablatable coding:', inv.ablatableCoding), row('Protected ops:', inv.protectedOps), row('Total:', inv.totals)];
  if (inv.contextBombs.length > 0) {
    lines.push('', `Context bombs (>= ${CONTEXT_BOMB_BYTES} B):`, ...inv.contextBombs.slice(0, 15).map((i) => `  [${i.bucket}] ${String(i.bytes).padStart(7)} B  ${i.path}`));
  }
  return `${lines.join('\n')}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [sub, ...rest] = process.argv.slice(2);
  if (sub === 'inventory') {
    const inv = inventoryProse(rest.find((a) => !a.startsWith('--')) ?? '.');
    process.stdout.write(rest.includes('--json') ? `${JSON.stringify(inv, null, 2)}\n` : formatInventory(inv));
  } else {
    process.stderr.write('Usage: ablation.mjs inventory <target> [--json]\n');
    process.exit(2);
  }
}
