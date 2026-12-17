#!/usr/bin/env node
// Gathers the facts that tell a landing session from a blocked, stuck or endless one from records the sessions
// already write: an optional session list, pstack-pulse's state, Antigravity ACP transcripts, landing commits' Session: lines,
// the plan's Status and boxes, the earlier plans on its topic, their decision logs, and each transcript's bounds.
// Usage: node doctor.mjs facts [--sessions <list.json>] [--min-hours 24 | --self] [--json] [--no-record]
//        node doctor.mjs transcript <session id or transcript path> [--last 60] [--bytes 8000000]
//        node doctor.mjs due --hook | --transcript <path> [--cwd <checkout>]
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  ancestorsOf,
  byTime,
  decisionLogs,
  existingFolders,
  factsOfRows,
  logKey,
  mergedLogs,
  ownRows,
  plansFoldersOf,
  printedKey,
  stalledRounds,
  stallLine,
  stemOf,
  supersededIn,
  titledPlan,
  topicWithChains,
  unsaidAnswers,
} from './doctor-plans.mjs';
import {
  agySessions,
  firstTimestamp,
  flagOf,
  home,
  lastTypedAt,
  newestOf,
  parsed,
  pulseEntries,
  pulseState,
  readJson,
  readSlice,
  sessionOf,
  transcript,
  transcriptOf,
} from './doctor-transcript.mjs';

export { parsePlan, planChain } from './doctor-plans.mjs';
export { lastTypedAt, pulseEntries, transcript, transcriptTail } from './doctor-transcript.mjs';

const run = promisify(execFile);

const HOUR = 3_600_000;
const EXAMINE_CONCURRENCY = 8;
const doctorHome = (env) => env.PSTACK_DOCTOR_HOME ?? join(home(env), '.pstack-doctor');

async function mapBounded(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

const git = (cwd, args) =>
  run('git', ['-C', cwd, ...args], { maxBuffer: 64 * 1024 * 1024 }).then(
    ({ stdout }) => stdout.trim(),
    () => null,
  );
const hoursSince = (iso, now) => (iso ? Math.round(((now - Date.parse(iso)) / HOUR) * 10) / 10 : null);
const mainOf = (common, top) => (common && basename(common) === '.git' ? dirname(common) : top);

/** Commits on the default branch whose Session: line names one of ids, newest first. */
export function landingsOf(log, ids) {
  return log
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha, at, subject, sessions = ''] = line.split('\t');
      // git prints the committer's offset, and every other time here is UTC.
      return { sha, at: new Date(at).toISOString(), subject, sessions: sessions.split(/[\s,]+/u).filter(Boolean) };
    })
    .filter((commit) => commit.sessions.some((session) => ids.includes(session)));
}

/** The flags a run's facts raise. Each names a mechanism; the skill judges whether it is a loop. */
export function flagsOf(facts) {
  const flags = [];
  const quiet = facts.hoursSinceLanding ?? facts.ageHours;
  if (facts.failure) flags.push(`failed: ${facts.failure}`);
  if (facts.needs) flags.push(`needs you: ${facts.needs}`);
  if (facts.worktreeGone) flags.push('worktree gone');
  // A session the owner keeps talking to is a conversation, not a loop it runs on its own.
  const ownerAway = facts.ownerIdleHours == null || facts.ownerIdleHours >= 6;
  if (facts.working && ownerAway && facts.ageHours >= 24 && quiet >= 24) flags.push(`no landing for ${Math.round(quiet)} h while working`);
  if (!facts.working && !facts.needs && facts.plan && /^building\b/iu.test(facts.plan.status ?? '') && facts.idleHours >= 6) flags.push(`parked ${Math.round(facts.idleHours)} h mid-build`);
  if (facts.chain?.length >= 2) flags.push(`${facts.chain.length + 1} plans in a chain${facts.plan?.topic ? ` on topic ${facts.plan.topic}` : ''}`);
  const landings = Math.max(facts.landings.length, facts.log?.landed ?? 0);
  if (facts.log && facts.log.rounds >= 3 && facts.log.rounds / Math.max(1, landings) > 2) flags.push(`${facts.log.rounds} review rounds for ${landings} landing(s)`);
  if (facts.log?.dropped >= 2 && facts.log.dropped * 4 > landings) flags.push(`${facts.log.dropped} steps dropped for ${landings} landing(s)`);
  // pstack's Run check only rewrites its row each time the built count passes another multiple of the appetite.
  if (facts.plan?.appetite && facts.log?.landed >= 2 * facts.plan.appetite) flags.push(`${facts.log.landed} steps landed against an appetite of ${facts.plan.appetite}`);
  flags.push(...(facts.trend ?? []));
  return flags;
}

