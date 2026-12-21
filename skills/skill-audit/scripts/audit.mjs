#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  bestMatch, frontmatterSource, hintModes, indexCorpus, isUstackRepo, localSkills, locateBlock,
  markdownFiles, projectRuleFiles, pstackSkillsDir, readJson, repoTopSkills, resolveSharedSource,
  resolveUstackCheckout, sameTree, shingledSentences, skillMention, typedInvocations, unmarkedRules,
  USER_SKILL_DIRS, userTypedInvocations, walkFiles, zero,
} from './audit-scan.mjs';

export { unmarkedRules };

const PER_KIND = 40;
const BINARY_ASSET_EXT = /\.(?:ttf|otf|woff2?|png|jpe?g|webp|gif|mp4|webm|ico|pdf)$/iu;
const SCRIPT_EXT = /\.(?:m?js|cjs|tsx?|sh|py)$/u;
const TEST_FILE = /\.(?:test|spec)\.[^/]+$/u;
const RETIRED_SCAN_EXT = /\.(?:mdc?|m?js|cjs|tsx?|sh|py|json)$/u;

export const RETIRED_INFRASTRUCTURE = [
  { name: 'plan-page', pattern: /\bplan-page\b/u },
  { name: 'Artifact', pattern: /\bArtifact\s+(?:pane|panel|viewer|preview)\b/u },
  { name: 'ccd_session', pattern: /\bccd_session\b/u },
  { name: 'page-stop', pattern: /\bpage-stop\b/u },
  { name: 'chips.mjs', pattern: /\bchips\.mjs\b/u },
  { name: 'tasks.mjs', pattern: /\btasks\.mjs\b/u },
];

export const SIZE_BUDGETS = { playbookFile: 14_000, playbooksTotal: 70_000, ruleFile: 14_000, skillFile: 20_000, skillDir: 40_000, scriptLines: 500 };
export const USTACK_BUDGETS = { skillFile: 16_384, skillsTotal: 100_000, ruleFile: 8_192, rulesTotal: 80_000, helperFiles: 14 };

