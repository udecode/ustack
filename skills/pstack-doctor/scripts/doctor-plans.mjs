import { execFile } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { plain, readSlice } from './doctor-transcript.mjs';

const run = promisify(execFile);
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const NUMBERS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];

/** The plan's state: Status and Topic lines, its ticked and open step boxes, and the step count its Defaults give the phase. */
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

/** The plans before this one, oldest first, that a chain of `Status: superseded ... by <plan>` lines leads to it from. */
export function planChain(name, superseded) {
  const chain = [];
  let target = name;
  for (let depth = 0; depth < 20; depth += 1) {
    const names = mentions(target.replace(/\.md$/u, ''));
    const before = superseded.find((plan) => plan.name !== target && names.test(plan.status) && !chain.includes(plan.name));
    if (!before) break;
    chain.unshift(before.name);
    target = before.name;
  }
  return chain;
}

/** The active plan beside `planPath` whose boxes match the session title's `(ticked/total)`, when the plan pulse recorded does not. pulse records the plan a session touched last, which can be a parent plan. */
export async function titledPlan(planPath, title) {
  const [, ticked, total] = title.match(/\((\d+)\/(\d+)\)/u)?.map(Number) ?? [];
  // A title is retitled at milestones, so its ticked count can lag the plan by a step or two.
  const matches = (plan) => plan.ticked + plan.open === total && Math.abs(plan.ticked - ticked) <= 2;
  const recorded = parsePlan(readFileSync(planPath, 'utf8'));
  if (ticked === undefined || matches(recorded)) return { planPath, plan: recorded };
  const active = await run('rg', ['--max-depth', '1', '--files-with-matches', '-i', '-g', '*.md', '^Status:\\s*(building|planning|reviewing)', dirname(planPath)]).then(
    ({ stdout }) => stdout.split('\n').filter(Boolean),
    () => [],
  );
  for (const path of active) {
    const plan = parsePlan(readFileSync(path, 'utf8'));
    if (matches(plan)) return { planPath: path, plan };
  }
  return { planPath, plan: recorded };
}

/** The plans in a folder whose Status says another plan superseded them. A plans folder can hold thousands of plans, so ripgrep reads it when it can. */
export async function supersededIn(dir) {
  const status = /^Status:\s*(superseded\b.*)$/imu;
  try {
    const { stdout } = await run('rg', ['--max-depth', '1', '--max-count', '1', '--no-heading', '--with-filename', '-i', '-g', '*.md', '^Status:\\s*superseded', dir], { maxBuffer: 16 * 1024 * 1024 });
    return stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [, path, text] = line.match(/^(.*?\.md):(.*)$/u);
        return { name: basename(path), status: text.match(status)?.[1] ?? '' };
      });
  } catch (error) {
    // rg exits 1 when no plan matches; any other failure, such as no rg, falls back to reading each plan's head.
    if (error.code === 1) return [];
    return readdirSync(dir)
      .filter((name) => name.endsWith('.md'))
      .map((name) => ({ name, status: readSlice(join(dir, name), 4096, false).match(status)?.[1] ?? '' }))
      .filter((plan) => plan.status);
  }
}

const rowsOf = (text) =>
  text
    .split('\n')
    .map((line) => line.split('\t'))
    .filter((cells) => cells.length >= 6 && /^\d{4}-\d\d-\d\dT/u.test(cells[0]))
    .map(([at, phase, decision, why, evidence, result]) => ({ at, phase, decision, why, evidence, result }));

const isRoundRow = (row) => row.phase === 'seats' || (row.phase === 'panel' && /^seats\b/iu.test(row.decision));

export function factsOfRows(all, since) {
  const rows = all.filter((row) => !since || row.at >= since);
  const phases = {};
  for (const row of rows) phases[row.phase] = (phases[row.phase] ?? 0) + 1;
  const rounds = rows.filter(isRoundRow).length;
  const landed = rows.filter((row) => /^(?:step \S+ )?landed as \S/iu.test(row.decision));
  return {
    rows: rows.length,
    phases,
    rounds,
    landed: landed.length,
    lastLanded: landed.at(-1)?.at ?? null,
    dropped: rows.filter((row) => /^step \S+ dropped\b/iu.test(row.decision)).length,
    owner: rows.filter((row) => row.phase === 'owner').length,
  };
}

