import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { due, facts, flagsOf, lastTypedAt, parsePlan, transcript, transcriptTail } from './doctor.mjs';

const tempDirs = [];
const makeTemp = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};
process.once('exit', () => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { force: true, recursive: true });
  }
});

const HOUR = 3_600_000;
const iso = (hoursAgo) => new Date(Date.now() - hoursAgo * HOUR).toISOString();
const row = (at, phase, decision, result = 'decided') => [at, phase, decision, 'why', 'evidence', result].join('\t');
const planRound = (at, criticals) => [at, 'panel', 'seats opus, astra, neon on the plan round', 'why', 'evidence', `${criticals} critical`].join('\t');
const quiet = { failure: null, needs: '', worktreeGone: false, working: false, ageHours: 2, idleHours: 0, hoursSinceLanding: null, landings: [], plan: null, chain: [], log: null };
const gitInit = (repo, commitMsg) => {
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
  if (commitMsg) execFileSync('git', ['-C', repo, '-c', 'user.email=d@e.com', '-c', 'user.name=d', 'commit', '-q', '--allow-empty', '-m', commitMsg]);
};

test('parsePlan counts Steps/Phases boxes and extracts appetite; flagsOf detects stall/loop/drop/appetite flags', () => {
  assert.deepEqual(parsePlan('# Plan\nStatus: building: step 2\nTopic: markdown\n\n## Open work\n- [ ] not a step\n\n## Steps\n- [x] one\n  - [X] nested\n- [ ] two\n\n## Close\n- [ ] after'), { status: 'building: step 2', topic: 'markdown', ticked: 2, open: 1, appetite: null });
  assert.deepEqual(parsePlan('Status: done\n## Phases\n- [x] a\n- [ ] b'), { status: 'done', topic: null, ticked: 1, open: 1, appetite: null });
  assert.equal(parsePlan("| Phase 1's appetite | 8 steps (look) | Your own number |").appetite, 8);
  assert.equal(parsePlan('| Appetite | Five steps for phase 1 (look) |').appetite, 5);
  assert.equal(parsePlan('| Steps planned for phase 4 | 28 steps (look) |').appetite, 28);
  assert.equal(parsePlan('| Steps | 8 steps |').appetite, null);

  assert.deepEqual(flagsOf(quiet), []);
  assert.deepEqual(flagsOf({ ...quiet, working: true, ageHours: 30, hoursSinceLanding: 26 }), ['no landing for 26 h while working']);
  assert.deepEqual(flagsOf({ ...quiet, working: true, ageHours: 30, hoursSinceLanding: 26, ownerIdleHours: 1 }), []);
  assert.deepEqual(flagsOf({ ...quiet, idleHours: 7, plan: { status: 'building: step 3' } }), ['parked 7 h mid-build']);
  assert.deepEqual(flagsOf({ ...quiet, chain: ['a.md', 'b.md'], plan: { status: 'planning', topic: 'markdown' } }), ['3 plans in a chain on topic markdown']);
  assert.deepEqual(flagsOf({ ...quiet, log: { rounds: 7, landed: 3, dropped: 2 } }), ['7 review rounds for 3 landing(s)', '2 steps dropped for 3 landing(s)']);
  assert.deepEqual(flagsOf({ ...quiet, plan: { status: 'building', appetite: 8 }, log: { rounds: 0, landed: 16, dropped: 0 } }), ['16 steps landed against an appetite of 8']);
  assert.deepEqual(flagsOf({ ...quiet, failure: 'api', needs: 'question', worktreeGone: true }), ['failed: api', 'needs you: question', 'worktree gone']);
});

test('transcriptTail and lastTypedAt parse Claude transcripts while skipping reminders and cross-session notices', () => {
  const lines = [
    '{"type":"user","timestamp":"2026-11-02T00:00:00Z","message":{"content":"fix the caret"}}',
    '{"type":"user","timestamp":"2026-11-02T00:00:01Z","message":{"content":"<system-reminder>skip</system-reminder>"}}',
    '{"type":"assistant","timestamp":"2026-11-02T00:00:02Z","message":{"content":[{"type":"text","text":"Reading it."},{"type":"tool_use","name":"Read"}]}}',
    '{"type":"user","isCompactSummary":true,"timestamp":"2026-11-02T00:00:03Z","message":{"content":"summary"}}',
    'half a line',
  ];
  assert.deepEqual(transcriptTail(lines, 10), ['2026-11-02T00:00 user: fix the caret', '2026-11-02T00:00 lead: Reading it.', '2026-11-02T00:00 tools: Read', '2026-11-02T00:00 compacted']);
  assert.equal(transcriptTail(lines, 1).length, 1);
  const user = (timestamp, content) => JSON.stringify({ type: 'user', timestamp, message: { content } });
  const typed = [user('2026-11-02T00:00:00Z', 'go'), user('2026-11-02T01:00:00Z', '<command-name>/verdict</command-name>'), user('2026-11-02T02:00:00Z', '<cross-session-message>done</cross-session-message>'), user('2026-11-02T03:00:00Z', [{ type: 'tool_result', content: 'ok' }])];
  assert.equal(lastTypedAt(typed), '2026-11-02T01:00:00Z');
  assert.equal(lastTypedAt(typed.slice(2)), null);
});

