import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { realPs } from './test-ps.mjs';
import { sandbox } from './test-sandbox.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const HELPERS = join(HERE, '../assets/pstack');

test('cross routes between Claude and Codex, enforces read-only/maxEffort/--bypass/--reach/retired/help flags, and streams >64KB replies', () => {
  const { dir, home } = sandbox();
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\n[ -n "$FAIL_CLAUDE" ] && { echo "You\'ve hit your weekly limit"; exit 1; }\necho "claude: $*"\n', { mode: 0o755 });
  writeFileSync(
    join(bin, 'codex'),
    '#!/bin/sh\nargs="$*"\nwhile [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2 ;; *) last="$1"; shift ;; esac; done\nif [ -n "$BIG_CODEX" ]; then head -c 100000 /dev/zero | tr "\\000" a > "$out"; else printf "%s\\ncwd=%s\\nprofile=%s\\nro=%s\\n" "$args" "$PWD" "$CODEX_PERMISSION_PROFILE" "${PSTACK_READ_ONLY:-unset}" > "$out"; fi\n',
    { mode: 0o755 },
  );
  const run = (args, extraEnv = {}) =>
    spawnSync(process.execPath, [join(HELPERS, 'cross.mjs'), ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, CLAUDECODE: '', ...extraEnv },
    });

  // Prompt file routing both directions + dash-prefixed prompt.
  writeFileSync(join(dir, 'brief.md'), 'Review docs/plans/x.md for gaps.');
  assert.match(run(['--prompt-file', join(dir, 'brief.md')], { CLAUDECODE: '1' }).stdout, /--sandbox read-only .*Review docs\/plans\/x\.md/);
  const fromCodex = run(['--prompt-file', join(dir, 'brief.md')]);
  assert.equal(fromCodex.stdout.trim().replace(/--session-id [\da-f-]{36} /u, ''), 'claude: -p --model opus --settings {"disableAllHooks":true} --permission-mode plan -- Review docs/plans/x.md for gaps.');
  assert.match(fromCodex.stderr, /^seat: opus @default$/mu);
  assert.match(run(['--to', 'claude', '--help me review']).stdout.trim(), /-- --help me review$/);

  // >64KB reply intact + stdout failure reporting.
  assert.equal(run(['--to', 'codex', 'review it'], { BIG_CODEX: '1' }).stdout.trim().length, 100000);
  const claudeFail = run(['--to', 'claude', 'review it'], { FAIL_CLAUDE: '1' });
  assert.equal(claudeFail.status, 1);
  assert.match(claudeFail.stderr, /^exit 1: You've hit your weekly limit$/mu);

  // Effort cap from .agents/pstack.json: Codex defaults to @high, honors explicit --effort up to maxEffort.
  mkdirSync(join(dir, '.agents'));
  writeFileSync(join(dir, '.agents/pstack.json'), JSON.stringify({ maxEffort: 'xhigh' }));
  assert.match(run(['--to', 'codex', '--model', 'gpt-6.1-sol', '--effort', 'xhigh', 'review it']).stdout, /-c model_reasoning_effort=xhigh /);
  assert.match(run(['--to', 'codex', '--model', 'gpt-6.1-sol', '--effort', 'max', 'review it']).stdout, /-c model_reasoning_effort=xhigh /);
  assert.match(run(['--to', 'codex', '--model', 'gpt-6.1-sol', 'review it']).stdout, /-c model_reasoning_effort=high /);

  // --bypass and --reach lanes + mutually exclusive / retired / unknown flags.
  const worker = run(['--to', 'codex', '--bypass', 'research it'], { PSTACK_READ_ONLY: '1' });
  assert.equal(worker.status, 0, worker.stderr);
  assert.match(worker.stdout, /^exec -m gpt-6\.3-astra -c model_reasoning_effort=high --dangerously-bypass-approvals-and-sandbox /u);
  assert.match(worker.stdout, /^ro=unset$/mu);

  const reach = run(['--to', 'codex', '--reach', '--model', 'gpt-6-astra', 'review it'], { CODEX_PERMISSION_PROFILE: ':danger-full-access' });
  assert.equal(reach.status, 0, reach.stderr);
  assert.match(reach.stdout, /--sandbox workspace-write -c sandbox_workspace_write\.network_access=true/);
  assert.match(reach.stdout, /^cwd=\S*pstack-reach-\S+$/mu);
  assert.match(reach.stdout, /^profile=$/mu);

  assert.equal(run(['--help']).status, 0);
  for (const bad of [['--to', 'claude', '--bypass', 'x'], ['--to', 'codex', '--reach', '--bypass', 'x'], ['--to', 'codex', '--write', 'x'], ['--to', 'codex', '--resume', 't-1', 'x'], ['--to', 'claude', '--modle', 'x'], ['--to', 'claude', '--prompt', 'a', 'b']]) {
    assert.equal(run(bad).status, 2, bad.join(' '));
  }
});