/** What pulse and the transcripts' first lines say, without git: enough to tell which sessions to examine. */
function glanceOf(session, { pulse, now, env }) {
  const entries = pulseEntries(pulse, session.sessionId);
  const live = entries[0];
  const cwd = session.cwd ?? live?.cwd ?? null;
  const lastActive = session.lastActivityAt ?? live?.lastHookAt ?? null;
  const transcripts = [...new Set([session.transcript, ...entries.map((entry) => entry.transcript), ...(entries.length || !cwd ? [] : transcriptOf(cwd, lastActive, env))].filter(Boolean))].filter((path) => existsSync(path));
  const start = transcripts.map(firstTimestamp).filter(Boolean).sort()[0] ?? null;
  const glance = {
    id: session.sessionId,
    ids: [session.sessionId, ...entries.map((entry) => entry.id)].filter(Boolean),
    title: session.title ?? live?.title ?? '',
    cwd,
    state: live?.state ?? (session.isRunning ? 'working' : 'idle'),
    working: Boolean(session.isRunning) || live?.state === 'working',
    needs: Object.values(live?.needs ?? {})
      .map((need) => need.kind ?? 'question')
      .join(', '),
    failure: live?.failure ? (live.failure.kind ?? 'error') : null,
    worktreeGone: Boolean(cwd) && !existsSync(cwd),
    start,
    ageHours: hoursSince(start ?? lastActive, now) ?? 0,
    idleHours: hoursSince(lastActive, now) ?? 0,
    planPath: [live?.plan, ...entries.map((entry) => entry.plan)].find((path) => path && existsSync(path)) ?? null,
    transcript: newestOf(transcripts),
    ownerIdleHours: null,
    landings: [],
    hoursSinceLanding: null,
    plan: null,
    chain: [],
    log: null,
    trend: [],
    unlanded: 0,
    dirty: 0,
  };
  return { ...glance, flags: flagsOf(glance) };
}