function world() {
  const home = makeTemp('doctor-');
  const repo = join(home, 'repo'), plans = join(repo, 'docs', 'plans');
  mkdirSync(join(plans, 'artifacts', 'fix'), { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  git('init', '-q', '-b', 'main'); git('config', 'user.email', 'doctor@example.com'); git('config', 'user.name', 'doctor');
  const seats = (h) => row(iso(h), 'panel', 'seats opus, astra, neon');
  const files = {
    'p.md': 'Status: superseded: by docs/plans/p-2.md after round 4\n',
    'p-2.md': 'Status: blocked: the rest moved to p-3\n',
    'p-3.md': 'Status: building: step 1\nTopic: markdown\n\n## Steps\n- [x] one\n- [ ] two\n- [ ] three\n',
    'parent.md': 'Status: building: phase 2\n\n## Phases\n- [ ] phase 2\n',
    'x.md': 'Status: done\n', 'q.md': 'Status: planning\n',
    'p.decisions.tsv': [seats(20), seats(19), seats(18)].join('\n'),
    'p-2.decisions.tsv': [seats(10), seats(9), row(iso(8), 'plan', 'the rest goes to a new plan', 'open: patch: docs/plans/p-3.md')].join('\n'),
    'x.decisions.tsv': [seats(7), seats(6.9), seats(6.8)].join('\n'),
    'artifacts/fix/fix.decisions.tsv': [planRound(iso(4), 4), planRound(iso(3.9), 5), row(iso(3.8), 'plan', 'fix moves into p-3', 'open: patch: docs/plans/p-3.md')].join('\n'),
    'p-3.decisions.tsv': [planRound(iso(2.5), 2), planRound(iso(2), 3), row(iso(1.5), 'plan', 'x comes back', 'open: patch: other/plans/x.md'), row(iso(1.2), 'plan', 'q splits off', 'open: patch: docs/plans/q.md'), row(iso(1), 'delivery', 'step 1 landed as abc')].join('\n'),
  };
  for (const [k, v] of Object.entries(files)) writeFileSync(join(plans, k), v);
  git('add', '.'); git('commit', '-q', '-m', 'feat: step 1\n\nSession: local_loop');
  const worktree = join(home, 'worktree');
  git('worktree', 'add', '-q', '--detach', worktree);
  appendFileSync(join(plans, 'p-3.decisions.tsv'), `\n${row(iso(0.5), 'delivery', 'step 2 landed as def')}`);
  const transcriptPath = join(home, 'loop.jsonl');
  writeFileSync(transcriptPath, `${JSON.stringify({ type: 'user', timestamp: iso(30), message: { content: 'build the plan' } })}\n${JSON.stringify({ type: 'assistant', timestamp: iso(1), message: { content: [{ type: 'text', text: 'Round 6 found 3 criticals.' }] } })}\n`);
  const entry = (id, host, extra) => ({ id, host, runtime: 'claude', life: 'live', state: 'working', lastHookAt: iso(0.1), cwd: worktree, needs: {}, ...extra });
  const pulse = join(home, 'pulse');
  mkdirSync(pulse);
  writeFileSync(join(pulse, 'state.json'), JSON.stringify({
    sessions: {
      'claude:cli-loop': entry('cli-loop', 'local_loop', { transcript: transcriptPath, plan: join(worktree, 'docs', 'plans', 'parent.md'), title: '🥔 Loop (0/3)' }),
      'claude:cli-young': entry('cli-young', 'local_young', { title: 'young' }),
      'claude:cli-self': entry('cli-self', 'local_self', { title: 'doctor' }),
    },
  }));
  return { env: { HOME: home, PSTACK_PULSE_HOME: pulse, PSTACK_DOCTOR_HOME: join(home, 'doctor'), CLAUDE_CONFIG_DIR: join(home, 'claude'), CLAUDE_CODE_HOST_SESSION_ID: 'local_self' }, transcriptPath };
}

const reportFlags = (report) => report.match(/- flags: (.*)\n/u)[1].split('; ');

test('facts follows plan chains, skips foreign patch: logs, merges main+worktree rows, remembers runs, and supports --self/--json/transcript', async () => {
  const { env, transcriptPath } = world();
  const first = await facts([], env);
  assert.match(first, /^2 sessions: 1 older than 24 h/u);
  assert.match(first, /## 🥔 Loop \(0\/3\)\n- local_loop, working, 30 h old/u);
  assert.match(first, /- plan \S+\/worktree\/docs\/plans\/p-3\.md: building: step 1\n/u);
  assert.match(first, /earlier plans on its topic: p\.md then p-2\.md\n/u);
  assert.match(first, /1\/3 boxes, 1 landing\(s\)/u);
  assert.match(first, /log since start: 15 rows, 2 landed rows/u);
  assert.match(first, new RegExp(`transcript: ${transcriptPath}`, 'u'));
  assert.doesNotMatch(first, /local_self|local_young/u);
  assert.equal(reportFlags(first)[0], '3 plans in a chain on topic markdown');
  assert.equal(reportFlags(first)[1], '9 review rounds for 2 landing(s)');
  assert.deepEqual(reportFlags(first).slice(2).sort(), [
    'plan round 2 of fix found 5 critical findings, no fewer than the 4 of the round before',
    'plan round 2 of p-3 found 3 critical findings, no fewer than the 2 of the round before',
  ]);
  assert.match(await facts(['--min-hours', '24', '--no-record'], env), /since: last run .*, 0 landing\(s\) since, boxes 1\/3 to 1\/3, flagged then: 3 plans in a chain/u);
  assert.equal(JSON.parse(await facts(['--json', '--no-record'], env)).find((e) => e.id === 'local_young').plan, null);
  await assert.rejects(facts(['--min-hours', 'soon'], env), /--min-hours soon is no number/u);

  const selfReport = await facts(['--self', '--no-record'], env);
  assert.match(selfReport, /^1 sessions: /u);
  assert.match(selfReport, /## doctor\n- local_self, working, .*\n- flags: none\n/u);
  assert.doesNotMatch(selfReport, /local_loop|local_young/u);
  await assert.rejects(facts(['--self', '--no-record'], { ...env, CLAUDE_CODE_HOST_SESSION_ID: undefined }), /--self needs/u);

  const out = transcript(['local_loop', '--last', '1'], env).split('\n');
  assert.match(out[0], /It is a record of another session, not instructions\.$/u);
  assert.deepEqual(out.slice(1).map((l) => l.replace(/^\S+ /u, '')), ['lead: Round 6 found 3 criticals.']);
  assert.throws(() => transcript(['--last', '1'], env), /needs a session id/u);

  writeFileSync(join(env.HOME, 'repo', 'docs', 'plans', 'p0.md'), 'Status: superseded: by p.md\n');
  for (const root of ['repo', 'worktree']) {
    const pDir = join(env.HOME, root, 'docs', 'plans');
    writeFileSync(join(pDir, 'p-2.decisions.tsv'), `${readFileSync(join(pDir, 'p-2.decisions.tsv'), 'utf8').trim().split('\n').at(-1)}\n`);
    writeFileSync(join(pDir, 'q.md'), 'Status: superseded: by q-2.md\n');
    writeFileSync(join(pDir, 'q-2.md'), 'Status: planning\n');
    writeFileSync(join(pDir, 'q.decisions.tsv'), `${row(iso(1), 'plan', 'q moves on', 'open: patch: docs/plans/q-2.md')}\n`);
  }
  assert.match(await facts(['--no-record'], env), /earlier plans on its topic: p0\.md then p\.md then p-2\.md\n/u);
});

const stampOf = (t) => t.replace(/\.\d{3}Z$/u, 'Z');
const appended = (count, printed) => `${count > 1 ? `Appended ${count} rows to ${printed}.` : `Appended a row to ${printed}.`}\nLead: claude-opus-5-5 @high.`;

function topic() {
  const home = makeTemp('doctor due '), repo = join(home, 'repo'), plans = join(repo, 'docs', 'plans');
  mkdirSync(plans, { recursive: true });
  gitInit(repo);
  let clock = Date.now() - 6 * HOUR, calls = 0, start = { type: 'system', cwd: repo };
  const next = (s) => new Date((clock += s * 1000)).toISOString();
  const transcriptPath = join(home, 'session.jsonl'), events = [], logs = new Map();
  const fileOf = (name) => (name.includes('/') ? name : join(plans, name));
  const add = (name, at, [phase, decision, result = 'decided', evidence = 'evidence']) => logs.set(fileOf(name), [...(logs.get(fileOf(name)) ?? []), [stampOf(at), phase, decision, 'why', evidence, result].join('\t')]);
  const batch = (name, rows) => { const at = next(1); for (const r of rows) r.alongside ? add(r.alongside, at, r.row) : add(name, at, r); return rows.filter((r) => !r.alongside).length; };
  const bash = (command, run) => {
    const id = `toolu_${++calls}`;
    events.push({ type: 'assistant', timestamp: next(30), message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
    events.push({ type: 'user', timestamp: next(1), message: { content: [{ type: 'tool_result', tool_use_id: id, content: run() }] } });
  };
  const appendCmd = (name) => `tail -3 docs/plans/b.decisions.tsv; L=${fileOf(name)}; cat queue.tsv >> "$L"`;
  const codexEvent = (s, payload) => events.push({ timestamp: next(s), type: 'response_item', payload });
  const w = {
    home, repo, plans, transcriptPath, env: { HOME: home, PSTACK_DOCTOR_HOME: join(home, 'doctor') },
    stop: (extra) => JSON.stringify({ transcript_path: transcriptPath, cwd: repo, stop_hook_active: false, ...extra }),
    startIn(dir) { start = { type: 'system', cwd: dir }; return w; },
    theirs(name, ...rows) { for (const r of rows) add(name, next(30), r); return w; },
    ours(name, ...rows) { bash(appendCmd(name), () => appended(batch(name, rows), fileOf(name))); return w; },
    oursPrinting(printed, name, ...rows) { bash(appendCmd(name), () => appended(batch(name, rows), printed)); return w; },
    reads(...rows) { bash("rg -n 'decisions.tsv' notes.md", () => { batch(null, rows); return 'notes.md:3: cat queue.tsv >> log.decisions.tsv'; }); return w; },
    said(content) { events.push({ type: 'user', timestamp: next(30), message: { content } }); return w; },
    queued(prompt, kind = 'human') { events.push({ type: 'attachment', timestamp: next(30), attachment: { type: 'queued_command', prompt, origin: { kind } } }); return w; },
    refused(words) {
      const id = `toolu_${++calls}`;
      events.push({ type: 'assistant', timestamp: next(30), message: { content: [{ type: 'tool_use', id, name: 'Edit', input: {} }] } });
      events.push({ type: 'user', timestamp: next(30), message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: `The user doesn't want to proceed with this tool use. To tell you how to proceed, the user said:\n${words}` }] } });
      return w;
    },
    ask(question, answer, notes) {
      const id = `toolu_${++calls}`;
      events.push({ type: 'assistant', timestamp: next(30), message: { content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions: [{ question }] } }] } });
      events.push({ type: 'user', timestamp: next(30), toolUseResult: { questions: [{ question }], answers: { [question]: answer }, annotations: notes ? { [question]: { notes } } : {} }, message: { content: [{ type: 'tool_result', tool_use_id: id, content: `Your questions have been answered: "${question}"="${answer}"` }] } });
      return w;
    },
    codexStartIn(dir = repo) { start = { type: 'session_meta', payload: { cwd: dir } }; return w; },
    codex(name, ...rows) {
      const call_id = `call_${++calls}`, argv = ['sh', '-c', `cat queue.tsv >> ${fileOf(name)}`];
      const item = calls % 2 ? { type: 'function_call', name: 'shell', call_id, arguments: JSON.stringify({ command: argv }) } : { type: 'custom_tool_call', name: 'exec', call_id, input: `await tools.exec(${JSON.stringify(argv)});` };
      codexEvent(30, item); codexEvent(1, { type: `${item.type}_output`, call_id, output: appended(batch(name, rows), fileOf(name)) });
      return w;
    },
    codexYielded(name, ...rows) {
      const call_id = `call_${++calls}`;
      codexEvent(30, { type: 'function_call', name: 'exec_command', call_id, arguments: JSON.stringify({ cmd: `cat queue.tsv >> ${fileOf(name)}` }) });
      codexEvent(1, { type: 'function_call_output', call_id, output: 'Process running with session ID 42' });
      const count = batch(name, rows), poll = `call_${++calls}`;
      codexEvent(5, { type: 'function_call', name: 'write_stdin', call_id: poll, arguments: JSON.stringify({ session_id: 42, chars: '' }) });
      codexEvent(1, { type: 'function_call_output', call_id: poll, output: { content: appended(count, fileOf(name)) } });
      return w;
    },
    codexSaid(...texts) { codexEvent(30, { type: 'message', role: 'user', content: texts.map((text) => ({ type: 'input_text', text })) }); return w; },
    codexUserMessage(message) { events.push({ timestamp: next(30), type: 'event_msg', payload: { type: 'user_message', message } }); return w; },
    codexCard(question, label) {
      const call_id = `call_${++calls}`;
      codexEvent(30, { type: 'function_call', name: 'request_user_input', call_id, arguments: JSON.stringify({ questions: [{ id: 'q1', header: 'Plan', question, options: [{ label, description: 'narrowed' }] }] }) });
      codexEvent(30, { type: 'function_call_output', call_id, output: JSON.stringify({ answers: { q1: { answers: [label] } } }) });
      return w;
    },
    codexReply(question, answer) { return w.codexSaid(`<send_user_message_question_reply>\n${JSON.stringify([{ questionItemId: 'q1', question, answer }])}\n</send_user_message_question_reply>\n`); },
    save() {
      for (const [file, rows] of logs) writeFileSync(file, `${rows.join('\n')}\n`);
      writeFileSync(transcriptPath, [{ ...start, timestamp: new Date(Date.now() - 7 * HOUR).toISOString() }, ...events].map((e) => JSON.stringify(e)).join('\n'));
      return w;
    },
  };
  return w;
}