export function sizeAudit(root) {
  const over = [];
  let playbooksTotal = 0, rulesTotal = 0, skillsTotal = 0;
  const check = (kind, path, bytes, limit) => { if (bytes > limit) over.push({ kind, path, bytes, limit }); };

  const playbooksDir = join(root, '.agents/playbooks');
  if (existsSync(playbooksDir)) {
    for (const p of [...walkFiles(playbooksDir)].filter((x) => x.endsWith('.md')).sort()) {
      const b = statSync(p).size;
      playbooksTotal += b;
      check('playbook-file', relative(root, p), b, SIZE_BUDGETS.playbookFile);
    }
    check('playbooks-total', '.agents/playbooks', playbooksTotal, SIZE_BUDGETS.playbooksTotal);
  }

  const rulesDir = join(root, '.agents/rules');
  if (existsSync(rulesDir)) {
    for (const p of [...walkFiles(rulesDir)].filter((x) => x.endsWith('.mdc')).sort()) {
      const b = statSync(p).size;
      rulesTotal += b;
      check('rule-file', relative(root, p), b, SIZE_BUDGETS.ruleFile);
    }
  }

  const skillsDir = join(root, '.agents/skills');
  if (existsSync(skillsDir)) {
    for (const e of readdirSync(skillsDir, { withFileTypes: true }).filter((x) => x.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      const dir = join(skillsDir, e.name), skillFile = join(dir, 'SKILL.md');
      if (existsSync(skillFile)) check('skill-file', relative(root, skillFile), statSync(skillFile).size, SIZE_BUDGETS.skillFile);
      let dirBytes = 0;
      for (const p of walkFiles(dir)) {
        const rel = relative(dir, p);
        if (rel === 'scripts' || rel.startsWith('scripts/') || rel === 'workflows' || rel.startsWith('workflows/') || BINARY_ASSET_EXT.test(rel)) continue;
        dirBytes += statSync(p).size;
      }
      skillsTotal += dirBytes;
      check('skill-dir', relative(root, dir), dirBytes, SIZE_BUDGETS.skillDir);
    }
  }

  let ustack = null;
  const repoSkills = repoTopSkills(root), ustackTarget = isUstackRepo(root);
  if (repoSkills.length > 0) {
    const fileLimit = ustackTarget ? USTACK_BUDGETS.skillFile : SIZE_BUDGETS.skillFile;
    let repoSkillBytes = 0;
    for (const name of repoSkills) {
      const f = join(root, 'skills', name, 'SKILL.md'), b = statSync(f).size;
      repoSkillBytes += b;
      check(ustackTarget ? 'ustack-skill-file' : 'skill-file', relative(root, f), b, fileLimit);
    }
    if (ustackTarget) check('ustack-skills-total', 'skills/*/SKILL.md', repoSkillBytes, USTACK_BUDGETS.skillsTotal);
    let ustackRuleBytes = 0;
    const ustackRulesDir = join(root, 'skills/sync-pstack/assets/pstack/rules');
    if (existsSync(ustackRulesDir)) {
      for (const n of readdirSync(ustackRulesDir).filter((f) => f.endsWith('.md')).sort()) {
        const p = join(ustackRulesDir, n), b = statSync(p).size;
        ustackRuleBytes += b;
        check('ustack-rule-file', relative(root, p), b, USTACK_BUDGETS.ruleFile);
      }
      check('ustack-rules-total', 'skills/sync-pstack/assets/pstack/rules', ustackRuleBytes, USTACK_BUDGETS.rulesTotal);
    }
    const blockPath = join(root, 'skills/sync-pstack/assets/block.md');
    const helpersDir = join(root, 'skills/sync-pstack/assets/pstack');
    const helpersCount = existsSync(helpersDir) ? readdirSync(helpersDir).filter((f) => f.endsWith('.mjs')).length : 0;
    if (ustackTarget) {
      check('ustack-helpers', 'skills/sync-pstack/assets/pstack', helpersCount, USTACK_BUDGETS.helperFiles);
      ustack = { skills: repoSkillBytes, rules: ustackRuleBytes, block: existsSync(blockPath) ? statSync(blockPath).size : 0, helpers: helpersCount };
    } else skillsTotal += repoSkillBytes;
  }

  over.sort((a, b) => a.kind.localeCompare(b.kind) || b.bytes - a.bytes || a.path.localeCompare(b.path));
  return { limits: SIZE_BUDGETS, totals: { playbooks: playbooksTotal, rules: rulesTotal, skills: skillsTotal }, ...(ustack ? { ustack } : {}), over };
}

const lineCount = (text) => (text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0);

export function oversizedScriptAudit(root, limit = SIZE_BUDGETS.scriptLines) {
  const dirs = [join(root, 'tooling/scripts'), join(root, '.agents/pstack')];
  for (const parent of [join(root, 'skills'), join(root, '.agents/skills'), join(root, '.agents/rules')]) {
    if (!existsSync(parent)) continue;
    for (const e of readdirSync(parent, { withFileTypes: true })) {
      const s = e.isDirectory() && join(parent, e.name, 'scripts');
      if (s && existsSync(s)) dirs.push(s);
    }
  }
  const seen = new Set(), found = [];
  for (const dir of dirs.filter(existsSync)) {
    for (const p of walkFiles(dir)) {
      const rel = relative(root, p);
      if (seen.has(rel) || !SCRIPT_EXT.test(rel) || TEST_FILE.test(rel)) continue;
      seen.add(rel);
      const lines = lineCount(readFileSync(p, 'utf8'));
      if (lines > limit) found.push({ path: rel, lines, limit });
    }
  }
  return found.sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path));
}

export function retiredInfrastructureAudit(root) {
  const seen = new Set(), findings = [];
  const agents = join(root, 'AGENTS.md');
  const candidates = [
    ...(existsSync(agents) && statSync(agents).isFile() ? [agents] : []),
    ...['.agents/playbooks', '.agents/rules', '.agents/skills', '.agents/pstack', 'skills', 'tooling/scripts'].flatMap((d) => [...walkFiles(join(root, d))]),
  ];
  for (const p of candidates) {
    const rel = relative(root, p);
    if (seen.has(rel) || /^(?:\.agents\/)?skills\/skill-audit\//u.test(rel) || BINARY_ASSET_EXT.test(rel) || !RETIRED_SCAN_EXT.test(rel)) continue;
    seen.add(rel);
    for (const [i, line] of readFileSync(p, 'utf8').split('\n').entries())
      for (const { name, pattern } of RETIRED_INFRASTRUCTURE)
        if (pattern.test(line)) findings.push({ path: rel, line: i + 1, token: name, text: line.trim().slice(0, 140) });
  }
  return findings.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.token.localeCompare(b.token));
}

