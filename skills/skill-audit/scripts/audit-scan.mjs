import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const USER_SKILL_DIRS = ['.agents/skills', '.claude/skills', '.codex/skills'];
const DAY = 86_400_000;
const SHINGLE = 3;
const MIN_WORDS = 6;
const STOP_WORDS = new Set('a an and any are as at be by each every for from if in into is it its no not of on one only or so than that the their then this to when with'.split(' '));
const END_BLOCK = '<!-- pstack:end -->';
const MARKDOWN_END = /\.mdc?(?![\p{L}\p{N}]|\.[\p{L}\p{N}])/giu;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const IMPORT = /(?<![\p{L}\p{N}])@([^\s`'"()<>[\]{}]+)/gu;
const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const TYPED = /(?:^|[\s([>"'`])[/$](?<name>[a-z][\w:-]*)(?<link>\]\((?:<(?<angled>[^>]*)>|(?<path>[^)\s]*))[^)]*\))?(?:[ \t]+(?<mode>[a-z][\w-]*))?/gu;
const REQUEST = /^## My request(?: for [^:\n]+)?:/gmu;
const PASTED = /<pasted_content\b[^>]*>[\s\S]*?<\/pasted_content\b[^>]*>/gu;
const EVERY_PROJECT = Symbol('every project');
const RULE = /^- \*\*([^*]+?)\.\*\*/u;
const MARKER = /^<!-- # (?:overrides |relies |adds -->)/u;

export const readJson = (path) => { if (!existsSync(path)) return {}; try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return {}; } };
const parseLine = (line) => { try { return JSON.parse(line); } catch { return null; } };

export function resolveUstackCheckout() {
  const candidates = [process.env.USTACK_DIR ? resolve(process.env.USTACK_DIR) : null, resolve(HERE, '../../..'), join(homedir(), 'git/ustack')].filter(Boolean);
  return candidates.find((dir) => existsSync(join(dir, 'upstream-skills.json'))) ?? null;
}

export function* walkFiles(dir) {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory() && e.name === 'node_modules') continue;
    const path = join(dir, e.name);
    if (e.isDirectory()) yield* walkFiles(path);
    else if (e.isFile()) yield path;
  }
}

export function* markdownFiles(dir) {
  for (const path of walkFiles(dir)) if (/\.(?:md|mdc)$/u.test(path)) yield path;
}

export const sameTree = (a, b) => {
  const list = (dir) => [...walkFiles(dir)].map((p) => relative(dir, p)).sort();
  const [left, right] = [list(a), list(b)];
  return left.length === right.length && left.every((p, i) => p === right[i] && readFileSync(join(a, p)).equals(readFileSync(join(b, p))));
};

export function locateBlock(text) {
  const lines = text.split('\n');
  const begins = lines.flatMap((l, i) => (l.startsWith('<!-- pstack:begin') ? [i] : []));
  const ends = lines.flatMap((l, i) => (l.trim() === END_BLOCK ? [i] : []));
  if (begins.length !== 1 || ends.length !== 1 || ends[0] < begins[0]) return null;
  return { begin: begins[0], end: ends[0], body: lines.slice(begins[0] + 1, ends[0]).join('\n').trim() };
}

export function localSkills(root, dirs = ['.agents/skills', '.claude/skills']) {
  const names = new Set();
  for (const dir of dirs) {
    const path = join(root, dir);
    if (existsSync(path)) for (const name of readdirSync(path)) if (existsSync(join(path, name, 'SKILL.md'))) names.add(name);
  }
  return [...names].sort();
}

export function repoTopSkills(root) {
  const dir = join(root, 'skills');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(join(dir, e.name, 'SKILL.md'))).map((e) => e.name).sort();
}

export const isUstackRepo = (root) =>
  existsSync(join(root, 'skills/sync-pstack/assets/pstack/rules')) || existsSync(join(root, 'upstream-skills.json'));