test('cross and seats support unmodified headless agy and handle Claude/Codex refusals and fallbacks', () => {
  const { dir, home } = sandbox();
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\necho "claude: $*"\n', { mode: 0o755 });
  writeFileSync(join(bin, 'agy'), '#!/bin/sh\n[ -n "$FAIL_AGY" ] && { echo "Individual quota reached" >&2; exit 1; }\necho "agy: $*"\n', { mode: 0o755 });
  const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, CLAUDECODE: '1', GH_TOKEN: 'secret' };

  // cross.mjs runs unmodified headless agy with plan mode, effort, and --add-dir.
  const agyCross = spawnSync(process.execPath, [join(HELPERS, 'cross.mjs'), '--to', 'agy', '--effort', 'high', 'review it'], { cwd: dir, encoding: 'utf8', env });
  assert.equal(agyCross.status, 0, agyCross.stderr);
  assert.equal(agyCross.stdout.trim(), 'agy: --mode plan --model gemini-4-neon --effort high --print=review it');
  assert.match(agyCross.stderr, /^seat: gemini-4-neon @high$/mu);
});

test('cross enforces idle watchdog, timeout kill, exit code with lingering child, SIGTERM cleanup, and orphan process reaping', async (t) => {
  realPs(t);
  const { dir, home } = sandbox();
  const bin = join(dir, 'bin');
  const temp = join(dir, 'temp');
  mkdirSync(bin);
  mkdirSync(temp);
  const env = { ...process.env, HOME: home, TMPDIR: temp, PATH: `${bin}:${process.env.PATH}`, CLAUDECODE: '' };

  // Idle watchdog stops silent runtime and allows active stdout/transcript runtime.
  const drive = join(dir, 'drive.mjs');
  const ask = (runtime, script) => {
    writeFileSync(join(bin, runtime), script, { mode: 0o755 });
    writeFileSync(drive, `import { ask } from ${JSON.stringify(pathToFileURL(join(HELPERS, 'cross.mjs')).href)};\nconsole.log(JSON.stringify(await ask(${JSON.stringify(runtime)}, 'review it', { cwd: process.cwd(), idle: 1 })));\n`);
    const run = spawnSync(process.execPath, [drive], { cwd: dir, encoding: 'utf8', env });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout);
  };
  assert.match(ask('codex', '#!/bin/sh\nsleep 30\n').text, /^no sign of work for 1 seconds: /u);
  assert.deepEqual(
    ask('codex', '#!/bin/sh\nwhile [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2 ;; *) shift ;; esac; done\nfor i in 1 2 3 4; do echo step >&2; sleep 0.35; done\necho worked > "$out"\n'),
    { runtime: 'codex', ok: true, text: 'worked', seat: 'gpt-6.3-astra @default' },
  );

  // Timeout kills a stubborn runtime that traps TERM (and ignores a late answer written on TERM).
  writeFileSync(join(bin, 'codex'), '#!/bin/sh\nwhile [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2 ;; *) shift ;; esac; done\ntrap \'echo late > "$out"; exit 0\' TERM\nsleep 30 &\nwait\n', { mode: 0o755 });
  const late = spawnSync(process.execPath, [join(HELPERS, 'cross.mjs'), '--to', 'codex', '--timeout', '1', 'review it'], { cwd: dir, encoding: 'utf8', env });
  assert.equal(late.status, 1);
  assert.match(late.stderr, /^no answer within 1 seconds: /mu);

  // Runtime that fails before deadline keeps exit code even if child holds pipes.
  writeFileSync(join(bin, 'codex'), '#!/bin/sh\nsleep 30 &\necho own failure >&2\nexit 7\n', { mode: 0o755 });
  const failed = spawnSync(process.execPath, [join(HELPERS, 'cross.mjs'), '--to', 'codex', '--timeout', '1', 'review it'], { cwd: dir, encoding: 'utf8', env });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /^exit 7: own failure$/mu);

  // Completed run reaps detached & attached orphan descendants and removes temp dirs.
  const idleScript = join(dir, 'idle.mjs');
  const pidFile = join(dir, 'left.pids');
  writeFileSync(idleScript, 'setTimeout(() => {}, 30000);\n');
  writeFileSync(
    join(bin, 'codex'),
    `#!/usr/bin/env node
const { spawn } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
const left = [false, true].map((detached) => spawn(process.execPath, [${JSON.stringify(idleScript)}], { detached, stdio: 'ignore' }));
for (const child of left) child.unref();
writeFileSync(${JSON.stringify(pidFile)}, left.map((c) => c.pid).join(' '));
writeFileSync(args[args.indexOf('-o') + 1], 'No findings.');
`,
    { mode: 0o755 },
  );
  const done = spawnSync(process.execPath, [join(HELPERS, 'cross.mjs'), '--to', 'codex', '--reach', 'review it'], { cwd: dir, encoding: 'utf8', env });
  assert.equal(done.status, 0, done.stderr);
  assert.equal(done.stdout.trim(), 'No findings.');
  for (const pid of readFileSync(pidFile, 'utf8').split(' ').map(Number)) assert.throws(() => process.kill(pid, 0), /ESRCH/);
  assert.deepEqual(readdirSync(temp), []);

  // SIGTERM on cross.mjs kills a runtime that ignores SIGTERM and cleans temp dirs.
  const codexPid = join(dir, 'codex.pid');
  writeFileSync(join(bin, 'codex'), `#!/bin/sh\ntrap '' TERM\necho $$ > ${codexPid}\nwhile :; do sleep 1; done\n`, { mode: 0o755 });
  const child = spawn(process.execPath, [join(HELPERS, 'cross.mjs'), '--to', 'codex', '--reach', 'review it'], { cwd: dir, env });
  const deadline = Date.now() + 10000;
  while (!existsSync(codexPid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  const pid = Number(readFileSync(codexPid, 'utf8'));
  child.kill('SIGTERM');
  await new Promise((r) => child.on('exit', r));
  await new Promise((r) => setTimeout(r, 300));
  assert.throws(() => process.kill(pid, 0), /ESRCH/);
  assert.deepEqual(readdirSync(temp), []);
});

test('cross rejects retired gemini-api runtime', async () => {
  const { dir, home } = sandbox();
  const baseEnv = { ...process.env, HOME: home, CLAUDECODE: '' };
  const execFileAsync = promisify(execFile);
  const runAsync = async (script, args, env = baseEnv) => {
    try {
      const { stdout, stderr } = await execFileAsync(process.execPath, [join(HELPERS, script), ...args], { cwd: dir, encoding: 'utf8', env });
      return { status: 0, stdout, stderr };
    } catch (error) {
      return { status: error.code ?? 1, stdout: error.stdout ?? '', stderr: error.stderr ?? '' };
    }
  };

  assert.equal((await runAsync('cross.mjs', ['--to', 'gemini-api', '--effort', 'high', 'check'])).status, 2);
});