export function audit(root, minScore = 0.5, { includeUsage = true } = {}) {
  const ustackTarget = isUstackRepo(root), hasPstackConfig = existsSync(join(root, '.agents/pstack.json'));
  const rulesDir = join(root, '.agents/rules');
  const ruleNames = existsSync(rulesDir) ? readdirSync(rulesDir).filter((n) => n.endsWith('.mdc')).map((n) => n.slice(0, -4)) : [];
  const localNames = localSkills(root), topNames = repoTopSkills(root);
  const lock = readJson(join(root, 'skills-lock.json')).skills ?? {};
  const projectSkillEntries = [
    ...localNames.map((name) => { const dir = join(root, '.agents/skills', name); return { name, source: lock[name]?.source ?? frontmatterSource(dir) ?? (ruleNames.includes(name) ? 'rule' : null), dir }; }),
    ...topNames.filter((n) => !localNames.includes(n)).map((name) => ({ name, source: 'repo', dir: join(root, 'skills', name) })),
  ].sort((a, b) => a.name.localeCompare(b.name));

  const modes = ruleNames.flatMap((n) => hintModes(readFileSync(join(rulesDir, `${n}.mdc`), 'utf8')).map((m) => `${n} ${m}`));
  const allProjectNames = [...new Set([...projectSkillEntries.map((s) => s.name), ...ruleNames, ...modes])].sort();
  const projectUsage = includeUsage ? typedInvocations(root, allProjectNames) : { counts: zero(allProjectNames, false), filesScanned: 0 };

  const { agents, files, siblingLinks } = projectRuleFiles(root);
  const projectFiles = files.filter((f) => f !== agents && !f.startsWith('.agents/pstack/')).map((f) => join(root, f));
  const skillMarkdown = (base, names) => names.flatMap((n) => {
    const dir = join(root, base, n);
    return [...markdownFiles(dir)].filter((p) => { const rel = relative(dir, p); return rel !== 'assets' && !rel.startsWith('assets/'); });
  });
  projectFiles.push(...skillMarkdown('skills', topNames));

  const project = projectFiles.flatMap((p) => shingledSentences(readFileSync(p, 'utf8'), relative(root, p)));
  if (agents) {
    const text = readFileSync(join(root, agents), 'utf8'), block = locateBlock(text);
    const outside = block ? text.split('\n').map((l, i) => (i >= block.begin && i <= block.end ? '' : l)).join('\n') : text;
    project.push(...shingledSentences(outside, 'AGENTS.md'));
  }

  const ustackCheckout = resolveUstackCheckout();
  const sharedSource = hasPstackConfig || ustackTarget ? resolveSharedSource(root, ustackCheckout) : null;
  const sharedFileSet = new Set(sharedSource ? ['block', ...sharedSource.rules.map((r) => `rules/${r.name}`)] : []);
  const shared = sharedSource ? [...shingledSentences(sharedSource.blockText, 'block'), ...sharedSource.rules.flatMap((r) => shingledSentences(r.text, `rules/${r.name}`))] : [];
  const pstackText = pstackSkillsDir(root, ustackTarget);
  const pstack = pstackText.dir ? [...markdownFiles(pstackText.dir)].flatMap((p) => shingledSentences(readFileSync(p, 'utf8'), `pstack/${relative(pstackText.dir, p)}`)) : [];
  const refs = { pstack: [pstack, indexCorpus(pstack)], block: [shared, indexCorpus(shared)], project: [project, indexCorpus(project)] };

  const overlaps = [], pairs = new Set();
  const compare = (s, kind, skip) => {
    const [corpus, byShingle] = refs[kind];
    if (!corpus.length) return;
    const top = bestMatch(s, corpus, byShingle, skip);
    if (!top || top.score < minScore) return;
    if (kind === 'project') {
      const pair = [s, top.match].map((x) => `${x.file}:${x.line}:${x.text}`).sort().join('\0');
      if (pairs.has(pair)) return;
      pairs.add(pair);
    }
    overlaps.push({ file: s.file, line: s.line, with: kind, source: `${top.match.file}:${top.match.line}`, score: Math.round(top.score * 100) / 100, text: s.text });
  };
  for (const s of project) { compare(s, 'pstack'); compare(s, 'block'); compare(s, 'project', (o) => o.file === s.file); }
  for (const s of shared) compare(s, 'pstack');
  overlaps.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file) || a.line - b.line);

  const pstackRuleFiles = files.filter((f) => f.startsWith('.agents/pstack/rules/') && f.endsWith('.md')).map((f) => join(root, f));
  const ustackAssetsRules = join(root, 'skills/sync-pstack/assets/pstack/rules');
  const ustackRuleFiles = ustackTarget ? [
    ...(existsSync(join(root, 'skills/sync-pstack/assets/block.md')) ? [join(root, 'skills/sync-pstack/assets/block.md')] : []),
    ...(existsSync(ustackAssetsRules) ? readdirSync(ustackAssetsRules).filter((f) => f.endsWith('.md')).sort().map((f) => join(ustackAssetsRules, f)) : []),
  ] : [];
  const routeFiles = [...new Set([...(agents ? [join(root, agents)] : []), ...projectFiles, ...pstackRuleFiles, ...ustackRuleFiles, ...skillMarkdown('.agents/skills', localNames)])];
  const routeTexts = routeFiles.map((p) => [relative(root, p), readFileSync(p, 'utf8')]);
  const routes = (name) => {
    const [inRules, elsewhere] = [true, false].map((l) => skillMention(name, { siblingLinks: l }));
    const own = (p) => p === `.agents/rules/${name}.mdc` || p.startsWith(`.agents/rules/${name}/`) || p.startsWith(`.agents/skills/${name}/`) || p.startsWith(`skills/${name}/`);
    return routeTexts.filter(([p, t]) => !own(p) && (siblingLinks(p) || p.startsWith('.agents/skills/') || p.startsWith('skills/') ? inRules : elsewhere).test(t)).map(([p]) => p);
  };

  const ustackCopy = (n) => join(ustackCheckout, 'skills', n);
  const inUstack = (n) => (ustackCheckout ? existsSync(join(ustackCopy(n), 'SKILL.md')) : null);
  const stale = (installed, n) => (ustackCheckout ? inUstack(n) && !sameTree(installed, ustackCopy(n)) : 'unknown');

  const skills = projectSkillEntries.map((s) => ({
    name: s.name, source: s.source, typed: projectUsage.counts[s.name] ?? { all: null, week: null, measured: false },
    routes: routes(s.name), stale: /ustack|dotai/u.test(s.source ?? '') && existsSync(s.dir) ? stale(s.dir, s.name) : false,
  }));

  const userLock = readJson(join(homedir(), '.agents/.skill-lock.json')).skills ?? {};
  const userNames = localSkills(homedir(), USER_SKILL_DIRS);
  const userUsage = includeUsage ? userTypedInvocations(userNames) : { counts: zero(userNames, false), filesScanned: 0 };
  const userSkills = userNames.map((name) => {
    const dir = USER_SKILL_DIRS.map((d) => join(homedir(), d, name)).find((p) => existsSync(join(p, 'SKILL.md')));
    const source = userLock[name]?.source ?? readFileSync(join(dir, 'SKILL.md'), 'utf8').match(/^\s*source:\s*(\S+)/mu)?.[1] ?? null;
    const real = realpathSync(dir);
    const linked = ustackCheckout && (real === realpathSync(ustackCheckout) || real.startsWith(`${realpathSync(ustackCheckout)}/`));
    return { name, source, typed: userUsage.counts[name], inUstack: inUstack(name), stale: linked ? false : stale(dir, name) };
  });

  const usageBucket = (u) => ({ filesScanned: u.filesScanned, measured: includeUsage && u.filesScanned > 0, reason: !includeUsage ? 'disabled' : u.filesScanned === 0 ? 'no-transcripts' : 'claude-codex-only' });
  return {
    root, minScore, ustack: ustackCheckout, hasPstackConfig, hasSharedSource: sharedSource !== null,
    usage: { disabled: !includeUsage, excludedSources: ['antigravity', 't3-sqlite'], project: usageBucket(projectUsage), sources: ['claude', 'codex'], user: usageBucket(userUsage) },
    skills, userSkills, sizeBudgets: sizeAudit(root), oversizedScripts: oversizedScriptAudit(root), retiredRefs: retiredInfrastructureAudit(root),
    overlaps, unmarkedRules: sharedSource?.kind === 'template' ? unmarkedRules(sharedSource.blockText) : null, pstack: pstackText, sharedFiles: [...sharedFileSet],
  };
}