export const stemOf = (path) => basename(path).replace(/\.(?:decisions\.tsv|md)$/u, '');

const PLAN_PATCH = /\bpatch:\s*(?:`?([^\s`;,]+\.md)(?![\w-])|(?!none\b)[^;\t]*?\s`?([^\s`;,]*\/[^\s`;,]+\.md)(?![\w-]))/u;
const pivotPlans = (rows, dirs, roots) =>
  rows.flatMap((row) => {
    const match = /^open\b/u.test(row.result) ? row.result.match(PLAN_PATCH) : null;
    const path = match?.[1] ?? match?.[2];
    return path && (dirname(path) === '.' || roots.some((root) => dirs.includes(resolve(root, dirname(path))))) ? [{ stem: stemOf(path), at: row.at }] : [];
  });

const runFolders = (dir) => {
  const runs = join(dir, 'artifacts');
  return existsSync(runs) ? readdirSync(runs, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => join(runs, entry.name)) : [];
};

export const decisionLogs = (dirs) =>
  dirs
    .flatMap((dir) => [dir, ...runFolders(dir)])
    .flatMap((folder) => readdirSync(folder).filter((name) => name.endsWith('.decisions.tsv') && lstatSync(join(folder, name)).isFile()).map((name) => join(folder, name)));

export const logKey = (path, dirs) => {
  const dir = dirs.find((each) => path.startsWith(`${each}/`));
  return dir ? relative(dir, path) : path;
};

export const byTime = (a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0);
const rowText = (row) => Object.values(row).join('\t');
// Every row of a decision-log batch carries one stamp, in the logs already written too, so the copy with more rows
// keeps their order.
const fullerCopyFirst = (one, two) => {
  const [more, fewer] = one.length >= two.length ? [one, two] : [two, one];
  const held = new Set(more.map(rowText));
  return [...more, ...fewer.filter((row) => !held.has(rowText(row)))].sort(byTime);
};

export const existingFolders = (paths) => [...new Map(paths.filter((dir) => existsSync(dir)).map((dir) => [realpathSync(dir), dir])).values()];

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
  const entries = logs.map((log) => ({ ...log, own: stemOf(log.path), names: pivotPlans(log.rows, dirs, roots) }));
  const stems = new Set(seeds);
  const members = new Set();
  for (let grew = true; grew; ) {
    grew = false;
    for (const entry of entries) {
      if (members.has(entry) || !(stems.has(entry.own) || entry.names.some(({ stem }) => stems.has(stem)))) continue;
      members.add(entry);
      grew = true;
      for (const stem of [entry.own, ...entry.names.map(({ stem }) => stem)]) stems.add(stem);
    }
  }
  const named = new Set([...members].flatMap((entry) => entry.names.map(({ stem }) => stem)));
  const first = new Map();
  for (const { stem, at } of [...members].flatMap((entry) => [{ stem: entry.own, at: entry.rows[0]?.at ?? '' }, ...entry.names])) if (!first.has(stem) || at < first.get(stem)) first.set(stem, at);
  const isPlan = (stem) => seeds.has(stem) || named.has(stem) || dirs.some((dir) => existsSync(join(dir, `${stem}.md`)));
  const plans = [...stems].filter(isPlan).map((stem) => ({ stem, at: first.get(stem) ?? '' }));
  return { plans: plans.sort((a, b) => a.at.localeCompare(b.at)), logs: [...members] };
}

export function topicWithChains(seeds, logs, dirs, roots, superseded) {
  let topic = { plans: [], logs: [] };
  for (let grew = seeds.size > 0; grew; ) {
    topic = topicOf(seeds, logs, dirs, roots);
    const before = seeds.size;
    for (const each of topic.plans) for (const name of planChain(`${each.stem}.md`, superseded)) seeds.add(stemOf(name));
    grew = seeds.size > before;
  }
  return topic;
}

export function ancestorsOf(own, topic, superseded) {
  const found = new Set();
  for (const queue = [own]; queue.length; ) {
    const stem = queue.shift();
    const names = mentions(stem);
    const before = [...topic.logs.filter((log) => log.names.some((each) => each.stem === stem)).map((log) => log.own), ...superseded.filter((plan) => names.test(plan.status)).map((plan) => stemOf(plan.name))];
    for (const each of before) {
      if (each === own || found.has(each)) continue;
      found.add(each);
      queue.push(each);
    }
  }
  return found;
}

export const plansFoldersOf = (planPath, roots) => {
  const base = roots.find((each) => planPath.startsWith(`${each}/`));
  return existingFolders(base ? roots.map((each) => join(each, relative(base, dirname(planPath)))) : [dirname(planPath)]);
};

const CRITICALS = new RegExp(`\\b(\\d+|${NUMBERS.join('|')})\\s+criticals?\\b`, 'giu');
const countOf = (word) => (/^\d+$/u.test(word) ? Number(word) : NUMBERS.indexOf(word.toLowerCase()));
const STEP_ID = String.raw`[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*`;
const REVIEWED_STEP = new RegExp(String.raw`^reviewed step:\s*(${STEP_ID})$`, 'u');
const BUILT_STEP = new RegExp(String.raw`^built: step (${STEP_ID})`, 'u');
const ROUND_LABEL = /\b(plan|diff) round\b/giu;
const STEP_IN_TEXT = /\bstep (\d+[a-z]?(?:\.\d+[a-z]?)*)\b/iu;
const soleStatedCriticals = (result) => {
  const counts = [...result.matchAll(CRITICALS)];
  return counts.length > 1 ? null : counts.length ? countOf(counts[0][1]) : 0;
};

function roundsOf(rows) {
  const rounds = [];
  let builds = 0;
  let builtStep = null;
  for (const row of rows) {
    if (/^built:/u.test(row.decision)) {
      builds += 1;
      builtStep = row.decision.match(BUILT_STEP)?.[1] ?? null;
    }
    if (isRoundRow(row)) {
      const text = `${row.decision} ${row.why}`;
      const labels = new Set([...text.matchAll(ROUND_LABEL)].map((match) => match[1].toLowerCase()));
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
  return rounds.map(({ stated, logged, ...round }) => ({ ...round, criticals: logged || stated }));
}

export function stalledRounds(rows) {
  const rounds = roundsOf(rows);
  return rounds.flatMap((round, index) => {
    const same = rounds.slice(0, index).filter((each) => each.kind === round.kind && each.scope === round.scope);
    const before = same.at(-1);
    return before?.criticals > 0 && round.criticals >= before.criticals ? [{ ...round, number: same.length + 1, before: before.criticals }] : [];
  });
}

export const stallLine = (round, path) => `${round.kind} round ${round.number}${round.step ? ` of step ${round.step}` : ''} of ${stemOf(path)} found ${round.criticals} critical findings, no fewer than the ${round.before} of the round before`;

const quoteWords = (quote) => plain(quote).replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, '');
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
    const [answer, ...echoes] = [...row.decision.matchAll(/"([^"]*)"/gu)].map((match) => match[1]);
    if (answer === undefined) return [];
    const heard = (quote, texts) => {
      const words = quoteWords(quote);
      return words !== '' && texts.some((each) => each.at.slice(0, 19) <= row.at.slice(0, 19) && hasWords(each.text, words));
    };
    const unsaid = [...(heard(answer, said) ? [] : [answer]), ...echoes.filter((quote) => !heard(quote, said) && !heard(quote, shown))];
    return unsaid.length ? [{ row, quotes: unsaid }] : [];
  });
}

// The log's path as its caller typed it, absolute or relative to wherever the command ran.
export const printedKey = (printed, keys, dirs) => {
  if (!isAbsolute(printed)) return [...keys].filter((key) => printed === key || printed.endsWith(`/${key}`)).sort((a, b) => b.length - a.length)[0] ?? null;
  const real = existsSync(printed) ? realpathSync(printed) : printed;
  return [printed, real].map((each) => logKey(each, dirs)).find((key) => keys.has(key)) ?? null;
};

const rowStamp = (iso, shift) => new Date(Date.parse(iso) + shift).toISOString().replace(/\.\d{3}Z$/u, 'Z');

// Matches the last N rows of the log stamped inside the append call's time window.
export function ownRows(logs, writes) {
  const ours = new Set();
  for (const write of writes.toSorted((a, b) => a.to.localeCompare(b.to))) {
    const [from, to] = [rowStamp(write.from, -1000), rowStamp(write.to, 1000)];
    const rows = logs.find((log) => log.key === write.key)?.rows ?? [];
    for (const row of rows.filter((each) => each.at >= from && each.at <= to && !ours.has(each)).slice(-write.count)) ours.add(row);
  }
  return ours;
}
