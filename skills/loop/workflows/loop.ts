import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, resolve } from 'node:path';

const { workflow, step, agent, title, tags } = T3;

const ModelOptionSchema = Schema.Struct({
  id: Schema.String,
  value: Schema.Union([Schema.String, Schema.Boolean]),
});

const ModelSchema = Schema.Struct({
  instanceId: Schema.String,
  model: Schema.String,
  options: Schema.optional(Schema.Array(ModelOptionSchema)),
});

const PayloadSchema = Schema.Struct({
  goal: Schema.String,
  project: Schema.String,
  slug: Schema.optional(Schema.String),
  baseRef: Schema.optional(Schema.String),
  branch: Schema.optional(Schema.String),
  worktreePath: Schema.optional(Schema.String),
  workerThreadId: Schema.optional(Schema.String),
  runDir: Schema.optional(Schema.String),
  goalCmd: Schema.optional(Schema.String),
  maxIterations: Schema.optional(Schema.Number),
  maxChallenges: Schema.optional(Schema.Number),
  peers: Schema.optional(Schema.Array(Schema.String)),
  model: Schema.optional(ModelSchema),
  challengeModel: Schema.optional(ModelSchema),
});

const ChallengeSchema = Schema.Struct({
  done: Schema.Boolean,
  summary: Schema.String,
  findings: Schema.Array(Schema.String),
});

const ShellResultSchema = Schema.Struct({
  exitCode: Schema.Number,
  output: Schema.String,
});

const MetaSchema = Schema.Struct({
  worktreePath: Schema.String,
  branch: Schema.String,
});

type ExecOut = { exitCode: number; stdout: string; stderr: string };

function execAsync(cmd: string, args: string[], cwd?: string, timeoutMs = 60 * 60_000): Promise<ExecOut> {
  return new Promise((done) => {
    const child = spawn(cmd, args, { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done({ exitCode, stdout, stderr });
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch {}
      stderr += `\n[loop] timed out after ${Math.round(timeoutMs / 1000)}s`;
      finish(124);
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', (err) => { stderr += String(err); finish(1); });
    child.on('close', (code) => finish(code ?? 1));
  });
}

function runShell(cmd: string, cwd: string): Promise<{ exitCode: number; output: string }> {
  return execAsync('/bin/zsh', ['-lc', cmd], cwd).then((r) => {
    const combined = [r.stdout.trim(), r.stderr.trim()].filter(Boolean).join('\n');
    return { exitCode: r.exitCode, output: combined.slice(-6000) };
  });
}

function slugify(input: string): string {
  return input.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'goal';
}

function resolveActiveAntigravityInstanceId(fallback = 'antigravity'): string {
  try {
    const home = process.env.T3CODE_HOME || resolve(homedir(), '.t3');
    const cooldownPath = resolve(home, 'userdata', 'antigravity-quota-state.json');
    const settingsPath = resolve(home, 'userdata', 'settings.json');
    const settings = existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, 'utf8')) : {};
    const cooldown = existsSync(cooldownPath) ? JSON.parse(readFileSync(cooldownPath, 'utf8')) : {};
    const now = Date.now();
    const cooling = new Set<string>();
    for (const [id, entry] of Object.entries((cooldown?.instances ?? {}) as Record<string, { resetAtMs?: number }>)) {
      if (typeof entry?.resetAtMs === 'number' && entry.resetAtMs > now) cooling.add(id);
    }
    const rawInstances = (settings?.providerInstances ?? {}) as Record<string, { driver?: string; enabled?: boolean }>;
    const instances = Object.entries(rawInstances)
      .filter(([, cfg]) => cfg?.driver === 'antigravity' && cfg.enabled !== false)
      .map(([id]) => id);
    const active = typeof cooldown?.activeInstanceId === 'string' ? cooldown.activeInstanceId : null;
    if (active && instances.includes(active) && !cooling.has(active)) return active;
    const def = typeof settings?.defaultModelSelection?.instanceId === 'string' ? settings.defaultModelSelection.instanceId : null;
    if (def && instances.includes(def) && !cooling.has(def)) return def;
    const ready = instances.find((id) => !cooling.has(id));
    if (ready) return ready;
    return def ?? instances[0] ?? fallback;
  } catch {
    return fallback;
  }
}