export function report(result) {
  const yesNo = (v) => (v === null || v === 'unknown' ? '?' : v ? 'yes' : '');
  const fmtTyped = (t, week) => (!t || t.measured === false || t.all === null ? (result.usage?.disabled ? 'n/a' : week ? '? (unmeasured)' : '?') : week ? `${t.all} (${t.week})` : String(t.all));
  const sharedFiles = new Set(result.sharedFiles ?? []);
  const missing = result.pstack.tag ? `v${result.pstack.tag} is not in the Claude plugin cache` : result.hasPstackConfig ? 'no tag in .agents/pstack.json' : 'no .agents/pstack.json (non-pstack repo)';
  const usageNote = result.usage?.disabled ? 'disabled (--no-usage)' : `${result.usage?.project?.filesScanned ?? 0} project / ${result.usage?.user?.filesScanned ?? 0} user transcripts (claude+codex only; antigravity/t3-sqlite not scanned)`;
  const out = [
    `Skill-drift facts for ${result.root}`,
    `pstack text: ${result.pstack.dir ?? `${missing}, so nothing was compared with pstack`}`,
    `ustack checkout: ${result.ustack ?? 'unknown; set USTACK_DIR or clone ~/git/ustack for stale checks'}`,
    `usage: ${usageNote}`,
    '', '## Project skills', 'name | source | typed all (week) | routes | stale copy',
    ...result.skills.map((s) => `${s.name} | ${s.source ?? '?'} | ${fmtTyped(s.typed, true)} | ${s.routes.length} | ${yesNo(s.stale)}`),
    '', '## User-scope skills', 'name | source | typed anywhere | in ustack | stale copy',
    ...result.userSkills.map((s) => `${s.name} | ${s.source ?? '?'} | ${fmtTyped(s.typed, false)} | ${yesNo(s.inUstack) || 'no'} | ${yesNo(s.stale)}`),
    '', `## Size budgets (over cap: ${result.sizeBudgets.over.length})`,
  ];
  if (result.sizeBudgets.over.length === 0) {
    const d = result.sizeBudgets.ustack;
    out.push(d ? `none (skills ${d.skills}/${USTACK_BUDGETS.skillsTotal} B, rules ${d.rules}/${USTACK_BUDGETS.rulesTotal} B, block.md ${d.block} B raw, helpers ${d.helpers}/${USTACK_BUDGETS.helperFiles})` : `none (playbooks total ${result.sizeBudgets.totals.playbooks}/${SIZE_BUDGETS.playbooksTotal} B)`);
  } else out.push('kind | path | bytes | limit', ...result.sizeBudgets.over.map((i) => `${i.kind} | ${i.path} | ${i.bytes} | ${i.limit}`));

  const oversized = result.oversizedScripts ?? [];
  out.push('', `## Oversized workflow scripts (>${SIZE_BUDGETS.scriptLines} lines): ${oversized.length}`);
  out.push(...(oversized.length ? ['path | lines | limit', ...oversized.map((i) => `${i.path} | ${i.lines} | ${i.limit}`)] : ['none']));

  const retired = result.retiredRefs ?? [];
  out.push('', `## Retired infrastructure references: ${retired.length}`);
  out.push(...(retired.length ? ['path:line | token | text', ...retired.map((i) => `${i.path}:${i.line} | ${i.token} | ${i.text}`)] : ['none']));

  out.push('', `## Block rules with no overrides note or adds marker: ${result.unmarkedRules === null ? 'not checked (no shared block template)' : result.unmarkedRules.join(', ') || 'none'}`);
  const kinds = [
    ['Block sentences that repeat pstack', (o) => sharedFiles.has(o.file), true, true],
    ['Project sentences that repeat pstack', (o) => !sharedFiles.has(o.file) && o.with === 'pstack', true, false],
    ['Project sentences that repeat the block', (o) => o.with === 'block', false, true],
    ['Project sentences repeated elsewhere in the project', (o) => o.with === 'project', false, false],
  ];
  for (const [title, matches, needsPstack, needsBlock] of kinds) {
    if ((needsPstack && !result.pstack.dir) || (needsBlock && !result.hasSharedSource)) { out.push('', `## ${title}: not compared`); continue; }
    const found = result.overlaps.filter(matches);
    out.push('', `## ${title} (score >= ${result.minScore}): ${found.length}${found.length > PER_KIND ? `, top ${PER_KIND} shown` : ''}`);
    for (const o of found.slice(0, PER_KIND)) out.push(`${o.score} ${o.file}:${o.line} ~ ${o.source}: ${o.text.slice(0, 140)}`);
  }
  return out.join('\n');
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const minIndex = args.indexOf('--min');
  const minScore = minIndex < 0 ? 0.5 : Number(args[minIndex + 1]);
  const target = args.find((arg, i) => !arg.startsWith('--') && args[i - 1] !== '--min');
  if (!target || !existsSync(target) || !statSync(target).isDirectory() || !(minScore > 0 && minScore <= 1)) {
    console.error('Usage: node audit.mjs <project> [--json] [--no-usage] [--min <score from 0 to 1>]');
    process.exit(2);
  }
  const result = audit(realpathSync(target), minScore, { includeUsage: !args.includes('--no-usage') });
  console.info(args.includes('--json') ? JSON.stringify(result, null, 2) : report(result));
}