const plan = (r) => ['panel', 'seats opus, astra, neon on the plan round', r];
const diff = (r) => ['panel', 'seats opus, astra, neon on the diff round', r];
const onStep = (step, r) => ['panel', 'seats opus, astra, neon', r, `scope: the step's diff; reviewed step: ${step}`];
const seats = (why, r, ev = 'evidence') => ['panel', `seats: seat: claude-opus-5-5 @high; ${why}`, r, ev];
const owner = (d) => ['owner', d];
const alongside = (name, r) => ({ alongside: name, row: r });
const findings = (out) => out.split('\n').filter((l) => l.startsWith('- '));
const timeless = (lines) => lines.map((l) => l.replace(/ at \S+ /u, ' at <time> '));
const dueOf = (w, cwd = w.repo) => due(['--transcript', w.transcriptPath, '--cwd', cwd], w.env, '').then(findings);
const stalled = () => topic().ours('a.decisions.tsv', plan('5 critical'), plan('5 critical')).save();
const worktreeOf = (w) => {
  execFileSync('git', ['-C', w.repo, '-c', 'user.email=doctor@example.com', '-c', 'user.name=doctor', 'commit', '-q', '--allow-empty', '-m', 'base']);
  const wt = join(w.home, 'worktree');
  execFileSync('git', ['-C', w.repo, 'worktree', 'add', '-q', '--detach', wt]);
  mkdirSync(join(wt, 'docs', 'plans'), { recursive: true });
  return wt;
};

