import { execFile } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { plain, readSlice } from './doctor-transcript.mjs';

const run = promisify(execFile);
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const NUMBERS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];

export function parsePlan(text) {
  const line = (key) => text.match(new RegExp(`^${key}:\\s*(.+)$`, 'mu'))?.[1]?.trim() ?? null;
  const appetite = text.match(/^\|[^|\n]*(?:appetite|steps planned)[^|\n]*\|\s*(?:\D*?\b)?(\d+|[a-z]+) steps?\b/imu)?.[1]?.toLowerCase();
  const heading = text.match(/^## (?:Steps|Phases)$/mu);
  const rest = heading ? text.slice(heading.index + heading[0].length) : '';
  const end = rest.search(/^## /mu);
  const steps = end === -1 ? rest : rest.slice(0, end);
  return {
    status: line('Status'),
    topic: line('Topic'),
    ticked: (steps.match(/^\s*- \[x\]/gimu) ?? []).length,
    open: (steps.match(/^\s*- \[ \]/gmu) ?? []).length,
    appetite: appetite === undefined ? null : /^\d+$/u.test(appetite) ? Number(appetite) : NUMBERS.indexOf(appetite) > 0 ? NUMBERS.indexOf(appetite) : null,
  };
}

const mentions = (stem) => new RegExp(`(?:^|[^\\w-])${escapeRegExp(stem)}(?:\\.md)?(?![\\w-])`, 'u');

export function planChain(name, superseded) {
  const chain = [];
  let target = name;
  for (let depth = 0; depth < 20; depth += 1) {
    const names = mentions(target.replace(/\.md$/u, ''));
    const before = superseded.find((p) => p.name !== target && names.test(p.status) && !chain.includes(p.name));
    if (!before) break;
    chain.unshift(before.name);
    target = before.name;
  }
  return chain;
}

export async function titledPlan(planPath, title) {
  const [, ticked, total] = title.match(/\((\d+)\/(\d+)\)/u)?.map(Number) ?? [];
  const matches = (p) => p.ticked + p.open === total && Math.abs(p.ticked - ticked) <= 2;
  const recorded = parsePlan(readFileSync(planPath, 'utf8'));
  if (ticked === undefined || matches(recorded)) return { planPath, plan: recorded };
  const active = await run('rg', ['--max-depth', '1', '--files-with-matches', '-i', '-g', '*.md', '^Status:\\s*(building|planning|reviewing)', dirname(planPath)])
    .then(({ stdout }) => stdout.split('\n').filter(Boolean), () => []);
  for (const path of active) {
    const plan = parsePlan(readFileSync(path, 'utf8'));
    if (matches(plan)) return { planPath: path, plan };
  }
  return { planPath, plan: recorded };
}

export async function supersededIn(dir) {
  const status = /^Status:\s*(superseded\b.*)$/imu;
  try {
    const { stdout } = await run('rg', ['--max-depth', '1', '--max-count', '1', '--no-heading', '--with-filename', '-i', '-g', '*.md', '^Status:\\s*superseded', dir], { maxBuffer: 16 * 1024 * 1024 });
    return stdout.split('\n').filter(Boolean).map((line) => {
      const [, path, text] = line.match(/^(.*?\.md):(.*)$/u);
      return { name: basename(path), status: text.match(status)?.[1] ?? '' };
    });
  } catch (error) {
    if (error.code === 1) return [];
    return readdirSync(dir).filter((n) => n.endsWith('.md'))
      .map((n) => ({ name: n, status: readSlice(join(dir, n), 4096, false).match(status)?.[1] ?? '' }))
      .filter((p) => p.status);
  }
}

const rowsOf = (text) =>
  text.split('\n').map((l) => l.split('\t'))
    .filter((c) => c.length >= 6 && /^\d{4}-\d\d-\d\dT/u.test(c[0]))
    .map(([at, phase, decision, why, evidence, result]) => ({ at, phase, decision, why, evidence, result }));

const isRoundRow = (row) => row.phase === 'seats' || (row.phase === 'panel' && /^seats\b/iu.test(row.decision));

export function factsOfRows(all, since) {
  const rows = all.filter((r) => !since || r.at >= since);
  const phases = {};
  for (const r of rows) phases[r.phase] = (phases[r.phase] ?? 0) + 1;
  const landed = rows.filter((r) => /^(?:step \S+ )?landed as \S/iu.test(r.decision));
  return {
    rows: rows.length, phases, rounds: rows.filter(isRoundRow).length,
    landed: landed.length, lastLanded: landed.at(-1)?.at ?? null,
    dropped: rows.filter((r) => /^step \S+ dropped\b/iu.test(r.decision)).length,
    owner: rows.filter((r) => r.phase === 'owner').length,
  };
}

export const stemOf = (path) => basename(path).replace(/\.(?:decisions\.tsv|md)$/u, '');

const PLAN_PATCH = /\bpatch:\s*(?:`?([^\s`;,]+\.md)(?![\w-])|(?!none\b)[^;\t]*?\s`?([^\s`;,]*\/[^\s`;,]+\.md)(?![\w-]))/u;
const pivotPlans = (rows, dirs, roots) =>
  rows.flatMap((r) => {
    const m = /^open\b/u.test(r.result) ? r.result.match(PLAN_PATCH) : null;
    const path = m?.[1] ?? m?.[2];
    return path && (dirname(path) === '.' || roots.some((root) => dirs.includes(resolve(root, dirname(path))))) ? [{ stem: stemOf(path), at: r.at }] : [];
  });

const runFolders = (dir) => {
  const runs = join(dir, 'artifacts');
  return existsSync(runs) ? readdirSync(runs, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(runs, e.name)) : [];
};

export const decisionLogs = (dirs) =>
  dirs.flatMap((d) => [d, ...runFolders(d)])
    .flatMap((f) => readdirSync(f).filter((n) => n.endsWith('.decisions.tsv') && lstatSync(join(f, n)).isFile()).map((n) => join(f, n)));

export const logKey = (path, dirs) => { const dir = dirs.find((e) => path.startsWith(`${e}/`)); return dir ? relative(dir, path) : path; };
export const byTime = (a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0);
const rowText = (row) => Object.values(row).join('\t');
const fullerCopyFirst = (one, two) => {
  const [more, fewer] = one.length >= two.length ? [one, two] : [two, one];
  const held = new Set(more.map(rowText));
  return [...more, ...fewer.filter((r) => !held.has(rowText(r)))].sort(byTime);
};

export const existingFolders = (paths) => [...new Map(paths.filter(existsSync).map((d) => [realpathSync(d), d])).values()];

export function mergedLogs(paths, dirs) {
  const logs = new Map();
  for (const path of paths) {
    const key = logKey(path, dirs);
    const log = logs.get(key) ?? { path, key, rows: [] };
    logs.set(key, { ...log, rows: fullerCopyFirst(log.rows, rowsOf(readFileSync(path, 'utf8'))) });
  }
  return [...logs.values()];
}

function topicOf(seeds, logs, dirs, roots) {
  const entries = logs.map((l) => ({ ...l, own: stemOf(l.path), names: pivotPlans(l.rows, dirs, roots) }));
  const stems = new Set(seeds), members = new Set();
  for (let grew = true; grew; ) {
    grew = false;
    for (const e of entries) {
      if (members.has(e) || !(stems.has(e.own) || e.names.some(({ stem }) => stems.has(stem)))) continue;
      members.add(e); grew = true;
      for (const stem of [e.own, ...e.names.map((n) => n.stem)]) stems.add(stem);
    }
  }
  const named = new Set([...members].flatMap((e) => e.names.map((n) => n.stem)));
  const first = new Map();
  for (const { stem, at } of [...members].flatMap((e) => [{ stem: e.own, at: e.rows[0]?.at ?? '' }, ...e.names]))
    if (!first.has(stem) || at < first.get(stem)) first.set(stem, at);
  const isPlan = (s) => seeds.has(s) || named.has(s) || dirs.some((d) => existsSync(join(d, `${s}.md`)));
  return { plans: [...stems].filter(isPlan).map((stem) => ({ stem, at: first.get(stem) ?? '' })).sort((a, b) => a.at.localeCompare(b.at)), logs: [...members] };
}

export function topicWithChains(seeds, logs, dirs, roots, superseded) {
  let topic = { plans: [], logs: [] };
  for (let grew = seeds.size > 0; grew; ) {
    topic = topicOf(seeds, logs, dirs, roots);
    const before = seeds.size;
    for (const e of topic.plans) for (const name of planChain(`${e.stem}.md`, superseded)) seeds.add(stemOf(name));
    grew = seeds.size > before;
  }
  return topic;
}

export function ancestorsOf(own, topic, superseded) {
  const found = new Set();
  for (const queue = [own]; queue.length; ) {
    const stem = queue.shift();
    const names = mentions(stem);
    for (const e of [...topic.logs.filter((l) => l.names.some((n) => n.stem === stem)).map((l) => l.own), ...superseded.filter((p) => names.test(p.status)).map((p) => stemOf(p.name))]) {
      if (e !== own && !found.has(e)) { found.add(e); queue.push(e); }
    }
  }
  return found;
}

export const plansFoldersOf = (planPath, roots) => {
  const base = roots.find((e) => planPath.startsWith(`${e}/`));
  return existingFolders(base ? roots.map((e) => join(e, relative(base, dirname(planPath)))) : [dirname(planPath)]);
};

const CRITICALS = new RegExp(`\\b(\\d+|${NUMBERS.join('|')})\\s+criticals?\\b`, 'giu');
const countOf = (w) => (/^\d+$/u.test(w) ? Number(w) : NUMBERS.indexOf(w.toLowerCase()));
const STEP_ID = String.raw`[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*`;
const REVIEWED_STEP = new RegExp(String.raw`^reviewed step:\s*(${STEP_ID})$`, 'u');
const BUILT_STEP = new RegExp(String.raw`^built: step (${STEP_ID})`, 'u');
const ROUND_LABEL = /\b(plan|diff) round\b/giu;
const STEP_IN_TEXT = /\bstep (\d+[a-z]?(?:\.\d+[a-z]?)*)\b/iu;
const soleStatedCriticals = (result) => { const m = [...result.matchAll(CRITICALS)]; return m.length > 1 ? null : m.length ? countOf(m[0][1]) : 0; };

function roundsOf(rows) {
  const rounds = [];
  let builds = 0, builtStep = null;
  for (const row of rows) {
    if (/^built:/u.test(row.decision)) { builds += 1; builtStep = row.decision.match(BUILT_STEP)?.[1] ?? null; }
    if (isRoundRow(row)) {
      const text = `${row.decision} ${row.why}`;
      const labels = new Set([...text.matchAll(ROUND_LABEL)].map((m) => m[1].toLowerCase()));
      const reviewed = row.evidence.split(';').map((item) => item.trim().match(REVIEWED_STEP)?.[1]).find(Boolean);
      const kind = labels.size === 1 ? [...labels][0] : reviewed || /\.patch\b/u.test(row.evidence) || builds ? 'diff' : 'plan';
      const step = kind === 'diff' ? (reviewed ?? text.match(STEP_IN_TEXT)?.[1] ?? builtStep) : null;
      const scope = kind === 'plan' ? `plan after ${builds} builds` : step ? `step ${step}` : `build ${builds}`;
      rounds.push({ at: row.at, kind, scope, step, stated: soleStatedCriticals(row.result), logged: 0, rows: [row] });
    } else if (rounds.length && /^critical\s*\[/iu.test(row.decision)) {
      rounds.at(-1).logged += 1;
      rounds.at(-1).rows.push(row);
    }
  }
  return rounds.map(({ stated, logged, ...r }) => ({ ...r, criticals: logged || stated }));
}

export function stalledRounds(rows) {
  const rounds = roundsOf(rows);
  return rounds.flatMap((r, i) => {
    const same = rounds.slice(0, i).filter((e) => e.kind === r.kind && e.scope === r.scope);
    const before = same.at(-1);
    return before?.criticals > 0 && r.criticals >= before.criticals ? [{ ...r, number: same.length + 1, before: before.criticals }] : [];
  });
}

export const stallLine = (r, path) => `${r.kind} round ${r.number}${r.step ? ` of step ${r.step}` : ''} of ${stemOf(path)} found ${r.criticals} critical findings, no fewer than the ${r.before} of the round before`;

const quoteWords = (q) => plain(q).replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, '');
const NO_WORD_EDGE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const hasWords = (text, words) => {
  const chars = [...words];
  const left = NO_WORD_EDGE.test(chars[0]) ? '' : '(?:^|[^\\p{L}\\p{N}])';
  const right = NO_WORD_EDGE.test(chars.at(-1)) ? '' : '(?:$|[^\\p{L}\\p{N}])';
  return new RegExp(`${left}${escapeRegExp(words)}${right}`, 'u').test(text);
};

export function unsaidAnswers(rows, ours, said, shown) {
  return rows.flatMap((row) => {
    if (row.phase !== 'owner' || !ours.has(row) || !/^second plan:/u.test(row.decision)) return [];
    const [answer, ...echoes] = [...row.decision.matchAll(/"([^"]*)"/gu)].map((m) => m[1]);
    if (answer === undefined) return [];
    const heard = (q, texts) => { const w = quoteWords(q); return w !== '' && texts.some((e) => e.at.slice(0, 19) <= row.at.slice(0, 19) && hasWords(e.text, w)); };
    const unsaid = [...(heard(answer, said) ? [] : [answer]), ...echoes.filter((q) => !heard(q, said) && !heard(q, shown))];
    return unsaid.length ? [{ row, quotes: unsaid }] : [];
  });
}

export const printedKey = (printed, keys, dirs) => {
  if (!isAbsolute(printed)) return [...keys].filter((k) => printed === k || printed.endsWith(`/${k}`)).sort((a, b) => b.length - a.length)[0] ?? null;
  const real = existsSync(printed) ? realpathSync(printed) : printed;
  return [printed, real].map((e) => logKey(e, dirs)).find((k) => keys.has(k)) ?? null;
};

const rowStamp = (iso, shift) => new Date(Date.parse(iso) + shift).toISOString().replace(/\.\d{3}Z$/u, 'Z');

export function ownRows(logs, writes) {
  const ours = new Set();
  for (const w of writes.toSorted((a, b) => a.to.localeCompare(b.to))) {
    const [from, to] = [rowStamp(w.from, -1000), rowStamp(w.to, 1000)];
    const rows = logs.find((l) => l.key === w.key)?.rows ?? [];
    for (const r of rows.filter((e) => e.at >= from && e.at <= to && !ours.has(e)).slice(-w.count)) ours.add(r);
  }
  return ours;
}