/** The git, plan and log facts of a session old enough to judge. Landing logs and worktree git queries are cached per checkout. */
async function examine(glance, { now, landingLogs, topicLogs, cwdCache }) {
  const { cwd, start } = glance;
  const { planPath, plan } = glance.planPath ? await titledPlan(glance.planPath, glance.title) : { planPath: null, plan: null };
  const inTree = Boolean(cwd) && !glance.worktreeGone;
  const [common, top] = inTree
    ? await (cwdCache.repo[cwd] ??= Promise.all([git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']), git(cwd, ['rev-parse', '--show-toplevel'])]))
    : [null, null];
  const root = common ? mainOf(common, top) : null;
  const since = start ? new Date(Date.parse(start) - HOUR).toISOString() : null;
  if (root) {
    landingLogs[root] ??= git(root, ['rev-parse', '--abbrev-ref', 'origin/HEAD']).then(async (head) => {
      const ref = head ?? 'HEAD';
      return { ref, log: (await git(root, ['log', ref, '--since=21.days', '--format=%h%x09%cI%x09%s%x09%(trailers:key=Session,valueonly,separator=%x20)'])) ?? '' };
    });
  }
  const landingLog = root ? await landingLogs[root] : null;
  const landings = landingLog ? landingsOf(landingLog.log, glance.ids).filter((commit) => !since || commit.at >= since) : [];
  const roots = [cwd, root].filter(Boolean);
  const plansDirs = planPath ? plansFoldersOf(planPath, roots) : [];
  const [unlanded, status, superseded] = await Promise.all([
    inTree && landingLog ? (cwdCache.unlanded[`${cwd}\0${landingLog.ref}`] ??= git(cwd, ['rev-list', '--count', `${landingLog.ref}..HEAD`])) : null,
    inTree ? (cwdCache.status[cwd] ??= git(cwd, ['status', '--porcelain', '--untracked-files=no'])) : null,
    Promise.all(plansDirs.map(supersededIn)).then((each) => each.flat()),
  ]);
  const own = planPath ? stemOf(planPath) : null;
  const logs = plansDirs.length ? (topicLogs[plansDirs.join('\n')] ??= mergedLogs(decisionLogs(plansDirs), plansDirs)) : [];
  const topic = topicWithChains(new Set(own ? [own] : []), logs, plansDirs, roots, superseded);
  const ancestors = own ? ancestorsOf(own, topic, superseded) : new Set();
  const chain = topic.plans.filter((each) => ancestors.has(each.stem)).map((each) => `${each.stem}.md`);
  const log = topic.logs.length ? factsOfRows(topic.logs.flatMap((each) => each.rows).sort(byTime), since) : null;
  const trend = topic.logs.flatMap((each) => stalledRounds(each.rows).filter((round) => !since || round.at >= since).map((round) => stallLine(round, each.path)));
  const lastLanding = [landings[0]?.at, log?.lastLanded].filter(Boolean).sort().at(-1) ?? null;
  const facts = {
    ...glance,
    root,
    planPath,
    ownerIdleHours: glance.transcript ? hoursSince(lastTypedAt(readSlice(glance.transcript, 1_000_000, true).split('\n')), now) : null,
    landings,
    hoursSinceLanding: hoursSince(lastLanding, now),
    unlanded: Number(unlanded ?? 0),
    dirty: status ? status.split('\n').filter(Boolean).length : 0,
    plan,
    chain,
    log,
    trend,
  };
  return { ...facts, flags: flagsOf(facts) };
}

const lastRecords = (path) => {
  const last = {};
  if (!existsSync(path)) return last;
  for (const line of readFileSync(path, 'utf8').split('\n').filter(Boolean)) {
    const record = JSON.parse(line);
    last[record.id] = record;
  }
  return last;
};

/** One line per session since the last run: what landed, which boxes moved, and whether it was flagged before. */
export function sinceLast(facts, before) {
  if (!before) return 'first run';
  const parts = [`last run ${before.at.slice(0, 16)}`];
  const landed = facts.landings.filter((commit) => commit.at > before.at).length;
  parts.push(`${landed} landing(s) since`);
  if (facts.plan && before.ticked !== undefined) parts.push(`boxes ${before.ticked}/${before.ticked + before.open} to ${facts.plan.ticked}/${facts.plan.ticked + facts.plan.open}`);
  if (before.flags?.length) parts.push(`flagged then: ${before.flags.join('; ')}`);
  return parts.join(', ');
}

const isCandidate = (facts, minHours) => facts.ageHours >= minHours || facts.flags.some((flag) => /^(failed|needs you|worktree gone)/u.test(flag));

const summaryOf = (facts) => {
  const box = facts.plan ? `, ${facts.plan.ticked}/${facts.plan.ticked + facts.plan.open} boxes` : '';
  const landed = facts.hoursSinceLanding === null ? 'no landing' : `last landing ${facts.hoursSinceLanding} h ago`;
  const rounds = facts.log ? `, ${facts.log.rounds} rounds` : '';
  const owner = facts.ownerIdleHours == null ? '' : `, owner typed ${facts.ownerIdleHours} h ago`;
  return `${facts.state}, ${facts.ageHours} h old, idle ${facts.idleHours} h${box}, ${facts.landings.length} landing(s), ${landed}${rounds}${owner}`;
};

function report(all, { minHours, previous, detail }) {
  const candidates = all.filter((facts) => isCandidate(facts, minHours));
  const flagged = candidates.filter((facts) => detail || facts.flags.length).sort((a, b) => b.flags.length - a.flags.length || b.ageHours - a.ageHours);
  // A session nobody has touched for days is parked, not looping.
  const parked = candidates.filter((facts) => !facts.flags.length && facts.idleHours >= 72).sort((a, b) => b.idleHours - a.idleHours);
  const quiet = candidates.filter((facts) => !facts.flags.length && facts.idleHours < 72).sort((a, b) => b.ageHours - a.ageHours);
  const lines = [`${all.length} sessions: ${candidates.length} older than ${minHours} h or failed or waiting on you, ${flagged.length} of them flagged.`, ''];
  for (const facts of flagged) {
    lines.push(`## ${facts.title || facts.id}`);
    lines.push(`- ${facts.id}, ${summaryOf(facts)}`);
    lines.push(`- flags: ${facts.flags.join('; ') || 'none'}`);
    if (facts.plan) lines.push(`- plan ${facts.planPath}: ${facts.plan.status ?? 'no Status line'}`);
    if (facts.chain.length) lines.push(`- earlier plans on its topic: ${facts.chain.join(' then ')}`);
    if (facts.log) lines.push(`- log since start: ${facts.log.rows} rows, ${facts.log.landed} landed rows, ${facts.log.dropped} dropped, ${facts.log.owner} owner rows, phases ${JSON.stringify(facts.log.phases)}`);
    if (facts.unlanded || facts.dirty) lines.push(`- worktree: ${facts.unlanded} unlanded commit(s), ${facts.dirty} changed file(s)`);
    if (facts.transcript) lines.push(`- transcript: ${facts.transcript}`);
    if (facts.landings.length) lines.push(`- landed: ${facts.landings.slice(0, 5).map((commit) => `${commit.sha} ${commit.subject}`).join('; ')}`);
    lines.push(`- since: ${sinceLast(facts, previous[facts.id])}`);
    lines.push('');
  }
  if (quiet.length) {
    lines.push('## No flag');
    for (const facts of quiet) lines.push(`- ${facts.title || facts.id} (${facts.id}): ${summaryOf(facts)}; since ${sinceLast(facts, previous[facts.id])}`);
    lines.push('');
  }
  if (parked.length) {
    lines.push('## Idle 3 days or more');
    for (const facts of parked) lines.push(`- ${facts.title || facts.id} (${facts.id}), idle ${Math.round(facts.idleHours / 24)} d${facts.plan ? `, plan ${facts.plan.status ?? 'without Status'}` : ''}`);
  }
  return lines.join('\n');
}

/** The facts report, as Markdown or JSON, of every live session; it records each session's state for the next run. */
export async function facts(args, env) {
  const flag = (name) => flagOf(args, name);
  const now = Date.now();
  const pulse = readJson(pulseState(env));
  const listed = args.includes('--sessions') ? readJson(resolve(flag('--sessions'))) : null;
  if (args.includes('--sessions') && !Array.isArray(listed)) throw new Error(`--sessions ${flag('--sessions')} holds no JSON array of sessions`);
  const sessions = (listed ?? []).filter((session) => !session.isArchived);
  const known = new Set(sessions.map((session) => session.sessionId));
  // A Codex or terminal session that pulse sees and the session list lacks still counts.
  for (const entry of Object.values(pulse?.sessions ?? {})) {
    if (entry.life !== 'live' || known.has(entry.host) || known.has(entry.id)) continue;
    known.add(entry.host ?? entry.id);
    sessions.push({ sessionId: entry.host ?? entry.id, title: entry.title, cwd: entry.cwd, isRunning: entry.state === 'working', lastActivityAt: entry.lastHookAt });
  }
  for (const entry of agySessions(env, now)) {
    if (known.has(entry.sessionId)) continue;
    known.add(entry.sessionId);
    sessions.push(entry);
  }
  if (!sessions.length) throw new Error('no sessions: pass --sessions <file>, run pstack-pulse, or have Antigravity transcripts present');
  const onlySelf = args.includes('--self');
  const minHours = onlySelf ? 0 : Number(flag('--min-hours') ?? 24);
  if (!Number.isFinite(minHours)) throw new Error(`--min-hours ${flag('--min-hours')} is no number`);
  const landingLogs = {};
  const topicLogs = {};
  const cwdCache = { repo: {}, status: {}, unlanded: {} };
  const self = [env.CLAUDE_CODE_HOST_SESSION_ID, env.CLAUDE_CODE_SESSION_ID, env.CODEX_SESSION_ID, env.ANTIGRAVITY_CONVERSATION_ID, env.T3_THREAD_ID].filter(Boolean);
  const isSelf = (glance) => glance.ids.some((id) => self.includes(id));
  if (onlySelf && !self.length) throw new Error('--self needs CLAUDE_CODE_HOST_SESSION_ID, CLAUDE_CODE_SESSION_ID, CODEX_SESSION_ID, ANTIGRAVITY_CONVERSATION_ID or T3_THREAD_ID to name the session running the doctor');
  const glances = sessions
    .map((session) => glanceOf(session, { pulse, now, env }))
    .filter((glance) => isSelf(glance) === onlySelf);
  const all = await mapBounded(glances, EXAMINE_CONCURRENCY, (glance) =>
    isCandidate(glance, minHours) ? examine(glance, { now, landingLogs, topicLogs, cwdCache }) : glance,
  );
  if (onlySelf && !all.length) throw new Error(`no session named ${self.join(' or ')}: pass --sessions <file> or run pstack-pulse`);
  const historyPath = join(doctorHome(env), 'history.jsonl');
  const previous = lastRecords(historyPath);
  const out = args.includes('--json') ? JSON.stringify(all, null, 2) : report(all, { minHours, previous, detail: onlySelf });
  if (!args.includes('--no-record')) {
    mkdirSync(doctorHome(env), { recursive: true });
    const at = new Date(now).toISOString();
    appendFileSync(historyPath, all.map((each) => `${JSON.stringify({ at, id: each.id, title: each.title, ageHours: each.ageHours, landings: each.landings.length, ticked: each.plan?.ticked, open: each.plan?.open, flags: each.flags })}\n`).join(''));
  }
  return out;
}

const APPENDED = /Appended (?:a row|(\d+) rows) to (.+?\.tsv)\./gu;
const UNLOGGED_REVIEW_CAP = 3;

async function checkoutOf(cwd) {
  const [top, common] = await Promise.all([git(cwd, ['rev-parse', '--show-toplevel']), git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'])]);
  const root = top ?? cwd;
  const main = mainOf(common, root);
  const plans = readJson(join(root, '.agents', 'pstack.json'))?.plans ?? 'docs/plans';
  return { roots: [root, main], main, dirs: existingFolders([root, main].map((each) => join(each, plans))) };
}

const claimed = (marker, key) => {
  try {
    writeFileSync(marker, `${key}\n`, { flag: 'wx' });
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  }
};

const reasonOf = (findings, topics) =>
  [
    'pstack-doctor found what may be a loop in the plan topic this session works on:',
    ...findings.map((finding) => `- ${finding.line}.`),
    ...topics.filter((plans) => plans.length > 1).map((plans) => `- Plans on that topic, oldest first: ${plans.join(', ')}.`),
    ...(findings.some((finding) => finding.round)
      ? [
          "Before you go on, judge this session as the pstack-doctor skill's step 3 does, from these facts and the plan, and log the verdict as a decision row. When the verdict is serial, stuck or endless, write down the premise the plan rests on, test it with a probe or search before another round or step, and log the test as a decision row. A premise that fails is a finding the accepted design cannot meet, so the Autopilot rule's pivot follows, and the Second plan rule's stop when the topic already holds a new plan.",
        ]
      : []),
    ...(findings.some((finding) => !finding.round) ? ["A second-plan row that quotes words the owner never typed is no answer, so the Second plan rule's stop still waits: ask the owner its question before that plan goes on."] : []),
    'Say what you found in one line.',
  ].join('\n');

export async function due(args, env, input) {
  const hook = args.includes('--hook');
  const payload = hook ? (parsed(input ?? '') ?? {}) : {};
  const isAgy = Boolean(payload.hookEventName || payload.conversationId || payload.transcriptPath);
  const emptyHook = isAgy ? '{}' : '';
  const stopActive = payload.stop_hook_active || (isAgy && (payload.continuationActive || Number(payload.executionNum) > 0));
  // Claude Code and Codex set stop_hook_active on a stop that follows a Stop hook's block; Antigravity sends continuationActive/executionNum.
  if (hook && (env.PSTACK_READ_ONLY || stopActive || (isAgy && payload.fullyIdle === false))) return emptyHook;
  const path = hook ? (payload.transcript_path ?? payload.transcriptPath) : flagOf(args, '--transcript');
  if (!path || !existsSync(path)) {
    if (hook) return emptyHook;
    throw new Error('due needs --hook or --transcript <path>');
  }
  const none = 'No stalled round and no second-plan stop answered without the owner in the rows this session logged.';
  const session = await sessionOf(path);
  const printed = session.writes.flatMap((write) => [...write.out.matchAll(APPENDED)].map((match) => ({ from: write.from, to: write.to, count: Number(match[1] ?? 1), log: match[2] })));
  const lastOwnerAt = session.said.at(-1)?.at ?? null;
  const reviewResetAt = [lastOwnerAt, session.lastLandedAt].filter(Boolean).sort().at(-1) ?? null;
  const recentReviews = session.reviewRounds.filter((at) => !reviewResetAt || at > reviewResetAt);
  if (!printed.length && recentReviews.length < UNLOGGED_REVIEW_CAP) return hook ? emptyHook : none;
  // Claude Code's project dir names the main checkout even for a session in a worktree, and the payload's cwd follows
  // the session's cd, so the folder the transcript starts in comes first.
  const exists = (dir) => Boolean(dir) && existsSync(dir);
  const start = hook ? [session.cwd, env.CLAUDE_PROJECT_DIR, payload.cwd].find(exists) : (flagOf(args, '--cwd') ?? (exists(session.cwd) ? session.cwd : null));
  const { roots, main, dirs } = await checkoutOf(resolve(start ?? '.'));
  const all = decisionLogs(dirs);
  const keys = new Set(all.map((log) => logKey(log, dirs)));
  const writes = printed.map((write) => ({ ...write, key: printedKey(write.log, keys, dirs) })).filter((write) => write.key);
  const logs = mergedLogs(all.filter((log) => writes.some((write) => write.key === logKey(log, dirs))), dirs);
  const ours = ownRows(logs, writes);
  const loggedReviewSinceReset = [...ours].some((row) => row.phase === 'panel' && (!reviewResetAt || row.at >= reviewResetAt));
  const findings = [
    ...logs.flatMap((log) => [
      ...stalledRounds(log.rows)
        .filter((round) => round.rows.some((row) => ours.has(row)))
        .map((round) => ({ log, round: true, key: `${log.key} ${round.at} ${round.scope} round ${round.number}`, line: stallLine(round, log.path) })),
      ...unsaidAnswers(log.rows, ours, session.said, session.shown).map(({ row, quotes }) => ({ log, key: `${log.key} ${row.at} answer ${row.decision}`, line: `the second-plan stop logged in ${stemOf(log.path)} at ${row.at.slice(0, 16)} quotes "${quotes.join('", "')}", which the owner never typed or picked before it` })),
    ]),
    ...(recentReviews.length >= UNLOGGED_REVIEW_CAP
      ? [
          {
            log: null,
            round: true,
            key: `${loggedReviewSinceReset ? 'review-cap' : 'unlogged-review'} ${reviewResetAt ?? 'start'} round ${recentReviews.length}`,
            line: loggedReviewSinceReset
              ? `${recentReviews.length} delegate_task review rounds ran since the last owner message or landing (latest at ${recentReviews.at(-1).slice(0, 16)}), past the 2-round panel cap`
              : `${recentReviews.length} unlogged delegate_task review rounds ran since the last owner message (latest at ${recentReviews.at(-1).slice(0, 16)}) without logging to .decisions.tsv`,
          },
        ]
      : []),
  ];
  if (!hook) return findings.length ? findings.map((finding) => `- ${finding.line}`).join('\n') : none;
  const seen = join(doctorHome(env), 'due');
  const markerOf = (finding) => join(seen, createHash('sha1').update(`${main} ${finding.key}`).digest('hex'));
  const unseen = findings.filter((finding) => !existsSync(markerOf(finding)));
  if (!unseen.length) return emptyHook;
  const every = mergedLogs(all, dirs);
  const superseded = (await Promise.all(dirs.map(supersededIn))).flat();
  const plansOf = new Map(unseen.map((finding) => [finding, finding.log ? topicWithChains(new Set([stemOf(finding.log.path)]), every, dirs, roots, superseded).plans.map((plan) => plan.stem) : []]));
  mkdirSync(seen, { recursive: true });
  const fresh = unseen.filter((finding) => claimed(markerOf(finding), finding.key));
  if (!fresh.length) return emptyHook;
  const topics = new Map(fresh.map((finding) => plansOf.get(finding)).map((plans) => [plans.join(), plans]));
  return JSON.stringify({ decision: isAgy ? 'continue' : 'block', reason: reasonOf(fresh, [...topics.values()]) });
}

const isMain = () => {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
};

if (isMain()) {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === 'facts') console.log(await facts(args, process.env));
    else if (command === 'transcript') console.log(transcript(args, process.env));
    else if (command === 'due') {
      let input = '';
      if (args.includes('--hook')) for await (const chunk of process.stdin) input += chunk;
      const out = await due(args, process.env, input);
      if (out) console.log(out);
    } else throw new Error('usage: doctor.mjs facts [--sessions <list.json>] [--min-hours 24 | --self] [--json] [--no-record] | transcript <session id or path> [--last 60] | due --hook | due --transcript <path> [--cwd <checkout>]');
  } catch (error) {
    console.error(`doctor.mjs: ${error.message}`);
    // A Stop hook that exits 2 blocks the stop with its error, so a failing check lets the session stop instead.
    process.exit(command === 'due' && args.includes('--hook') ? 1 : 2);
  }
}