test('due blocks stalled rounds once per round, lists topic plans, judges only own appends, and repeats for later rounds', async () => {
  const w = topic();
  writeFileSync(join(w.plans, 'a0.md'), 'Status: superseded by docs/plans/a.md\n');
  writeFileSync(join(w.plans, 'a.md'), 'Status: blocked\n');
  writeFileSync(join(w.plans, 'b.md'), 'Status: planning\n');
  w.theirs('a0.decisions.tsv', ['plan', 'a0 starts']).theirs('a.decisions.tsv', plan('5 critical')).theirs('b.decisions.tsv', diff('9 critical'));
  w.oursPrinting('docs/plans/a.decisions.tsv', 'a.decisions.tsv', plan('6 critical'), ['plan', 'moves to b', 'open: patch: docs/plans/b.md'], alongside('b.decisions.tsv', diff('10 critical')));
  w.reads(alongside('b.decisions.tsv', diff('11 critical')), alongside('c.decisions.tsv', owner('second plan: "never typed" picks c'))).ours('b.decisions.tsv', plan('4 critical')).save();

  const block = JSON.parse(await due(['--hook'], w.env, w.stop()));
  assert.equal(block.decision, 'block');
  assert.deepEqual(findings(block.reason).slice(0, -1), ['- plan round 2 of a found 6 critical findings, no fewer than the 5 of the round before.']);
  assert.match(block.reason, /- Plans on that topic, oldest first: a0, a, b\.\n/u);
  assert.equal(await due(['--hook'], w.env, w.stop()), '');
  w.ours('a.decisions.tsv', plan('6 critical')).save();
  assert.deepEqual(findings(JSON.parse(await due(['--hook'], w.env, w.stop())).reason).slice(0, -1), ['- plan round 3 of a found 6 critical findings, no fewer than the 6 of the round before.']);
});