const CODEX_OVER_HIGH = new Set(['xhigh', 'max', 'ultra', 'persistent']);

function resolveModel(m: typeof ModelSchema.Type | undefined, effort: 'high' | 'xhigh') {
  const base = m ?? {
    instanceId: 'auto',
    model: 'gemini-4-neon',
    options: [{ id: 'thought_level', value: effort }],
  };
  if (base.instanceId === 'codex' || base.model.startsWith('gpt-')) {
    const options = base.options?.map((o) =>
      o.id === 'reasoningEffort' && typeof o.value === 'string' && CODEX_OVER_HIGH.has(o.value)
        ? { ...o, value: 'high' }
        : o
    );
    return options ? { ...base, options } : base;
  }
  if (base.instanceId === 'auto' || base.model.startsWith('gemini-')) {
    return { ...base, instanceId: resolveActiveAntigravityInstanceId(base.instanceId === 'auto' ? 'antigravity' : base.instanceId) };
  }
  return base;
}

function readMaxIterations(runDir: string, current: number): number {
  const p = resolve(runDir, 'max-iterations');
  if (!existsSync(p)) return current;
  const n = Number.parseInt(readFileSync(p, 'utf8').trim(), 10);
  return Number.isSafeInteger(n) && n > current ? n : current;
}

type ProcRow = {
  pid: number;
  ppid: number;
  stat: string;
  command: string;
};

type WorktreeProbe = () => Promise<{
  cwds: Map<number, string>;
  procs: ProcRow[];
}>;

export type WaitForJobsOptions = {
  goalCmd?: string;
  maxWaitMs?: number;
  pollMs?: number;
  quietConfirmMs?: number;
  selfPid?: number;
  probe?: WorktreeProbe;
};

const GENERIC_BINS = new Set([
  'node',
  'bun',
  'deno',
  'pnpm',
  'npm',
  'yarn',
  'npx',
  'tsx',
  'ts-node',
  'sh',
  'bash',
  'zsh',
  'env',
  'python',
  'python3',
  'ruby',
  'perl',
  'time',
  'timeout',
]);

const GENERIC_SCRIPTS = new Set(['dev', 'start', 'serve', 'watch']);

const EXCLUDED_PROCESS_PATTERNS = [
  /\bT3 Code\b/,
  /(?:^|[\s/])(?:playwright-mcp|@playwright\/mcp|StudioMCP|sentry-mcp|node_repl)(?:@[^\s]+)?(?:\s|$)/i,
  /(?:^|[\s/])browse\s+(?:mcp|serve)(?:\s|$)/,
  /agent-device\/dist\/src\/daemon\.js(?:\s|$)/,
  /next\/dist\/telemetry\/detached-flush\.js(?:\s|$)/,
  /(?:^|[\s/])esbuild(?:\.exe)?\s+--service(?:\s|$)/,
  /(?:^|[\s/])(?:next(?:\.js)?\s+dev|next-server|wrangler\s+dev|vite(?:\.js)?\s+dev|scripts\/serve\.mjs)(?:\s|$)/,
];

function isAgentHarnessCommand(command: string): boolean {
  const tokens = command.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return false;
  let binIdx = 0;
  if (/(?:^|\/)(?:env|sh|bash|zsh|node|bun)$/.test(tokens[0]) && tokens.length > 1) binIdx = 1;
  const bin = basename(tokens[binIdx]).toLowerCase();
  return bin === 'agy' || bin === 'claude' || bin === 'codex' || bin === 'opencode';
}

