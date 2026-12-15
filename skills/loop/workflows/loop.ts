import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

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

function resolveModel(m: typeof ModelSchema.Type | undefined, effort: 'high' | 'xhigh') {
  const base = m ?? {
    instanceId: 'auto',
    model: 'gemini-4-neon',
    options: [{ id: 'thought_level', value: effort }],
  };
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

async function waitForActiveWorktreeJobs(cwd: string, maxWaitMs = 15 * 60_000): Promise<void> {
  const target = (() => { try { return realpathSync(cwd); } catch { return resolve(cwd); } })();
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const pg = await execAsync('pgrep', ['-f', 'pstack/land\\.mjs|pnpm check|vitest|playwright'], undefined, 10_000);
    const pids = pg.exitCode === 0 ? pg.stdout.trim().split(/\s+/).filter((p) => /^\d+$/.test(p)) : [];
    if (pids.length === 0) return;
    const ls = await execAsync('lsof', ['-a', '-p', pids.join(','), '-d', 'cwd', '-Fn'], undefined, 10_000);
    const matched = ls.exitCode === 0 && ls.stdout.split('\n').some((line) => {
      if (!line.startsWith('n')) return false;
      const p = (() => { try { return realpathSync(line.slice(1).trim()); } catch { return resolve(line.slice(1).trim()); } })();
      return p === target || p.startsWith(`${target}/`);
    });
    if (!matched) return;
    await new Promise((r) => setTimeout(r, 15_000));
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

      yield* step(`wait-bg-${iter}`, { returns: Schema.Void }, Effect.tryPromise(() => waitForActiveWorktreeJobs(worktreePath)));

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