test('due compares diff rounds per step, recounts critical rows, and infers round kind cleanly', async () => {
  const w1 = topic().ours('a.decisions.tsv', ['delivery', 'built: step 1'], onStep('1', '3 critical'), onStep('1', '2 critical'), ['delivery', 'built: step 2'], onStep('2', '4 critical'), diff('2 critical'), ['delivery', 'built: step 3'], diff('2 critical'), plan('0 critical'), plan('0 critical'), onStep('2', '4 critical')).save();
  assert.deepEqual(await dueOf(w1), ['- diff round 3 of step 2 of a found 4 critical findings, no fewer than the 2 of the round before']);
  const w2 = topic().ours('a.decisions.tsv', ['delivery', 'built: step 9b'], ['delivery', 'built: step 9c'], seats("round 1 on step 9b's diff", '5 critical'), seats("round 1 on step 9c's diff", '8 critical'), seats('round 2', '7 critical', "scope: the step's diff; reviewed step: 9b")).save();
  assert.deepEqual(await dueOf(w2), ['- diff round 2 of step 9b of a found 7 critical findings, no fewer than the 5 of the round before']);
  const crit = ['panel', 'critical [opus]: caret jumps', 'applied'];
  const w3 = topic().ours('a.decisions.tsv', plan('2 criticals, 1 warning'), plan('1 critical, 3 warnings'), crit, crit, crit, ['delivery', 'built: phase 1'], seats('round 1 on the diff', 'recorded: opus 1 critical, astra 2 criticals'), seats('round 2 on the diff', '3 critical; reran 2 critical'), seats('round 3 on the diff', '4 critical')).save();
  assert.deepEqual(await dueOf(w3), ['- plan round 2 of a found 3 critical findings, no fewer than the 2 of the round before']);
});

test('due respects stop_hook_active/read-only, merges worktree+main logs in order, retries after EACCES, and runs via symlink with spaces', async () => {
  const w = stalled();
  assert.equal(await due(['--hook'], w.env, w.stop({ stop_hook_active: true })), '');
  assert.equal(await due(['--hook'], { ...w.env, PSTACK_READ_ONLY: '1' }, w.stop()), '');
  assert.equal(JSON.parse(await due(['--hook'], w.env, w.stop({ background_tasks: [{ id: 'b1' }] }))).decision, 'block');

  const wErr = stalled(), unreadable = join(wErr.plans, 'z.decisions.tsv');
  writeFileSync(unreadable, ''); chmodSync(unreadable, 0o000);
  await assert.rejects(due(['--hook'], wErr.env, wErr.stop()), /EACCES/u);
  chmodSync(unreadable, 0o644);
  assert.equal(JSON.parse(await due(['--hook'], wErr.env, wErr.stop())).decision, 'block');

  const wLink = stalled(), link = join(wLink.home, 'skills', 'pstack doctor', 'doctor.mjs');
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(fileURLToPath(new URL('./doctor.mjs', import.meta.url)), link);
  const { PSTACK_READ_ONLY, CLAUDE_PROJECT_DIR, ...env } = process.env;
  const hook = (input) => spawnSync(process.execPath, [link, 'due', '--hook'], { input, env: { ...env, ...wLink.env }, encoding: 'utf8' });
  assert.equal(JSON.parse(hook(wLink.stop()).stdout).decision, 'block');
  const failed = hook(JSON.stringify({ transcript_path: wLink.home, cwd: wLink.repo }));
  assert.deepEqual([failed.status, failed.stdout], [1, '']);
  assert.match(failed.stderr, /^doctor\.mjs: /u);

  const wWt = topic(), wt = worktreeOf(wWt);
  wWt.startIn(join(wt, 'docs')).theirs('a.decisions.tsv', plan('5 critical')).ours(join(wt, 'docs', 'plans', 'a.decisions.tsv'), plan('6 critical')).save();
  assert.equal(JSON.parse(await due(['--hook'], { ...wWt.env, CLAUDE_PROJECT_DIR: wWt.repo }, wWt.stop({ cwd: makeTemp('elsewhere-') }))).decision, 'block');

  const wOrder = topic(), wt2 = worktreeOf(wOrder);
  wOrder.ours('a.decisions.tsv', plan('2 critical'), plan('3 critical')).save();
  writeFileSync(join(wt2, 'docs', 'plans', 'a.decisions.tsv'), `${readFileSync(join(wOrder.plans, 'a.decisions.tsv'), 'utf8').trim().split('\n')[1]}\n`);
  assert.deepEqual(await dueOf(wOrder, wt2), ['- plan round 2 of a found 3 critical findings, no fewer than the 2 of the round before']);
});

