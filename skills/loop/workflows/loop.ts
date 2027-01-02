import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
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
  scoreCmd: Schema.optional(Schema.String),
  scoreDirection: Schema.optional(Schema.String),
  scoreTarget: Schema.optional(Schema.Number),
  minImprovementPct: Schema.optional(Schema.Number),
  plateauRounds: Schema.optional(Schema.Number),
  pruneWorktreeOnExit: Schema.optional(Schema.Boolean),
  maxIterations: Schema.optional(Schema.Number),
  maxChallenges: Schema.optional(Schema.Number),
  peers: Schema.optional(Schema.Array(Schema.String)),
  model: Schema.optional(ModelSchema),
  planEachRound: Schema.optional(Schema.Boolean),
  planModel: Schema.optional(ModelSchema),
  challengeModel: Schema.optional(ModelSchema),
});

const PlanSchema = Schema.Struct({
  done: Schema.Boolean,
  summary: Schema.String,
  plan: Schema.String,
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

function readJsonFileSafe<T>(filePath: string): T | null {
  try {
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

export type AntigravityPoolOptions = {
  homeDir?: string;
  t3Home?: string;
  nowMs?: number;
};

export function loadAntigravityPool(opts: AntigravityPoolOptions = {}): {
  activeInstanceId: string | null;
  coolingDown: Set<string>;
  defaultInstanceId: string | null;
  enabledIds: Set<string>;
  manualOnly: Set<string>;
  orderedEnabled: Array<{ displayName: string; instanceId: string }>;
} {
  const home = opts.homeDir || homedir();
  const t3Home = opts.t3Home || process.env.T3CODE_HOME || resolve(home, '.t3');
  const settings = readJsonFileSafe<{
    defaultModelSelection?: { instanceId?: string };
    providerInstances?: Record<
      string,
      { displayName?: string; driver?: string; enabled?: boolean; provider?: string }
    >;
  }>(resolve(t3Home, 'userdata', 'settings.json'));
  const cooldownState = readJsonFileSafe<{
    activeInstanceId?: string;
    cooldowns?: Record<string, { untilMs?: number }>;
  }>(resolve(home, 'Library', 'Caches', 'zstack', 'aswap-cooldowns.json'));
  const config = readJsonFileSafe<{ manualOnly?: string[] }>(
    resolve(home, 'Library', 'Caches', 'zstack', 'aswap-config.json')
  );

  const nowMs = opts.nowMs ?? Date.now();
  const coolingDown = new Set<string>();
  for (const [id, entry] of Object.entries(cooldownState?.cooldowns ?? {})) {
    if (typeof entry?.untilMs === 'number' && entry.untilMs > nowMs) {
      coolingDown.add(id);
    }
  }

  const manualLabels = new Set(
    (config?.manualOnly ?? [])
      .map((s) => String(s ?? '').trim().toLowerCase())
      .filter(Boolean)
  );
  const orderedEnabled: Array<{ displayName: string; instanceId: string }> = [];
  const enabledIds = new Set<string>();
  const manualOnly = new Set<string>();

  for (const [instanceId, cfg] of Object.entries(settings?.providerInstances ?? {})) {
    const driver = cfg?.driver ?? cfg?.provider ?? null;
    if (driver !== 'antigravity' || cfg?.enabled === false) continue;
    const displayName = String(cfg?.displayName ?? instanceId);
    orderedEnabled.push({ displayName, instanceId });
    enabledIds.add(instanceId);
    if (
      manualLabels.has(instanceId.toLowerCase()) ||
      manualLabels.has(displayName.toLowerCase())
    ) {
      manualOnly.add(instanceId);
    }
  }

  const rawDefault = settings?.defaultModelSelection?.instanceId?.trim() || null;
  const defaultInstanceId = rawDefault && enabledIds.has(rawDefault) ? rawDefault : null;
  const rawActive = cooldownState?.activeInstanceId?.trim() || null;
  const activeInstanceId = rawActive && enabledIds.has(rawActive) ? rawActive : null;

  return {
    activeInstanceId,
    coolingDown,
    defaultInstanceId,
    enabledIds,
    manualOnly,
    orderedEnabled,
  };
}

export function resolveActiveAntigravityInstanceId(
  fallback = 'antigravity',
  opts: AntigravityPoolOptions = {}
): string {
  try {
    const pool = loadAntigravityPool(opts);
    const readyAuto = pool.orderedEnabled.filter(
      (inst) => !pool.manualOnly.has(inst.instanceId) && !pool.coolingDown.has(inst.instanceId)
    );
    const readyManual = pool.orderedEnabled.filter(
      (inst) => pool.manualOnly.has(inst.instanceId) && !pool.coolingDown.has(inst.instanceId)
    );

    if (
      pool.activeInstanceId &&
      readyAuto.some((inst) => inst.instanceId === pool.activeInstanceId)
    ) {
      return pool.activeInstanceId;
    }
    if (
      pool.defaultInstanceId &&
      readyAuto.some((inst) => inst.instanceId === pool.defaultInstanceId)
    ) {
      return pool.defaultInstanceId;
    }
    if (readyAuto.length > 0) return readyAuto[0].instanceId;

    if (
      pool.activeInstanceId &&
      readyManual.some((inst) => inst.instanceId === pool.activeInstanceId)
    ) {
      return pool.activeInstanceId;
    }
    if (
      pool.defaultInstanceId &&
      readyManual.some((inst) => inst.instanceId === pool.defaultInstanceId)
    ) {
      return pool.defaultInstanceId;
    }
    if (readyManual.length > 0) return readyManual[0].instanceId;

    if (pool.defaultInstanceId) return pool.defaultInstanceId;
    if (pool.orderedEnabled.length > 0) return pool.orderedEnabled[0].instanceId;
    return fallback;
  } catch {
    return fallback;
  }
}

const CODEX_OVER_HIGH = new Set(['xhigh', 'max', 'ultra', 'persistent']);

export function resolveModel(
  m: typeof ModelSchema.Type | undefined,
  effort: 'high' | 'xhigh',
  opts: AntigravityPoolOptions = {}
) {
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
  const pool = loadAntigravityPool(opts);
  const isAuto = !base.instanceId || base.instanceId === 'auto';
  const isCoolingAg =
    pool.enabledIds.has(base.instanceId) && pool.coolingDown.has(base.instanceId);
  const isUnknownGemini =
    !pool.enabledIds.has(base.instanceId) && base.model.startsWith('gemini-');
  if (isAuto || isCoolingAg || isUnknownGemini) {
    return {
      ...base,
      instanceId: resolveActiveAntigravityInstanceId(
        isAuto ? 'antigravity' : base.instanceId,
        opts
      ),
    };
  }
  return base;
}

type ExecFn = (cmd: string, args: string[], cwd?: string, timeoutMs?: number) => Promise<ExecOut>;

function sqlQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function resolveSqliteBin(): string {
  return existsSync('/usr/bin/sqlite3') ? '/usr/bin/sqlite3' : 'sqlite3';
}

export async function checkDirtyWorktree(
  cwd: string,
  execFn: ExecFn = execAsync
): Promise<{ dirty: boolean; summary: string }> {
  const pub = await execFn('git', ['status', '--porcelain'], cwd, 15_000);
  const lines = pub.exitCode === 0 ? pub.stdout.trim().split('\n').filter(Boolean) : [];
  if (existsSync(resolve(cwd, '.git-private'))) {
    const priv = await execFn(
      'git',
      ['--git-dir=.git-private', '--work-tree=.', 'status', '--porcelain'],
      cwd,
      15_000
    );
    if (priv.exitCode === 0) {
      for (const line of priv.stdout.trim().split('\n').filter(Boolean)) {
        lines.push(`[private] ${line}`);
      }
    }
  }
  return {
    dirty: lines.length > 0,
    summary: lines.slice(0, 25).join('\n'),
  };
}

export async function resolveWorktreeByBranch(
  projectRoot: string,
  branch: string,
  execFn: ExecFn = execAsync
): Promise<string | null> {
  const res = await execFn('git', ['worktree', 'list', '--porcelain'], projectRoot, 15_000);
  if (res.exitCode !== 0 || !res.stdout) return null;
  let currentPath: string | null = null;
  for (const line of res.stdout.split('\n')) {
    if (line.startsWith('worktree ')) {
      currentPath = line.slice('worktree '.length).trim();
    } else if (line.trim() === `branch refs/heads/${branch}` && currentPath) {
      return currentPath;
    } else if (line.trim() === '') {
      currentPath = null;
    }
  }
  return null;
}

export type PriorWorkflowThread = {
  threadId: string;
  providerInstanceId: string | null;
  worktreePath: string;
  branch: string | null;
  modelSelection: {
    instanceId?: string;
    model?: string;
    options?: Array<{ id: string; value: string | boolean }>;
  } | null;
};

async function querySqliteJson<T>(
  dbPath: string,
  sql: string,
  execFn: ExecFn = execAsync
): Promise<T[]> {
  if (!existsSync(dbPath)) return [];
  const res = await execFn(resolveSqliteBin(), ['-readonly', '-json', dbPath, sql], undefined, 10_000);
  if (res.exitCode !== 0 || !res.stdout.trim()) return [];
  try {
    const parsed = JSON.parse(res.stdout.trim());
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export async function isWorkflowStepCompleted(args: {
  runId?: string;
  stepName: string;
  t3Home?: string;
  execFn?: ExecFn;
}): Promise<boolean> {
  if (!args.runId) return false;
  const t3Home = args.t3Home || process.env.T3CODE_HOME || resolve(homedir(), '.t3');
  const dbPath = resolve(t3Home, 'userdata', 'statev2.sqlite');
  const rows = await querySqliteJson<{ status?: string }>(
    dbPath,
    `SELECT status FROM workflow_steps WHERE run_id = ${sqlQuote(args.runId)} AND name = ${sqlQuote(args.stepName)} LIMIT 1;`,
    args.execFn
  );
  return rows[0]?.status === 'completed';
}

export async function findWorkflowStepThread(args: {
  runId?: string;
  stepName: string;
  t3Home?: string;
  execFn?: ExecFn;
  pathExists?: (p: string) => boolean;
}): Promise<PriorWorkflowThread | null> {
  if (!args.runId) return null;
  const t3Home = args.t3Home || process.env.T3CODE_HOME || resolve(homedir(), '.t3');
  const dbPath = resolve(t3Home, 'userdata', 'statev2.sqlite');
  const pathExists = args.pathExists ?? existsSync;
  const sql = `
SELECT
  thread_id AS threadId,
  provider_instance_id AS providerInstanceId,
  json_extract(payload_json, '$.worktreePath') AS worktreePath,
  json_extract(payload_json, '$.branch') AS branch,
  json_extract(payload_json, '$.modelSelection') AS modelSelectionJson
FROM orchestration_v2_projection_threads
WHERE deleted_at IS NULL
  AND archived_at IS NULL
  AND json_valid(payload_json)
  AND json_extract(payload_json, '$.workflowRun.runId') = ${sqlQuote(args.runId)}
  AND json_extract(payload_json, '$.workflowRun.step') = ${sqlQuote(args.stepName)}
  AND json_extract(payload_json, '$.lineage.parentThreadId') IS NULL
  AND json_extract(payload_json, '$.lineage.relationshipToParent') IS NULL
  AND json_extract(payload_json, '$.lineage.workflowStep') = 1
  AND json_type(payload_json, '$.delegatedFrom') IS NOT 'object'
  AND json_extract(payload_json, '$.worktreePath') IS NOT NULL
  AND json_extract(payload_json, '$.worktreePath') <> ''
ORDER BY created_at ASC
LIMIT 5;
`;
  const rows = await querySqliteJson<{
    threadId?: string;
    providerInstanceId?: string | null;
    worktreePath?: string;
    branch?: string | null;
    modelSelectionJson?: string | null;
  }>(dbPath, sql, args.execFn);

  for (const row of rows) {
    if (!row.threadId || !row.worktreePath || !pathExists(row.worktreePath)) continue;
    let modelSelection: PriorWorkflowThread['modelSelection'] = null;
    if (typeof row.modelSelectionJson === 'string' && row.modelSelectionJson.trim()) {
      try {
        modelSelection = JSON.parse(row.modelSelectionJson);
      } catch {}
    }
    return {
      threadId: row.threadId,
      providerInstanceId: row.providerInstanceId || modelSelection?.instanceId || null,
      worktreePath: row.worktreePath,
      branch: row.branch ?? null,
      modelSelection,
    };
  }
  return null;
}

export function buildWorkerRetryBrief(branch: string, goalCmd?: string): string {
  return [
    `Continue from where your previous turn stopped in this worktree.`,
    `Inspect \`git status\` and your existing progress, finish any remaining goal work, and commit cleanly on \`${branch}\`.`,
    goalCmd ? `Verification gate (must exit 0): \`${goalCmd}\`` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export async function recoverLoopWorker(args: {
  runId?: string;
  stepName: string;
  projectRoot: string;
  branch: string;
  worktreePath?: string;
  model?: typeof ModelSchema.Type;
  homeDir?: string;
  t3Home?: string;
  nowMs?: number;
  execFn?: ExecFn;
  pathExists?: (p: string) => boolean;
}): Promise<{
  threadId: string | null;
  worktreePath: string | null;
  reconfiguredTo: string | null;
}> {
  const execFn = args.execFn ?? execAsync;
  const pathExists = args.pathExists ?? existsSync;
  const poolOpts: AntigravityPoolOptions = {
    homeDir: args.homeDir,
    t3Home: args.t3Home,
    nowMs: args.nowMs,
  };
  try {
    if (
      await isWorkflowStepCompleted({
        runId: args.runId,
        stepName: args.stepName,
        t3Home: args.t3Home,
        execFn,
      })
    ) {
      return { threadId: null, worktreePath: args.worktreePath || null, reconfiguredTo: null };
    }

    const prior = await findWorkflowStepThread({
      runId: args.runId,
      stepName: args.stepName,
      t3Home: args.t3Home,
      execFn,
      pathExists,
    });
    if (prior) {
      let reconfiguredTo: string | null = null;
      const pool = loadAntigravityPool(poolOpts);
      const currentInstance = prior.providerInstanceId;
      if (currentInstance && pool.enabledIds.has(currentInstance) && pool.coolingDown.has(currentInstance)) {
        const target = resolveActiveAntigravityInstanceId(currentInstance, poolOpts);
        if (target && target !== currentInstance && !pool.coolingDown.has(target)) {
          const fallbackModel = resolveModel(args.model, 'high', poolOpts);
          const modelSlug = prior.modelSelection?.model || fallbackModel.model;
          const options = prior.modelSelection?.options ?? fallbackModel.options ?? [];
          const configureArgs = [
            'thread',
            'configure',
            '--provider',
            target,
            '--model',
            modelSlug,
          ];
          for (const opt of options) {
            configureArgs.push('--option', `${opt.id}=${String(opt.value)}`);
          }
          configureArgs.push('--json', prior.threadId);
          const cfgRes = await execFn('t3', configureArgs, args.projectRoot, 20_000);
          if (cfgRes.exitCode === 0) {
            reconfiguredTo = target;
          }
        }
      }
      return {
        threadId: prior.threadId,
        worktreePath: prior.worktreePath,
        reconfiguredTo,
      };
    }

    if (args.worktreePath) {
      return { threadId: null, worktreePath: args.worktreePath, reconfiguredTo: null };
    }
    const existingWt = await resolveWorktreeByBranch(args.projectRoot, args.branch, execFn);
    if (existingWt && pathExists(existingWt)) {
      return { threadId: null, worktreePath: existingWt, reconfiguredTo: null };
    }
    return { threadId: null, worktreePath: null, reconfiguredTo: null };
  } catch {
    return { threadId: null, worktreePath: args.worktreePath || null, reconfiguredTo: null };
  }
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

export type ScoreDirection = 'higher' | 'lower';

export type ScoreState = {
  baseline: number | null;
  best: number | null;
  last: number | null;
  consecutiveFlatRounds: number;
  direction: ScoreDirection;
  minImprovementPct: number;
  plateauRounds: number;
  target: number | null;
};

export function normalizeScoreDirection(raw: string | undefined): ScoreDirection {
  return raw?.trim().toLowerCase() === 'higher' ? 'higher' : 'lower';
}

export function parseScoreOutput(output: string): number | null {
  const clean = output.replace(/\x1b\[[0-9;]*m/g, '');
  const lines = clean
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    const tagged = /(?:^|[\s,{])score\s*[:=]\s*(-?\d+(?:\.\d+)?)/i.exec(line);
    if (tagged) {
      const n = Number(tagged[1]);
      if (Number.isFinite(n)) return n;
    }
    if (line.startsWith('{') && line.endsWith('}')) {
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        for (const key of ['score', 'metric', 'value']) {
          const val = parsed[key];
          if (typeof val === 'number' && Number.isFinite(val)) return val;
        }
      } catch {}
    }
  }
  const tail = lines[lines.length - 1];
  if (!tail) return null;
  const nums = tail.match(/-?\d+(?:\.\d+)?/g);
  if (!nums || nums.length === 0) return null;
  const lastNum = Number(nums[nums.length - 1]);
  return Number.isFinite(lastNum) ? lastNum : null;
}

export function evaluateScoreStep(
  state: ScoreState,
  currentScore: number
): {
  nextState: ScoreState;
  improved: boolean;
  deltaPct: number | null;
  targetMet: boolean;
  plateauTriggered: boolean;
  summary: string;
} {
  const baseline = state.baseline ?? currentScore;
  const prevBest = state.best;
  let improved = false;
  let deltaPct: number | null = null;

  if (prevBest === null) {
    improved = true;
    deltaPct = 0;
  } else {
    const rawGain =
      state.direction === 'higher' ? currentScore - prevBest : prevBest - currentScore;
    if (prevBest !== 0) {
      deltaPct = (rawGain / Math.abs(prevBest)) * 100;
      improved =
        state.minImprovementPct > 0
          ? deltaPct >= state.minImprovementPct
          : rawGain > 0;
    } else {
      improved = rawGain > 0;
      deltaPct = improved ? 100 : rawGain < 0 ? -100 : 0;
    }
  }

  const best = improved ? currentScore : prevBest ?? currentScore;
  const consecutiveFlatRounds = improved ? 0 : state.consecutiveFlatRounds + 1;
  const targetMet =
    state.target === null
      ? true
      : state.direction === 'higher'
        ? currentScore >= state.target
        : currentScore <= state.target;
  const plateauTriggered =
    state.plateauRounds > 0 && consecutiveFlatRounds >= state.plateauRounds;

  const deltaLabel =
    deltaPct === null ? 'n/a' : `${deltaPct >= 0 ? '+' : ''}${deltaPct.toFixed(2)}%`;
  const summary = `score=${currentScore} (best=${best}, baseline=${baseline}, gain=${deltaLabel}, flat=${consecutiveFlatRounds}/${state.plateauRounds}${state.target !== null ? `, target=${state.target}` : ''})`;

  return {
    nextState: {
      ...state,
      baseline,
      best,
      last: currentScore,
      consecutiveFlatRounds,
    },
    improved,
    deltaPct,
    targetMet,
    plateauTriggered,
    summary,
  };
}

export type GoalFailureState = {
  consecutiveFailures: number;
  rescueUsedForStreak: boolean;
  threshold: number;
};

export function evaluateGoalFailureStep(
  state: GoalFailureState,
  passed: boolean
): { nextState: GoalFailureState; rescueTriggered: boolean } {
  if (passed) {
    return {
      nextState: { ...state, consecutiveFailures: 0, rescueUsedForStreak: false },
      rescueTriggered: false,
    };
  }
  const nextFailures = state.consecutiveFailures + 1;
  const rescueTriggered =
    state.threshold > 0 && !state.rescueUsedForStreak && nextFailures >= state.threshold;
  return {
    nextState: {
      ...state,
      consecutiveFailures: nextFailures,
      rescueUsedForStreak: state.rescueUsedForStreak || rescueTriggered,
    },
    rescueTriggered,
  };
}

export async function pruneCleanLandedWorktree(args: {
  projectRoot: string;
  worktreePath: string;
  baseRef: string;
  branch: string;
  execFn?: ExecFn;
}): Promise<{ pruned: boolean; reason: string }> {
  const execFn = args.execFn ?? execAsync;
  if (!args.worktreePath) return { pruned: false, reason: 'missing-worktree' };
  const resolvedRoot = normalizeRealPath(args.projectRoot);
  const resolvedWt = normalizeRealPath(args.worktreePath);
  if (resolvedWt === resolvedRoot) return { pruned: false, reason: 'main-checkout' };
  if (!existsSync(args.worktreePath)) return { pruned: true, reason: 'already-removed' };

  const dirty = await checkDirtyWorktree(args.worktreePath, execFn);
  if (dirty.dirty) return { pruned: false, reason: 'dirty-worktree' };

  const headRes = await execFn('git', ['rev-parse', 'HEAD'], args.worktreePath, 15_000);
  const headSha = headRes.stdout.trim();
  if (headRes.exitCode !== 0 || !headSha) return { pruned: false, reason: 'no-head' };

  const ancRes = await execFn(
    'git',
    ['merge-base', '--is-ancestor', headSha, args.baseRef],
    args.worktreePath,
    15_000
  );
  if (ancRes.exitCode !== 0) return { pruned: false, reason: 'unlanded' };

  const rmRes = await execFn(
    'git',
    ['worktree', 'remove', args.worktreePath],
    args.projectRoot,
    30_000
  );
  if (rmRes.exitCode !== 0) return { pruned: false, reason: 'worktree-remove-failed' };

  if (args.branch && args.branch !== 'main' && args.branch !== 'next') {
    await execFn('git', ['branch', '-d', args.branch], args.projectRoot, 15_000);
  }
  return { pruned: true, reason: 'pruned' };
}

function defaultBaseRef(projectRoot: string): string {
  try {
    const pstackPath = resolve(projectRoot, '.agents/pstack.json');
    if (existsSync(pstackPath)) {
      const branch = JSON.parse(readFileSync(pstackPath, 'utf8'))?.branch;
      if (typeof branch === 'string' && branch.trim()) return `origin/${branch.trim()}`;
    }
  } catch {}
  return 'origin/main';
}

function makeLoopBody() {
  return Effect.fn(function* (payload: typeof PayloadSchema.Type, run?: { readonly id?: string }) {
    const projectRoot = resolve(payload.project);
    const slug = payload.slug?.trim() || slugify(payload.goal);
    const baseRef = payload.baseRef?.trim() || defaultBaseRef(projectRoot);
    const branch = payload.branch?.trim() || `loop/${slug}`;
    const runDir = resolve(payload.runDir?.trim() || resolve(projectRoot, 'docs/plans/artifacts', `loop-${slug}`));
    const planEachRound = Boolean(payload.planEachRound);
    const maxChallenges = payload.maxChallenges ?? 2;
    let maxIterations = payload.maxIterations ?? 100;
    let worktreePath = payload.worktreePath?.trim() || '';
    let workerThread = payload.workerThreadId ? { threadId: payload.workerThreadId } : undefined;
    let feedback = '';
    let challengePass = 0;
    let scoreState: ScoreState = {
      baseline: null,
      best: null,
      last: null,
      consecutiveFlatRounds: 0,
      direction: normalizeScoreDirection(payload.scoreDirection),
      minImprovementPct: payload.minImprovementPct ?? 0,
      plateauRounds: payload.plateauRounds ?? 2,
      target: payload.scoreTarget ?? null,
    };
    let goalFailureState: GoalFailureState = {
      consecutiveFailures: 0,
      rescueUsedForStreak: false,
      threshold: payload.plateauRounds ?? 2,
    };

    const resolveWorktreeFromThread = (stepLabel: string, threadId: string) =>
      step(stepLabel, { returns: MetaSchema }, Effect.tryPromise(async () => {
        const shown = await execAsync('t3', ['thread', 'show', '--json', '--messages', '1', threadId], projectRoot, 30_000);
        if (shown.exitCode === 0) {
          try {
            const parsed = JSON.parse(shown.stdout) as { thread?: { worktreePath?: string; branch?: string } };
            if (parsed.thread?.worktreePath) return { worktreePath: parsed.thread.worktreePath, branch: parsed.thread.branch || branch };
          } catch {}
        }
        const byBranch = await resolveWorktreeByBranch(projectRoot, branch);
        if (byBranch) return { worktreePath: byBranch, branch };
        return { worktreePath: projectRoot, branch };
      }));

    yield* title(`🔁 Loop: ${slug}`);
    yield* tags(['loop', slug]);
    yield* step('init', { returns: Schema.Void }, Effect.sync(() => { mkdirSync(runDir, { recursive: true }); }));

    if (payload.scoreCmd) {
      const baseline = yield* step(
        'score-baseline',
        { returns: ShellResultSchema },
        Effect.tryPromise(() => runShell(payload.scoreCmd!, worktreePath || projectRoot))
      );
      if (baseline.exitCode === 0) {
        const parsedBase = parseScoreOutput(baseline.output);
        if (parsedBase !== null) {
          scoreState = { ...scoreState, baseline: parsedBase, best: parsedBase, last: parsedBase };
          yield* step('save-score-baseline', { returns: Schema.Void }, Effect.sync(() => {
            appendFileSync(
              resolve(runDir, 'score-history.jsonl'),
              `${JSON.stringify({ iter: 0, score: parsedBase, baseline: parsedBase, best: parsedBase, at: new Date().toISOString() })}\n`
            );
          }));
        }
      }
    }

    for (let iter = 1; iter <= maxIterations; iter += 1) {
      const stopNow = yield* step(`controls-${iter}`, { returns: Schema.Struct({ stop: Schema.Boolean, max: Schema.Number }) }, Effect.sync(() => ({
        stop: existsSync(resolve(runDir, 'stop-now')),
        max: readMaxIterations(runDir, maxIterations),
      })));
      maxIterations = stopNow.max;
      if (stopNow.stop) return { status: 'stopped_by_owner', iterations: iter - 1, challenges: challengePass, worktreePath };

      let roundPlan: typeof PlanSchema.Type | null = null;
      let resumeDirtyOnStart = '';
      if (planEachRound && iter === 1 && workerThread && worktreePath) {
        const preDirty = yield* step(
          'check-dirty-start',
          { returns: Schema.Struct({ dirty: Schema.Boolean, summary: Schema.String }) },
          Effect.tryPromise(() => checkDirtyWorktree(worktreePath))
        );
        if (preDirty.dirty) resumeDirtyOnStart = preDirty.summary;
      }

      if (planEachRound && !resumeDirtyOnStart) {
        if (!worktreePath) {
          const existingWt = yield* Effect.tryPromise(() => resolveWorktreeByBranch(projectRoot, branch));
          if (existingWt && existsSync(existingWt)) worktreePath = existingWt;
        }
        const planBrief = [
          `Fresh-eye round ${iter}/${maxIterations} diagnosis and plan for goal (${slug}):\n${payload.goal}`,
          payload.goalCmd ? `Verification gate (must exit 0): \`${payload.goalCmd}\`` : '',
          payload.peers?.length ? `Reference peers to beat or learn from: ${payload.peers.join(', ')}` : '',
          feedback ? `Context from prior round:\n${feedback}` : '',
          `Inspect live repo state (\`git status\`, recent commits on \`${baseRef}\`, live telemetry/scanners/timings).`,
          `Return \`done: true\` with an empty \`plan\` ONLY when the full goal is met or saturated.`,
          `Otherwise return \`done: false\`, a 1-line \`summary\`, and a concrete execution \`plan\` for the single highest-leverage next slice (exact files, root cause, implementation steps, verification gate, and commit/landing instructions) for the \`high\` execution worker to carry out without re-deciding strategy.`,
        ].filter(Boolean).join('\n\n');

        const planned = yield* agent.try(`plan-${iter}`, {
          project: projectRoot,
          workspace: worktreePath
            ? { type: 'existing_worktree', worktreePath }
            : { type: 'worktree', baseRef, startFromOrigin: true, branch },
          model: resolveModel(payload.planModel ?? payload.challengeModel, 'xhigh'),
          runtimeMode: 'full-access',
          title: `🧠 loop-plan ${slug} #${iter}`,
          returns: PlanSchema,
          timeout: '25 minutes',
          brief: planBrief,
        });

        if (!worktreePath && planned.outcome === 'done' && (planned as { thread?: { threadId?: string } }).thread?.threadId) {
          const meta = yield* resolveWorktreeFromThread(
            `resolve-plan-wt-${iter}`,
            (planned as { thread: { threadId: string } }).thread.threadId
          );
          worktreePath = meta.worktreePath;
        }
        if (!worktreePath) {
          const byBranch = yield* Effect.tryPromise(() => resolveWorktreeByBranch(projectRoot, branch));
          if (byBranch && existsSync(byBranch)) worktreePath = byBranch;
        }

        if (planned.outcome === 'done') {
          roundPlan = planned.value;
          yield* step(`save-plan-${iter}`, { returns: Schema.Void }, Effect.sync(() => {
            writeFileSync(resolve(runDir, `plan-${iter}.json`), `${JSON.stringify(planned.value, null, 2)}\n`);
          }));
        }
      }

      const skipWorker = Boolean(roundPlan?.done);
      if (!skipWorker) {
        const brief = resumeDirtyOnStart
          ? [
              `Your worktree still has uncommitted edits from the in-progress round:\n\`\`\`\n${resumeDirtyOnStart}\n\`\`\``,
              `Finish verifying (unit tests, mutant recall, A/B verification, Pareto recording) and landing this round cleanly onto \`${baseRef}\` until \`git status\` (public and private) is clean.`,
              `Do NOT end your turn while waiting on a background check; stay until every check and landing command finishes.`,
            ].join('\n\n')
          : roundPlan
          ? [
              `Loop iteration ${iter}/${maxIterations} (${slug}). Execute this verified xhigh plan completely, run its required checks, and commit/land cleanly on \`${branch}\` (or \`${baseRef}\` if specified in the goal).`,
              `Do NOT end your turn while waiting on a background test or landing task; confirm every check and \`land.mjs\` finished and \`git status\` is clean before replying.`,
              `Summary: ${roundPlan.summary}`,
              `Plan:\n${roundPlan.plan}`,
              payload.goalCmd ? `Verification gate (must exit 0): \`${payload.goalCmd}\`` : '',
            ].filter(Boolean).join('\n\n')
          : iter === 1
            ? [
                `Persistent goal loop (${slug}). Keep working across all phases without pausing for optional check-ins until the full goal is met and verified.`,
                `Follow pstack normally for reviews, verification, and landing.`,
                `Goal:\n${payload.goal}`,
                payload.goalCmd ? `Verification gate (must exit 0): \`${payload.goalCmd}\`` : '',
                payload.scoreCmd ? `Score command (${scoreState.direction} is better${scoreState.baseline !== null ? `, baseline=${scoreState.baseline}` : ''}${scoreState.target !== null ? `, target=${scoreState.target}` : ''}): \`${payload.scoreCmd}\`` : '',
                payload.peers?.length ? `Reference peers to beat or learn from: ${payload.peers.join(', ')}` : '',
                `Commit cleanly on \`${branch}\` (and land if requested in the goal) before finishing your turn.`,
              ].filter(Boolean).join('\n\n')
            : [
                `Loop iteration ${iter}/${maxIterations}. Do not stop until the remaining issues are fixed and verified:`,
                feedback,
              ].join('\n\n');

        const stepName = `worker-${iter}`;
        let turn: { thread: { threadId: string }; value: string };
        if (workerThread !== undefined) {
          turn = yield* agent(stepName, { thread: workerThread, brief, timeout: '4 hours' });
        } else {
          const recovered = yield* Effect.tryPromise(() =>
            recoverLoopWorker({
              branch,
              model: payload.model,
              projectRoot,
              runId: run?.id,
              stepName,
              worktreePath,
            })
          );
          if (recovered.threadId) {
            turn = yield* agent(stepName, {
              thread: { threadId: recovered.threadId },
              brief: buildWorkerRetryBrief(branch, payload.goalCmd),
              timeout: '4 hours',
            });
          } else {
            const effectiveWorktreePath = recovered.worktreePath || worktreePath;
            turn = yield* agent(stepName, {
              project: projectRoot,
              brief,
              model: resolveModel(payload.model, 'high'),
              workspace: effectiveWorktreePath
                ? { type: 'existing_worktree', worktreePath: effectiveWorktreePath }
                : { type: 'worktree', baseRef, startFromOrigin: true, branch },
              runtimeMode: 'full-access',
              title: `🔁 ${slug}`,
              timeout: '4 hours',
            });
          }
        }

        if (!workerThread) workerThread = turn.thread;

        if (!worktreePath) {
          const meta = yield* resolveWorktreeFromThread(`resolve-wt-${iter}`, workerThread.threadId);
          worktreePath = meta.worktreePath;
        }

        yield* step(
          `wait-bg-${iter}`,
          { returns: Schema.Void },
          Effect.tryPromise(() => waitForActiveWorktreeJobs(worktreePath, { goalCmd: payload.goalCmd }))
        );

        if (planEachRound && workerThread && worktreePath) {
          for (let hop = 1; hop <= 5; hop += 1) {
            const dirtyState = yield* step(
              `dirty-check-${iter}-${hop}`,
              { returns: Schema.Struct({ dirty: Schema.Boolean, summary: Schema.String }) },
              Effect.tryPromise(() => checkDirtyWorktree(worktreePath))
            );
            if (!dirtyState.dirty) break;
            const resumeBrief = [
              `Your previous turn ended while the worktree still has uncommitted changes from round ${iter}${roundPlan?.summary ? ` (${roundPlan.summary})` : ''}:`,
              `\`\`\`\n${dirtyState.summary}\n\`\`\``,
              `Do NOT end your turn while waiting on a background task. Inspect the finished check output, complete verification/fixes, and commit/land (or cleanly revert if plateaued) until \`git status\` is clean.`,
            ].join('\n\n');
            yield* agent(`worker-${iter}-resume-${hop}`, {
              thread: workerThread,
              brief: resumeBrief,
              timeout: '4 hours',
            });
            yield* step(
              `wait-bg-${iter}-resume-${hop}`,
              { returns: Schema.Void },
              Effect.tryPromise(() => waitForActiveWorktreeJobs(worktreePath, { goalCmd: payload.goalCmd }))
            );
          }
        }
      }

      if (payload.goalCmd) {
        const check = yield* step(`goal-check-${iter}`, { returns: ShellResultSchema }, Effect.tryPromise(() => runShell(payload.goalCmd!, worktreePath || projectRoot)));
        const goalEval = evaluateGoalFailureStep(goalFailureState, check.exitCode === 0);
        goalFailureState = goalEval.nextState;
        if (check.exitCode !== 0) {
          feedback = goalEval.rescueTriggered
            ? [
                `WALL-HIT RESCUE SCOUT (${goalFailureState.consecutiveFailures} consecutive failures of \`${payload.goalCmd}\`):`,
                `\`${payload.goalCmd}\` failed (exit ${check.exitCode}):\n\`\`\`\n${check.output}\n\`\`\``,
                `Stop patching the same premise. Before writing another fix, cast ONE bounded read-only Rescue Scout pass (\`6-10\` entropy-seeded \`$sota\` Stage 0a scouts using Rosetta-Stone alien jargon, OpenAlex reverse citations, Marginalia/Clew, and 2-hop engineer link walks targeting ONLY this exact failing witness) plus a 20-line Stage 0b.5 runnable counterexample check. Switch to the proven mechanism if one clears the witness; otherwise diagnose and report the hard lower bound cleanly.`,
              ].join('\n\n')
            : `\`${payload.goalCmd}\` failed (exit ${check.exitCode}):\n\`\`\`\n${check.output}\n\`\`\``;
          continue;
        }
      }

      if (payload.scoreCmd) {
        const scored = yield* step(
          `score-${iter}`,
          { returns: ShellResultSchema },
          Effect.tryPromise(() => runShell(payload.scoreCmd!, worktreePath || projectRoot))
        );
        if (scored.exitCode !== 0) {
          feedback = `\`${payload.scoreCmd}\` failed (exit ${scored.exitCode}):\n\`\`\`\n${scored.output}\n\`\`\``;
          continue;
        }
        const parsedScore = parseScoreOutput(scored.output);
        if (parsedScore !== null) {
          const evalRes = evaluateScoreStep(scoreState, parsedScore);
          scoreState = evalRes.nextState;
          yield* step(`save-score-${iter}`, { returns: Schema.Void }, Effect.sync(() => {
            appendFileSync(
              resolve(runDir, 'score-history.jsonl'),
              `${JSON.stringify({ iter, score: parsedScore, best: scoreState.best, deltaPct: evalRes.deltaPct, improved: evalRes.improved, flat: scoreState.consecutiveFlatRounds, at: new Date().toISOString() })}\n`
            );
          }));
          if (evalRes.plateauTriggered) {
            scoreState = { ...scoreState, consecutiveFlatRounds: 0 };
            feedback = [
              `PLATEAU PIVOT (${evalRes.summary}): ${scoreState.plateauRounds} consecutive flat/regressed rounds.`,
              `Stop making small local tweaks. Run a fresh \`$sota\` Stage 0a/0b literature & peer scout pass right now (build a Rosetta-Stone jargon table, search non-SEO sources like Marginalia, Clew, OpenAlex reverse citations, HN Algolia, and 2-hop engineer link graphs, and inspect top peers), diagnose the root architectural wall, and execute a structural cut or mechanism swap.`,
            ].join('\n\n');
            continue;
          }
          if (!evalRes.targetMet) {
            feedback = `Score check after round ${iter}: ${evalRes.summary}. Target not met yet; inspect the primary bottleneck and push the next structural win.`;
            continue;
          }
        }
      }

      if (planEachRound && (resumeDirtyOnStart || (roundPlan && !roundPlan.done))) {
        const summaryLabel = roundPlan?.summary ?? 'in-progress round resumed and settled';
        feedback = `Completed round ${iter}: ${summaryLabel}. Re-read fresh live state and plan the next highest-leverage slice, or return done=true if saturated.`;
        continue;
      }

      if (challengePass < maxChallenges) {
        challengePass += 1;
        const challenge = yield* agent.try(`challenge-${challengePass}`, {
          project: projectRoot,
          workspace: { type: 'existing_worktree', worktreePath: worktreePath || projectRoot },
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

      if (payload.pruneWorktreeOnExit && worktreePath) {
        yield* step(
          'prune-worktree',
          { returns: Schema.Struct({ pruned: Schema.Boolean, reason: Schema.String }) },
          Effect.tryPromise(() =>
            pruneCleanLandedWorktree({
              projectRoot,
              worktreePath,
              baseRef,
              branch,
            })
          )
        );
      }

      return { status: 'goal_met', iterations: iter, challenges: challengePass, worktreePath };
    }

    return { status: 'max_iterations_reached', iterations: maxIterations, challenges: challengePass, worktreePath };
  });
}

workflow('loop', { version: 1, payload: PayloadSchema }, makeLoopBody());

workflow('loop', { version: 2, payload: PayloadSchema }, makeLoopBody());

workflow('loop', { version: 3, payload: PayloadSchema }, makeLoopBody());

export default workflow('loop', { version: 4, payload: PayloadSchema }, makeLoopBody());