export function skillMention(name, { siblingLinks = true } = {}) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const end = '(?![\\w:-]|[./]\\w)';
  return new RegExp([
    `(?<![\\w./:@-])[$/]${esc}${end}`,
    `(?<![\`\\w./:@-])\`${esc}\`(?![\`\\w:-])`,
    `(?:skills|rules${siblingLinks ? '|\\.\\.' : ''})/${esc}(?:/|\\.mdc(?![\\w.]))`,
    ...(/[-\d]/u.test(name) ? [`(?<![\\w./:@$-])${esc}${end}`] : []),
  ].join('|'), 'u');
}

export function hintModes(rule) {
  const hint = rule?.match(/^argument-hint:\s*(.*)$/mu)?.[1].trim().replace(/^(['"])(.*)\1$/u, '$2') ?? '';
  return hint.replace(/<[^>]*>/gu, '').replace(/[[\]]/gu, ' ').split('|').map((p) => p.trim().split(/\s+/u)[0]).filter((w) => /^[a-z][\w-]*$/u.test(w ?? ''));
}

const decodeLine = (line) =>
  line.replace(/\\([!-/:-@[-`{-~])/gu, '$1')
    .replace(/&(?:#(\d+)|#x([\da-f]+)|(amp|lt|gt|quot|apos));/giu, (ref, dec, hex, n) => {
      const v = dec ? Number(dec) : hex ? Number.parseInt(hex, 16) : null;
      return v !== null ? (v <= 0x10ffff ? String.fromCodePoint(v) : ref) : XML_ENTITIES[n.toLowerCase()];
    })
    .replace(/(?:%[\da-f]{2})+/giu, (r) => { try { return decodeURIComponent(r); } catch { return r; } });

export function projectRuleFiles(root) {
  const real = realpathSync.native(root);
  const inside = (t) => { const rel = relative(real, t); return rel.split(sep)[0] !== '..' && !isAbsolute(rel); };
  const resolved = new Map();
  const inProject = (p) => {
    if (!resolved.has(p)) {
      const t = existsSync(p) ? realpathSync.native(p) : null;
      resolved.set(p, t && inside(t) && statSync(t).isFile() ? relative(real, t) : null);
    }
    return resolved.get(p);
  };
  const named = (p, dir = root) => inProject(resolve(dir, p)) ?? inProject(join(dir, p));
  const files = new Set(), ruleContext = new Set(), walked = new Set();
  const skills = join(root, '.agents/skills');
  const skipped = existsSync(skills) ? realpathSync.native(skills) : null;
  const walk = (dir, rule) => {
    const t = realpathSync.native(dir), key = `${rule} ${t}`;
    if ((t === skipped && !/^\.agents\/(?:rules|playbooks)(?:\/|$)/u.test(relative(root, dir))) || walked.has(key) || !inside(t)) return;
    walked.add(key);
    for (const entry of readdirSync(dir)) {
      const p = join(dir, entry);
      if (existsSync(p) && statSync(p).isDirectory()) walk(p, rule);
      else if (/\.mdc?$/iu.test(entry)) {
        const file = inProject(p);
        if (file) { files.add(file); if (rule) ruleContext.add(file); }
      }
    }
  };
  for (const [dir, rule] of [['.agents', false], ['.agents/rules', true]]) if (existsSync(join(root, dir))) walk(join(root, dir), rule);
  const agents = inProject(join(root, 'AGENTS.md'));
  if (agents) files.add(agents);
  for (const current of files) {
    const dir = current === agents ? root : dirname(join(real, current));
    for (const raw of readFileSync(join(real, current), 'utf8').split('\n')) {
      for (const line of new Set([raw, decodeLine(raw)])) {
        if (current === agents) {
          let earliest = 0;
          for (const { index, 0: end } of line.matchAll(MARKDOWN_END)) {
            const stop = index + end.length;
            for (let s = earliest; s < index; s += 1) {
              if (s > 0 && LETTER_OR_DIGIT.test(line[s - 1])) continue;
              const f = named(line.slice(s, stop));
              if (f) { files.add(f); break; }
            }
            earliest = stop;
          }
        }
        for (const { 1: p } of line.matchAll(IMPORT)) { const f = named(p.replace(/[.,;:!?]+$/u, ''), dir); if (f) files.add(f); }
      }
    }
  }
  return { agents, files: [...files].sort(), siblingLinks: (f) => f.startsWith('.agents/rules/') || ruleContext.has(f) };
}

function* fileLines(path) {
  const fd = openSync(path, 'r'), buf = Buffer.alloc(1 << 20);
  let rest = '';
  try {
    for (let read; (read = readSync(fd, buf, 0, buf.length, null)) > 0; ) {
      const lines = (rest + buf.subarray(0, read).toString('utf8')).split('\n');
      rest = lines.pop();
      yield* lines;
    }
    if (rest) yield rest;
  } finally { closeSync(fd); }
}

function* codexSessions(dir) {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* codexSessions(p);
    else if (e.name.endsWith('.jsonl')) yield p;
  }
}

function collectRecentJsonl(candidates, { maxFiles = 200, maxFileBytes = 16 * 1024 * 1024, maxAgeDays = 30, now = Date.now() } = {}) {
  const cutoff = Number.isFinite(maxAgeDays) ? now - maxAgeDays * DAY : 0;
  const recent = [];
  for (const file of candidates) {
    try { const st = statSync(file); if (st.isFile() && st.size <= maxFileBytes && st.mtimeMs >= cutoff) recent.push({ file, mtimeMs: st.mtimeMs }); } catch {}
  }
  return recent.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, maxFiles).map((i) => i.file);
}

function* typedMessages(root, opts = {}, stats = null) {
  const projects = join(homedir(), '.claude/projects');
  const claudeDirs = root !== EVERY_PROJECT ? [join(projects, root.replace(/[^a-zA-Z0-9]/gu, '-'))] : existsSync(projects) ? readdirSync(projects).map((n) => join(projects, n)) : [];
  const claudeFiles = claudeDirs.filter((p) => existsSync(p) && statSync(p).isDirectory()).flatMap((d) => readdirSync(d).filter((f) => f.endsWith('.jsonl')).map((f) => join(d, f)));
  for (const file of collectRecentJsonl(claudeFiles, opts)) {
    if (stats) stats.filesScanned += 1;
    for (const line of fileLines(file)) {
      if (!line.includes('"type":"user"') || line.includes('"tool_use_id"')) continue;
      const r = parseLine(line);
      if (!r || r.type !== 'user' || r.isMeta || r.isCompactSummary || r.isSidechain || r.entrypoint === 'sdk-cli' || r.promptSource === 'system' || (r.origin?.kind !== undefined && r.origin.kind !== 'human')) continue;
      const c = r.message?.content;
      yield { text: typeof c === 'string' ? c : (c ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n'), time: Date.parse(r.timestamp) };
    }
  }
  const seen = new Set();
  const codexFiles = ['.codex/sessions', '.codex/archived_sessions'].flatMap((d) => [...codexSessions(join(homedir(), d))]);
  for (const path of collectRecentJsonl(codexFiles, opts)) {
    const first = fileLines(path).next().value;
    const p = (first ? parseLine(first)?.payload : null) ?? {};
    const sub = p.thread_source === 'subagent' || JSON.stringify(p.source ?? '').includes('subagent');
    const headless = p.source === 'exec' || p.originator === 'codex_exec' || p.thread_source === 'automation';
    if (sub || headless || (root !== EVERY_PROJECT && p.cwd !== root && !p.cwd?.startsWith(`${root}/`))) continue;
    if (stats) stats.filesScanned += 1;
    for (const line of fileLines(path)) {
      if (!line.includes('"user_message"') && !line.includes('"UserMessage"')) continue;
      const r = parseLine(line), pl = r?.payload;
      const text = pl?.type === 'user_message' ? pl.message : pl?.item?.type === 'UserMessage' ? (pl.item.content ?? []).map((b) => b.text ?? '').join('\n') : null;
      const key = `${pl?.turn_id ?? r?.timestamp}\0${text}`;
      if (!text || seen.has(key)) continue;
      seen.add(key);
      yield { text, time: Date.parse(r.timestamp) };
    }
  }
}

export const zero = (names, measured = true) => Object.fromEntries(names.map((n) => [n, measured ? { all: 0, week: 0, measured: true } : { all: null, week: null, measured: false }]));

function tally(messages, counts, now, accept = () => true) {
  for (const { text, time } of messages) {
    const typed = text.replace(PASTED, ' ');
    const header = [...typed.matchAll(REQUEST)].at(-1);
    const req = (header ? typed.slice(header.index + header[0].length) : typed).trimStart();
    for (const { groups, index } of req.matchAll(TYPED)) {
      if (index >= 200 && req.length > 2000) continue;
      const path = groups.link ? (groups.angled ?? groups.path) : null;
      for (const name of groups.mode ? [groups.name, `${groups.name} ${groups.mode}`] : [groups.name]) {
        if (!Object.hasOwn(counts, name) || !accept({ name, path })) continue;
        counts[name].all += 1;
        if (time >= now - 7 * DAY) counts[name].week += 1;
      }
    }
  }
  return counts;
}

export function typedInvocations(root, names, now = Date.now()) {
  const stats = { filesScanned: 0 };
  const counts = tally(typedMessages(root, {}, stats), zero(names, true), now);
  return { counts: stats.filesScanned > 0 ? counts : zero(names, false), filesScanned: stats.filesScanned };
}

export function userTypedInvocations(names, now = Date.now()) {
  const home = homedir(), roots = USER_SKILL_DIRS.map((d) => `${join(home, d)}/`);
  const userScope = (p) => { if (p === null) return true; const exp = p.startsWith('~/') ? join(home, p.slice(2)) : p; return isAbsolute(exp) && roots.some((r) => resolve(exp).startsWith(r)); };
  const stats = { filesScanned: 0 };
  const counts = tally(typedMessages(EVERY_PROJECT, {}, stats), zero(names, true), now, (h) => userScope(h.path));
  return { counts: stats.filesScanned > 0 ? counts : zero(names, false), filesScanned: stats.filesScanned };
}

const isNoted = (lines, i, name) => {
  for (let up = i - 1; up >= 0; up -= 1) {
    if (MARKER.test(lines[up])) return true;
    if (lines[up].startsWith('<!--') || lines[up].startsWith(' ')) continue;
    return lines[up].match(RULE)?.[1] === name && isNoted(lines, up, name);
  }
  return false;
};

export function unmarkedRules(template) {
  const lines = template.split('\n'), unmarked = new Set();
  for (const [i, line] of lines.entries()) { const n = line.match(RULE)?.[1]; if (n && !isNoted(lines, i, n)) unmarked.add(n); }
  return [...unmarked];
}

export function pstackSkillsDir(root, ustackTarget) {
  const configPath = join(root, '.agents/pstack.json'), hasConfig = existsSync(configPath);
  let tag = hasConfig ? readJson(configPath).tag?.replace(/^v/u, '') : null, source = hasConfig ? 'project' : 'none';
  if (!tag && ustackTarget) {
    const ref = readJson(join(homedir(), '.claude/settings.json')).extraKnownMarketplaces?.['pstack-claude']?.source?.ref;
    if (ref) { tag = ref.replace(/^v/u, ''); source = 'user'; }
  }
  const dir = tag && join(homedir(), '.claude/plugins/cache/pstack-claude/pstack', tag, 'skills');
  return { tag: tag ?? null, dir: dir && existsSync(dir) ? dir : null, source };
}

export function resolveSharedSource(root, ustackCheckout) {
  const candidates = [
    join(root, 'skills/sync-pstack/assets'),
    ustackCheckout && join(ustackCheckout, 'skills/sync-pstack/assets'),
    resolve(HERE, '../../sync-pstack/assets'),
    ...USER_SKILL_DIRS.map((d) => join(homedir(), d, 'sync-pstack/assets')),
  ].filter(Boolean);
  for (const assetsDir of candidates) {
    const blockPath = join(assetsDir, 'block.md'), rulesDir = join(assetsDir, 'pstack/rules');
    if (existsSync(blockPath) && existsSync(rulesDir)) {
      const ruleNames = readdirSync(rulesDir).filter((n) => n.endsWith('.md')).sort();
      return { kind: 'template', blockText: readFileSync(blockPath, 'utf8'), rules: ruleNames.map((n) => ({ name: n, text: readFileSync(join(rulesDir, n), 'utf8') })) };
    }
  }
  const agentsPath = join(root, 'AGENTS.md');
  const block = existsSync(agentsPath) ? locateBlock(readFileSync(agentsPath, 'utf8')) : null;
  const localDir = join(root, '.agents/pstack/rules');
  const localRules = existsSync(localDir) ? readdirSync(localDir).filter((n) => n.endsWith('.md')).sort().map((n) => ({ name: n, text: readFileSync(join(localDir, n), 'utf8') })) : [];
  return block || localRules.length > 0 ? { kind: 'rendered', blockText: block?.body ?? '', rules: localRules } : null;
}

export function shingledSentences(text, file) {
  const paras = [];
  let cur = null, fenced = false;
  for (const [i, line] of text.split('\n').entries()) {
    const t = line.trim();
    if (t.startsWith('```')) fenced = !fenced;
    if (fenced || !t || t.startsWith('<!--') || t.startsWith('```')) { cur = null; continue; }
    if (!cur || /^(?:#|\||[-*] |\d+\. )/u.test(t)) { cur = { line: i + 1, text: t }; paras.push(cur); }
    else cur.text += ` ${t}`;
  }
  const out = [];
  for (const p of paras) {
    for (const part of p.text.split(/(?<=[.!?])\s+/u)) {
      const words = (part.toLowerCase().match(/[a-z0-9]+/gu) ?? []).filter((w) => !STOP_WORDS.has(w));
      if (words.length < MIN_WORDS) continue;
      const shingles = new Set();
      for (let s = 0; s + SHINGLE <= words.length; s += 1) shingles.add(words.slice(s, s + SHINGLE).join(' '));
      out.push({ file, line: p.line, text: part.trim(), shingles });
    }
  }
  return out;
}

export function indexCorpus(corpus) {
  const map = new Map();
  for (const [id, s] of corpus.entries()) for (const sh of s.shingles) { if (!map.has(sh)) map.set(sh, []); map.get(sh).push(id); }
  return map;
}

export function bestMatch(sentence, corpus, byShingle, skip = () => false) {
  const shared = new Map();
  for (const sh of sentence.shingles) for (const id of byShingle.get(sh) ?? []) if (!skip(corpus[id])) shared.set(id, (shared.get(id) ?? 0) + 1);
  let top = null;
  for (const [id, count] of shared) {
    const score = count / sentence.shingles.size;
    if (!top || score > top.score) top = { score, match: corpus[id] };
  }
  return top;
}

export function frontmatterSource(dir) {
  const file = join(dir, 'SKILL.md');
  if (!existsSync(file)) return null;
  const text = readFileSync(file, 'utf8');
  if (!text.startsWith('---')) return null;
  const end = text.indexOf('\n---', 3);
  return end < 0 ? null : (text.slice(3, end).match(/^\s*source:\s*['"]?([^\s'"]+)['"]?/mu)?.[1] ?? null);
}