const ACTIVE_JOB_PATTERNS = [
  /pstack\/land\.mjs(?:\s|$)/,
  /(?:^|[\s/])(?:pnpm|npm|yarn|bun)(?:\.exe)?\s+(?:(?:--(?:filter|dir|cwd)(?:=|\s+)\S+\s+|-[CF]\s+\S+\s+)*(?:run\s+)?(?:check|test|build|typecheck|lint|verify|exec|dlx)\b|x\s)/,
  /(?:^|[\s/])(?:verify|check)[-_a-z0-9.]*\.(?:[cm]?[jt]s|sh|py)(?:\s|$)/i,
  /(?:^|[\s/])(?:vitest|playwright|jest|mocha|pytest|tsc|tsgo|tsup|tsdown|webpack|rollup|rsbuild|swc)(?:\.exe|\.m?js)?(?:\s|$)/,
  /(?:^|[\s/])(?:next|vite)(?:\.js)?\s+build(?:\s|$)/,
  /(?:^|[\s/])turbo(?:\.exe)?(?:\s|$)/,
  /(?:^|[\s/])node(?:\.exe)?\s+(?:[^\n]*\s)?--test(?:\s|$)/,
  /(?:^|[\s/])(?:cargo\s+(?:test|build|check|clippy)|go\s+(?:test|build|vet))(?:\s|$)/,
];

function normalizeRealPath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

function isWithinPath(candidate: string, target: string): boolean {
  const norm = normalizeRealPath(candidate);
  return norm === target || norm.startsWith(`${target}/`);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function commandMentionsPath(command: string, target: string): boolean {
  if (!target || !command.includes(target)) return false;
  return new RegExp(`(?:^|[\\s"'=:,;(])${escapeRegExp(target)}(?=$|[/\\s"'=:,;)])`).test(command);
}

function isTurboDaemonCommand(command: string): boolean {
  const tokens = command.trim().split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return false;
  let binIdx = 0;
  if (/(?:^|\/)(?:env|node|bun)$/.test(tokens[0])) binIdx = 1;
  if (!tokens[binIdx] || !/(?:^|\/)turbo(?:\.exe)?$/.test(tokens[binIdx])) return false;
  const rest = tokens.slice(binIdx + 1);
  if (rest.includes('--no-daemon')) return false;
  return rest.find((arg) => !arg.startsWith('-')) === 'daemon';
}

export function parseLsofCwds(stdout: string): Map<number, string> {
  const cwds = new Map<number, string>();
  let pid = 0;
  for (const line of stdout.split('\n')) {
    if (line.startsWith('p')) {
      const parsed = Number.parseInt(line.slice(1).trim(), 10);
      pid = Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
    } else if (line.startsWith('n') && pid > 0) {
      const p = line.slice(1).trim();
      if (p) cwds.set(pid, p);
    }
  }
  return cwds;
}

export function parsePsRows(stdout: string): ProcRow[] {
  const rows: ProcRow[] = [];
  for (const line of stdout.split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/);
    if (!match) continue;
    rows.push({
      pid: Number.parseInt(match[1], 10),
      ppid: Number.parseInt(match[2], 10),
      stat: match[3],
      command: match[4],
    });
  }
  return rows;
}