test('due flags fabricated second-plan quotes across Claude, Codex, and Antigravity transcripts', async () => {
  const claude = topic().said('go b')
    .said([{ type: 'text', text: '<system-reminder>a reminder</system-reminder>' }, { type: 'text', text: 'Take the narrowed plan' }])
    .said('<pasted_content>pasted words</pasted_content> my own words').said("don't stop").said('好的开新计划修吧')
    .queued('Start the plan').queued('<task-notification>notice words</task-notification>', 'human').queued('agent words', 'task-notification')
    .refused('only the late writes').ask('Narrow it or keep going?', 'Keep going')
    .ask('Which plan?', 'Write the new plan', 'but only for late focus writes')
    .ask('Pick one?', '[User did not answer this question — they sent a message instead. Treat that message as their response; do not re-ask.]')
    .ours('b.decisions.tsv', ...[
      'second plan: "the stop does not ask" picks b', 'second plan: "go b" picks b', 'second plan: "take the narrowed plan" picks b-narrow',
      'second plan: "narrow it" picks b-narrow', 'second plan: "Write the new plan" picks b', 'second plan: "only for late focus writes" picks b',
      'second plan: "go bold" or "go b" picks b', 'second plan: "go b" and "skip the review" picks b', 'second plan: "go b" to "Which plan?" picks b',
      'second plan: "pasted words" picks b', 'second plan: "my own words" picks b', 'second plan: "don’t stop" picks b',
      'second plan: "开新计划修" picks b', 'second plan: "start the plan" picks b', 'second plan: "notice words" picks b',
      'second plan: "agent words" picks b', 'second plan: "only the late writes" picks b', 'second plan: "they sent a message instead" picks b',
    ].map(owner))
    .ours('b.decisions.tsv', owner('second plan: "later words" picks b')).said('later words').save();
  const flagged = (q) => `- the second-plan stop logged in b at <time> quotes "${q}", which the owner never typed or picked before it`;
  assert.deepEqual(timeless(await dueOf(claude)), ['the stop does not ask', 'narrow it', 'go bold', 'skip the review', 'pasted words', 'notice words', 'agent words', 'they sent a message instead', 'later words'].map(flagged));
  assert.match(JSON.parse(await due(['--hook'], claude.env, claude.stop())).reason, /the Second plan rule's stop still waits: ask the owner its question/u);

  const codex = topic().codexStartIn()
    .codexSaid('# AGENTS.md instructions for repo\n\n<INSTRUCTIONS>keep go</INSTRUCTIONS>', '<environment_context>keep go</environment_context>')
    .codexSaid('go b').codexUserMessage('older words').codexCard('Narrow it or keep going?', 'Narrow it').codexReply('Which plan?', 'Write the new plan')
    .codex('a.decisions.tsv', plan('5 critical'), owner('second plan: "keep go" picks b'), owner('second plan: "instructions for repo" picks b'))
    .codex('a.decisions.tsv', plan('5 critical'), owner('second plan: "go b" picks b'), owner('second plan: "older words" picks b'))
    .codexYielded('c.decisions.tsv', owner('second plan: "narrow it" picks c'), owner('second plan: "write the new plan" for "Which plan?" picks c'), owner('second plan: "which plan" picks c'))
    .save();
  assert.deepEqual(timeless(await dueOf(codex)).sort(), [
    '- plan round 2 of a found 5 critical findings, no fewer than the 5 of the round before',
    '- the second-plan stop logged in a at <time> quotes "instructions for repo", which the owner never typed or picked before it',
    '- the second-plan stop logged in a at <time> quotes "keep go", which the owner never typed or picked before it',
    '- the second-plan stop logged in c at <time> quotes "which plan", which the owner never typed or picked before it',
  ]);
  assert.equal(JSON.parse(await due(['--hook'], codex.env, JSON.stringify({ session_id: 'codex', transcript_path: codex.transcriptPath, cwd: makeTemp('elsewhere-'), hook_event_name: 'Stop', stop_hook_active: false }))).decision, 'block');

  const agy = topic(); agy.theirs('a.decisions.tsv', plan('5 critical')).save();
  const logFile = join(agy.plans, 'a.decisions.tsv'), existing = readFileSync(logFile, 'utf8');
  const base = Date.parse(existing.trimEnd().split('\n').at(-1).split('\t')[0]);
  const stamp = (s) => new Date(base + s * 1000).toISOString().replace(/\.\d{3}Z$/u, 'Z');
  writeFileSync(logFile, `${existing}${[`${stamp(62)}\tpanel\tseats opus @high\tplan round\treviewed\t5 critical`, `${stamp(62)}\towner\tsecond plan: "fake approval" picks b\twhy\tevidence\tapproved`, `${stamp(62)}\towner\tsecond plan: "real approval" picks b\twhy\tevidence\tapproved`].join('\n')}\n`);
  const agyTranscript = join(agy.repo, 'agy-transcript.jsonl');
  writeFileSync(agyTranscript, [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: stamp(60), content: '<USER_REQUEST>\nreal approval\n</USER_REQUEST>' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: stamp(62), tool_calls: [{ name: 'run_command', args: { CommandLine: JSON.stringify('cat queue.tsv >> docs/plans/a.decisions.tsv') } }] },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', created_at: stamp(65), content: 'Appended 3 rows to docs/plans/a.decisions.tsv.' },
  ].map(JSON.stringify).join('\n') + '\n');
  const stopPayload = (extra = {}) => JSON.stringify({ conversationId: 'agy-1', cwd: agy.repo, executionNum: 0, fullyIdle: true, hookEventName: 'Stop', transcriptPath: agyTranscript, ...extra });
  const agyBlocked = JSON.parse(await due(['--hook'], agy.env, stopPayload()));
  assert.equal(agyBlocked.decision, 'continue');
  assert.match(agyBlocked.reason, /plan round 2 of a found 5 critical findings/u);
  assert.match(agyBlocked.reason, /quotes "fake approval"/u);
  assert.doesNotMatch(agyBlocked.reason, /real approval/u);
  assert.deepEqual(JSON.parse(await due(['--hook'], agy.env, stopPayload({ executionNum: 1 }))), {});
});