export function extractGoalCmdTokens(goalCmd?: string): string[] {
  if (!goalCmd?.trim()) return [];
  const tokens = new Set<string>();
  for (const rawSeg of goalCmd.split(/&&|\|\||[;|\n]/)) {
    const words = rawSeg
      .trim()
      .split(/\s+/)
      .map((w) => w.replace(/^['"]|['"]$/g, ''))
      .filter(Boolean);
    if (words.length === 0) continue;

    for (const word of words) {
      if (word.startsWith('-')) continue;
      if (/\.(?:[cm]?[jt]s|sh|py|rb|pl)$/i.test(word)) {
        tokens.add(word);
        const base = basename(word);
        if (base) tokens.add(base);
      } else if (word.includes('/')) {
        const base = basename(word);
        if (base && !GENERIC_BINS.has(base)) {
          tokens.add(word);
          tokens.add(base);
        }
      }
    }

    for (let i = 0; i < words.length; i += 1) {
      const base = basename(words[i]);
      if ((base === 'pnpm' || base === 'npm' || base === 'yarn' || base === 'bun') && i + 1 < words.length) {
        let j = i + 1;
        while (j < words.length && words[j].startsWith('-')) {
          j += words[j].includes('=') ? 1 : 2;
        }
        if (words[j] === 'run' && j + 1 < words.length) {
          const script = words[j + 1];
          if (script && !script.startsWith('-') && !GENERIC_SCRIPTS.has(script)) {
            tokens.add(`${base} run ${script}`);
            if (/[:_-]/.test(script)) tokens.add(script);
          }
        }
      } else if ((base === 'make' || base === 'just') && i + 1 < words.length) {
        const target = words.slice(i + 1).find((w) => !w.startsWith('-') && !w.includes('='));
        if (target && !GENERIC_SCRIPTS.has(target)) tokens.add(`${base} ${target}`);
      }
    }
  }
  return [...tokens];
}

export function isActiveWorktreeJob(proc: ProcRow, goalTokens: string[] = []): boolean {
  if (proc.stat.startsWith('Z')) return false;
  const cmd = proc.command.trim();
  if (!cmd) return false;
  if (isAgentHarnessCommand(cmd) || isTurboDaemonCommand(cmd)) return false;
  if (EXCLUDED_PROCESS_PATTERNS.some((re) => re.test(cmd))) return false;
  if (
    goalTokens.some((tok) =>
      new RegExp(`(?:^|[\\s/"'=:,;(])${escapeRegExp(tok)}(?=$|[\\s"'=:,;)])`).test(cmd)
    )
  ) {
    return true;
  }
  return ACTIVE_JOB_PATTERNS.some((re) => re.test(cmd));
}

function collectSelfAndDescendants(procs: ProcRow[], selfPid: number): Set<number> {
  const skip = new Set<number>([selfPid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const proc of procs) {
      if (!skip.has(proc.pid) && skip.has(proc.ppid)) {
        skip.add(proc.pid);
        grew = true;
      }
    }
  }
  return skip;
}

export function selectActiveWorktreeJobPids(
  cwd: string,
  cwds: Map<number, string>,
  procs: ProcRow[],
  opts: { goalCmd?: string; selfPid?: number } = {}
): number[] {
  const target = normalizeRealPath(cwd);
  const rawTarget = resolve(cwd);
  const skipPids = collectSelfAndDescendants(procs, opts.selfPid ?? process.pid);
  const goalTokens = extractGoalCmdTokens(opts.goalCmd);
  const matched: number[] = [];

  for (const proc of procs) {
    if (skipPids.has(proc.pid)) continue;
    const procCwd = cwds.get(proc.pid);
    const inWorktree =
      (procCwd ? isWithinPath(procCwd, target) : false) ||
      commandMentionsPath(proc.command, target) ||
      (rawTarget !== target && commandMentionsPath(proc.command, rawTarget));
    if (!inWorktree) continue;
    if (isActiveWorktreeJob(proc, goalTokens)) {
      matched.push(proc.pid);
    }
  }
  return matched;
}

async function probeWorktreeProcesses(): Promise<{ cwds: Map<number, string>; procs: ProcRow[] }> {
  const [ls, ps] = await Promise.all([
    execAsync('lsof', ['-a', '-d', 'cwd', '-Fpn'], undefined, 10_000),
    execAsync('ps', ['-ww', '-axo', 'pid=,ppid=,stat=,command='], undefined, 10_000),
  ]);
  // Parse stdout regardless of exit code: lsof/ps can exit 1 if any unrelated PID disappears mid-scan.
  return {
    cwds: parseLsofCwds(ls.stdout),
    procs: parsePsRows(ps.stdout),
  };
}

export async function waitForActiveWorktreeJobs(
  cwd: string,
  optsOrMaxWaitMs: WaitForJobsOptions | number = {}
): Promise<void> {
  const opts: WaitForJobsOptions =
    typeof optsOrMaxWaitMs === 'number' ? { maxWaitMs: optsOrMaxWaitMs } : optsOrMaxWaitMs;
  const maxWaitMs = opts.maxWaitMs ?? 30 * 60_000;
  const pollMs = opts.pollMs ?? 5_000;
  const quietConfirmMs = opts.quietConfirmMs ?? 2_000;
  const probe = opts.probe ?? probeWorktreeProcesses;
  const deadline = Date.now() + maxWaitMs;
  let sawActive = false;

  while (Date.now() < deadline) {
    const { cwds, procs } = await probe();
    const active = selectActiveWorktreeJobPids(cwd, cwds, procs, {
      goalCmd: opts.goalCmd,
      selfPid: opts.selfPid,
    });
    if (active.length > 0) {
      sawActive = true;
      const remaining = deadline - Date.now();
      if (remaining <= 0) return;
      await new Promise((r) => setTimeout(r, Math.min(pollMs, remaining)));
      continue;
    }
    if (!sawActive) return;
    // Confirm once after an active job exits so a brief handoff between sequential steps does not slip through.
    const remaining = deadline - Date.now();
    if (remaining <= 0) return;
    await new Promise((r) => setTimeout(r, Math.min(quietConfirmMs, remaining)));
    const confirm = await probe();
    const stillActive = selectActiveWorktreeJobPids(cwd, confirm.cwds, confirm.procs, {
      goalCmd: opts.goalCmd,
      selfPid: opts.selfPid,
    });
    if (stillActive.length === 0) return;
  }
}

export default workflow(
  'loop',
  { version: 1, payload: PayloadSchema },
  Effect.fn(function* (payload: typeof PayloadSchema.Type) {
    const projectRoot = resolve(payload.project);
    const slug = payload.slug?.trim() || slugify(payload.goal);
    const baseRef = payload.baseRef?.trim() || 'origin/main';
    const branch = payload.branch?.trim() || `loop/${slug}`;
    const runDir = resolve(payload.runDir?.trim() || resolve(projectRoot, 'docs/plans/artifacts', `loop-${slug}`));
    const maxChallenges = payload.maxChallenges ?? 2;
    let maxIterations = payload.maxIterations ?? 100;
    let worktreePath = payload.worktreePath?.trim() || '';
    let workerThread = payload.workerThreadId ? { threadId: payload.workerThreadId } : undefined;
    let feedback = '';
    let challengePass = 0;

    yield* title(`🔁 Loop: ${slug}`);
    yield* tags(['loop', slug]);
    yield* step('init', { returns: Schema.Void }, Effect.sync(() => { mkdirSync(runDir, { recursive: true }); }));

    for (let iter = 1; iter <= maxIterations; iter += 1) {
      const stopNow = yield* step(`controls-${iter}`, { returns: Schema.Struct({ stop: Schema.Boolean, max: Schema.Number }) }, Effect.sync(() => ({
        stop: existsSync(resolve(runDir, 'stop-now')),
        max: readMaxIterations(runDir, maxIterations),
      })));
      maxIterations = stopNow.max;
      if (stopNow.stop) return { status: 'stopped_by_owner', iterations: iter - 1, challenges: challengePass, worktreePath };

      const brief = iter === 1
        ? [
            `Persistent goal loop (${slug}). Keep working across all phases without pausing for optional check-ins until the full goal is met and verified.`,
            `Follow pstack normally for reviews, verification, and landing.`,
            `Goal:\n${payload.goal}`,
            payload.goalCmd ? `Verification gate (must exit 0): \`${payload.goalCmd}\`` : '',
            payload.peers?.length ? `Reference peers to beat or learn from: ${payload.peers.join(', ')}` : '',
            `Commit cleanly on \`${branch}\` (and land if requested in the goal) before finishing your turn.`,
          ].filter(Boolean).join('\n\n')
        : [
            `Loop iteration ${iter}/${maxIterations}. Do not stop until the remaining issues are fixed and verified:`,
            feedback,
          ].join('\n\n');

      const turn = workerThread === undefined
        ? yield* agent(`worker-${iter}`, {
            project: projectRoot,
            brief,
            model: resolveModel(payload.model, 'high'),
            workspace: worktreePath
              ? { type: 'existing_worktree', worktreePath }
              : { type: 'worktree', baseRef, startFromOrigin: true, branch },
            runtimeMode: 'full-access',
            title: `🔁 ${slug}`,
            timeout: '4 hours',
          })
        : yield* agent(`worker-${iter}`, { thread: workerThread, brief, timeout: '4 hours' });

      if (!workerThread) workerThread = turn.thread;

      if (!worktreePath) {
        const meta = yield* step(`resolve-wt-${iter}`, { returns: MetaSchema }, Effect.tryPromise(async () => {
          const shown = await execAsync('t3', ['thread', 'show', '--json', '--messages', '1', workerThread!.threadId], projectRoot, 30_000);
          if (shown.exitCode === 0) {
            try {
              const parsed = JSON.parse(shown.stdout) as { thread?: { worktreePath?: string; branch?: string } };
              if (parsed.thread?.worktreePath) return { worktreePath: parsed.thread.worktreePath, branch: parsed.thread.branch || branch };
            } catch {}
          }
          return { worktreePath: projectRoot, branch };
        }));
        worktreePath = meta.worktreePath;
      }

      yield* step(
        `wait-bg-${iter}`,
        { returns: Schema.Void },
        Effect.tryPromise(() => waitForActiveWorktreeJobs(worktreePath, { goalCmd: payload.goalCmd }))
      );

      if (payload.goalCmd) {
        const check = yield* step(`goal-check-${iter}`, { returns: ShellResultSchema }, Effect.tryPromise(() => runShell(payload.goalCmd!, worktreePath)));
        if (check.exitCode !== 0) {
          feedback = `\`${payload.goalCmd}\` failed (exit ${check.exitCode}):\n\`\`\`\n${check.output}\n\`\`\``;
          continue;
        }
      }

      if (challengePass < maxChallenges) {
        challengePass += 1;
        const challenge = yield* agent.try(`challenge-${challengePass}`, {
          project: projectRoot,
          workspace: { type: 'existing_worktree', worktreePath },
          model: resolveModel(payload.challengeModel, 'xhigh'),
          runtimeMode: 'full-access',
          title: `🔍 loop-check ${slug} #${challengePass}`,
          returns: ChallengeSchema,
          timeout: '20 minutes',
          brief: [
            `Fresh-eye finish-line check (#${challengePass}/${maxChallenges}) for goal:\n${payload.goal}`,
            payload.peers?.length ? `External references to check against: ${payload.peers.join(', ')}` : '',
            `Inspect \`git status\`, \`git diff ${baseRef}...HEAD\`, and real touched artifacts. Answer ruthlessly:`,
            `1. Nothing forgot? Any missed goal requirement, edge case, half-wired UI/CLI, or unverified live surface?`,
            `2. Is this actually best? Any dirty bridges, defensive compat shims, 2x local optimum, or stronger trick missed from top prior art?`,
            `3. Real proof? Confirm real verification ran and zero slop or uncommitted debt remains.`,
            `Return done=true only when nothing concrete remains; otherwise return done=false with file:line findings (no style nits).`,
          ].filter(Boolean).join('\n\n'),
        });
        if (challenge.outcome === 'done' && !challenge.value.done && challenge.value.findings.length > 0) {
          yield* step(`save-challenge-${challengePass}`, { returns: Schema.Void }, Effect.sync(() => {
            writeFileSync(resolve(runDir, `challenge-${challengePass}.json`), `${JSON.stringify(challenge.value, null, 2)}\n`);
          }));
          feedback = `Finish-line check #${challengePass} found concrete gaps (${challenge.value.summary}):\n${challenge.value.findings.map((f, i) => `${i + 1}. ${f}`).join('\n')}`;
          continue;
        }
      }

      return { status: 'goal_met', iterations: iter, challenges: challengePass, worktreePath };
    }

    return { status: 'max_iterations_reached', iterations: maxIterations, challenges: challengePass, worktreePath };
  })
);