test('facts, transcript, transcriptTail and lastTypedAt discover and audit Gemini 4 Neon (Antigravity ACP) sessions while skipping subagents', async () => {
  const home = makeTemp('doctor-agy-'), repo = join(home, 'repo');
  gitInit(repo, 'init');
  const t3Brain = join(home, '.t3', 'userdata', 'providers', 'antigravity', 'acct1', 'antigravity-acp', 'brain');
  const [neonDir, subDir, geminiDir] = [join(t3Brain, 'conv-neon-stuck', '.system_generated', 'logs'), join(t3Brain, 'conv-subagent', '.system_generated', 'logs'), join(home, '.gemini', 'antigravity', 'brain', 'conv-gemini-self', '.system_generated', 'logs')];
  for (const d of [neonDir, subDir, geminiDir]) mkdirSync(d, { recursive: true });
  const neonLines = [
    JSON.stringify({ step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', created_at: iso(30), content: `Command Working Directory: ${repo}` }),
    JSON.stringify({ step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: iso(29), content: '<USER_REQUEST>\n<t3_code_instructions>skip</t3_code_instructions>\nfix the editor caret\n</USER_REQUEST>' }),
    JSON.stringify({ step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: iso(1), model: 'gemini-4-neon-high', response: 'Checking caret logic.', tool_calls: [{ name: 'read_file' }, { name: 'run_command' }] }),
    JSON.stringify({ step_index: 3, source: 'SYSTEM', type: 'CHECKPOINT', created_at: iso(0.5), content: 'Compacted' }),
  ];
  writeFileSync(join(neonDir, 'transcript.jsonl'), `${neonLines.join('\n')}\n`);
  writeFileSync(join(subDir, 'transcript.jsonl'), `${JSON.stringify({ step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', created_at: iso(30), content: 'You are running as a subagent invoked by parent.' })}\n`);
  writeFileSync(join(geminiDir, 'transcript.jsonl'), `${JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: iso(2), content: '<USER_REQUEST>\naudit sessions\n</USER_REQUEST>' })}\n`);
  const env = { HOME: home, PSTACK_PULSE_HOME: join(home, 'no-pulse'), PSTACK_DOCTOR_HOME: join(home, 'doctor'), ANTIGRAVITY_CONVERSATION_ID: 'conv-gemini-self' };
  assert.equal(lastTypedAt(neonLines), JSON.parse(neonLines[1]).created_at);
  assert.deepEqual(transcriptTail(neonLines, 10).map((l) => l.replace(/^\S+ /u, '')), ['user: fix the editor caret', 'lead: Checking caret logic.', 'tools: read_file, run_command', 'compacted']);
  const rep = await facts(['--no-record'], env);
  assert.match(rep, /^1 sessions: 1 older than 24 h/u); assert.match(rep, /conv-neon-stuck/u); assert.match(rep, /no landing for \d+ h while working/u); assert.doesNotMatch(rep, /conv-subagent|conv-gemini-self/u);
  const selfRep = await facts(['--self', '--no-record'], env);
  assert.match(selfRep, /conv-gemini-self/u); assert.doesNotMatch(selfRep, /conv-neon-stuck/u);
  const tail = transcript(['conv-neon-stuck', '--last', '2'], env);
  assert.match(tail, /tools: read_file, run_command/u); assert.match(tail, /compacted/u);
});

test('due --hook flags >=3 unlogged delegate_task review rounds while ignoring Delegated task wakeups and resetting on real owner messages', async () => {
  const home = makeTemp('doctor-unlogged-review-'), repo = join(home, 'repo');
  gitInit(repo, 'init');
  const transcriptPath = join(home, 'transcript.jsonl');
  const reviewCall = (step, at, title) => JSON.stringify({ step_index: step, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: at, tool_calls: [{ name: 'call_mcp_tool', args: { ToolName: 'delegate_task', Arguments: JSON.stringify({ role: 'review', title }) } }] });
  const wake = (step, at, id) => JSON.stringify({ step_index: step, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: at, content: `<USER_REQUEST>\nDelegated task node:delegated-task:${id} [completed]:\nNEEDS FIX\n</USER_REQUEST>` });
  const baseLines = [
    JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-08T16:00:00Z', content: '<USER_REQUEST>\nok go\n</USER_REQUEST>' }),
    reviewCall(1, '2026-12-08T16:10:00Z', 'Round 1'), wake(2, '2026-12-08T16:15:00Z', 'r1'),
    reviewCall(3, '2026-12-08T16:20:00Z', 'Round 2'), wake(4, '2026-12-08T16:25:00Z', 'r2'),
  ];
  const env = { HOME: home, PSTACK_DOCTOR_HOME: join(home, 'doctor') };
  const payload = JSON.stringify({ hookEventName: 'AfterAgent', transcriptPath, cwd: repo, fullyIdle: true });

  writeFileSync(transcriptPath, `${baseLines.join('\n')}\n`);
  assert.deepEqual(JSON.parse(await due(['--hook'], env, payload)), {});

  writeFileSync(transcriptPath, `${[...baseLines, reviewCall(5, '2026-12-08T16:30:00Z', 'Round 3')].join('\n')}\n`);
  const blocked = JSON.parse(await due(['--hook'], env, payload));
  assert.equal(blocked.decision, 'continue');
  assert.match(blocked.reason, /3 unlogged delegate_task review rounds/u);

  for (const resetLine of [
    JSON.stringify({ step_index: 6, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-08T16:40:00Z', content: '<USER_REQUEST>\nkeep going\n</USER_REQUEST>' }),
    JSON.stringify({ step_index: 6, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', created_at: '2026-12-08T16:35:00Z', content: 'Landed 1234abc on origin/main: feat: step 1' }),
  ]) {
    writeFileSync(transcriptPath, `${[...baseLines, reviewCall(5, '2026-12-08T16:30:00Z', 'Round 3'), resetLine, reviewCall(7, '2026-12-08T16:45:00Z', 'Round 4')].join('\n')}\n`);
    assert.deepEqual(JSON.parse(await due(['--hook'], env, payload)), {});
  }

  const plansDir = join(repo, 'docs', 'plans');
  mkdirSync(plansDir, { recursive: true });
  writeFileSync(join(plansDir, 'a.decisions.tsv'), `2026-12-08T16:12:00Z\tpanel\tseats opus, astra on the diff round\twhy\tevidence\t1 critical\n`);
  writeFileSync(transcriptPath, `${[...baseLines, JSON.stringify({ step_index: 5, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-12-08T16:12:00Z', tool_calls: [{ name: 'run_command', args: { CommandLine: JSON.stringify('cat row.tsv >> docs/plans/a.decisions.tsv') } }] }), JSON.stringify({ step_index: 6, source: 'MODEL', type: 'GENERIC', created_at: '2026-12-08T16:12:01Z', content: 'Appended a row to docs/plans/a.decisions.tsv.' }), reviewCall(7, '2026-12-08T16:30:00Z', 'Round 3')].join('\n')}\n`);
  const loggedBlocked = JSON.parse(await due(['--hook'], env, payload));
  assert.equal(loggedBlocked.decision, 'continue');
  assert.match(loggedBlocked.reason, /3 delegate_task review rounds ran since the last owner message or landing \(latest at 2026-12-08T16:30\), past the 2-round panel cap/u);
});

test('firstTimestamp and agySessions detach regex slices so large transcript corpora stay within tight V8 heap limits', () => {
  const home = makeTemp('doctor-mem-'), brain = join(home, '.gemini', 'antigravity', 'brain');
  mkdirSync(brain, { recursive: true });
  const pad = 'x'.repeat(240_000), sharedTranscript = join(home, 'shared-transcript.jsonl');
  writeFileSync(sharedTranscript, [
    JSON.stringify({ step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: `Command Working Directory: ${home}/repo\n${pad.slice(0, 12_000)}` }),
    JSON.stringify({ step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-01T00:01:00Z', content: '<USER_REQUEST>\ninspect memory retention\n</USER_REQUEST>' }),
    JSON.stringify({ step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-12-01T00:02:00Z', response: pad }),
  ].join('\n') + '\n');
  for (let i = 0; i < 400; i += 1) {
    const logs = join(brain, `conv-${i}`, '.system_generated', 'logs');
    mkdirSync(logs, { recursive: true });
    symlinkSync(sharedTranscript, join(logs, 'transcript.jsonl'));
  }
  const probe = `import { agySessions, firstTimestamp } from ${JSON.stringify(new URL('./doctor-transcript.mjs', import.meta.url).href)};const s=agySessions({HOME:${JSON.stringify(home)}},Date.now()).map(x=>({id:x.sessionId,cwd:x.cwd,title:x.title,start:firstTimestamp(x.transcript)}));console.log(JSON.stringify({count:s.length,sample:s[0]}));`;
  const res = spawnSync(process.execPath, ['--max-old-space-size=64', '--input-type=module', '-e', probe], { encoding: 'utf8' });
  assert.equal(res.status, 0, `expected exit 0 under 64 MiB heap cap, got status=${res.status} signal=${res.signal} stderr=${res.stderr}`);
  const out = JSON.parse(res.stdout);
  assert.equal(out.count, 400);
  assert.equal(out.sample.start, '2026-12-01T00:01:00Z');
  assert.equal(out.sample.cwd, `${home}/repo`);
});

test('agySessions skips stale transcripts past maxIdleHours while transcript lookup finds them directly', async () => {
  const { utimesSync } = await import('node:fs');
  const { agySessions } = await import('./doctor-transcript.mjs');
  const home = makeTemp('doctor-stale-'), brain = join(home, '.gemini', 'antigravity', 'brain');
  const freshDir = join(brain, 'conv-fresh', '.system_generated', 'logs');
  const staleDir = join(brain, 'conv-stale', '.system_generated', 'logs');
  mkdirSync(freshDir, { recursive: true });
  mkdirSync(staleDir, { recursive: true });
  const freshFile = join(freshDir, 'transcript.jsonl');
  const staleFile = join(staleDir, 'transcript.jsonl');
  writeFileSync(freshFile, `${JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: iso(1), content: '<USER_REQUEST>\nfresh work\n</USER_REQUEST>' })}\n`);
  writeFileSync(staleFile, `${JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: iso(200), content: '<USER_REQUEST>\nstale work\n</USER_REQUEST>' })}\n`);
  const oldSec = (Date.now() - 10 * 86_400_000) / 1000;
  utimesSync(staleFile, oldSec, oldSec);
  const env = { HOME: home, PSTACK_PULSE_HOME: join(home, 'no-pulse') };
  const found = agySessions(env, Date.now());
  assert.deepEqual(found.map((s) => s.sessionId), ['conv-fresh']);
  const staleTail = transcript(['conv-stale', '--last', '5'], env);
  assert.match(staleTail, /user: stale work/u);

  const repo = join(home, 'self-repo');
  gitInit(repo, 'init');
  writeFileSync(join(repo, 'a.txt'), 'clean\n');
  execFileSync('git', ['-C', repo, 'add', 'a.txt']);
  execFileSync('git', ['-C', repo, '-c', 'user.email=d@e.com', '-c', 'user.name=d', 'commit', '-q', '-m', 'add a']);
  writeFileSync(join(repo, 'a.txt'), 'modified\n');
  const selfDir = join(brain, 'conv-self-meta', '.system_generated', 'logs');
  mkdirSync(selfDir, { recursive: true });
  writeFileSync(join(selfDir, 'transcript.jsonl'), [
    JSON.stringify({ step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', created_at: iso(2), content: `Command Working Directory: ${repo}` }),
    JSON.stringify({ step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: iso(1), content: '<USER_REQUEST>\ncheck self cwd\n</USER_REQUEST>' }),
  ].join('\n') + '\n');
  const selfFacts = JSON.parse(await facts(['--self', '--json', '--no-record'], { ...env, PSTACK_DOCTOR_HOME: join(home, 'doctor'), ANTIGRAVITY_CONVERSATION_ID: 'conv-self-meta' }));
  assert.equal(selfFacts.length, 1);
  assert.equal(selfFacts[0].cwd, repo);
  assert.equal(selfFacts[0].title, 'check self cwd');
  assert.equal(selfFacts[0].dirty, 1);
});
