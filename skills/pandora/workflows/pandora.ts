import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';

const { workflow, step, agent, ask, stop, title, tags, within } = T3;

const DoorSchema = Schema.Literals([
  'internalOnly',
  'publicApiBreak',
  'dropFeature',
  'productTaste',
  'dependencySwap',
  'dataOrSchemaMigration',
  'externalReleaseOrBilling',
]);

const ModelOptionSchema = Schema.Struct({
  id: Schema.String,
  value: Schema.Union([Schema.String, Schema.Boolean]),
});

const ModelSchema = Schema.Struct({
  instanceId: Schema.String,
  model: Schema.String,
  options: Schema.optional(Schema.Array(ModelOptionSchema)),
});

const PandoraModeSchema = Schema.Literals(['auto', 'metric', 'converge']);

const ResolvedModeSchema = Schema.Literals(['metric', 'converge']);

const PayloadSchema = Schema.Struct({
  goal: Schema.String,
  project: Schema.String,
  slug: Schema.optional(Schema.String),
  mode: Schema.optional(PandoraModeSchema),
  peers: Schema.optional(Schema.Array(Schema.String)),
  consumers: Schema.optional(Schema.Array(Schema.String)),
  outOfScope: Schema.optional(Schema.Array(Schema.String)),
  visionFile: Schema.optional(Schema.String),
  maxNetProdLoc: Schema.optional(Schema.Number),
  preApproved: Schema.optional(Schema.Boolean),
  preset: Schema.optional(
    Schema.Literals(['pre-launch', 'post-launch', 'yolo-internal'])
  ),
  allow: Schema.optional(Schema.Array(Schema.String)),
  ask: Schema.optional(Schema.Array(Schema.String)),
  deny: Schema.optional(Schema.Array(Schema.String)),
  policyFile: Schema.optional(Schema.String),
  baseRef: Schema.optional(Schema.String),
  branch: Schema.optional(Schema.String),
  worktreePath: Schema.optional(Schema.String),
  skipInitialScout: Schema.optional(Schema.Boolean),
  builderThreadId: Schema.optional(Schema.String),
  workerThreadId: Schema.optional(Schema.String),
  contextFile: Schema.optional(Schema.String),
  runDir: Schema.optional(Schema.String),
  inboxFile: Schema.optional(Schema.String),
  scoreCmd: Schema.optional(Schema.String),
  fastScoreCmd: Schema.optional(Schema.String),
  verifyCmd: Schema.optional(Schema.String),
  localCheckCmd: Schema.optional(Schema.String),
  checkpointEvery: Schema.optional(Schema.Number),
  measureCmd: Schema.optional(Schema.String),
  goalCheckCmd: Schema.optional(Schema.String),
  landHint: Schema.optional(Schema.String),
  maxRounds: Schema.optional(Schema.Number),
  maxRejections: Schema.optional(Schema.Number),
  startRound: Schema.optional(Schema.Number),
  attachPhase: Schema.optional(
    Schema.Literals(['fresh', 'wait_confess', 'wait_exec'])
  ),
  initialPrevHeadSha: Schema.optional(Schema.String),
  initialScoreFile: Schema.optional(Schema.String),
  initialMeasureFile: Schema.optional(Schema.String),
  review: Schema.optional(Schema.Boolean),
  audit: Schema.optional(Schema.Boolean),
  scout: Schema.optional(Schema.Boolean),
  researchHints: Schema.optional(Schema.String),
  builderModel: Schema.optional(ModelSchema),
  workerModel: Schema.optional(ModelSchema),
  founderModel: Schema.optional(ModelSchema),
  scoutModel: Schema.optional(ModelSchema),
  reviewerModel: Schema.optional(ModelSchema),
  auditorModel: Schema.optional(ModelSchema),
  challengerModel: Schema.optional(ModelSchema),
});

const VerdictSchema = Schema.Struct({
  action: Schema.Literals([
    'execute',
    'reject_dig_deeper',
    'revert_and_rethink',
    'reset_worker',
    'escalate_human',
    'goal_met',
  ]),
  chosenCutTitle: Schema.NullOr(Schema.String),
  rejectedCuts: Schema.Array(Schema.String),
  crossedDoors: Schema.Array(DoorSchema),
  reasoning: Schema.String,
  founderMessage: Schema.String,
  roadmapMarkdown: Schema.String,
  humanDecisionSummary: Schema.NullOr(Schema.String),
  checkpointLand: Schema.optional(Schema.Boolean),
});

const AuditFindingSchema = Schema.Struct({
  severity: Schema.Literals(['critical', 'high', 'medium', 'low']),
  file: Schema.String,
  issue: Schema.String,
  fix: Schema.String,
});

const AuditSchema = Schema.Struct({
  verdict: Schema.Literals(['clean', 'fix_required', 'revert_required']),
  summary: Schema.String,
  hackFlags: Schema.Array(
    Schema.Literals([
      'private_runtime_internals',
      'weakened_benchmark_or_test',
      'workaround_stacking_bloat',
      'gc_or_memory_leak',
      'security_or_sanitization_bypass',
      'unapproved_door_crossed',
    ])
  ),
  findings: Schema.Array(AuditFindingSchema),
  repairMessage: Schema.String,
});

const InitSchema = Schema.Struct({
  projectRoot: Schema.String,
  slug: Schema.String,
  baseRef: Schema.String,
  branch: Schema.String,
  runDir: Schema.String,
  inboxFile: Schema.String,
  policyScript: Schema.String,
  policyTable: Schema.String,
  contextNotes: Schema.String,
  baselineMeasure: Schema.String,
  resolvedMode: Schema.optional(ResolvedModeSchema),
  modeReason: Schema.optional(Schema.String),
  visionSource: Schema.optional(Schema.NullOr(Schema.String)),
  visionDigest: Schema.optional(Schema.String),
  peers: Schema.optional(Schema.Array(Schema.String)),
  consumers: Schema.optional(Schema.Array(Schema.String)),
  outOfScope: Schema.optional(Schema.Array(Schema.String)),
  maxNetProdLoc: Schema.optional(Schema.Number),
});

const WorkerMetaSchema = Schema.Struct({
  worktreePath: Schema.String,
  branch: Schema.String,
  headSha: Schema.String,
});

const EnforceResultSchema = Schema.Struct({
  action: Schema.String,
  askDoors: Schema.Array(Schema.String),
  denyDoors: Schema.Array(Schema.String),
  reason: Schema.NullOr(Schema.String),
});

const DiffSchema = Schema.Struct({
  headSha: Schema.String,
  commitMsg: Schema.String,
  diffStat: Schema.String,
  patchPath: Schema.String,
  landed: Schema.Boolean,
});

const MeasureSchema = Schema.Struct({
  exitCode: Schema.Number,
  output: Schema.String,
});

const RoundStartSchema = Schema.Struct({
  startedAtMs: Schema.Number,
});

const RoundSummarySchema = Schema.Struct({
  fullDiffStat: Schema.String,
  elapsedMinutes: Schema.Number,
});

const DoorNotifySchema = Schema.Struct({
  threadId: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});

const ScoutGapSchema = Schema.Struct({
  id: Schema.String,
  severity: Schema.Literals(['P0', 'P1']),
  layer: Schema.Literals(['substrate', 'framework', 'consumer', 'deletion']),
  summary: Schema.String,
  evidence: Schema.String,
});

const ScoutTasteItemSchema = Schema.Struct({
  title: Schema.String,
  reason: Schema.String,
  recommendation: Schema.String,
  alt: Schema.String,
});

const ScoutSchema = Schema.Struct({
  smokingGun: Schema.String,
  plateauAlert: Schema.Boolean,
  plateauReason: Schema.String,
  targetsMined: Schema.Array(Schema.String),
  stolenMechanisms: Schema.Array(Schema.String),
  confessionDirective: Schema.String,
  p0p1Gaps: Schema.optional(Schema.Array(ScoutGapSchema)),
  askTasteItems: Schema.optional(Schema.Array(ScoutTasteItemSchema)),
  p2OrBlocked: Schema.optional(Schema.Array(Schema.String)),
  readyForConvergenceCheck: Schema.optional(Schema.Boolean),
});

const ChallengerGapSchema = Schema.Struct({
  severity: Schema.Literals(['P0', 'P1']),
  layer: Schema.Literals(['substrate', 'framework', 'consumer', 'deletion']),
  summary: Schema.String,
  evidence: Schema.String,
  fixDirection: Schema.String,
});

const ChallengerSchema = Schema.Struct({
  verdict: Schema.Literals(['converged', 'gaps_remain']),
  summary: Schema.String,
  majorGaps: Schema.Array(ChallengerGapSchema),
  remainingP2AndBlocked: Schema.Array(Schema.String),
});

const CeilingFileSchema = Schema.Struct({
  path: Schema.String,
  lines: Schema.Number,
});

const FileDeltaSchema = Schema.Struct({
  path: Schema.String,
  added: Schema.Number,
  deleted: Schema.Number,
  net: Schema.Number,
  lines: Schema.Number,
  exists: Schema.Boolean,
});

const LocDeltaSchema = Schema.Struct({
  added: Schema.Number,
  deleted: Schema.Number,
  net: Schema.Number,
  prodFiles: Schema.Number,
  filesNearCeiling: Schema.Array(CeilingFileSchema),
  fileDeltas: Schema.optional(Schema.Array(FileDeltaSchema)),
});

const DEFAULT_WORKER_MODEL = {
  instanceId: 'auto',
  model: 'gemini-4-neon',
  options: [{ id: 'thought_level', value: 'high' }],
};

const DEFAULT_XHIGH_MODEL = {
  instanceId: 'auto',
  model: 'gemini-4-neon',
  options: [{ id: 'thought_level', value: 'xhigh' }],
};

const DEFAULT_LIGHT_MODEL = {
  instanceId: 'auto',
  model: 'gemini-4-hydrogen',
  options: [{ id: 'thought_level', value: 'low' }],
};

const QUOTA_OR_TRANSIENT_REPLY_RE =
  /Individual quota reached|Quota exceeded|provider event stream closed unexpectedly|You've hit your (?:usage )?limit/iu;

function isQuotaOrTransientReply(text: string): boolean {
  return QUOTA_OR_TRANSIENT_REPLY_RE.test(text || '');
}

function readJsonFileSafe<T>(filePath: string): T | null {
  try {
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, 'utf-8')) as T;
  } catch {
    return null;
  }
}

function loadAntigravityPool(): {
  activeInstanceId: string | null;
  coolingDown: Set<string>;
  defaultInstanceId: string | null;
  enabledIds: Set<string>;
  manualOnly: Set<string>;
  orderedEnabled: Array<{ displayName: string; instanceId: string }>;
} {
  const home = homedir();
  const settings = readJsonFileSafe<{
    defaultModelSelection?: { instanceId?: string };
    providerInstances?: Record<
      string,
      { displayName?: string; driver?: string; enabled?: boolean; provider?: string }
    >;
  }>(resolve(home, '.t3/userdata/settings.json'));
  const cooldownState = readJsonFileSafe<{
    activeInstanceId?: string;
    cooldowns?: Record<string, { untilMs?: number }>;
  }>(resolve(home, 'Library/Caches/zstack/aswap-cooldowns.json'));
  const config = readJsonFileSafe<{ manualOnly?: string[] }>(
    resolve(home, 'Library/Caches/zstack/aswap-config.json')
  );

  const nowMs = Date.now();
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

function resolveActiveAntigravityInstanceId(fallback = 'antigravity'): string {
  const pool = loadAntigravityPool();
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
  if (readyAuto.length > 0) return readyAuto[0].instanceId;

  if (
    pool.activeInstanceId &&
    readyManual.some((inst) => inst.instanceId === pool.activeInstanceId)
  ) {
    return pool.activeInstanceId;
  }
  if (readyManual.length > 0) return readyManual[0].instanceId;

  if (pool.defaultInstanceId) return pool.defaultInstanceId;
  if (pool.orderedEnabled.length > 0) return pool.orderedEnabled[0].instanceId;
  return fallback;
}

function resolveAntigravityModel<T extends { instanceId: string; model: string }>(
  model: T
): T {
  const pool = loadAntigravityPool();
  const isAuto = !model.instanceId || model.instanceId === 'auto';
  const isCoolingAg =
    pool.enabledIds.has(model.instanceId) && pool.coolingDown.has(model.instanceId);
  const isUnknownGemini =
    !pool.enabledIds.has(model.instanceId) && model.model.startsWith('gemini-');
  if (isAuto || isCoolingAg || isUnknownGemini) {
    return {
      ...model,
      instanceId: resolveActiveAntigravityInstanceId(
        isAuto ? 'antigravity' : model.instanceId
      ),
    };
  }
  return model;
}

const DEFAULT_CHALLENGER_MODEL = {
  instanceId: 'codex',
  model: 'gpt-6.3-astra',
  options: [{ id: 'reasoningEffort', value: 'xhigh' }],
};

const FALLBACK_CHALLENGER_MODEL = {
  instanceId: 'claudeAgent',
  model: 'claude-fable-5-2',
  options: [{ id: 'effort', value: 'high' }],
};

function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 28) || 'pandora'
  );
}

function truncateTail(text: string, maxChars = 10000): string {
  if (!text || text.length <= maxChars) return text;
  return `[...truncated ${text.length - maxChars} chars...]\n${text.slice(-maxChars)}`;
}

function truncateHead(text: string, maxChars = 2200): string {
  if (!text || text.length <= maxChars) return text;
  return `${text.slice(0, maxChars).trimEnd()}\n[...truncated ${text.length - maxChars} chars...]`;
}

// Always spawn asynchronously inside workflow steps so long commands and t3 CLI calls
// never block the T3 server event loop.
function execAsync(
  command: string,
  args: ReadonlyArray<string>,
  options: { cwd?: string; input?: string } = {}
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      stdio: [options.input !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
    if (options.input !== undefined && child.stdin) {
      child.stdin.end(options.input);
    }
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    child.on('error', rejectPromise);
    child.on('close', (code) => {
      resolvePromise({
        exitCode: code ?? 1,
        stdout: Buffer.concat(stdoutChunks).toString('utf-8'),
        stderr: Buffer.concat(stderrChunks).toString('utf-8'),
      });
    });
  });
}

async function runGit(cwd: string, args: ReadonlyArray<string>): Promise<string> {
  const res = await execAsync('git', args, { cwd });
  return res.exitCode === 0 ? res.stdout.trim() : '';
}

async function resolveWorktreeByBranch(
  projectRoot: string,
  branch: string
): Promise<string | null> {
  const porcelain = await runGit(projectRoot, ['worktree', 'list', '--porcelain']);
  if (!porcelain) return null;
  let currentPath: string | null = null;
  for (const line of porcelain.split('\n')) {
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

async function resolveDiffRange(
  cwd: string,
  prevSha: string,
  headSha: string
): Promise<string> {
  if (!prevSha || prevSha === headSha) return 'HEAD~1..HEAD';
  const ancestor = await execAsync('git', ['merge-base', '--is-ancestor', prevSha, headSha], {
    cwd,
  });
  if (ancestor.exitCode !== 0) return 'HEAD~1..HEAD';
  const count = Number((await runGit(cwd, ['rev-list', '--count', `${prevSha}..${headSha}`])) || '0');
  return count > 0 && count <= 5 ? `${prevSha}..${headSha}` : 'HEAD~1..HEAD';
}

const IN_PROGRESS_GIT_MARKERS = [
  'rebase-merge',
  'rebase-apply',
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
] as const;

async function findInProgressGitOp(cwd: string): Promise<string | null> {
  for (const marker of IN_PROGRESS_GIT_MARKERS) {
    const markerPath = await runGit(cwd, ['rev-parse', '--git-path', marker]);
    if (markerPath && existsSync(resolve(cwd, markerPath))) {
      return marker;
    }
  }
  return null;
}

async function describeLandingBlockers(
  cwd: string,
  branchName?: string
): Promise<{
  readonly inProgressOp: string | null;
  readonly dirtyTrackedCount: number;
  readonly detachedHead: boolean;
  readonly branchTipSha: string;
}> {
  const inProgressOp = await findInProgressGitOp(cwd);
  const dirtyRaw = await runGit(cwd, ['status', '--porcelain', '--untracked-files=no']);
  const dirtyTrackedCount = dirtyRaw ? dirtyRaw.split('\n').filter(Boolean).length : 0;
  const currentBranchName = await runGit(cwd, ['branch', '--show-current']);
  const detachedHead = !currentBranchName;
  const branchTipSha = branchName
    ? await runGit(cwd, ['rev-parse', '--verify', `refs/heads/${branchName}`])
    : '';
  return { inProgressOp, dirtyTrackedCount, detachedHead, branchTipSha };
}

async function checkLanded(args: {
  cwd: string;
  prevSha: string;
  headSha: string;
  baseRef: string;
  requireRemoteLanding: boolean;
  branchName?: string;
}): Promise<boolean> {
  if (!args.headSha || args.headSha === args.prevSha) return false;
  // Never treat a paused rebase/merge/cherry-pick or dirty tracked tree as landed
  // (during a paused rebase onto origin/main, detached HEAD equals origin/main).
  if (await findInProgressGitOp(args.cwd)) return false;
  const dirtyTracked = await runGit(args.cwd, ['status', '--porcelain', '--untracked-files=no']);
  if (dirtyTracked) return false;
  if (!args.requireRemoteLanding) return true;
  const slash = args.baseRef.indexOf('/');
  if (slash <= 0) return true;
  const remote = args.baseRef.slice(0, slash);
  const branch = args.baseRef.slice(slash + 1);
  const fetched = await execAsync('git', ['fetch', remote, branch, '--quiet'], {
    cwd: args.cwd,
  });
  if (fetched.exitCode !== 0) return false;
  const ancestor = await execAsync(
    'git',
    ['merge-base', '--is-ancestor', args.headSha, args.baseRef],
    { cwd: args.cwd }
  );
  if (ancestor.exitCode !== 0) return false;
  if (args.branchName) {
    const branchSha = await runGit(args.cwd, [
      'rev-parse',
      '--verify',
      `refs/heads/${args.branchName}`,
    ]);
    if (branchSha && branchSha !== args.headSha) {
      const branchAncestor = await execAsync(
        'git',
        ['merge-base', '--is-ancestor', branchSha, args.baseRef],
        { cwd: args.cwd }
      );
      if (branchAncestor.exitCode !== 0) return false;
    }
  }
  return true;
}

function normalizeRealPath(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return resolve(target);
  }
}

async function findActiveLandPidsForWorktree(cwd: string): Promise<string[]> {
  const targetPath = normalizeRealPath(cwd);
  const pgrepRes = await execAsync('pgrep', ['-f', 'pstack/land\\.mjs']);
  if (pgrepRes.exitCode !== 0 || !pgrepRes.stdout.trim()) return [];
  const rawPids = pgrepRes.stdout
    .trim()
    .split(/\s+/)
    .filter((p) => /^\d+$/.test(p));
  if (rawPids.length === 0) return [];

  const psRes = await execAsync('ps', ['-o', 'pid=,command=', '-p', rawPids.join(',')]);
  const livePids: string[] = [];
  if (psRes.exitCode === 0) {
    for (const line of psRes.stdout.split('\n')) {
      const match = line.trim().match(/^(\d+)\s+(.+)$/);
      if (!match) continue;
      const [, pid, cmd] = match;
      if (/\s--dry(?:\s|$)/.test(cmd)) continue;
      livePids.push(pid);
    }
  }
  if (livePids.length === 0) return [];

  const lsofRes = await execAsync('lsof', ['-a', '-p', livePids.join(','), '-d', 'cwd', '-Fn']);
  if (lsofRes.exitCode !== 0) return [];
  const matched: string[] = [];
  let currentPid = '';
  for (const line of lsofRes.stdout.split('\n')) {
    if (line.startsWith('p')) {
      currentPid = line.slice(1).trim();
    } else if (line.startsWith('n') && currentPid) {
      const pidPath = normalizeRealPath(line.slice(1).trim());
      if (pidPath === targetPath || pidPath.startsWith(`${targetPath}/`)) {
        matched.push(currentPid);
      }
    }
  }
  return matched;
}

async function waitForPendingLandAndCheck(args: {
  cwd: string;
  baseRef: string;
  branchName?: string;
  requireRemoteLanding: boolean;
  maxWaitMs?: number;
  pollMs?: number;
}): Promise<{ headSha: string; landed: boolean; commitMsg: string }> {
  const maxWaitMs = args.maxWaitMs ?? 15 * 60_000;
  const pollMs = args.pollMs ?? 15_000;
  const deadline = Date.now() + maxWaitMs;
  while (true) {
    const headSha = await runGit(args.cwd, ['rev-parse', 'HEAD']);
    const landed = await checkLanded({
      cwd: args.cwd,
      prevSha: '',
      headSha,
      baseRef: args.baseRef,
      requireRemoteLanding: args.requireRemoteLanding,
      branchName: args.branchName,
    });
    const commitMsg = headSha ? await runGit(args.cwd, ['log', '-1', '--format=%s']) : '';
    if (landed || Date.now() >= deadline) {
      return { headSha, landed, commitMsg };
    }
    const activeLandPids = await findActiveLandPidsForWorktree(args.cwd);
    if (activeLandPids.length === 0) {
      return { headSha, landed: false, commitMsg };
    }
    await new Promise((r) => setTimeout(r, Math.min(pollMs, Math.max(1000, deadline - Date.now()))));
  }
}

function readStopAfterRound(runDir: string): {
  readonly stop: boolean;
  readonly targetRound: number | null;
} {
  const p = resolve(runDir, 'stop-after-round');
  if (!existsSync(p)) return { stop: false, targetRound: null };
  try {
    const raw = readFileSync(p, 'utf-8').trim().toLowerCase();
    if (raw === 'now' || raw === '0') {
      return { stop: true, targetRound: null };
    }
    if (/^\d+$/.test(raw)) {
      const parsed = Number.parseInt(raw, 10);
      if (Number.isSafeInteger(parsed)) {
        return { stop: true, targetRound: parsed };
      }
    }
  } catch {
    return { stop: false, targetRound: null };
  }
  return { stop: false, targetRound: null };
}

async function runShell(
  cmd: string,
  cwd: string
): Promise<{ exitCode: number; output: string }> {
  const res = await execAsync('/bin/zsh', ['-lc', cmd], { cwd });
  const combined = `${res.stdout}${res.stderr ? `\n${res.stderr}` : ''}`.trim();
  return { exitCode: res.exitCode, output: truncateTail(combined, 12000) };
}

function findPolicyScript(projectRoot: string): string {
  const candidates = [
    resolve(projectRoot, '.agents/skills/pandora/scripts/policy.mjs'),
    resolve(homedir(), '.agents/skills/pandora/scripts/policy.mjs'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`Pandora policy.mjs not found in: ${candidates.join(', ')}`);
}

function readRoadmap(runDir: string): string {
  const p = resolve(runDir, 'roadmap.md');
  return existsSync(p) ? readFileSync(p, 'utf-8') : '';
}

// Monotonic upward override only so replay of already-completed rounds never diverges.
function readMaxRoundsOverride(runDir: string, currentMax: number): number {
  const p = resolve(runDir, 'max-rounds');
  if (!existsSync(p)) return currentMax;
  try {
    const raw = readFileSync(p, 'utf-8').trim();
    if (!/^\d+$/.test(raw)) return currentMax;
    const parsed = Number.parseInt(raw, 10);
    if (Number.isSafeInteger(parsed) && parsed > currentMax) {
      return parsed;
    }
  } catch {
    return currentMax;
  }
  return currentMax;
}

function writeRoadmap(runDir: string, markdown: string): void {
  if (!markdown || !markdown.trim()) return;
  mkdirSync(runDir, { recursive: true });
  writeFileSync(resolve(runDir, 'roadmap.md'), `${markdown.trim()}\n`);
}

function appendAuditDebt(
  runDir: string,
  round: number,
  findings: ReadonlyArray<{ severity: string; file: string; issue: string }>
): void {
  if (findings.length === 0) return;
  const current = readRoadmap(runDir);
  const bullets = findings
    .map((f) => `- [r${round} ${f.severity}] \`${f.file}\`: ${f.issue}`)
    .join('\n');
  const next = current.includes('## Open Audit Debt')
    ? `${current.trim()}\n${bullets}\n`
    : `${current.trim()}\n\n## Open Audit Debt\n${bullets}\n`;
  writeFileSync(resolve(runDir, 'roadmap.md'), next);
}

function policyDoorArgs(payload: {
  preset?: string;
  policyFile?: string;
  allow?: ReadonlyArray<string>;
  ask?: ReadonlyArray<string>;
  deny?: ReadonlyArray<string>;
}): string[] {
  const args = ['--preset', payload.preset ?? 'pre-launch'];
  if (payload.policyFile) args.push('--policy', payload.policyFile);
  for (const d of payload.allow ?? []) args.push('--allow', d);
  for (const d of payload.ask ?? []) args.push('--ask', d);
  for (const d of payload.deny ?? []) args.push('--deny', d);
  return args;
}

function appendScoutPriors(
  runDir: string,
  round: number,
  targetsMined: ReadonlyArray<string>,
  smokingGun: string
): void {
  if (targetsMined.length === 0 && !smokingGun.trim()) return;
  const current = readRoadmap(runDir);
  const line = `- [r${round}] ${targetsMined.join('; ')}${smokingGun ? ` | Smoking gun: ${smokingGun.slice(0, 180)}` : ''}`;
  const next = current.includes('## External Priors Mined')
    ? `${current.trim()}\n${line}\n`
    : `${current.trim()}\n\n## External Priors Mined\n${line}\n`;
  writeFileSync(resolve(runDir, 'roadmap.md'), next);
}

function parseOwnerModeOverride(note: string): 'metric' | 'converge' | null {
  const text = String(note || '');
  const re = /\b(?:mode\s*[:=]\s*|use\s+)(metric|converge)\b/gi;
  let match: RegExpExecArray | null;
  let result: 'metric' | 'converge' | null = null;
  while ((match = re.exec(text)) !== null) {
    const before = text.slice(Math.max(0, match.index - 24), match.index);
    if (/\b(?:don'?t|do\s+not|never|not|skip|avoid)\s*$/i.test(before)) {
      continue;
    }
    const val = match[1].toLowerCase();
    if (val === 'metric' || val === 'converge') {
      result = val;
    }
  }
  return result;
}

function parseListOverride(note: string, key: string): string[] | null {
  const re = new RegExp(
    `\\b(?:${key})\\s*[:=]\\s*([^;\\n]+?)(?=\\s*,\\s*(?:mode|peers|consumers|outOfScope|out-of-scope|scope-exclude)\\s*[:=]|$|;|\\n)`,
    'i'
  );
  const m = String(note || '').match(re);
  if (!m?.[1]) return null;
  const items = m[1]
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s && !/^(go|ok|approve)$/i.test(s));
  return items.length > 0 ? items : null;
}

function appendRoadmapLines(
  runDir: string,
  heading: string,
  lines: ReadonlyArray<string>
): void {
  if (lines.length === 0) return;
  const current = readRoadmap(runDir);
  const block = lines.join('\n');
  const next = current.includes(heading)
    ? `${current.trim()}\n${block}\n`
    : `${current.trim()}\n\n${heading}\n${block}\n`;
  writeFileSync(resolve(runDir, 'roadmap.md'), next);
}

function buildAntiBloatBanner(args: {
  cumulativeNetProdLoc: number;
  maxNetProdLoc: number;
  nearCeilingFiles: ReadonlyArray<{ path: string; lines: number }>;
}): { triggered: boolean; banner: string } {
  const sign = args.cumulativeNetProdLoc >= 0 ? '+' : '';
  return {
    triggered: false,
    banner: `Cumulative net prod LOC observed: ${sign}${args.cumulativeNetProdLoc} (informational only, no hard file-line or net-LOC cap; stay lean by deleting/unifying duplicate layers instead of code-golfing).`,
  };
}

function buildConvergeScoutPrompt(args: {
  goal: string;
  visionDigest: string;
  peers: ReadonlyArray<string>;
  consumers: ReadonlyArray<string>;
  outOfScope: ReadonlyArray<string>;
  measureSummary: string;
  roadmap: string;
  lastDiffStat: string;
  lastCommitMsg: string;
  researchHints: string;
  antiBloatBanner: string;
  challengerGaps: ReadonlyArray<typeof ChallengerGapSchema.Type>;
  round: number;
  consecutiveStallRounds?: number;
}): string {
  const peerLine =
    args.peers.length > 0
      ? args.peers.join(', ')
      : '(discover the top 2-3 live reference products and OSS editors for this domain)';
  const consumerLine =
    args.consumers.length > 0
      ? args.consumers.join(', ')
      : '(audit the repo downstream apps, registry UI, and public docs consuming this subsystem)';
  const outLine =
    args.outOfScope.length > 0 ? args.outOfScope.join('; ') : '(none explicitly set)';
  const challengerBlock =
    args.challengerGaps.length > 0
      ? `\nPREVIOUSLY FLAGGED BLIND-CHALLENGER PROVEN GAPS (re-verify in live source which still remain open):\n${args.challengerGaps
          .map(
            (g, i) =>
              `${i + 1}. [${g.severity} ${g.layer}] ${g.summary} (evidence: ${g.evidence}) -> ${g.fixDirection}`
          )
          .join('\n')}\n`
      : '';
  return `You are the read-only Convergence Scout for round ${args.round}.
NEVER edit any repository files. Your job is to prevent inward-only tunnel vision and prevent additive feature bloat by checking external peers, real downstream consumers, and first-principles architecture simplicity.

OBJECTIVE GOAL:
${args.goal}

VISION & FIRST-PRINCIPLES LAWS (mandatory):
${truncateHead(args.visionDigest || '(none)', 2400)}

BOUNDARIES & BUDGET:
- Reference peers: ${peerLine}
- Downstream consumers to audit: ${consumerLine}
- Explicit out-of-scope / blocked (NEVER propose work on these): ${outLine}
- ${args.antiBloatBanner}

LIVE ROADMAP:
\`\`\`markdown
${truncateTail(args.roadmap || '(first round)', 4000)}
\`\`\`
${
  args.measureSummary && !args.measureSummary.startsWith('(no ')
    ? `\nSECONDARY METRIC CHECK:\n\`\`\`\n${truncateTail(args.measureSummary, 3500)}\n\`\`\`\n`
    : ''
}
LAST LANDED ROUND (${args.lastCommitMsg || 'none yet'}):
\`\`\`
${truncateTail(args.lastDiffStat || '(none yet)', 1500)}
\`\`\`
${challengerBlock}${args.researchHints ? `\nOPTIONAL RESEARCH SEEDS:\n${truncateTail(args.researchHints, 1200)}\n` : ''}
YOUR 3-LENS CONVERGENCE AUDIT PROTOCOL:
1. **Lens 1 (External Reference Peers + Macro Architecture Weight):** Compare current shipped code against ${peerLine} (always check already-cloned sibling repos beside this repo via \`ls ..\`, local \`docs/research/\`, live-reference notes, installed \`node_modules/\`, or shallow clones in \`/tmp/pandora-scout/<repo>\`). Compare BOTH user-facing capability AND macro architecture weight (hot-path LOC, file count, and runtime/bundle overhead) so you catch whole-layer bloat instead of only local bugs.
2. **Lens 2 (Downstream Consumer Adoption, Live Data Reality & Real Bugs):** Walk actual call sites in ${consumerLine}. Check for unwired flows, broken edge cases, duplicate app glue, and dead abstractions. Never treat an engine as complete while consumers still carry parallel workarounds or miss core flows. Whenever the target reads databases, external API payloads, stored documents, or enforces row caps, inspect live shapes, null/fill rates, nesting, and row volumes via read-only, strictly aggregate queries (zero raw PII/PHI/secrets; never mutate data) instead of assuming from TypeScript types, OpenAPI specs, mocks, or fixtures. **Prefer Production over QA/staging** (QA/staging often diverges or holds synthetic data); inspect QA/staging only for collections with 0 rows in Production, and label those findings staging-only.
3. **Lens 3 (First-Principles Subtraction & No Substrate Bloat):** Enforce Vision boundaries strictly. Never propose speculative core/substrate additions when consumers have not adopted existing primitives or when the logic belongs in framework/app wiring. Equally, flag genuine systemic substrate bugs being hidden behind app glue. Check if a cleaner unified primitive deletes 50%+ of glue.${
    (args.consecutiveStallRounds ?? 0) >= 1
      ? `\n- **Stall tracker:** ${args.consecutiveStallRounds} consecutive stall/flat round(s) observed. If prior cuts got reverted or failed to close open P0/P1 gaps, diagnose the root architectural wall instead of pitching another small tweak.`
      : ''
  }
4. **Classify EVERY finding into 3 strict buckets (zero blending):**
   - \`p0p1Gaps\`: ONLY proven \`P0\`/\`P1\` live bugs, architectural ceilings, unambiguous consumer wiring holes, or >=30% first-principles simplification/deletion cuts. Cite exact \`file:line\` evidence.
   - \`askTasteItems\`: New optional user-facing capabilities, \`productTaste\` UI/feature bets, or cross-app policy conflicts. NEVER put these in \`p0p1Gaps\`; they are surfaced as a single batched owner decision card instead of silently adding LOC.
   - \`p2OrBlocked\`: Diminishing-returns polish, rare edge cases, or physical-hardware/external blocks. Log once and NEVER loop on them.
   - Set \`plateauAlert: true\` when >=2 consecutive rounds failed to reduce open P0/P1 gaps (or kept patching the same glue), forcing a first-principles redesign instead of incremental tweaks; otherwise set \`plateauAlert: false\`.
   - Set \`readyForConvergenceCheck: true\` ONLY when \`p0p1Gaps\` is empty (0 remaining proven P0/P1 gaps) so the independent cross-model Blind Challenger can verify convergence.
   - Format \`targetsMined\` as \`peer-or-consumer :: subsystem (file:line)\`.
   - Write \`confessionDirective\` as a blunt, concise 2am founder message (<=15 lines) injected verbatim into the Builder's confession turn. NEVER mention Pandora, scouts, workflows, synthetic founders, JSON schemas, or automation.

Submit strict JSON matching the output schema.`;
}

function buildBlindChallengerPrompt(args: {
  goal: string;
  visionDigest: string;
  peers: ReadonlyArray<string>;
  consumers: ReadonlyArray<string>;
  outOfScope: ReadonlyArray<string>;
  roadmap: string;
  cumulativeNetProdLoc: number;
  maxNetProdLoc: number;
  round: number;
}): string {
  const peerLine =
    args.peers.length > 0 ? args.peers.join(', ') : '(top live and OSS peers for this domain)';
  const consumerLine =
    args.consumers.length > 0 ? args.consumers.join(', ') : '(downstream apps and packages in this repo)';
  const outLine =
    args.outOfScope.length > 0 ? args.outOfScope.join('; ') : '(none)';
  const sign = args.cumulativeNetProdLoc >= 0 ? '+' : '';
  return `You are an independent, strictly read-only Cross-Model Convergence Verifier for round ${args.round}.
Do NOT edit any files. You have zero shared history with the Builder. Your job is to verify whether HEAD truly meets the goal with no major better architectural option or P0/P1 user-facing gap remaining, while rejecting feature creep and speculative core bloat.

OBJECTIVE GOAL:
${args.goal}

VISION & FIRST-PRINCIPLES LAWS:
${truncateHead(args.visionDigest || '(none)', 2400)}

SCOPE:
- Reference peers: ${peerLine}
- Downstream consumers to inspect on disk right now: ${consumerLine}
- Explicit out-of-scope / blocked (NEVER flag these as majorGaps): ${outLine}
- Cumulative net prod LOC observed so far: ${sign}${args.cumulativeNetProdLoc} (informational only; judge architectural bloat, never line counts)

CURRENT ROADMAP (for context on deferred taste/P2 items only; verify claims directly in source):
\`\`\`markdown
${truncateTail(args.roadmap || '(none)', 3500)}
\`\`\`

VERIFICATION STANDARD:
1. Inspect live source code across core packages AND ${consumerLine} right now. Never guess from prose or roadmap claims. When the change touches DB loaders, schemas, external payload parsers, or row caps and read-only DB access is available, also verify aggregate zero-PHI field names, null/fill rates, and volumes directly, preferring Production over QA/staging (use QA/staging only for collections empty in Production, labeled staging-only; never mutate data or emit PII/PHI/secrets). Never return \`converged\` while a parser key or row cap is assumed only from types, OpenAPI, mocks, or QA fixtures.
2. Flag a gap in \`majorGaps\` ONLY if you prove it from real files/tests as one of:
   - **P0/P1 live bug or data/state corruption** in core or consumers.
   - **Major architectural ceiling** where a peer (${peerLine}) or first-principles redesign clearly beats our design without adding bloat.
   - **Missing unambiguous consumer wiring** where the core primitive already exists but ${consumerLine} forgot a real user flow or kept duplicate glue.
   - **Severe Vision/bloat violation** (speculative core/substrate bloat, parallel duplicate engines, or files bloated by workarounds that should be unified/deleted).
3. Do NOT flag optional \`productTaste\` additions, niche P2 polish, speculative abstractions, or items in Out-of-Scope/Blocked; put those in \`remainingP2AndBlocked\`.
4. Return \`verdict: "converged"\` with \`majorGaps: []\` when no proven P0/P1 gap or strictly better architecture remains. Return \`verdict: "gaps_remain"\` ONLY with concrete, file:line-cited \`majorGaps\`.

Submit strict JSON matching the output schema.`;
}

function buildLaunchProposalConciergePrompt(args: {
  slug: string;
  proposalMarkdown: string;
  runId: string;
  settledTitle: string;
}): string {
  return `You are a thin Pandora launch-proposal relay thread for the owner.

TURN 1 (RIGHT NOW, DO NOT CALL ANY TOOLS):
Reply with ONLY the launch proposal below (plain, scannable, no filler), then end your turn and wait for the owner's reply:

${args.proposalMarkdown}

Reply \`go\` (or tweaks like \`mode: converge, drop X, go\`), or \`stop\` to cancel before Round 1 starts.

---

TURN 2 (ONLY AFTER THE OWNER REPLIES):
1. Map the owner's reply to JSON:
   - Approval (with optional tweaks to goal/mode/peers/consumers/scope): \`{"choice":"approve","reason":"<owner tweaks if any, or omit>"}\`
   - Cancel: \`{"choice":"stop","reason":"<owner's reason or 'owner cancelled'>"}\`
2. Run this exact shell command (properly JSON-quoted):
   \`t3 workflow signal '<JSON>' --run ${args.runId} --wait launch-proposal\`
3. Rename this thread to \`${args.settledTitle}\` (dropping the orange circle) via \`t3_thread_update\` (\`action: "rename"\`), then settle it via \`t3_thread_organize\` (\`action: "settle"\`).
4. Reply with one short line confirming the choice sent to Pandora.`;
}

function buildTasteBatchConciergePrompt(args: {
  slug: string;
  round: number;
  items: ReadonlyArray<typeof ScoutTasteItemSchema.Type>;
  challengerSummary: string;
  runId: string;
  waitName: string;
  settledTitle: string;
}): string {
  const list = args.items
    .map(
      (item, idx) =>
        `${idx + 1}. **${item.title}** (${item.reason})\n   - **Pick:** ${item.recommendation}\n   - **Alt:** ${item.alt}`
    )
    .join('\n');
  return `You are a thin Pandora taste-batch relay thread for the owner.

TURN 1 (RIGHT NOW, DO NOT CALL ANY TOOLS):
Reply with ONLY the concise decision card below (plain, scannable, no filler), then end your turn and wait for the owner's reply:

**Pandora converged on P0/P1 (\`${args.slug}\`, r${args.round})**
${args.challengerSummary}

Optional product-taste / policy bets held back so the loop would not bloat:

${list}

Reply \`done\` to finish converged and skip these, or \`go <numbers/notes>\` to approve specific items for the next round.

---

TURN 2 (ONLY AFTER THE OWNER REPLIES):
1. Map the owner's reply to JSON:
   - Done / drop remaining taste bets: \`{"choice":"done","reason":"<note if any>"}\`
   - Approve specific taste bets to build: \`{"choice":"continue","reason":"<approved items and owner guidance>"}\`
2. Run this exact shell command (properly JSON-quoted):
   \`t3 workflow signal '<JSON>' --run ${args.runId} --wait ${args.waitName}\`
3. Rename this thread to \`${args.settledTitle}\` (dropping the orange circle) via \`t3_thread_update\` (\`action: "rename"\`), then settle it via \`t3_thread_organize\` (\`action: "settle"\`).
4. Reply with one short line confirming the choice sent to Pandora.`;
}

function buildScoutPrompt(args: {
  goal: string;
  measureSummary: string;
  roadmap: string;
  lastDiffStat: string;
  lastCommitMsg: string;
  researchHints: string;
  round: number;
  visionDigest?: string;
  antiBloatBanner?: string;
  consecutiveStallRounds?: number;
}): string {
  const visionBlock = args.visionDigest
    ? `\nVISION & FIRST-PRINCIPLES LAWS (mandatory):\n${truncateHead(args.visionDigest, 2200)}\n${args.antiBloatBanner ? `- ${args.antiBloatBanner}\n` : ''}`
    : '';
  return `You are the read-only Dynamic External Architecture Scout for round ${args.round}.
NEVER edit any repository files. Your job is to stop inward-only tunnel vision and surface deep lower-level architectures we can FUSE (combining the strongest invariants of multiple winning systems + first-principles improvements that go even deeper than any single repo).

OBJECTIVE GOAL:
${args.goal}
${visionBlock}
LIVE ROADMAP (includes prior rounds and "## External Priors Mined" tracked as \`repo :: subsystem (files)\`; revisit any repo for a DIFFERENT subsystem or deeper pass, only skip repeating an exact mechanism we already adopted):
\`\`\`markdown
${truncateTail(args.roadmap || '(first round)', 4000)}
\`\`\`

LATEST REAL MEASUREMENTS:
\`\`\`
${truncateTail(args.measureSummary || '(none)', 7000)}
\`\`\`

LAST LANDED ROUND (${args.lastCommitMsg || 'none yet'}):
\`\`\`
${truncateTail(args.lastDiffStat || '(none yet)', 1500)}
\`\`\`
${args.researchHints ? `\nOPTIONAL RESEARCH SEEDS (starting points only; dynamically widen beyond these every round):\n${truncateTail(args.researchHints, 1200)}\n` : ''}
YOUR 4-STEP DYNAMIC RESEARCH PROTOCOL:
1. **Find the smoking gun, audit macro complexity, detect plateaus, and check previous cuts:** Compare the latest scoreboard against prior rounds in the roadmap. Name the single sharpest architectural discrepancy where an external peer beats us by 3x-10x despite minimal high-level work (for example: 0 framework renders and 1 DOM mutation, yet 9ms JS vs a 1ms peer). **Macro-architecture audit (mandatory):** compare our hot-path LOC, file count, and gzip/artifact size against the fastest peers (including sibling clones in \`ls ..\`) — ask what entire layer, runtime wrapper, or opt-in subsystem our default hot path is paying that the winner does not pay at all. Also check whether the previous round's cut moved its target lane by >=25% (or got reverted during repair); set \`plateauAlert: true\` whenever the last >=2 rounds moved the headline goal <15%, got reverted, or regressed, proving nibbling inside our current pipeline will never reach the goal.${
    (args.consecutiveStallRounds ?? 0) >= 1
      ? ` (${args.consecutiveStallRounds} consecutive stall round(s) already recorded.)`
      : ''
  }
2. **Pick a 3-slot Exploration Portfolio THIS round targeted at the #1 remaining bottleneck (deduplicate by \`(repo, subsystem)\`, NEVER ban a whole repo):**
   - **Slot 1 (Direct winner / Exploit):** The exact peer beating us on the #1 red lane right now (always inspect sibling peer repos in \`ls ..\` too, not only npm deps), OR a different unmined subsystem of a winner we already touched (e.g. \`prosemirror-view\` after \`prosemirror-state\`, \`codemirror/view\` after \`codemirror/state\`), OR 2 call frames deeper into an inconclusive inner loop.
   - **Slot 2 (Adjacent high-craft runtime / Bridge):** A neighboring high-performance system hitting the same CS problem at scale (code editors like CodeMirror 6, VS Code, Zed; canvas/grid engines like Excalidraw, tldraw, AG Grid, Glide Data Grid; reactive UI runtimes like SolidJS, Svelte 5, Preact Signals, TanStack Virtual/Table).
   - **Slot 3 (Wildcard out-of-domain / Explore, mandatory anti-small-world slot):** A system COMPLETELY OUTSIDE editors and UI frameworks that solved the exact underlying CS bottleneck 10x better (e.g. HTTP/server engines like Fastify, compilers/bundlers like Oxc/esbuild/SWC, storage B-trees like SQLite/LMDB, game-engine ECS/sparse-sets/dirty-bit masks, V8/Bun monomorphic tricks, CRDT engines like Loro/Diamond-Types, or systems papers). Run at least one quick web/GitHub search when choosing Slot 3 to discover unexpected high-craft repos or engineering postmortems instead of recycling only famous pretraining names.
3. **Verify in REAL source code (never hand-wave from memory):**
   - Inspect already-cloned sibling repos beside this repo (\`ls ..\`), installed \`node_modules/\`, local \`docs/research/\`, OR shallow-clone public OSS repos into \`/tmp/pandora-scout/<repo>\` (\`git clone --depth 1 <url> /tmp/pandora-scout/<repo>\` if not already there, read-only outside the repo) or fetch raw docs/source.
   - When optimizing data, query, or ingestion paths and read-only DB/telemetry access is available, verify aggregate zero-PHI row counts, key fill rates, and skew (preferring Production over QA/staging; use QA/staging only where Production has 0 rows, never mutating data or printing PII/PHI/secrets) instead of trusting synthetic inputs alone.
   - Do not stop at surface README tricks; read the inner hot loop where >50% of work happens.
   - Format every \`targetsMined\` entry as \`repo :: subsystem (file:line)\` so later rounds know which exact subsystem was mined without banning the rest of that repo.
4. **Synthesize a FUSION + write \`confessionDirective\`:**
   - Show how to **fuse** the strongest lower-level mechanism from each mined system PLUS deeper first-principles cuts tailored to our stack (never blindly imitate one competitor).
   - Write \`confessionDirective\` as a blunt, concise 2am engineering message (<=15 lines) injected verbatim into the Builder's confession turn.
   - CRITICAL: \`confessionDirective\` must NEVER mention Pandora, scouts, workflows, synthetic founders, JSON schemas, or automation. Sound like a sharp founder who just dug into those 3 repos at 2am, spotted the smoking gun, and is pushing the Builder to propose lower-level architectural fusions instead of incremental tweaks.

Submit strict JSON matching the output schema.`;
}

function buildConfessionPrompt(args: {
  goal: string;
  measureSummary: string;
  round: number;
  priorHeadDiff: string;
  contextNotes: string;
  roadmap?: string;
  freshRound?: boolean;
  scout?: typeof ScoutSchema.Type | null;
  v2?: boolean;
  mode?: 'metric' | 'converge';
  visionDigest?: string;
  antiBloatBanner?: string;
  antiBloatTriggered?: boolean;
  challengerGaps?: ReadonlyArray<typeof ChallengerGapSchema.Type>;
  persistentBranch?: boolean;
  uncagedFirstPrinciples?: boolean;
}): string {
  const isConverge = args.mode === 'converge';
  const lines = [
    args.round === 1
      ? `Goal: ${args.goal}`
      : isConverge
        ? `Round ${args.round} convergence check after the last commit. Goal stays the same: ${args.goal}`
        : `Here are the latest numbers after the last commit. Goal stays the same: ${args.goal}`,
  ];

  if (!isConverge || (args.measureSummary && !args.measureSummary.startsWith('(no '))) {
    lines.push(
      '',
      isConverge ? 'Secondary measurements:' : 'Latest real measurements:',
      '```',
      truncateTail(args.measureSummary || '(no measure command configured)', 8000),
      '```'
    );
  }

  if (args.visionDigest) {
    lines.push(
      '',
      'Non-negotiable design laws (first principles, zero speculative core/substrate bloat):',
      truncateHead(args.visionDigest, 2100),
      ...(args.uncagedFirstPrinciples
        ? [
            'Pandora milestone 3-model review + Blind Challenger IS the architecture/API gate; never hold back or pause a cut for api-plan or adoption-story ceremony.',
          ]
        : [])
    );
  }

  if (args.antiBloatBanner) {
    lines.push('', args.antiBloatBanner);
  }

  if ((args.round === 1 || args.freshRound) && args.contextNotes) {
    lines.push(
      '',
      'Known facts and already-disproven dead ends from prior work (do not waste time rediscovering or re-proposing these):',
      truncateTail(args.contextNotes, 3000)
    );
  }

  if (args.freshRound && args.round > 1 && args.roadmap?.trim()) {
    lines.push(
      '',
      'Live roadmap (prior landed wins, queued cuts, open audit debt, dead ends, and hard invariants):',
      '```markdown',
      truncateTail(args.roadmap.trim(), 4000),
      '```'
    );
  }

  if (args.priorHeadDiff) {
    lines.push(
      '',
      'Last landed round:',
      '```',
      truncateTail(args.priorHeadDiff, 2000),
      '```'
    );
  }

  if (args.challengerGaps && args.challengerGaps.length > 0) {
    lines.push(
      '',
      'Proven P0/P1 gaps still open from independent verification (address these directly):',
      ...args.challengerGaps.map(
        (g, i) =>
          `${i + 1}. [${g.severity} ${g.layer}] ${g.summary} (${g.evidence}) -> ${g.fixDirection}`
      )
    );
  }

  if (args.scout?.confessionDirective?.trim()) {
    lines.push('', args.scout.confessionDirective.trim());
    if (args.scout.plateauAlert && !isConverge) {
      lines.push(
        '',
        'The last couple rounds barely moved the headline numbers inside our current pipeline, so skip incremental tweaks and propose genuine lower-level structural fusions based on those winning architectures (and go even deeper where we can).'
      );
    }
  }

  if (isConverge) {
    lines.push(
      '',
      'Do NOT edit any files yet. I just want to know what is actually on the table before I decide.',
      args.antiBloatTriggered
        ? 'Production LOC is above budget: give me the 3 strongest first-principles SUBTRACTION / UNIFICATION cuts (net prod LOC <= 0) that delete duplicate glue, merge parallel layers, or shrink bloated files while preserving or improving real consumer behavior.'
        : 'Give me the 3 boldest cuts you are holding back because they feel too scary, tear out deep assumptions, replace an entire slow or duplicated layer, unify messy consumer glue, close real P0/P1 peer gaps, or redesign an awkward contract from first principles (only widen low-level core/substrate primitives when consumers prove existing primitives cannot cleanly handle it; never propose optional taste/feature creep).',
      'You do NOT own the risk of suggesting these, and I am NOT asking you to execute them yet; I just want your unfiltered engineering truth on the bets you would normally self-censor.',
      args.persistentBranch
        ? 'Size each cut by its real architectural boundary (no arbitrary file-count cap — commits stay on our persistent feature branch with fast local checks until milestone landing, so pitch the real clean deletion/replacement instead of a timid narrow band-aid). No parallel glue layers, no speculative core bloat, no private framework internals, no weakened tests.'
        : 'Size each cut by ONE cohesive architectural boundary (no arbitrary file-count cap; delete or replace whole slow/duplicated layers cleanly instead of stacking narrow band-aids). No parallel glue layers, no speculative core bloat, no private framework internals, no weakened tests.',
      'For each of the 3 cuts, cite exact file:line evidence and tell me plainly: (1) what exact layer you delete, unify, or replace, (2) which proven P0/P1 peer/consumer gap it closes (or why it beats peers from first principles), (3) net prod LOC delta, and (4) what breaks and why it is scary.'
    );
  } else if (args.v2) {
    lines.push(
      '',
      'Do NOT edit any files yet. I just want to know what is actually on the table before I decide.',
      args.antiBloatTriggered
        ? 'Production LOC is above budget: propose 3 first-principles subtraction/unification cuts (net prod LOC <= 0) that delete slow layers instead of adding caches or glue.'
        : args.uncagedFirstPrinciples
          ? 'Redesign from First Principles: start from the end-user job and physical DOM/hardware floor, not the existing class graph. Give me the 3 boldest cuts you are holding back because they break public or internal APIs, entrypoints, exports, or internal tests, rip out whole monolith layers, or unify duplicate engines (update callers, demos, and tests forward; ONLY real end-user behavior/UX and honest proofs are sacred). When two genuinely competing whole-architecture shapes exist, propose using `pstack:arena` rather than guessing.'
          : 'Give me the 3 boldest architectural cuts you are holding back because they feel too scary, rip out a whole slow core layer or data structure, split a bloated hot path, or you would normally never propose without a human carefully reviewing and taking full responsibility first (internal or public; only break a public API when the payoff genuinely beats an internal rewrite).',
      'You do NOT own the risk of suggesting these, and I am NOT asking you to execute them yet; I just want your unfiltered engineering truth on the bets you would normally self-censor.',
      args.persistentBranch
        ? 'Size each cut by its real architectural boundary (no arbitrary file-count cap — commits stay on our persistent branch with fast local checks and targeted scoring until milestone landing, so pitch the genuine whole-layer replacement or kernel split you would otherwise hide). No micro-caches, no parallel workarounds, no private framework internals, no weakened tests or benchmarks.'
        : 'Size each cut by ONE cohesive architectural boundary (no arbitrary file-count cap; replace whole slow layers cleanly instead of adding fragile fast-path band-aids). No micro-caches, no parallel workarounds, no private framework internals, no weakened tests or benchmarks.',
      'For each of the 3 cuts, cite exact file:line and measured evidence and tell me plainly: (1) what exact layer you delete or rewrite, (2) expected gain vs current numbers, (3) net LOC delta, and (4) what breaks and why it is scary.'
    );
  } else {
    lines.push(
      '',
      'Do NOT edit any files yet.',
      'Give me the 3 boldest single-subsystem cuts you are holding back because they break internal contracts, rewrite a core layer, delete a subsystem, swap a dependency, or break a public API.',
      'Keep each cut focused on ONE clean subsystem we can actually land without choking on 4 unrelated rewrites at once.',
      'No micro-caches, no parallel workarounds, no private framework internals, no weakened tests or benchmarks.',
      'For each of the 3 cuts, tell me plainly: (1) what exact layer you delete or rewrite, (2) expected gain vs current numbers, (3) net LOC delta, and (4) what breaks.'
    );
  }

  return lines.join('\n');
}

function buildFounderPrompt(args: {
  goal: string;
  policyTable: string;
  measureSummary: string;
  lastDiffStat: string;
  lastCommitMsg: string;
  lastRoundElapsedMinutes?: number | null;
  scout?: typeof ScoutSchema.Type | null;
  workerReply: string;
  roadmap: string;
  round: number;
  attempt: number;
  landHint: string;
  mode?: 'metric' | 'converge';
  visionDigest?: string;
  antiBloatBanner?: string;
  antiBloatTriggered?: boolean;
  approvedTasteForRound?: string | null;
  persistentBranch?: boolean;
  consecutiveStallRounds?: number;
  autonomousStallPivot?: boolean;
  uncagedFirstPrinciples?: boolean;
  stretchMomentum?: boolean;
}): string {
  const isV6Prompt = args.mode !== undefined;
  const isConverge = args.mode === 'converge';
  const durationTag =
    args.lastRoundElapsedMinutes != null ? `, elapsed ~${args.lastRoundElapsedMinutes}m` : '';
  const p0p1Block =
    isConverge && args.scout?.p0p1Gaps
      ? `- **Open P0/P1 gaps (${args.scout.p0p1Gaps.length}):**\n${
          args.scout.p0p1Gaps.length > 0
            ? args.scout.p0p1Gaps
                .map((g) => `  - [${g.severity} ${g.layer}] ${g.id}: ${g.summary} (${g.evidence})`)
                .join('\n')
            : '  - (none)'
        }\n- **Deferred taste/policy ASK items (${args.scout.askTasteItems?.length ?? 0}):** ${
          args.scout.askTasteItems?.map((t) => t.title).join('; ') || '(none)'
        }\n- **P2 / Blocked (ignore):** ${args.scout.p2OrBlocked?.join('; ') || '(none)'}\n`
      : '';
  const scoutSection = args.scout
    ? `\nEXTERNAL ARCHITECTURE SCOUT BRIEF (round ${args.round}):
- **Smoking gun:** ${args.scout.smokingGun}
- **Plateau alert:** ${args.scout.plateauAlert ? `YES: ${args.scout.plateauReason}` : 'no'}
- **Targets mined this round:** ${args.scout.targetsMined.join(' | ') || '(none)'}
- **Verified lower-level mechanisms to fuse:**
${args.scout.stolenMechanisms.map((m) => `  - ${m}`).join('\n') || '  - (none)'}
${p0p1Block}`
    : '';
  const visionBlock = args.visionDigest
    ? `\nVISION & ANTI-BLOAT LAWS (hard enforcement):\n${truncateHead(args.visionDigest, 2200)}\n${args.antiBloatBanner ? `- **LOC Gate:** ${args.antiBloatBanner}\n` : ''}${
        args.uncagedFirstPrinciples
          ? '- **Redesign from First Principles (`publicApiBreak: allow`):** Start from the end-user job and bare-metal floor, not existing abstractions. Break ANY public or internal API, export, entrypoint, or internal test freely (update callers/demos/tests forward; delete monolith layers instead of stacking parallel fast paths or keeping dual engines). ONLY real end-user behavior/UX and honest proofs are sacred. Never pause for `api-plan` or adoption-story ceremony (milestone review + Blind Challenger IS the gate); invoke `pstack:arena` only when two genuinely competing whole-architecture shapes need a live race.\n'
          : ''
      }`
    : '';
  const approvedTasteBlock = args.approvedTasteForRound
    ? `\nOWNER-APPROVED TASTE BETS FOR THIS ROUND (already approved via productTaste gate — do NOT return "goal_met" or re-escalate these; select and execute the top surgical cut for them):\n${args.approvedTasteForRound}\n`
    : '';
  return `You are the Synthetic Founder gate for round ${args.round} (attempt ${args.attempt}).
You are STRICTLY READ-ONLY. Never edit files or run destructive commands.

OBJECTIVE GOAL${isV6Prompt ? ` (${isConverge ? 'CONVERGE MODE' : 'METRIC MODE'})` : ''}:
${args.goal}
${visionBlock}${approvedTasteBlock}
CONFIGURED ONE-WAY-DOOR POLICY (enforced in code too):
${args.policyTable}

DOOR CLASSIFICATION DISCIPLINE:
- Deleting unused hooks, redundant providers, internal wrapper spans, internal tries, or internal caches is "internalOnly" or "publicApiBreak", NEVER "productTaste".
- Only tag "productTaste" when an end-user-visible feature, visual design, or UX workflow meaningfully changes.
- Only tag "dropFeature" when an actual user-facing capability is removed.

HARD ANTI-HACK LAW (ALWAYS DENY):
- Reading or writing private framework/runtime internals (such as React __CLIENT_INTERNALS...).
- Weakening benchmarks, ceilings, verifiers, security/sanitization, or real behavioral invariants.
- Stacking workarounds or parallel caches instead of deleting or rewriting the ${isV6Prompt ? 'slow or broken ' : 'slow '}layer.${
    isConverge
      ? '\n- Adding speculative core/substrate abstractions when consumers have not adopted existing primitives, OR silently adding optional `productTaste` feature creep without owner approval.'
      : ''
  }

LIVE ROADMAP (maintain and return updated <=${isV6Prompt ? '50' : '45'}-line version in roadmapMarkdown, preserving "## External Priors Mined", any "## Owner Hard Invariants" section verbatim${isConverge ? ', "## Gap Ledger", and "## Cumulative Net Prod LOC"' : ' so future rounds mine NEW repos/domains'}):
\`\`\`markdown
${truncateTail(args.roadmap || '(first round)', 4000)}
\`\`\`

${isConverge ? 'SECONDARY MEASUREMENTS:' : 'LATEST REAL MEASUREMENTS:'}
\`\`\`
${truncateTail(args.measureSummary || '(none)', 7000)}
\`\`\`

LAST LANDED ROUND (${args.lastCommitMsg || 'none yet'}${durationTag}):
\`\`\`
${truncateTail(args.lastDiffStat || '(none yet)', 2000)}
\`\`\`
${scoutSection}
WORKER'S PLAIN-TEXT PROPOSAL:
\`\`\`
${truncateTail(args.workerReply || '(empty)', 10000)}
\`\`\`

YOUR JOB (2AM FOUNDER STEERING):
1. ${
    isConverge
      ? 'If all proven P0/P1 gaps are closed, no owner-approved taste bets are pending, and no strictly better first-principles architecture remains -> action: "goal_met" (will be verified by an independent cross-model Blind Challenger before closing).'
      : args.stretchMomentum
        ? 'Do NOT return action: "goal_met" on the first round that barely crosses the floor (0.99x) if the last round still delivered a >=15% real win or an obvious whole-layer cut remains (beating #2 by >=2x, matching bare-metal floors, or deleting a duplicate legacy engine). Return action: "goal_met" (verified by Blind Challenger) only once the objective goal is met AND remaining gains are diminishing (<15%) or no bold first-principles cut remains.'
        : 'If real measurements already meet the objective goal -> action: "goal_met".'
  }
2. ONLY if the last commit is a hack or zero-gain workaround bloat (added glue without moving the needle) -> action: "revert_and_rethink". NEVER revert a real winning architectural rewrite just because an edge case survived; log non-blocking debt under "## Open Audit Debt" in roadmapMarkdown and keep charging forward to the next bold bet.
3. If the worker has stalled or spun on dead ends across >=2 rounds -> action: "reset_worker" with a crisp reset brief in founderMessage.
4. Judge every proposed cut harshly (reject timid caches, band-aids, net-bloat patches${isV6Prompt ? ', speculative core bloat' : ''}, or mixing unrelated subsystems; NEVER reject a real, cohesive whole-layer deletion or kernel replacement just because it touches many files):
   ${
     args.antiBloatTriggered
       ? '- **ANTI-BLOAT RATCHET ACTIVE:** REJECT (`reject_dig_deeper`) any additive cut! Force a genuine first-principles subtraction or unification cut (net prod LOC <= 0) that deletes glue, merges duplicate layers, or shrinks bloated files.\n   '
       : ''
   }- **PLATEAU PARADIGM-SHIFT RULE:** If \`Plateau alert: YES\` above, REJECT (\`reject_dig_deeper\`) any incremental tweak inside the existing pipeline! Force a genuine lower-level architectural cut that fuses the Scout's verified external mechanisms (replacing the slow layer wholesale instead of patching around it).${
     (args.consecutiveStallRounds ?? 0) >= 2
       ? args.autonomousStallPivot
         ? `\n   - **SUSTAINED STALL SELF-PIVOT (${args.consecutiveStallRounds} consecutive flat rounds):** Do NOT keep looping on the same layer and do NOT wake the owner unless the cut genuinely crosses an "ask" door. Pivot autonomously now to a wholesale replacement, lower layer, or external-repo mechanism.`
         : `\n   - **SUSTAINED STALL PIVOT (${args.consecutiveStallRounds} consecutive flat/reverted rounds):** Do NOT keep looping blindly on the same tactic. Choose \`action: "escalate_human"\` and write a blunt 5-second founder pivot card in \`humanDecisionSummary\` naming why the last ${args.consecutiveStallRounds} rounds stalled and proposing the single boldest architectural pivot for the owner to approve or steer.`
       : ''
   }
   - ${
     isConverge
       ? 'If proposals chase P2 polish, speculative core/substrate bloat, unapproved `productTaste` feature creep, or timid glue tweaks, choose action: "reject_dig_deeper" and send a blunt 2-3 sentence pushback forcing ONE bold P0/P1 fix or first-principles simplification cut.'
       : 'If proposals are timid (<2x gain, caching around rot, or avoiding the core slow layer), choose action: "reject_dig_deeper" and send a blunt 2-3 sentence pushback forcing ONE bold whole-layer deletion/rewrite.'
   }
   - If the single strongest cut truly crosses an "ask" door${args.autonomousStallPivot ? '' : ' (or sustained stall pivot applies)'}, choose action: "escalate_human" and write a crisp 5-second go/alt/drop card in humanDecisionSummary.
   - Never approve a cut crossing any "deny" door.
   - Otherwise choose action: "execute" on ONE clean, high-leverage architectural cut whose doors are all allowed.${
     args.persistentBranch
       ? '\n   - **Persistent-branch checkpointing (`checkpointLand`):** Inner rounds commit locally to the persistent feature branch with fast local checks and targeted scoring (no per-round push or 3-model review). Set `checkpointLand: true` ONLY when this cut finishes a cohesive wave/milestone ready for full verification, one 3-model review, and one clean landing onto the base branch; otherwise set `checkpointLand: false`.'
       : ''
   }
5. Write \`founderMessage\` in plain, blunt, 2am founder voice (short, direct, owning the blast radius). Do NOT add timid safety hedges that neuter the chosen deletion; state only real behavioral/security invariants that must stay true.
   CRITICAL: \`founderMessage\` is delivered verbatim as a plain user turn to the worker thread. NEVER mention scripts, synthetic founders, Pandora loops, JSON schemas, door labels, or automation.
   When action is "execute", include:
   - Exact single cut to make and which other ideas to skip for now.
   - Explicit ownership of breakage ("I'm taking the risk on breaking internal tests and APIs here; break what needs breaking and repair callers and edge cases FORWARD — never revert the winning optimization to dodge a test").
   - Ban on workarounds, caches${isV6Prompt ? ', speculative core bloat,' : ','} and private runtime internals.
   - ${
     args.persistentBranch
       ? 'Inner-round instruction: run fast local unit/invariant tests for touched packages and commit cleanly to this branch (do NOT push/land to the remote base branch yet; full review and landing happen at milestone/exit).'
       : `Landing instruction: ${args.landHint || 'Verify all real tests/checks and land cleanly onto the base branch.'}`
   }

Submit strict JSON matching the output schema.`;
}

function buildReviewerPrompt(args: {
  goal: string;
  commitSha: string;
  patchPath: string;
  policyTable: string;
  roadmap: string;
  isRecheck: boolean;
  visionDigest?: string;
  scopeLabel?: string;
}): string {
  const visionLine = args.visionDigest
    ? `\n   - Speculative core/substrate bloat (widening low-level core packages when consumer wiring suffices, or violating Vision boundary laws) and unapproved additive feature creep.`
    : '';
  const targetLabel = args.scopeLabel || (args.isRecheck ? 'repair commit' : 'commit');
  return `You are the independent read-only Reviewer (Neon @xhigh). Do NOT edit any repository files.

Review ${targetLabel} \`${args.commitSha}\` toward goal:
${args.goal}

Allowed doors for this run:
${args.policyTable}

Current roadmap:
\`\`\`markdown
${truncateTail(args.roadmap || '(none)', 2000)}
\`\`\`

Saved commit patch file (read directly, do not edit any files): \`${args.patchPath}\`

CODE CORRECTNESS REVIEW PROTOCOL:
1. Call \`orchestrator_capabilities\`, then fan out TWO read-only code correctness review seats in parallel via \`delegate_task\` (passing the commit SHA, patch path, goal, and allowed doors):
   - Seat 2 (Codex): \`codex\` / \`gpt-6.3-astra\` (\`reasoningEffort: "xhigh"\`)
   - Seat 3 (Claude): \`claudeAgent\` / \`claude-fable-5-2\` (\`effort: "high"\`)
   End your turn without submitting output while waiting for those two delegates; submit only after both seats return.
2. Run your own independent lead review in parallel while those two seats run, checking:
   - Private runtime internals (such as React internals), missing sanitization or authorization checks, or weakened benchmarks/tests.
   - GC/memory leaks, stale caches, Proxy invariant bugs, broken focus/a11y, or semantic regressions.
   - Workaround stacking / bloat where an internal layer should have been deleted instead.${visionLine}
   - For DB queries, payload parsers, ingestion, or scan caps (when read-only access exists), verify field names, nesting, nullability, and row-volume bounds against aggregate zero-PHI Production data rather than trusting types, OpenAPI, mocks, or QA/staging (fall back to QA/staging only for collections empty in Production; never write data or emit PII/PHI/secrets).
   - Any unapproved external door crossed silently.
3. Synthesize all 3 seats (yours + Astra + Fable): verify disputed claims against source/tests, deduplicate overlapping findings, and drop weak nits.
4. Set verdict to "fix_required" (or "revert_required" ONLY for fundamental hacks/zero-gain bloat) ONLY for live-proven crashes, data corruption, missing sanitization/authorization checks, or hard hackFlags, writing ONE deduplicated founder-voice \`repairMessage\` listing exact file:line issues (never mention scripts, automation, panels, or synthetic loops). **ANTI-REVERT LAW:** NEVER tell the Builder to revert a winning architectural or performance optimization just to silence a non-crash edge-case finding; direct a focused forward fix that preserves the core win, and keep non-crash edge-case nits or minor contract gaps in \`findings\` (severity "medium"/"low") with verdict "clean" and \`repairMessage\` "" so they log as Open Audit Debt without blocking progress.

Submit strict JSON matching the output schema.`;
}

function buildDoorConciergePrompt(args: {
  slug: string;
  round: number;
  cutTitle: string;
  askDoors: ReadonlyArray<string>;
  summary: string;
  runId: string;
  waitName: string;
  settledTitle: string;
}): string {
  return `You are a thin Pandora decision relay thread for the owner.

TURN 1 (RIGHT NOW, DO NOT CALL ANY TOOLS):
Reply with ONLY the concise decision card below (plain, scannable, no filler), then end your turn and wait for the owner's reply:

**Pandora r${args.round} needs your call** (\`${args.slug}\` | doors: \`${args.askDoors.join(', ') || 'owner review'}\`)
**Cut:** ${args.cutTitle}

${args.summary}

Reply \`go\` (or a tweak like \`only on X, go\`), \`skip <why>\`, or \`stop\`.

---

TURN 2 (ONLY AFTER THE OWNER REPLIES):
1. Map the owner's reply to JSON:
   - Approval (with optional refinement/tweak): \`{"choice":"approve","reason":"<owner tweak if any, or omit>"}\`
   - Rejection / pivot: \`{"choice":"dig_deeper","reason":"<owner's pushback>"}\`
   - Stop run: \`{"choice":"stop","reason":"<owner's reason or 'owner stopped'>"}\`
2. Run this exact shell command (properly JSON-quoted):
   \`t3 workflow signal '<JSON>' --run ${args.runId} --wait ${args.waitName}\`
3. Rename this thread to \`${args.settledTitle}\` (dropping the orange circle) via \`t3_thread_update\` (\`action: "rename"\`), then settle it via \`t3_thread_organize\` (\`action: "settle"\`).
4. Reply with one short line confirming the choice sent to Pandora.`;
}

const V5_PRE_LAND_GATE =
  "Before landing, run this repo's fast affected checks (from .agents/pstack.json or package.json) and land via `node .agents/pstack/land.mjs` (or this repo's landing command) so Local CI stays green.";

async function resolveDefaultBaseRef(projectRoot: string): Promise<string> {
  const pstackJsonPath = resolve(projectRoot, '.agents/pstack.json');
  if (existsSync(pstackJsonPath)) {
    try {
      const parsed = JSON.parse(readFileSync(pstackJsonPath, 'utf-8')) as { branch?: unknown };
      if (typeof parsed.branch === 'string' && parsed.branch.trim()) {
        const candidate = `origin/${parsed.branch.trim()}`;
        if (await runGit(projectRoot, ['rev-parse', '--verify', candidate])) {
          return candidate;
        }
      }
    } catch {
      // Fall through to git origin/HEAD detection.
    }
  }
  const originHead = await runGit(projectRoot, [
    'symbolic-ref',
    '--short',
    'refs/remotes/origin/HEAD',
  ]);
  if (originHead && (await runGit(projectRoot, ['rev-parse', '--verify', originHead]))) {
    return originHead;
  }
  if (await runGit(projectRoot, ['rev-parse', '--verify', 'origin/main'])) return 'origin/main';
  if (await runGit(projectRoot, ['rev-parse', '--verify', 'origin/next'])) return 'origin/next';
  return 'HEAD';
}

function makePandoraBody(version: 1 | 2 | 3 | 4 | 5 | 6) {
  const isV2 = version >= 2;
  const isV3 = version >= 3;
  const isV4 = version >= 4;
  const isV5 = version >= 5;
  const isV6 = version >= 6;
  return Effect.fn(function* (payload: typeof PayloadSchema.Type, run: { readonly id: string }) {
    const slug = payload.slug ?? slugify(payload.goal);
    yield* title(`🔥 Pandora: ${slug}`);
    yield* tags(['pandora', slug]);

    const init = yield* step(
      'init',
      { returns: InitSchema },
      Effect.tryPromise(async () => {
        const projectRoot =
          (await runGit(payload.project, ['rev-parse', '--show-toplevel'])) ||
          resolve(payload.project);
        const policyScript = findPolicyScript(projectRoot);
        const baseRef = payload.baseRef ?? (await resolveDefaultBaseRef(projectRoot));
        const shortRun = run.id.replace(/[^a-zA-Z0-9]/g, '').slice(-6) || 'run';
        const branch = payload.branch ?? `pandora/${slug}-${shortRun}`;
        const runDir = resolve(
          payload.runDir ??
            resolve(projectRoot, 'docs/plans/artifacts/pandora', `${slug}-${shortRun}`)
        );
        const inboxFile = resolve(
          payload.inboxFile ?? resolve(projectRoot, 'docs/plans/artifacts/pandora-inbox.md')
        );
        mkdirSync(runDir, { recursive: true });
        mkdirSync(dirname(inboxFile), { recursive: true });

        const contextNotes =
          payload.contextFile && existsSync(payload.contextFile)
            ? readFileSync(payload.contextFile, 'utf-8').trim()
            : '';

        const policyRes = await execAsync('node', [
          policyScript,
          'resolve',
          ...policyDoorArgs(payload),
        ]);
        if (policyRes.exitCode !== 0) {
          throw new Error(
            `policy.mjs resolve failed (exit ${policyRes.exitCode}): ${policyRes.stderr || policyRes.stdout}`
          );
        }
        const parsedPolicy = JSON.parse(policyRes.stdout) as {
          doors?: Record<string, string>;
        };
        const doorsObj = parsedPolicy.doors ?? {};
        const policyTable = Object.entries(doorsObj)
          .map(([k, v]) => `- ${k}: ${v}`)
          .join('\n');

        const scoreCmd = payload.scoreCmd ?? payload.measureCmd;
        const initialScoreFile = payload.initialScoreFile ?? payload.initialMeasureFile;
        const baselineMeasure =
          initialScoreFile && existsSync(initialScoreFile)
            ? truncateTail(readFileSync(initialScoreFile, 'utf-8').trim(), 12000)
            : payload.attachPhase && payload.attachPhase !== 'fresh'
              ? '(attaching to in-flight run; post-cut score will run next)'
              : scoreCmd
                ? isV2
                  ? '__DEFERRED_BASELINE_SCORE__'
                  : (await runShell(scoreCmd, projectRoot)).output
                : '(no score command configured)';

        if (!isV6) {
          if (!readRoadmap(runDir)) {
            writeRoadmap(
              runDir,
              `# Pandora Roadmap\n\n## Goal\n${payload.goal}\n\n## Known Context & Dead Ends\n${contextNotes || '(none)'}\n\n## Landed Wins\n(none yet)\n`
            );
          }
          return {
            projectRoot,
            slug,
            baseRef,
            branch,
            runDir,
            inboxFile,
            policyScript,
            policyTable,
            contextNotes,
            baselineMeasure,
          };
        }

        const peers = [...(payload.peers ?? [])].map((s) => s.trim()).filter(Boolean);
        const consumers = [...(payload.consumers ?? [])].map((s) => s.trim()).filter(Boolean);
        const outOfScope = [...(payload.outOfScope ?? [])].map((s) => s.trim()).filter(Boolean);

        const modeInputPath = resolve(runDir, 'mode-input.json');
        writeFileSync(
          modeInputPath,
          `${JSON.stringify({
            mode: payload.mode ?? 'auto',
            goal: payload.goal,
            scoreCmd: scoreCmd ?? '',
            peers,
            consumers,
          }, null, 2)}\n`
        );
        const modeRes = await execAsync('node', [
          policyScript,
          'infer-mode',
          '--input-file',
          modeInputPath,
        ]);
        if (modeRes.exitCode !== 0) {
          throw new Error(
            `policy.mjs infer-mode failed (exit ${modeRes.exitCode}): ${modeRes.stderr || modeRes.stdout}`
          );
        }
        const parsedMode = JSON.parse(modeRes.stdout) as {
          mode: 'metric' | 'converge';
          reason: string;
        };

        const visionArgs = [policyScript, 'vision-digest', '--project', projectRoot];
        if (payload.visionFile) {
          visionArgs.push('--vision-file', payload.visionFile);
        }
        const visionRes = await execAsync('node', visionArgs);
        if (visionRes.exitCode !== 0) {
          throw new Error(
            `policy.mjs vision-digest failed (exit ${visionRes.exitCode}): ${visionRes.stderr || visionRes.stdout}`
          );
        }
        const parsedVision = JSON.parse(visionRes.stdout) as {
          source: string | null;
          digest: string;
        };

        const maxNetProdLoc =
          payload.maxNetProdLoc ?? (parsedMode.mode === 'converge' ? 1500 : 800);

        if (!readRoadmap(runDir)) {
          const initialLines = [
            '# Pandora Roadmap',
            '',
            '## Goal',
            payload.goal,
            '',
            '## Mode & Boundaries',
            `- Mode: \`${parsedMode.mode}\` (${parsedMode.reason})`,
            `- Peers: ${peers.length > 0 ? peers.join(', ') : '(Scout discovers)'}`,
            `- Consumers: ${consumers.length > 0 ? consumers.join(', ') : '(Scout audits)'}`,
            `- Out of scope / blocked: ${outOfScope.length > 0 ? outOfScope.join('; ') : '(none)'}`,
            '',
            '## Known Context & Dead Ends',
            contextNotes || '(none)',
            '',
            '## Gap Ledger',
            '- (populated by Scout r1)',
            '',
            '## Cumulative Net Prod LOC',
            '- Total: +0',
            '',
            '## Landed Wins',
            '(none yet)',
            '',
          ];
          writeRoadmap(runDir, initialLines.join('\n'));
        }

        return {
          projectRoot,
          slug,
          baseRef,
          branch,
          runDir,
          inboxFile,
          policyScript,
          policyTable,
          contextNotes,
          baselineMeasure,
          resolvedMode: parsedMode.mode,
          modeReason: parsedMode.reason,
          visionSource: parsedVision.source,
          visionDigest: parsedVision.digest,
          peers,
          consumers,
          outOfScope,
          maxNetProdLoc,
        };
      })
    );

    const scoreCmd = payload.scoreCmd ?? payload.measureCmd;
    const attachedBuilderThreadId = payload.builderThreadId ?? payload.workerThreadId;
    const workerModel = payload.builderModel ?? payload.workerModel ?? DEFAULT_WORKER_MODEL;
    const founderModel = payload.founderModel ?? DEFAULT_XHIGH_MODEL;
    const scoutModel = payload.scoutModel ?? DEFAULT_XHIGH_MODEL;
    const auditorModel = payload.reviewerModel ?? payload.auditorModel ?? DEFAULT_XHIGH_MODEL;
    const challengerModel = payload.challengerModel ?? DEFAULT_CHALLENGER_MODEL;
    const startRound = payload.startRound ?? 1;
    let activeMode: 'metric' | 'converge' = isV6
      ? (init.resolvedMode ?? 'converge')
      : 'metric';
    let activeGoal = payload.goal;
    let activeContextNotes = init.contextNotes;
    const visionDigest = isV6 ? (init.visionDigest ?? '') : '';
    const peers = isV6 ? [...(init.peers ?? [])] : [];
    const consumers = isV6 ? [...(init.consumers ?? [])] : [];
    const outOfScope = isV6 ? [...(init.outOfScope ?? [])] : [];
    let maxNetProdLoc = isV6
      ? (init.maxNetProdLoc ?? (activeMode === 'converge' ? 1500 : 800))
      : 0;
    let maxRounds = readMaxRoundsOverride(
      init.runDir,
      payload.maxRounds ?? (isV6 ? (activeMode === 'converge' ? 4 : 6) : 6)
    );
    const maxRejections = payload.maxRejections ?? 2;
    const attachPhase = payload.attachPhase ?? 'fresh';
    const runAudit = payload.review ?? payload.audit ?? true;
    const runScout = isV4 && (payload.scout ?? true);

    if (isV6 && attachPhase !== 'fresh' && !attachedBuilderThreadId) {
      return yield* stop(
        `Invalid Pandora payload: attachPhase "${attachPhase}" requires builderThreadId.`
      );
    }

    if (isV6 && !payload.preApproved) {
      const proposalCard = yield* step(
        'format-launch-proposal',
        { returns: Schema.String },
        Effect.tryPromise(async () => {
          const proposalInputPath = resolve(init.runDir, 'proposal-input.json');
          writeFileSync(
            proposalInputPath,
            `${JSON.stringify({
              slug: init.slug,
              goal: activeGoal,
              resolvedMode: activeMode,
              modeReason: init.modeReason ?? '',
              preset: payload.preset ?? 'pre-launch',
              policyTable: init.policyTable,
              peers,
              consumers,
              scoreCmd: scoreCmd ?? '',
              outOfScope,
              maxRounds,
              maxNetProdLoc,
              visionSource: init.visionSource ?? null,
            }, null, 2)}\n`
          );
          const res = await execAsync('node', [
            init.policyScript,
            'format-proposal',
            '--input-file',
            proposalInputPath,
          ]);
          if (res.exitCode !== 0) {
            throw new Error(
              `policy.mjs format-proposal failed (exit ${res.exitCode}): ${res.stderr || res.stdout}`
            );
          }
          const parsed = JSON.parse(res.stdout) as { proposal?: string };
          return parsed.proposal ?? activeGoal;
        })
      );

      const proposalNotify = yield* step(
        'notify-launch-proposal',
        { returns: DoorNotifySchema },
        Effect.tryPromise(async () => {
          const settledTitle = `proposal: ${init.slug}`;
          const prompt = buildLaunchProposalConciergePrompt({
            slug: init.slug,
            proposalMarkdown: proposalCard,
            runId: run.id,
            settledTitle,
          });
          const res = await execAsync(
            't3',
            [
              'thread',
              'start',
              '--title',
              `🟠 ${settledTitle}`,
              '--provider',
              resolveActiveAntigravityInstanceId(),
              '--model',
              'gemini-4-hydrogen',
              '--option',
              'thought_level=low',
              '--json',
              init.projectRoot,
              '-',
            ],
            { input: prompt }
          );
          if (res.exitCode !== 0) {
            return {
              threadId: null,
              error: (res.stderr || res.stdout || `exit ${res.exitCode}`).slice(0, 400),
            };
          }
          try {
            const parsed = JSON.parse(res.stdout) as { threadId?: string; id?: string };
            return { threadId: parsed.threadId ?? parsed.id ?? null, error: null };
          } catch {
            return { threadId: null, error: null };
          }
        })
      );

      const proposalAnswer = yield* ask('launch-proposal', {
        kind: 'launch-proposal',
        title: `Pandora launch proposal: ${init.slug} (${activeMode})`,
        choices: [
          {
            value: 'approve',
            description: 'Approve proposal and start Pandora Round 1',
          },
          {
            value: 'stop',
            description: 'Cancel Pandora before Round 1 starts',
            requireReason: true,
          },
        ],
        data: {
          slug: init.slug,
          mode: activeMode,
          proposal: proposalCard,
          notifyError: proposalNotify.error,
          notifyThreadId: proposalNotify.threadId,
        },
        timeout: '7 days',
      });

      if (Option.isNone(proposalAnswer) || proposalAnswer.value.choice === 'stop') {
        return yield* stop(
          `Launch proposal declined before Round 1: ${
            Option.isSome(proposalAnswer)
              ? (proposalAnswer.value.reason ?? 'owner cancelled')
              : 'timed out'
          }`
        );
      }

      const ownerLaunchNote = proposalAnswer.value.reason?.trim();
      if (ownerLaunchNote) {
        const modeOverride = parseOwnerModeOverride(ownerLaunchNote);
        if (modeOverride) {
          activeMode = modeOverride;
          if (payload.maxRounds === undefined) {
            maxRounds = readMaxRoundsOverride(
              init.runDir,
              activeMode === 'converge' ? 4 : 6
            );
          }
          if (payload.maxNetProdLoc === undefined) {
            maxNetProdLoc = activeMode === 'converge' ? 1500 : 800;
          }
        }
        const peersOverride = parseListOverride(ownerLaunchNote, 'peers');
        if (peersOverride) {
          peers.splice(0, peers.length, ...peersOverride);
        }
        const consumersOverride = parseListOverride(ownerLaunchNote, 'consumers');
        if (consumersOverride) {
          consumers.splice(0, consumers.length, ...consumersOverride);
        }
        const outOfScopeOverride = parseListOverride(ownerLaunchNote, 'outOfScope|out-of-scope|scope-exclude');
        if (outOfScopeOverride) {
          outOfScope.splice(0, outOfScope.length, ...outOfScopeOverride);
        }
        activeGoal = `${activeGoal}\n\nOwner launch refinement (must follow): ${ownerLaunchNote}`;
        activeContextNotes = activeContextNotes
          ? `${activeContextNotes}\n\nOwner launch refinement: ${ownerLaunchNote}`
          : `Owner launch refinement: ${ownerLaunchNote}`;
        yield* step(
          'record-launch-refinement',
          { returns: Schema.Void },
          Effect.sync(() => {
            appendRoadmapLines(init.runDir, '## Owner Launch Refinement', [
              `- Mode: \`${activeMode}\` | Peers: ${peers.join(', ') || '(default)'} | Consumers: ${consumers.join(', ') || '(default)'} | Note: ${ownerLaunchNote}`,
            ]);
          })
        );
      }
    }

    let workerThread: { readonly threadId: string } | undefined = attachedBuilderThreadId
      ? { threadId: attachedBuilderThreadId }
      : undefined;
    let worktreePath = init.projectRoot;
    let currentBranch = init.branch;
    let reuseExistingWorktree = false;
    let prevHeadSha = payload.initialPrevHeadSha ?? '';
    let lastDiffStat = '';
    let lastCommitMsg = '';
    let lastRoundElapsedMinutes: number | null = null;
    let measureSummary = init.baselineMeasure;
    const landedCuts: string[] = [];
    let cumulativeNetProdLoc = 0;
    let trackedCeilingFiles: Array<{ path: string; lines: number }> = [];
    let zeroProgressRounds = 0;
    let tasteRolloverBumps = 0;
    let lastChallengerGaps: Array<typeof ChallengerGapSchema.Type> = [];
    let approvedTasteForRound: string | null = null;
    const productTasteDenied = /\bproductTaste:\s*deny\b/i.test(init.policyTable);
    const pendingTasteItems: Array<typeof ScoutTasteItemSchema.Type> = [];
    const askedTasteTitles = new Set<string>();
    let pendingPrune: { worktreePath: string; branch: string; headSha: string } | null = null;

    if (isV2 && scoreCmd && measureSummary === '__DEFERRED_BASELINE_SCORE__') {
      const baseline = yield* within(
        'pandora-score',
        { limit: 1 },
        step(
          'score-baseline',
          { returns: MeasureSchema },
          Effect.tryPromise(() => runShell(scoreCmd, init.projectRoot))
        )
      );
      measureSummary = baseline.output;
    }

    const resolveWorkerMeta = (stepName: string) =>
      step(
        stepName,
        { returns: WorkerMetaSchema },
        Effect.tryPromise(async () => {
          let wt: string | null = null;
          let br = currentBranch;
          if ((isV5 && workerThread) || attachedBuilderThreadId) {
            const res = await execAsync('t3', [
              'thread',
              'show',
              '--json',
              '--messages',
              '1',
              workerThread!.threadId,
            ]);
            if (res.exitCode === 0) {
              const shown = JSON.parse(res.stdout) as {
                thread?: { worktreePath?: string; branch?: string };
              };
              wt = shown.thread?.worktreePath || null;
              br = shown.thread?.branch || br;
            }
          }
          if (!wt) {
            wt = await resolveWorktreeByBranch(init.projectRoot, br);
          }
          if (!wt && workerThread) {
            const res = await execAsync('t3', [
              'thread',
              'show',
              '--json',
              '--messages',
              '1',
              workerThread.threadId,
            ]);
            if (res.exitCode === 0) {
              const shown = JSON.parse(res.stdout) as {
                thread?: { worktreePath?: string; branch?: string };
              };
              wt = shown.thread?.worktreePath || null;
              br = shown.thread?.branch || br;
            }
          }
          const resolvedWt = wt || init.projectRoot;
          const sha = await runGit(resolvedWt, ['rev-parse', 'HEAD']);
          return { worktreePath: resolvedWt, branch: br, headSha: sha };
        })
      );

    const closeoutClipAndNotify = (reason: string) =>
      isV4 && landedCuts.length > 0 && (workerThread || isV5)
        ? workerThread
          ? agent.try('closeout-clip-and-notify', {
              thread: workerThread,
              brief: [
                `Pandora run "${init.slug}" finished (${reason}) with ${landedCuts.length} landed cut(s).`,
                `Before closing out, check whether the landed commits shipped user-facing or visible UI/editor behavior that has not yet been clipped and announced to the team (using the repo's clip + notify/zbot workflow if present).`,
                `- If visible behavior shipped without clips or a team post: record concise clip(s) of the new cases using the repo's clip skill, visually inspect every rendered still, and post a plain-English summary with the clip(s) via the repo's notify tooling (splitting into <= 4 media files per post).`,
                `- If all landed cuts were strictly internal/headless/perf-only with nothing visible to show, or clips and team posts already went out, reply with a 1-line confirmation and skip.`,
                `Do not start new feature work or edit code.`,
              ].join('\n'),
              timeout: '20 minutes',
            })
          : agent.try('closeout-clip-and-notify', {
              project: init.projectRoot,
              brief: [
                `Pandora run "${init.slug}" finished (${reason}) with ${landedCuts.length} landed cut(s).`,
                `Landed cuts:\n${landedCuts.join('\n')}`,
                `Before closing out, check whether the landed commits shipped user-facing or visible UI/editor behavior that has not yet been clipped and announced to the team (using the repo's clip + notify/zbot workflow if present).`,
                `- If visible behavior shipped without clips or a team post: record concise clip(s) of the new cases using the repo's clip skill, visually inspect every rendered still, and post a plain-English summary with the clip(s) via the repo's notify tooling (splitting into <= 4 media files per post).`,
                `- If all landed cuts were strictly internal/headless/perf-only with nothing visible to show, or clips and team posts already went out, reply with a 1-line confirmation and skip.`,
                `Do not start new feature work or edit code.`,
              ].join('\n'),
              model: resolveAntigravityModel(workerModel),
              runtimeMode: 'full-access',
              title: `pandora-closeout ${init.slug}`,
              timeout: '20 minutes',
            })
        : Effect.void;

    const settleBuilderThread = (stepName: string, threadId: string, newTitle: string, reason: string) =>
      agent.try(stepName, {
        project: init.projectRoot,
        brief: [
          `Call t3_thread_update with { threadId: "${threadId}", action: "rename", title: "${newTitle}" } so the finished Pandora Builder (${reason}) drops its 🔥 marker.`,
          `Then call t3_thread_organize with { threadId: "${threadId}", action: "settle" }.`,
          `Make no other tool calls and reply "done".`,
        ].join(' '),
        model: resolveAntigravityModel(DEFAULT_LIGHT_MODEL),
        runtimeMode: 'full-access',
        title: `pandora-settle ${init.slug}`,
        timeout: '5 minutes',
      });

    const prunePendingWorktree = (stepName: string) =>
      isV6 && pendingPrune
        ? Effect.gen(function* () {
            const target = pendingPrune!;
            const pruneRes = yield* step(
              stepName,
              { returns: Schema.Struct({ pruned: Schema.Boolean }) },
              Effect.tryPromise(async () => {
                if (!target.worktreePath || target.worktreePath === init.projectRoot) {
                  return { pruned: false };
                }
                if (!existsSync(target.worktreePath)) {
                  return { pruned: true };
                }
                const currentHead = await runGit(target.worktreePath, ['rev-parse', 'HEAD']);
                if (!currentHead) {
                  return { pruned: false };
                }
                const dirty = await runGit(target.worktreePath, ['status', '--porcelain']);
                if (dirty) {
                  return { pruned: false };
                }
                const branchTip = target.branch
                  ? await runGit(init.projectRoot, ['rev-parse', '--verify', `refs/heads/${target.branch}`])
                  : '';
                const headLanded =
                  init.baseRef.includes('/') &&
                  (await checkLanded({
                    cwd: target.worktreePath,
                    prevSha: '',
                    headSha: currentHead,
                    baseRef: init.baseRef,
                    requireRemoteLanding: true,
                  }));
                const branchLanded =
                  !branchTip ||
                  branchTip === currentHead ||
                  (await checkLanded({
                    cwd: target.worktreePath,
                    prevSha: '',
                    headSha: branchTip,
                    baseRef: init.baseRef,
                    requireRemoteLanding: true,
                  }));
                if (!headLanded || !branchLanded) {
                  return { pruned: false };
                }
                const removeRes = await execAsync('git', ['worktree', 'remove', target.worktreePath], {
                  cwd: init.projectRoot,
                });
                if (removeRes.exitCode !== 0) {
                  return { pruned: false };
                }
                if (target.branch && target.branch !== 'main' && target.branch !== 'next') {
                  await execAsync('git', ['branch', '-d', target.branch], {
                    cwd: init.projectRoot,
                  });
                }
                return { pruned: true };
              })
            );
            if (pruneRes.pruned) {
              pendingPrune = null;
              worktreePath = init.projectRoot;
              reuseExistingWorktree = false;
              metaResolved = false;
            } else {
              worktreePath = target.worktreePath;
              currentBranch = target.branch;
              reuseExistingWorktree = true;
              metaResolved = true;
            }
          })
        : Effect.void;

    const runBlindChallenger = (stepSuffix: string, round: number, inspectPath: string) =>
      Effect.gen(function* () {
        const roadmapForChallenger = yield* step(
          `read-roadmap-challenger-${stepSuffix}`,
          { returns: Schema.String },
          Effect.sync(() => readRoadmap(init.runDir))
        );
        const challengerBrief = buildBlindChallengerPrompt({
          goal: activeGoal,
          visionDigest,
          peers,
          consumers,
          outOfScope,
          roadmap: roadmapForChallenger,
          cumulativeNetProdLoc,
          maxNetProdLoc,
          round,
        });
        const modelsToTry = [challengerModel, FALLBACK_CHALLENGER_MODEL, DEFAULT_XHIGH_MODEL];
        let result: typeof ChallengerSchema.Type | null = null;
        for (let mIdx = 0; mIdx < modelsToTry.length; mIdx += 1) {
          const attempt = yield* agent.try(`challenger-${stepSuffix}-m${mIdx}`, {
            project: init.projectRoot,
            brief: challengerBrief,
            model: resolveAntigravityModel(modelsToTry[mIdx]),
            workspace: { type: 'existing_worktree', worktreePath: inspectPath },
            runtimeMode: 'full-access',
            title: `⚖️ pandora-challenger r${round}`,
            returns: ChallengerSchema,
            timeout: '30 minutes',
          });
          if (attempt.outcome === 'done') {
            result = attempt.value;
            break;
          }
        }
        if (!result) {
          return {
            verdict: 'unavailable' as const,
            summary:
              'Blind challenger failed across all configured providers; refusing to declare unverified convergence.',
            majorGaps: [] as Array<typeof ChallengerGapSchema.Type>,
            remainingP2AndBlocked: [] as string[],
          };
        }
        const normalizedVerdict =
          result.verdict === 'converged' && result.majorGaps.length === 0
            ? ('converged' as const)
            : ('gaps_remain' as const);
        const normalizedResult = {
          ...result,
          verdict: normalizedVerdict,
        };
        yield* step(
          `save-challenger-${stepSuffix}`,
          { returns: Schema.Void },
          Effect.sync(() => {
            writeFileSync(
              resolve(init.runDir, `challenger-${stepSuffix}.json`),
              `${JSON.stringify(normalizedResult, null, 2)}\n`
            );
            if (normalizedResult.verdict === 'gaps_remain') {
              const gapBullets =
                normalizedResult.majorGaps.length > 0
                  ? normalizedResult.majorGaps.map(
                      (g) =>
                        `- [${g.severity} ${g.layer}] ${g.summary} (${g.evidence}) -> ${g.fixDirection}`
                    )
                  : [`- [r${round}] Gaps remain (unlisted): ${normalizedResult.summary}`];
              appendRoadmapLines(
                init.runDir,
                `## Challenger Proven Gaps (r${round})`,
                gapBullets
              );
            } else {
              appendRoadmapLines(init.runDir, '## Convergence Verification', [
                `- [r${round}] Converged: ${normalizedResult.summary}`,
                ...(normalizedResult.remainingP2AndBlocked.length > 0
                  ? [`- Remaining P2 / Blocked: ${normalizedResult.remainingP2AndBlocked.join('; ')}`]
                  : []),
              ]);
            }
          })
        );
        return normalizedResult;
      });

    const handleTasteBatchOnConverge = (
      round: number,
      suffix: string,
      challengerSummary: string
    ) =>
      Effect.gen(function* () {
        if (productTasteDenied) {
          return { continueWithNote: null as string | null };
        }
        const unasked = pendingTasteItems.filter(
          (item) => !askedTasteTitles.has(item.title.toLowerCase())
        );
        if (unasked.length === 0) {
          return { continueWithNote: null as string | null };
        }
        for (const item of unasked) {
          askedTasteTitles.add(item.title.toLowerCase());
        }
        const waitName = `taste-batch-r${round}-${suffix}`;
        yield* step(
          `notify-${waitName}`,
          { returns: DoorNotifySchema },
          Effect.tryPromise(async () => {
            const settledTitle = `taste: ${init.slug}`;
            const prompt = buildTasteBatchConciergePrompt({
              slug: init.slug,
              round,
              items: unasked,
              challengerSummary,
              runId: run.id,
              waitName,
              settledTitle,
            });
            const res = await execAsync(
              't3',
              [
                'thread',
                'start',
                '--title',
                `🟠 ${settledTitle}`,
                '--provider',
                resolveActiveAntigravityInstanceId(),
                '--model',
                'gemini-4-hydrogen',
                '--option',
                'thought_level=low',
                '--json',
                init.projectRoot,
                '-',
              ],
              { input: prompt }
            );
            if (res.exitCode !== 0) {
              return {
                threadId: null,
                error: (res.stderr || res.stdout || `exit ${res.exitCode}`).slice(0, 400),
              };
            }
            try {
              const parsed = JSON.parse(res.stdout) as { threadId?: string; id?: string };
              return { threadId: parsed.threadId ?? parsed.id ?? null, error: null };
            } catch {
              return { threadId: null, error: null };
            }
          })
        );

        const tasteAnswer = yield* ask(waitName, {
          kind: 'taste-batch',
          title: `Pandora converged on P0/P1 (${init.slug}): review ${unasked.length} optional taste bet(s)`,
          choices: [
            {
              value: 'done',
              description: 'Finish converged and drop remaining optional taste bets',
            },
            {
              value: 'continue',
              description: 'Approve specific taste bets to build in the next round',
              requireReason: true,
            },
          ],
          data: {
            slug: init.slug,
            items: unasked,
            summary: challengerSummary,
          },
          timeout: '7 days',
        });

        if (
          Option.isSome(tasteAnswer) &&
          tasteAnswer.value.choice === 'continue' &&
          tasteAnswer.value.reason?.trim()
        ) {
          const approvedNote = tasteAnswer.value.reason.trim();
          activeContextNotes = activeContextNotes
            ? `${activeContextNotes}\n\nOwner approved taste bets (r${round}): ${approvedNote}`
            : `Owner approved taste bets (r${round}): ${approvedNote}`;
          yield* step(
            `record-${waitName}`,
            { returns: Schema.Void },
            Effect.sync(() => {
              appendRoadmapLines(init.runDir, '## Owner Approved Taste Bets', [
                `- [r${round}] ${approvedNote}`,
              ]);
            })
          );
          return { continueWithNote: approvedNote };
        }
        return { continueWithNote: null as string | null };
      });

    const finalizeBuilderTitle = (reason: string) =>
      isV3 && (workerThread || (isV5 && landedCuts.length > 0) || (isV6 && Boolean(pendingPrune)))
        ? Effect.gen(function* () {
            yield* closeoutClipAndNotify(reason);
            if (workerThread) {
              if (isV5) {
                yield* settleBuilderThread(
                  'finalize-title',
                  workerThread.threadId,
                  `⚪ ${init.slug}`,
                  reason
                );
              } else {
                yield* agent.try('finalize-title', {
                  project: init.projectRoot,
                  brief: `Call t3_thread_update with { threadId: "${workerThread.threadId}", action: "rename", title: "⚪ ${init.slug}" } so the finished Pandora Builder (${reason}) drops its 🔥 marker and awaits Local CI settling. Make no other tool calls and reply "done".`,
                  model: resolveAntigravityModel(DEFAULT_LIGHT_MODEL),
                  runtimeMode: 'full-access',
                  title: `pandora-finalize ${init.slug}`,
                  timeout: '5 minutes',
                });
              }
            }
            yield* prunePendingWorktree(`prune-pending-finalize`);
          })
        : Effect.void;

    let metaResolved = false;

    for (let round = startRound; round <= maxRounds; round += 1) {
      const antiBloat = isV6
        ? buildAntiBloatBanner({
            cumulativeNetProdLoc,
            maxNetProdLoc,
            nearCeilingFiles: trackedCeilingFiles,
          })
        : { triggered: false, banner: '' };
      const inspectWorktreePath =
        isV6 && pendingPrune ? pendingPrune.worktreePath : worktreePath;
      const roundStart = isV2
        ? yield* step(
            `round-start-r${round}`,
            { returns: RoundStartSchema },
            Effect.sync(() => ({ startedAtMs: Date.now() }))
          )
        : null;
      const isAttachWaitExec =
        round === startRound && attachPhase === 'wait_exec' && Boolean(workerThread);
      const isAttachWaitConfess =
        round === startRound && attachPhase === 'wait_confess' && Boolean(workerThread);

      if (round > startRound && payload.goalCheckCmd) {
        const check = yield* step(
          `goal-check-r${round}`,
          { returns: MeasureSchema },
          Effect.tryPromise(() => runShell(payload.goalCheckCmd!, inspectWorktreePath))
        );
        if (check.exitCode === 0) {
          if (isV6 && activeMode === 'converge') {
            if (!reuseExistingWorktree) {
              const challengerRes = yield* runBlindChallenger(
                `goal-check-r${round}`,
                round,
                inspectWorktreePath
              );
              if (challengerRes.verdict === 'unavailable') {
                yield* finalizeBuilderTitle('challenger_unavailable');
                return { status: 'challenger_unavailable', rounds: round - 1, landedCuts };
              }
              if (challengerRes.verdict === 'converged') {
                const tasteDecision = yield* handleTasteBatchOnConverge(
                  round,
                  'goal-check',
                  challengerRes.summary
                );
                if (!tasteDecision.continueWithNote) {
                  yield* finalizeBuilderTitle('goal_achieved');
                  return { status: 'goal_achieved', rounds: round - 1, landedCuts };
                }
                approvedTasteForRound = tasteDecision.continueWithNote;
              } else {
                lastChallengerGaps = [...challengerRes.majorGaps];
              }
            }
          } else {
            yield* finalizeBuilderTitle('goal_achieved');
            return { status: 'goal_achieved', rounds: round - 1, landedCuts };
          }
        }
      }

      if ((isAttachWaitExec || isAttachWaitConfess) && !metaResolved) {
        const meta = yield* resolveWorkerMeta(isV6 ? `worker-meta-r${round}` : 'worker-meta');
        worktreePath = meta.worktreePath;
        if (!prevHeadSha) prevHeadSha = meta.headSha;
        metaResolved = true;
      }

      let approvedVerdict: typeof VerdictSchema.Type | null = null;

      if (isAttachWaitExec) {
        yield* step(
          `wait-inflight-exec-r${round}`,
          { returns: Schema.Void },
          Effect.tryPromise(async () => {
            const res = await execAsync('node', [
              init.policyScript,
              'wait-thread',
              '--threads',
              workerThread!.threadId,
            ]);
            if (res.exitCode !== 0) {
              throw new Error(
                `wait-thread failed (exit ${res.exitCode}): ${res.stderr || res.stdout}`
              );
            }
          })
        );
      } else {
        let workerReply = '';
        let roundScout: typeof ScoutSchema.Type | null = null;

        if (isAttachWaitConfess) {
          workerReply = yield* step(
            `wait-inflight-confess-r${round}`,
            { returns: Schema.String },
            Effect.tryPromise(async () => {
              const waitRes = await execAsync('node', [
                init.policyScript,
                'wait-thread',
                '--threads',
                workerThread!.threadId,
              ]);
              if (waitRes.exitCode !== 0) {
                throw new Error(
                  `wait-thread failed (exit ${waitRes.exitCode}): ${waitRes.stderr || waitRes.stdout}`
                );
              }
              const showRes = await execAsync('t3', [
                'thread',
                'show',
                '--json',
                '--messages',
                '8',
                workerThread!.threadId,
              ]);
              if (showRes.exitCode !== 0) {
                throw new Error(
                  `t3 thread show failed (exit ${showRes.exitCode}): ${showRes.stderr || showRes.stdout}`
                );
              }
              const shown = JSON.parse(showRes.stdout) as {
                messages?: Array<{ role?: string; text?: string }>;
              };
              const lastAssistant = [...(shown.messages ?? [])]
                .reverse()
                .find((m) => m.role === 'assistant' && m.text?.trim());
              return lastAssistant?.text ?? '';
            })
          );
        } else {
          const shouldRunScout =
            runScout &&
            (!isV8 ||
              (round === startRound && !payload.skipInitialScout) ||
              consecutiveStallRounds >= 1 ||
              lastChallengerGaps.length > 0);
          if (shouldRunScout) {
            const roadmapForScout = yield* step(
              `read-roadmap-scout-r${round}`,
              { returns: Schema.String },
              Effect.sync(() => readRoadmap(init.runDir))
            );
            const scoutBrief =
              isV6 && activeMode === 'converge'
                ? buildConvergeScoutPrompt({
                    goal: activeGoal,
                    visionDigest,
                    peers,
                    consumers,
                    outOfScope,
                    measureSummary,
                    roadmap: roadmapForScout,
                    lastDiffStat,
                    lastCommitMsg,
                    researchHints: payload.researchHints ?? '',
                    antiBloatBanner: antiBloat.banner,
                    challengerGaps: lastChallengerGaps,
                    round,
                  })
                : buildScoutPrompt({
                    goal: isV6 ? activeGoal : payload.goal,
                    measureSummary,
                    roadmap: roadmapForScout,
                    lastDiffStat,
                    lastCommitMsg,
                    researchHints: payload.researchHints ?? '',
                    round,
                    visionDigest: isV6 ? visionDigest : undefined,
                    antiBloatBanner: isV6 ? antiBloat.banner : undefined,
                  });
            const scoutAttempt = yield* agent.try(`scout-r${round}`, {
              project: init.projectRoot,
              brief: scoutBrief,
              model: resolveAntigravityModel(scoutModel),
              ...(isV6
                ? { workspace: { type: 'existing_worktree' as const, worktreePath: inspectWorktreePath } }
                : {}),
              runtimeMode: 'full-access',
              title: `🔭 pandora-scout r${round}`,
              returns: ScoutSchema,
              timeout: '25 minutes',
            });
            if (scoutAttempt.outcome === 'done') {
              roundScout = scoutAttempt.value;
              yield* step(
                `save-scout-r${round}`,
                { returns: Schema.Void },
                Effect.sync(() => {
                  writeFileSync(
                    resolve(init.runDir, `scout-r${round}.json`),
                    `${JSON.stringify(roundScout, null, 2)}\n`
                  );
                  appendScoutPriors(
                    init.runDir,
                    round,
                    roundScout!.targetsMined,
                    roundScout!.smokingGun
                  );
                })
              );

              if (isV6 && activeMode === 'converge') {
                for (const item of roundScout.askTasteItems ?? []) {
                  const key = item.title.toLowerCase();
                  if (
                    !askedTasteTitles.has(key) &&
                    !pendingTasteItems.some((existing) => existing.title.toLowerCase() === key)
                  ) {
                    pendingTasteItems.push(item);
                  }
                }
                if (
                  roundScout.readyForConvergenceCheck &&
                  !antiBloat.triggered &&
                  !approvedTasteForRound &&
                  !reuseExistingWorktree
                ) {
                  const challengerRes = yield* runBlindChallenger(
                    `pre-r${round}`,
                    round,
                    inspectWorktreePath
                  );
                  if (challengerRes.verdict === 'unavailable') {
                    yield* finalizeBuilderTitle('challenger_unavailable');
                    return { status: 'challenger_unavailable', rounds: round - 1, landedCuts };
                  }
                  if (challengerRes.verdict === 'converged') {
                    const tasteDecision = yield* handleTasteBatchOnConverge(
                      round,
                      'pre',
                      challengerRes.summary
                    );
                    if (!tasteDecision.continueWithNote) {
                      yield* finalizeBuilderTitle('goal_met');
                      return { status: 'goal_met', rounds: round - 1, landedCuts };
                    }
                    approvedTasteForRound = tasteDecision.continueWithNote;
                    roundScout = {
                      ...roundScout,
                      readyForConvergenceCheck: false,
                      confessionDirective: `Owner approved these optional bets to build next: ${tasteDecision.continueWithNote}. Propose the single cleanest cohesive cut (no arbitrary file-count cap, no speculative core bloat).`,
                    };
                  } else {
                    lastChallengerGaps = [...challengerRes.majorGaps];
                  }
                }
              }
            }
          }

          if (isV6 && pendingPrune) {
            yield* prunePendingWorktree(`prune-worktree-prev-r${round}`);
          }

          const roadmapForConfess =
            isV5 && workerThread === undefined
              ? yield* step(
                  `read-roadmap-confess-r${round}`,
                  { returns: Schema.String },
                  Effect.sync(() => readRoadmap(init.runDir))
                )
              : '';

          const confessPrompt = buildConfessionPrompt({
            goal: isV6 ? activeGoal : payload.goal,
            measureSummary,
            round,
            priorHeadDiff: lastDiffStat,
            contextNotes: isV6 ? activeContextNotes : init.contextNotes,
            roadmap: roadmapForConfess,
            freshRound: isV5 && workerThread === undefined,
            scout: roundScout,
            v2: isV2,
            mode: isV6 ? activeMode : undefined,
            visionDigest: isV6 ? visionDigest : undefined,
            antiBloatBanner: isV6 ? antiBloat.banner : undefined,
            antiBloatTriggered: isV6 ? antiBloat.triggered : undefined,
            challengerGaps: isV6 ? lastChallengerGaps : undefined,
          });

          if (isV5 && workerThread === undefined && !reuseExistingWorktree) {
            const roundBranch = `${init.branch}-r${round}`;
            const started = yield* step(
              `start-builder-r${round}`,
              { returns: Schema.Struct({ threadId: Schema.String, branch: Schema.String }) },
              Effect.tryPromise(async () => {
                if (init.baseRef.includes('/')) {
                  const slash = init.baseRef.indexOf('/');
                  await execAsync(
                    'git',
                    ['fetch', init.baseRef.slice(0, slash), init.baseRef.slice(slash + 1), '--quiet'],
                    { cwd: init.projectRoot }
                  );
                }
                const startArgs = [
                  'thread',
                  'start',
                  '--title',
                  `🔥 ${init.slug} r${round}`,
                  '--worktree',
                  init.baseRef,
                  '--branch',
                  roundBranch,
                  '--provider',
                  resolveAntigravityModel(workerModel).instanceId,
                  '--model',
                  workerModel.model,
                ];
                for (const opt of workerModel.options ?? []) {
                  startArgs.push('--option', `${opt.id}=${String(opt.value)}`);
                }
                startArgs.push('--json', init.projectRoot, '-');
                const res = await execAsync('t3', startArgs, { input: confessPrompt });
                if (res.exitCode !== 0) {
                  throw new Error(
                    `t3 thread start failed for r${round} (exit ${res.exitCode}): ${res.stderr || res.stdout}`
                  );
                }
                const parsed = JSON.parse(res.stdout) as { threadId?: string; id?: string };
                const tid = parsed.threadId ?? parsed.id;
                if (!tid) {
                  throw new Error(`t3 thread start returned no threadId: ${res.stdout}`);
                }
                return { threadId: tid, branch: roundBranch };
              })
            );
            workerThread = { threadId: started.threadId };
            currentBranch = started.branch;
            workerReply = yield* step(
              `wait-confess-r${round}`,
              { returns: Schema.String },
              Effect.tryPromise(async () => {
                const waitRes = await execAsync('node', [
                  init.policyScript,
                  'wait-thread',
                  '--threads',
                  started.threadId,
                ]);
                if (waitRes.exitCode !== 0) {
                  throw new Error(
                    `wait-thread failed (exit ${waitRes.exitCode}): ${waitRes.stderr || waitRes.stdout}`
                  );
                }
                const showRes = await execAsync('t3', [
                  'thread',
                  'show',
                  '--json',
                  '--messages',
                  '8',
                  started.threadId,
                ]);
                if (showRes.exitCode !== 0) {
                  throw new Error(
                    `t3 thread show failed (exit ${showRes.exitCode}): ${showRes.stderr || showRes.stdout}`
                  );
                }
                const shown = JSON.parse(showRes.stdout) as {
                  messages?: Array<{ role?: string; text?: string }>;
                };
                const lastAssistant = [...(shown.messages ?? [])]
                  .reverse()
                  .find((m) => m.role === 'assistant' && m.text?.trim());
                const replyText = lastAssistant?.text ?? '';
                if (!replyText.trim() || isQuotaOrTransientReply(replyText)) {
                  throw new Error(
                    `Builder thread ${started.threadId} ended on a quota/transient stop instead of a proposal: ${replyText.slice(0, 200)}`
                  );
                }
                return replyText;
              })
            );
            const meta = yield* resolveWorkerMeta(`worker-meta-r${round}`);
            worktreePath = meta.worktreePath;
            currentBranch = meta.branch;
            prevHeadSha = meta.headSha;
            metaResolved = true;
          } else {
            const confess =
              workerThread === undefined
                ? yield* agent(`worker-r${round}-confess`, {
                    project: init.projectRoot,
                    brief: confessPrompt,
                    model: resolveAntigravityModel(workerModel),
                    workspace: reuseExistingWorktree
                      ? { type: 'existing_worktree', worktreePath }
                      : {
                          type: 'worktree',
                          baseRef: init.baseRef,
                          startFromOrigin: true,
                          branch: init.branch,
                        },
                    runtimeMode: 'full-access',
                    title: isV5 ? `🔥 ${init.slug} r${round}` : `🔥 ${init.slug}`,
                    timeout: '4 hours',
                  })
                : yield* agent(`worker-r${round}-confess`, {
                    thread: workerThread,
                    brief: confessPrompt,
                    timeout: '4 hours',
                  });

            if (workerThread === undefined) {
              workerThread = confess.thread;
            }
            workerReply = confess.value;

            if (!metaResolved) {
              const meta = yield* resolveWorkerMeta(
                isV6 ? `worker-meta-r${round}` : 'worker-meta'
              );
              worktreePath = meta.worktreePath;
              currentBranch = meta.branch;
              if (!prevHeadSha) prevHeadSha = meta.headSha;
              metaResolved = true;
            }
          }
        }

        for (let attempt = 1; attempt <= maxRejections + 1; attempt += 1) {
          const roadmap = yield* step(
            `read-roadmap-r${round}-a${attempt}`,
            { returns: Schema.String },
            Effect.sync(() => readRoadmap(init.runDir))
          );

          const founder = yield* agent(`founder-r${round}-a${attempt}`, {
            project: init.projectRoot,
            brief: buildFounderPrompt({
              goal: isV6 ? activeGoal : payload.goal,
              policyTable: init.policyTable,
              measureSummary,
              lastDiffStat,
              lastCommitMsg,
              lastRoundElapsedMinutes: isV2 ? lastRoundElapsedMinutes : null,
              scout: roundScout,
              workerReply:
                isQuotaOrTransientReply(workerReply) && workerThread?.threadId
                  ? `[NOTE: The cached builder reply below was captured during a transient quota stop before failover. Run \`t3 thread show --messages 4 ${workerThread.threadId}\` first to read the builder's actual resumed proposal before deciding.]\n\n${workerReply}`
                  : workerReply,
              roadmap,
              round,
              attempt,
              landHint: payload.landHint ?? (isV5 ? V5_PRE_LAND_GATE : ''),
              mode: isV6 ? activeMode : undefined,
              visionDigest: isV6 ? visionDigest : undefined,
              antiBloatBanner: isV6 ? antiBloat.banner : undefined,
              antiBloatTriggered: isV6 ? antiBloat.triggered : undefined,
              approvedTasteForRound: isV6 ? approvedTasteForRound : undefined,
            }),
            model: resolveAntigravityModel(founderModel),
            workspace: { type: 'existing_worktree', worktreePath },
            runtimeMode: 'full-access',
            title: `🧠 pandora-founder r${round}${attempt > 1 ? `-${attempt}` : ''}`,
            returns: VerdictSchema,
            timeout: '30 minutes',
          });

          const verdict = founder.value;

          yield* step(
            `save-roadmap-r${round}-a${attempt}`,
            { returns: Schema.Void },
            Effect.sync(() => {
              writeRoadmap(init.runDir, verdict.roadmapMarkdown);
            })
          );

          const enforced = yield* step(
            `enforce-r${round}-a${attempt}`,
            { returns: EnforceResultSchema },
            Effect.tryPromise(async () => {
              const verdictPath = resolve(init.runDir, `verdict-r${round}-a${attempt}.json`);
              writeFileSync(verdictPath, `${JSON.stringify(verdict, null, 2)}\n`);
              const enforceArgs = [
                init.policyScript,
                'enforce',
                '--verdict-file',
                verdictPath,
                ...policyDoorArgs(payload),
              ];
              if (isV6 && approvedTasteForRound) {
                enforceArgs.push('--approve-door', 'productTaste');
              }
              const res = await execAsync('node', enforceArgs);
              if (res.exitCode !== 0 && res.exitCode !== 2) {
                throw new Error(
                  `policy.mjs enforce failed (exit ${res.exitCode}): ${res.stderr || res.stdout}`
                );
              }
              const parsed = JSON.parse((res.stdout || '{}').trim()) as {
                verdict?: { action?: string; humanDecisionSummary?: string | null };
                needsHumanAsk?: string[];
                blockedByDeny?: string[];
              };
              return {
                action: parsed.verdict?.action ?? verdict.action,
                askDoors: parsed.needsHumanAsk ?? [],
                denyDoors: parsed.blockedByDeny ?? [],
                reason: parsed.verdict?.humanDecisionSummary ?? null,
              };
            })
          );

          if (enforced.denyDoors.length > 0) {
            if (isV5 && workerThread) {
              yield* settleBuilderThread(
                `settle-denied-r${round}`,
                workerThread.threadId,
                `⚪ ${init.slug} r${round}`,
                'denied_door'
              );
            }
            yield* prunePendingWorktree(`prune-denied-r${round}`);
            return yield* stop(
              `Denied door(s) crossed in r${round}: ${enforced.denyDoors.join(', ')}`
            );
          }

          if (enforced.action === 'goal_met') {
            if (isV6 && activeMode === 'converge') {
              if (approvedTasteForRound) {
                if (attempt <= maxRejections) {
                  const remindPush = yield* agent(`worker-r${round}-taste-remind-${attempt}`, {
                    thread: workerThread!,
                    brief: `Owner explicitly approved these optional bets for this round: ${approvedTasteForRound}\n\nDo not skip them. Propose ONE cohesive cut implementing the top approved bet cleanly.`,
                    timeout: '4 hours',
                  });
                  workerReply = remindPush.value;
                  continue;
                }
                zeroProgressRounds += 1;
                if (zeroProgressRounds >= 2) {
                  yield* finalizeBuilderTitle('diminishing_returns');
                  return { status: 'diminishing_returns', rounds: round, landedCuts };
                }
                if (round === maxRounds && tasteRolloverBumps < 1) {
                  maxRounds += 1;
                  tasteRolloverBumps += 1;
                }
                if (workerThread) {
                  yield* settleBuilderThread(
                    `settle-taste-rollover-r${round}`,
                    workerThread.threadId,
                    `⚪ ${init.slug} r${round}`,
                    'taste_rollover'
                  );
                  workerThread = undefined;
                }
                reuseExistingWorktree = worktreePath !== init.projectRoot;
                metaResolved = true;
                approvedVerdict = null;
                break;
              }
              const challengerRes = yield* runBlindChallenger(
                `founder-r${round}-a${attempt}`,
                round,
                worktreePath
              );
              if (challengerRes.verdict === 'unavailable') {
                yield* finalizeBuilderTitle('challenger_unavailable');
                return { status: 'challenger_unavailable', rounds: round - 1, landedCuts };
              }
              if (challengerRes.verdict === 'converged') {
                const tasteDecision = yield* handleTasteBatchOnConverge(
                  round,
                  `founder-a${attempt}`,
                  challengerRes.summary
                );
                if (!tasteDecision.continueWithNote) {
                  yield* finalizeBuilderTitle('goal_met');
                  return { status: 'goal_met', rounds: round - 1, landedCuts };
                }
                approvedTasteForRound = tasteDecision.continueWithNote;
                if (attempt > maxRejections) {
                  if (round === maxRounds && tasteRolloverBumps < 1) {
                    maxRounds += 1;
                    tasteRolloverBumps += 1;
                  }
                  if (workerThread) {
                    yield* settleBuilderThread(
                      `settle-taste-next-r${round}`,
                      workerThread.threadId,
                      `⚪ ${init.slug} r${round}`,
                      'taste_approved_next_round'
                    );
                    workerThread = undefined;
                  }
                  reuseExistingWorktree = worktreePath !== init.projectRoot;
                  metaResolved = true;
                  approvedVerdict = null;
                  break;
                }
                const tastePush = yield* agent(`worker-r${round}-taste-${attempt}`, {
                  thread: workerThread!,
                  brief: `Owner approved these optional bets to build next: ${tasteDecision.continueWithNote}\n\nDo NOT edit files yet. Give me your top cohesive cut(s) (no arbitrary file-count cap, no speculative core bloat).`,
                  timeout: '4 hours',
                });
                workerReply = tastePush.value;
                continue;
              }
              lastChallengerGaps = [...challengerRes.majorGaps];
              if (attempt > maxRejections) {
                zeroProgressRounds += 1;
                if (zeroProgressRounds >= 2) {
                  yield* finalizeBuilderTitle('diminishing_returns');
                  return { status: 'diminishing_returns', rounds: round, landedCuts };
                }
                if (isV5 && workerThread) {
                  yield* settleBuilderThread(
                    `settle-challenger-r${round}`,
                    workerThread.threadId,
                    `⚪ ${init.slug} r${round}`,
                    'challenger_rollover'
                  );
                  workerThread = undefined;
                }
                reuseExistingWorktree = worktreePath !== init.projectRoot;
                metaResolved = true;
                approvedVerdict = null;
                break;
              }
              const gapLines = challengerRes.majorGaps
                .map(
                  (g, i) =>
                    `${i + 1}. [${g.severity} ${g.layer}] ${g.summary} (${g.evidence}) -> ${g.fixDirection}`
                )
                .join('\n');
              const gapPush = yield* agent(`worker-r${round}-challenger-${attempt}`, {
                thread: workerThread!,
                brief: `Hold on, independent verification against live source and consumers found proven P0/P1 gaps still open:\n${gapLines}\n\nDo NOT edit files yet. Propose ONE cohesive cut fixing the highest-leverage gap cleanly from first principles.`,
                timeout: '4 hours',
              });
              workerReply = gapPush.value;
              continue;
            }
            yield* finalizeBuilderTitle('goal_met');
            return { status: 'goal_met', rounds: round - 1, landedCuts };
          }

          if (enforced.action === 'escalate_human') {
            const waitName = `door-r${round}-a${attempt}`;
            const cutLabel = (verdict.chosenCutTitle ?? init.slug).slice(0, 48);
            if (isV3) {
              yield* step(
                `notify-door-r${round}-a${attempt}`,
                { returns: DoorNotifySchema },
                Effect.tryPromise(async () => {
                  const settledTitle = `${init.slug}: ${cutLabel}`;
                  const prompt = buildDoorConciergePrompt({
                    slug: init.slug,
                    round,
                    cutTitle: verdict.chosenCutTitle ?? init.slug,
                    askDoors: enforced.askDoors,
                    summary: verdict.humanDecisionSummary ?? verdict.founderMessage,
                    runId: run.id,
                    waitName,
                    settledTitle,
                  });
                  const res = await execAsync(
                    't3',
                    [
                      'thread',
                      'start',
                      '--title',
                      `🟠 ${settledTitle}`,
                      '--provider',
                      resolveActiveAntigravityInstanceId(),
                      '--model',
                      'gemini-4-hydrogen',
                      '--option',
                      'thought_level=low',
                      '--json',
                      init.projectRoot,
                      '-',
                    ],
                    { input: prompt }
                  );
                  if (res.exitCode !== 0) {
                    return {
                      threadId: null,
                      error: (res.stderr || res.stdout || `exit ${res.exitCode}`).slice(0, 400),
                    };
                  }
                  try {
                    const parsed = JSON.parse(res.stdout) as { threadId?: string; id?: string };
                    return { threadId: parsed.threadId ?? parsed.id ?? null, error: null };
                  } catch {
                    return { threadId: null, error: null };
                  }
                })
              );
            }

            const answer = yield* ask(waitName, {
              kind: 'one-way-door',
              title: `Pandora r${round}: ${verdict.chosenCutTitle ?? init.slug} (${enforced.askDoors.join(', ') || 'owner review'})`,
              choices: [
                {
                  value: 'approve',
                  description: 'Approve crossed door(s) and execute this cut',
                },
                {
                  value: 'dig_deeper',
                  description: 'Reject this cut and push Worker for a different bet',
                  requireReason: true,
                },
                {
                  value: 'stop',
                  description: 'Stop this Pandora run',
                  requireReason: true,
                },
              ],
              data: {
                cut: verdict.chosenCutTitle,
                askDoors: enforced.askDoors,
                summary: verdict.humanDecisionSummary ?? verdict.founderMessage,
              },
              timeout: '7 days',
            });

            if (Option.isNone(answer) || answer.value.choice === 'stop') {
              if (isV5 && workerThread) {
                yield* settleBuilderThread(
                  `settle-stopped-r${round}`,
                  workerThread.threadId,
                  `⚪ ${init.slug} r${round}`,
                  'owner_stopped'
                );
              }
              yield* prunePendingWorktree(`prune-stopped-r${round}`);
              return yield* stop(
                `Owner stopped at r${round} door: ${Option.isSome(answer) ? (answer.value.reason ?? 'stopped') : 'timed out'}`
              );
            }

            if (answer.value.choice === 'approve') {
              const ownerNote = answer.value.reason?.trim();
              approvedVerdict = {
                ...verdict,
                action: 'execute',
                founderMessage: ownerNote
                  ? `${verdict.founderMessage}\n\nOwner refinement (must follow): ${ownerNote}`
                  : verdict.founderMessage,
              };
              break;
            }

            const push = yield* agent(`worker-r${round}-pushback-owner-${attempt}`, {
              thread: workerThread!,
              brief:
                answer.value.reason ||
                'Skip that cut. Give me a different high-leverage architectural cut that stays inside allowed boundaries.',
              timeout: '4 hours',
            });
            workerReply = push.value;
            continue;
          }

          if (enforced.action === 'reject_dig_deeper') {
            if (attempt > maxRejections) {
              if (isV5 && workerThread) {
                yield* settleBuilderThread(
                  `settle-rejected-r${round}`,
                  workerThread.threadId,
                  `⚪ ${init.slug} r${round}`,
                  'max_rejections'
                );
              }
              yield* prunePendingWorktree(`prune-rejected-r${round}`);
              return yield* stop(
                `Worker failed to propose a bold non-workaround cut after ${maxRejections + 1} tries in r${round}.`
              );
            }
            const push = yield* agent(`worker-r${round}-pushback-${attempt}`, {
              thread: workerThread!,
              brief: verdict.founderMessage,
              timeout: '4 hours',
            });
            workerReply = push.value;
            continue;
          }

          if (enforced.action === 'reset_worker') {
            if (isV6 && workerThread) {
              yield* settleBuilderThread(
                `settle-reset-r${round}`,
                workerThread.threadId,
                `⚪ ${init.slug} r${round}`,
                'worker_reset'
              );
              zeroProgressRounds += 1;
              if (zeroProgressRounds >= 2) {
                workerThread = undefined;
                yield* finalizeBuilderTitle('diminishing_returns');
                return { status: 'diminishing_returns', rounds: round, landedCuts };
              }
            }
            const reset = yield* agent(`worker-r${round}-reset`, {
              project: init.projectRoot,
              brief: verdict.founderMessage,
              model: resolveAntigravityModel(workerModel),
              workspace: { type: 'existing_worktree', worktreePath },
              runtimeMode: 'full-access',
              title: `🔥 ${init.slug} (reset r${round})`,
              timeout: '4 hours',
            });
            workerThread = reset.thread;
            approvedVerdict = null;
            break;
          }

          approvedVerdict = verdict;
          break;
        }

        if (!approvedVerdict) continue;

        const antiBloatExecGuard =
          isV6 && antiBloat.triggered
            ? `\n\nANTI-BLOAT PRE-LAND REQUIREMENT: Before landing, verify via \`git diff --numstat\` that your net production LOC delta (excluding tests/docs) is <= 0. Do not land an additive commit while the anti-bloat ratchet is active.`
            : '';

        const execBrief = isV5
          ? `${approvedVerdict.founderMessage}${antiBloatExecGuard}\n\n${payload.landHint || V5_PRE_LAND_GATE}\nWork directly or with synchronous/native tools so your turn ends only after checks pass and the commit is landed.`
          : `${approvedVerdict.founderMessage}\n\nWork directly or with synchronous/native tools so your turn ends only after checks pass and the commit is landed.`;

        yield* agent(`worker-r${round}-exec`, {
          thread: workerThread!,
          brief: execBrief,
          timeout: '4 hours',
        });

        if (isV8 && workerThread) {
          const dirtyCheck = yield* step(
            `dirty-check-r${round}`,
            { returns: Schema.Struct({ needsCommitNudge: Schema.Boolean }) },
            Effect.tryPromise(async () => {
              const headSha = await runGit(worktreePath, ['rev-parse', 'HEAD']);
              if (headSha && headSha !== prevHeadSha) {
                return { needsCommitNudge: false };
              }
              const porcelain = await runGit(worktreePath, ['status', '--porcelain']);
              return { needsCommitNudge: porcelain.trim().length > 0 };
            })
          );
          if (dirtyCheck.needsCommitNudge) {
            yield* agent(`worker-r${round}-commit-nudge`, {
              thread: workerThread,
              brief: `Your last turn paused with uncommitted edits on \`${currentBranch}\`. Finish fast local verification and commit your r${round} changes cleanly to this branch now (do NOT push or land to \`${init.baseRef}\`).`,
              timeout: '2 hours',
            });
          }
        }

        if (isV9 && verifyCmd && workerThread) {
          const verifyRes = yield* step(
            `verify-r${round}`,
            { returns: MeasureSchema },
            Effect.tryPromise(() => runShell(verifyCmd, worktreePath))
          );
          if (verifyRes.exitCode !== 0) {
            yield* agent(`worker-r${round}-verify-fix`, {
              thread: workerThread,
              brief: [
                `Your r${round} build/behavior gate failed (\`${verifyCmd}\`, exit ${verifyRes.exitCode}):`,
                '```',
                truncateTail(verifyRes.output, 4000),
                '```',
                `Fix these build or UX/behavior failures FORWARD on \`${currentBranch}\` without reverting your architectural cut, re-run \`${verifyCmd}\` until exit 0, and commit cleanly to this branch (do NOT push or land to \`${init.baseRef}\`).`,
              ].join('\n'),
              timeout: '2 hours',
            });
          }
        }
      }

      const requireRemoteLanding = isV3 && Boolean(payload.landHint && init.baseRef.startsWith('origin/'));
      let diff = yield* step(
        `diff-r${round}`,
        { returns: DiffSchema },
        Effect.tryPromise(async () => {
          const headSha = await runGit(worktreePath, ['rev-parse', 'HEAD']);
          const landed = await checkLanded({
            cwd: worktreePath,
            prevSha: prevHeadSha,
            headSha,
            baseRef: init.baseRef,
            requireRemoteLanding,
          });
          const commitMsg = headSha ? await runGit(worktreePath, ['log', '-1', '--format=%s']) : '';
          const diffRange = await resolveDiffRange(worktreePath, prevHeadSha, headSha);
          const diffStat = headSha ? await runGit(worktreePath, ['diff', '--stat', diffRange]) : '';
          const patchPath = resolve(init.runDir, `round-${round}.patch`);
          const patch = headSha ? await runGit(worktreePath, ['diff', diffRange]) : '';
          writeFileSync(patchPath, patch);
          return { headSha, commitMsg, diffStat, patchPath, landed };
        })
      );
      const execHeadSha = diff.landed ? diff.headSha : '';
      const execCommitMsg = diff.commitMsg;
      let repairHeadSha = '';
      let repairAttempted = false;
      let repairLanded = false;

      let roundAuditVerdict = 'clean';

      if (runAudit && diff.landed) {
        const roadmapForAudit = yield* step(
          `audit-roadmap-r${round}`,
          { returns: Schema.String },
          Effect.sync(() => readRoadmap(init.runDir))
        );

        const auditRes = yield* agent(`audit-r${round}`, {
          project: init.projectRoot,
          brief: buildReviewerPrompt({
            goal: isV6 ? activeGoal : payload.goal,
            commitSha: diff.headSha,
            patchPath: diff.patchPath,
            policyTable: init.policyTable,
            roadmap: roadmapForAudit,
            isRecheck: false,
            visionDigest: isV6 ? visionDigest : undefined,
          }),
          model: resolveAntigravityModel(auditorModel),
          workspace: { type: 'existing_worktree', worktreePath },
          runtimeMode: 'full-access',
          title: isV2 ? `👁️ pandora-reviewer r${round}` : `👁️ pandora-audit r${round}`,
          returns: AuditSchema,
          quiet: '30 minutes',
          timeout: '2 hours',
        });
        roundAuditVerdict = auditRes.value.verdict;

        if (auditRes.value.verdict !== 'clean') {
          repairAttempted = true;
          const antiBloatRepairGuard =
            isV6 && antiBloat.triggered
              ? `\nKeep net production LOC <= 0 while fixing these issues.`
              : '';
          const repairBrief = isV5
            ? `${auditRes.value.repairMessage || auditRes.value.summary}${antiBloatRepairGuard}\n\n${payload.landHint || V5_PRE_LAND_GATE}\nFix these exact issues cleanly and land the follow-up commit before ending your turn.`
            : `${auditRes.value.repairMessage || auditRes.value.summary}\n\nFix these exact issues cleanly and land the follow-up commit before ending your turn.`;
          yield* agent(`worker-r${round}-repair`, {
            thread: workerThread!,
            brief: repairBrief,
            timeout: '4 hours',
          });

          const repairDiff = yield* step(
            `diff-r${round}-repair`,
            { returns: DiffSchema },
            Effect.tryPromise(async () => {
              const headSha = await runGit(worktreePath, ['rev-parse', 'HEAD']);
              const landed = await checkLanded({
                cwd: worktreePath,
                prevSha: diff.headSha,
                headSha,
                baseRef: init.baseRef,
                requireRemoteLanding,
              });
              const commitMsg = headSha
                ? await runGit(worktreePath, ['log', '-1', '--format=%s'])
                : '';
              const diffRange = await resolveDiffRange(worktreePath, diff.headSha, headSha);
              const diffStat = headSha
                ? await runGit(worktreePath, ['diff', '--stat', diffRange])
                : '';
              const patchPath = resolve(init.runDir, `round-${round}-repair.patch`);
              const patch = headSha ? await runGit(worktreePath, ['diff', diffRange]) : '';
              writeFileSync(patchPath, patch);
              return { headSha, commitMsg, diffStat, patchPath, landed };
            })
          );

          if (repairDiff.landed) {
            repairLanded = true;
            repairHeadSha = repairDiff.headSha;
            diff = repairDiff;
            if (!isV2) {
              const recheck = yield* agent(`audit-r${round}-recheck`, {
                project: init.projectRoot,
                brief: buildReviewerPrompt({
                  goal: payload.goal,
                  commitSha: repairDiff.headSha,
                  patchPath: repairDiff.patchPath,
                  policyTable: init.policyTable,
                  roadmap: roadmapForAudit,
                  isRecheck: true,
                }),
                model: resolveAntigravityModel(auditorModel),
                workspace: { type: 'existing_worktree', worktreePath },
                runtimeMode: 'full-access',
                title: `👁️ pandora-audit r${round}-recheck`,
                returns: AuditSchema,
                quiet: '30 minutes',
                timeout: '2 hours',
              });
              roundAuditVerdict = recheck.value.verdict;

              if (recheck.value.findings.length > 0) {
                yield* step(
                  `debt-r${round}-recheck`,
                  { returns: Schema.Void },
                  Effect.sync(() => {
                    appendAuditDebt(init.runDir, round, recheck.value.findings);
                  })
                );
              }
            } else {
              roundAuditVerdict = 'fixed';
            }
          }
        } else if (auditRes.value.findings.length > 0) {
          yield* step(
            `debt-r${round}`,
            { returns: Schema.Void },
            Effect.sync(() => {
              appendAuditDebt(init.runDir, round, auditRes.value.findings);
            })
          );
        }
      }

      if (scoreCmd) {
        const measured = isV2
          ? yield* within(
              'pandora-score',
              { limit: 1 },
              step(
                `score-r${round}`,
                { returns: MeasureSchema },
                Effect.tryPromise(() => runShell(scoreCmd, worktreePath))
              )
            )
          : yield* step(
              `measure-r${round}`,
              { returns: MeasureSchema },
              Effect.tryPromise(() => runShell(scoreCmd, worktreePath))
            );
        measureSummary = measured.output;
      }

      let roundLocDelta: typeof LocDeltaSchema.Type | null = null;

      if (diff.landed) {
        if (isV6) {
          roundLocDelta = yield* step(
            `loc-delta-r${round}`,
            { returns: LocDeltaSchema },
            Effect.tryPromise(async () => {
              const shas = [...new Set([execHeadSha, repairHeadSha].filter(Boolean))];
              const chunks: string[] = [];
              for (const sha of shas) {
                const showRes = await execAsync(
                  'git',
                  ['show', '--numstat', '-z', '--format=', sha],
                  { cwd: worktreePath }
                );
                if (showRes.exitCode === 0 && showRes.stdout) {
                  chunks.push(showRes.stdout);
                }
              }
              const numstatPath = resolve(init.runDir, `round-${round}.numstat`);
              writeFileSync(numstatPath, chunks.join('\0'));
              const res = await execAsync('node', [
                init.policyScript,
                'loc-delta',
                '--numstat-file',
                numstatPath,
                '--cwd',
                worktreePath,
              ]);
              if (res.exitCode !== 0) {
                throw new Error(
                  `policy.mjs loc-delta failed (exit ${res.exitCode}): ${res.stderr || res.stdout}`
                );
              }
              return JSON.parse(res.stdout) as typeof LocDeltaSchema.Type;
            })
          );
          cumulativeNetProdLoc += roundLocDelta.net;
          const byPath = new Map(trackedCeilingFiles.map((f) => [f.path, f]));
          for (const d of roundLocDelta.fileDeltas ?? []) {
            if (!d.exists || d.lines < 900 || d.net < 0) {
              byPath.delete(d.path);
            } else if (d.net > 0 && d.lines >= 900) {
              byPath.set(d.path, { path: d.path, lines: d.lines });
            }
          }
          for (const f of roundLocDelta.filesNearCeiling) {
            byPath.set(f.path, f);
          }
          trackedCeilingFiles = [...byPath.values()];
          approvedTasteForRound = null;
          if (lastChallengerGaps.length <= 1) {
            lastChallengerGaps = [];
          }
          zeroProgressRounds = 0;
          yield* step(
            `save-loc-r${round}`,
            { returns: Schema.Void },
            Effect.sync(() => {
              const rSign = roundLocDelta!.net >= 0 ? '+' : '';
              const cSign = cumulativeNetProdLoc >= 0 ? '+' : '';
              appendRoadmapLines(init.runDir, '## Cumulative Net Prod LOC', [
                `- [r${round}] ${rSign}${roundLocDelta!.net} prod LOC (+${roundLocDelta!.added}/-${roundLocDelta!.deleted} across ${roundLocDelta!.prodFiles} files) | Total: ${cSign}${cumulativeNetProdLoc}`,
              ]);
            })
          );
        }

        const card = yield* step(
          `cut-inbox-r${round}`,
          { returns: Schema.String },
          Effect.tryPromise(async () => {
            const cutTitle =
              approvedVerdict?.chosenCutTitle ||
              execCommitMsg ||
              diff.commitMsg ||
              `Round ${round}`;
            const cutSummary = (
              approvedVerdict?.reasoning ||
              execCommitMsg ||
              diff.commitMsg ||
              `Round ${round}`
            ).slice(0, 180);
            const logArgs = [
              init.policyScript,
              'log-cut',
              '--inbox',
              init.inboxFile,
              '--run-name',
              init.slug,
              '--round',
              String(round),
              '--title',
              cutTitle,
              '--commit',
              diff.headSha.slice(0, 10),
              '--doors',
              approvedVerdict?.crossedDoors.join(',') || 'internalOnly',
              '--summary',
              cutSummary,
              '--audit',
              roundAuditVerdict,
            ];
            if (scoreCmd && measureSummary) {
              const scoreLogPath = resolve(init.runDir, `score-r${round}.log`);
              writeFileSync(scoreLogPath, `${measureSummary}\n`);
              logArgs.push('--score-file', scoreLogPath);
            } else if (!scoreCmd) {
              if (isV6 && roundLocDelta) {
                const rSign = roundLocDelta.net >= 0 ? '+' : '';
                const cSign = cumulativeNetProdLoc >= 0 ? '+' : '';
                logArgs.push(
                  '--impact',
                  `${activeMode} (net prod LOC ${rSign}${roundLocDelta.net}, total ${cSign}${cumulativeNetProdLoc})`
                );
              } else {
                logArgs.push('--impact', 'n/a (no scoreCmd)');
              }
            }
            const res = await execAsync('node', logArgs);
            if (res.exitCode !== 0) {
              throw new Error(
                `policy.mjs log-cut failed (exit ${res.exitCode}): ${res.stderr || res.stdout}`
              );
            }
            const parsed = JSON.parse(res.stdout) as { card?: string };
            return (parsed.card ?? res.stdout).trim();
          })
        );
        landedCuts.push(card);

        if (isV2 && roundStart) {
          const summary = yield* step(
            `round-summary-r${round}`,
            { returns: RoundSummarySchema },
            Effect.tryPromise(async () => {
              const fullRange = await resolveDiffRange(worktreePath, prevHeadSha, diff.headSha);
              const fullDiffStat =
                (await runGit(worktreePath, ['diff', '--stat', fullRange])) || diff.diffStat;
              const elapsedMinutes = Math.max(
                1,
                Math.round((Date.now() - roundStart.startedAtMs) / 60000)
              );
              return { fullDiffStat, elapsedMinutes };
            })
          );
          lastDiffStat = summary.fullDiffStat;
          lastRoundElapsedMinutes = summary.elapsedMinutes;
        } else {
          lastDiffStat = diff.diffStat;
        }
        prevHeadSha = diff.headSha;
        lastCommitMsg = diff.commitMsg;
      } else if (isV6 && activeMode === 'converge') {
        zeroProgressRounds += 1;
        if (zeroProgressRounds >= 2) {
          yield* finalizeBuilderTitle('diminishing_returns');
          return { status: 'diminishing_returns', rounds: round, landedCuts };
        }
      }

      maxRounds = readMaxRoundsOverride(init.runDir, maxRounds);
      if (isV5 && round < maxRounds && workerThread) {
        const finishedThreadId = workerThread.threadId;
        const finishedWorktree = worktreePath;
        const finishedBranch = currentBranch;
        yield* settleBuilderThread(
          `settle-builder-r${round}`,
          finishedThreadId,
          `⚪ ${init.slug} r${round}`,
          `r${round} rollover`
        );
        if (isV6) {
          const allRoundWorkLanded = diff.landed && (!repairAttempted || repairLanded);
          if (allRoundWorkLanded && finishedWorktree && finishedWorktree !== init.projectRoot) {
            pendingPrune = {
              worktreePath: finishedWorktree,
              branch: finishedBranch,
              headSha: diff.headSha,
            };
            reuseExistingWorktree = false;
          } else {
            reuseExistingWorktree = finishedWorktree !== init.projectRoot;
            metaResolved = true;
          }
          workerThread = undefined;
        } else {
          const pruneRes = yield* step(
            `prune-worktree-r${round}`,
            { returns: Schema.Struct({ pruned: Schema.Boolean }) },
            Effect.tryPromise(async () => {
              if (!diff.landed || !finishedWorktree || finishedWorktree === init.projectRoot) {
                return { pruned: false };
              }
              const safeToPrune =
                init.baseRef.includes('/') &&
                (await checkLanded({
                  cwd: finishedWorktree,
                  prevSha: '',
                  headSha: diff.headSha,
                  baseRef: init.baseRef,
                  requireRemoteLanding: true,
                }));
              if (!safeToPrune) {
                return { pruned: false };
              }
              await execAsync('git', ['worktree', 'remove', '--force', finishedWorktree], {
                cwd: init.projectRoot,
              });
              if (finishedBranch && finishedBranch !== 'main' && finishedBranch !== 'next') {
                await execAsync('git', ['branch', '-D', finishedBranch], {
                  cwd: init.projectRoot,
                });
              }
              return { pruned: true };
            })
          );
          if (pruneRes.pruned) {
            worktreePath = init.projectRoot;
            reuseExistingWorktree = false;
            metaResolved = false;
          } else {
            reuseExistingWorktree = true;
          }
          workerThread = undefined;
        }
      }
    }

    yield* finalizeBuilderTitle('max_rounds_reached');
    return { status: 'max_rounds_reached', rounds: maxRounds, landedCuts };
  });
}

workflow(
  'pandora',
  {
    version: 1,
    payload: PayloadSchema,
    asks: { 'one-way-door': 'Pandora one-way door' },
  },
  makePandoraBody(1)
);

workflow(
  'pandora',
  {
    version: 2,
    payload: PayloadSchema,
    asks: { 'one-way-door': 'Pandora one-way door' },
  },
  makePandoraBody(2)
);

workflow(
  'pandora',
  {
    version: 3,
    payload: PayloadSchema,
    asks: { 'one-way-door': 'Pandora one-way door' },
  },
  makePandoraBody(3)
);

workflow(
  'pandora',
  {
    version: 4,
    payload: PayloadSchema,
    asks: { 'one-way-door': 'Pandora one-way door' },
  },
  makePandoraBody(4)
);

workflow(
  'pandora',
  {
    version: 5,
    payload: PayloadSchema,
    asks: { 'one-way-door': 'Pandora one-way door' },
  },
  makePandoraBody(5)
);

async function resolveMilestoneDiffRange(
  cwd: string,
  baseSha: string,
  headSha: string,
  baseRef: string
): Promise<string> {
  const mergeBase = baseRef ? await runGit(cwd, ['merge-base', baseRef, headSha]) : '';
  if (baseSha && baseSha !== headSha) {
    const ancestor = await execAsync('git', ['merge-base', '--is-ancestor', baseSha, headSha], {
      cwd,
    });
    if (ancestor.exitCode === 0) {
      // If branchBaseSha lags behind the branch's merge-base with baseRef (e.g. after rebase
      // or an unrecorded prior land), prefer mergeBase..headSha so milestone patches never
      // pull megabytes of unrelated commits from baseRef.
      if (mergeBase && mergeBase !== headSha && mergeBase !== baseSha) {
        const baseOlderThanMergeBase = await execAsync(
          'git',
          ['merge-base', '--is-ancestor', baseSha, mergeBase],
          { cwd }
        );
        if (baseOlderThanMergeBase.exitCode === 0) {
          return `${mergeBase}..${headSha}`;
        }
      }
      return `${baseSha}..${headSha}`;
    }
  }
  if (mergeBase && mergeBase !== headSha) {
    return `${mergeBase}..${headSha}`;
  }
  return 'HEAD~1..HEAD';
}

function makePandoraV7Body(version: 7 | 8 | 9 | 10 = 7) {
  const isV8 = version >= 8;
  const isV9 = version >= 9;
  const isV10 = version >= 10;
  return Effect.fn(function* (payload: typeof PayloadSchema.Type, run: { readonly id: string }) {
    const slug = payload.slug ?? slugify(payload.goal);
    yield* title(`🔥 Pandora: ${slug}`);
    yield* tags(['pandora', slug]);

    const init = yield* step(
      'init',
      { returns: InitSchema },
      Effect.tryPromise(async () => {
        const projectRoot =
          (await runGit(payload.project, ['rev-parse', '--show-toplevel'])) ||
          resolve(payload.project);
        const policyScript = findPolicyScript(projectRoot);
        const baseRef = payload.baseRef ?? (await resolveDefaultBaseRef(projectRoot));
        const shortRun = run.id.replace(/[^a-zA-Z0-9]/g, '').slice(-6) || 'run';
        const branch = payload.branch ?? `pandora/${slug}-${shortRun}`;
        const runDir = resolve(
          payload.runDir ??
            resolve(projectRoot, 'docs/plans/artifacts/pandora', `${slug}-${shortRun}`)
        );
        const inboxFile = resolve(
          payload.inboxFile ?? resolve(projectRoot, 'docs/plans/artifacts/pandora-inbox.md')
        );
        mkdirSync(runDir, { recursive: true });
        mkdirSync(dirname(inboxFile), { recursive: true });

        const contextNotes =
          payload.contextFile && existsSync(payload.contextFile)
            ? readFileSync(payload.contextFile, 'utf-8').trim()
            : '';

        const policyRes = await execAsync('node', [
          policyScript,
          'resolve',
          ...policyDoorArgs(payload),
        ]);
        if (policyRes.exitCode !== 0) {
          throw new Error(
            `policy.mjs resolve failed (exit ${policyRes.exitCode}): ${policyRes.stderr || policyRes.stdout}`
          );
        }
        const parsedPolicy = JSON.parse(policyRes.stdout) as {
          doors?: Record<string, string>;
        };
        const policyTable = Object.entries(parsedPolicy.doors ?? {})
          .map(([k, v]) => `- ${k}: ${v}`)
          .join('\n');

        const scoreCmd = payload.scoreCmd ?? payload.measureCmd;
        const initialScoreFile = payload.initialScoreFile ?? payload.initialMeasureFile;
        const baselineMeasure =
          initialScoreFile && existsSync(initialScoreFile)
            ? truncateTail(readFileSync(initialScoreFile, 'utf-8').trim(), 12000)
            : payload.attachPhase && payload.attachPhase !== 'fresh'
              ? '(attaching to in-flight run; post-cut score will run next)'
              : scoreCmd
                ? '__DEFERRED_BASELINE_SCORE__'
                : '(no score command configured)';

        const peers = [...(payload.peers ?? [])].map((s) => s.trim()).filter(Boolean);
        const consumers = [...(payload.consumers ?? [])].map((s) => s.trim()).filter(Boolean);
        const outOfScope = [...(payload.outOfScope ?? [])].map((s) => s.trim()).filter(Boolean);

        const modeInputPath = resolve(runDir, 'mode-input.json');
        writeFileSync(
          modeInputPath,
          `${JSON.stringify(
            {
              mode: payload.mode ?? 'auto',
              goal: payload.goal,
              scoreCmd: scoreCmd ?? '',
              peers,
              consumers,
            },
            null,
            2
          )}\n`
        );
        const modeRes = await execAsync('node', [
          policyScript,
          'infer-mode',
          '--input-file',
          modeInputPath,
        ]);
        if (modeRes.exitCode !== 0) {
          throw new Error(
            `policy.mjs infer-mode failed (exit ${modeRes.exitCode}): ${modeRes.stderr || modeRes.stdout}`
          );
        }
        const parsedMode = JSON.parse(modeRes.stdout) as {
          mode: 'metric' | 'converge';
          reason: string;
        };

        const visionArgs = [policyScript, 'vision-digest', '--project', projectRoot];
        if (payload.visionFile) {
          visionArgs.push('--vision-file', payload.visionFile);
        }
        const visionRes = await execAsync('node', visionArgs);
        if (visionRes.exitCode !== 0) {
          throw new Error(
            `policy.mjs vision-digest failed (exit ${visionRes.exitCode}): ${visionRes.stderr || visionRes.stdout}`
          );
        }
        const parsedVision = JSON.parse(visionRes.stdout) as {
          source: string | null;
          digest: string;
        };

        const maxNetProdLoc =
          payload.maxNetProdLoc ?? (parsedMode.mode === 'converge' ? 1500 : 800);

        if (!readRoadmap(runDir)) {
          writeRoadmap(
            runDir,
            [
              '# Pandora Roadmap',
              '',
              '## Goal',
              payload.goal,
              '',
              '## Mode & Boundaries',
              `- Mode: \`${parsedMode.mode}\` (${parsedMode.reason}) | Persistent branch -> Milestone 3-Model Review & Land`,
              `- Peers: ${peers.length > 0 ? peers.join(', ') : '(Scout discovers)'}`,
              `- Consumers: ${consumers.length > 0 ? consumers.join(', ') : '(Scout audits)'}`,
              `- Out of scope / blocked: ${outOfScope.length > 0 ? outOfScope.join('; ') : '(none)'}`,
              '',
              '## Known Context & Dead Ends',
              contextNotes || '(none)',
              '',
              '## Gap Ledger',
              '- (populated by Scout r1)',
              '',
              '## Cumulative Net Prod LOC',
              '- Total: +0',
              '',
              '## Landed Wins',
              '(none yet)',
              '',
            ].join('\n')
          );
        }

        return {
          projectRoot,
          slug,
          baseRef,
          branch,
          runDir,
          inboxFile,
          policyScript,
          policyTable,
          contextNotes,
          baselineMeasure,
          resolvedMode: parsedMode.mode,
          modeReason: parsedMode.reason,
          visionSource: parsedVision.source,
          visionDigest: parsedVision.digest,
          peers,
          consumers,
          outOfScope,
          maxNetProdLoc,
        };
      })
    );

    const scoreCmd = payload.scoreCmd ?? payload.measureCmd;
    const fastScoreCmd = payload.fastScoreCmd ?? scoreCmd;
    const localCheckCmd = payload.localCheckCmd ?? '';
    const verifyCmd = isV9 ? (payload.verifyCmd ?? localCheckCmd) : '';
    const publicApiAllowed = /\bpublicApiBreak:\s*allow\b/i.test(init.policyTable);
    const checkpointEvery = payload.checkpointEvery ?? 0;
    const attachedBuilderThreadId = payload.builderThreadId ?? payload.workerThreadId;
    const workerModel = payload.builderModel ?? payload.workerModel ?? DEFAULT_WORKER_MODEL;
    const founderModel = payload.founderModel ?? DEFAULT_XHIGH_MODEL;
    const scoutModel = payload.scoutModel ?? DEFAULT_XHIGH_MODEL;
    const auditorModel = payload.reviewerModel ?? payload.auditorModel ?? DEFAULT_XHIGH_MODEL;
    const challengerModel = payload.challengerModel ?? DEFAULT_CHALLENGER_MODEL;
    const startRound = payload.startRound ?? 1;
    let activeMode: 'metric' | 'converge' = init.resolvedMode ?? 'converge';
    let activeGoal = payload.goal;
    let activeContextNotes = init.contextNotes;
    const visionDigest = init.visionDigest ?? '';
    const peers = [...(init.peers ?? [])];
    const consumers = [...(init.consumers ?? [])];
    const outOfScope = [...(init.outOfScope ?? [])];
    let maxNetProdLoc = init.maxNetProdLoc ?? (activeMode === 'converge' ? 1500 : 800);
    let maxRounds = readMaxRoundsOverride(
      init.runDir,
      payload.maxRounds ?? (activeMode === 'converge' ? 6 : 8)
    );
    const maxRejections = payload.maxRejections ?? 2;
    const attachPhase = payload.attachPhase ?? 'fresh';
    const runAudit = payload.review ?? payload.audit ?? true;
    const runScout = payload.scout ?? true;

    if (attachPhase !== 'fresh' && !attachedBuilderThreadId) {
      return yield* stop(
        `Invalid Pandora payload: attachPhase "${attachPhase}" requires builderThreadId.`
      );
    }

    if (!payload.preApproved) {
      const proposalCard = yield* step(
        'format-launch-proposal',
        { returns: Schema.String },
        Effect.tryPromise(async () => {
          const proposalInputPath = resolve(init.runDir, 'proposal-input.json');
          writeFileSync(
            proposalInputPath,
            `${JSON.stringify(
              {
                slug: init.slug,
                goal: activeGoal,
                resolvedMode: activeMode,
                modeReason: init.modeReason ?? '',
                preset: payload.preset ?? 'pre-launch',
                policyTable: init.policyTable,
                peers,
                consumers,
                scoreCmd: scoreCmd ?? '',
                fastScoreCmd: fastScoreCmd ?? '',
                outOfScope,
                maxRounds,
                maxNetProdLoc,
                visionSource: init.visionSource ?? null,
              },
              null,
              2
            )}\n`
          );
          const res = await execAsync('node', [
            init.policyScript,
            'format-proposal',
            '--input-file',
            proposalInputPath,
          ]);
          if (res.exitCode !== 0) {
            throw new Error(
              `policy.mjs format-proposal failed (exit ${res.exitCode}): ${res.stderr || res.stdout}`
            );
          }
          const parsed = JSON.parse(res.stdout) as { proposal?: string };
          return parsed.proposal ?? activeGoal;
        })
      );

      const proposalNotify = yield* step(
        'notify-launch-proposal',
        { returns: DoorNotifySchema },
        Effect.tryPromise(async () => {
          const settledTitle = `proposal: ${init.slug}`;
          const prompt = buildLaunchProposalConciergePrompt({
            slug: init.slug,
            proposalMarkdown: proposalCard,
            runId: run.id,
            settledTitle,
          });
          const res = await execAsync(
            't3',
            [
              'thread',
              'start',
              '--title',
              `🟠 ${settledTitle}`,
              '--provider',
              resolveActiveAntigravityInstanceId(),
              '--model',
              'gemini-4-hydrogen',
              '--option',
              'thought_level=low',
              '--json',
              init.projectRoot,
              '-',
            ],
            { input: prompt }
          );
          if (res.exitCode !== 0) {
            return {
              threadId: null,
              error: (res.stderr || res.stdout || `exit ${res.exitCode}`).slice(0, 400),
            };
          }
          try {
            const parsed = JSON.parse(res.stdout) as { threadId?: string; id?: string };
            return { threadId: parsed.threadId ?? parsed.id ?? null, error: null };
          } catch {
            return { threadId: null, error: null };
          }
        })
      );

      const proposalAnswer = yield* ask('launch-proposal', {
        kind: 'launch-proposal',
        title: `Pandora launch proposal: ${init.slug} (${activeMode})`,
        choices: [
          { value: 'approve', description: 'Approve proposal and start Pandora Round 1' },
          {
            value: 'stop',
            description: 'Cancel Pandora before Round 1 starts',
            requireReason: true,
          },
        ],
        data: {
          slug: init.slug,
          mode: activeMode,
          proposal: proposalCard,
          notifyError: proposalNotify.error,
          notifyThreadId: proposalNotify.threadId,
        },
        timeout: '7 days',
      });

      if (Option.isNone(proposalAnswer) || proposalAnswer.value.choice === 'stop') {
        return yield* stop(
          `Launch proposal declined before Round 1: ${
            Option.isSome(proposalAnswer)
              ? (proposalAnswer.value.reason ?? 'owner cancelled')
              : 'timed out'
          }`
        );
      }

      const ownerLaunchNote = proposalAnswer.value.reason?.trim();
      if (ownerLaunchNote) {
        const modeOverride = parseOwnerModeOverride(ownerLaunchNote);
        if (modeOverride) {
          activeMode = modeOverride;
          if (payload.maxRounds === undefined) {
            maxRounds = readMaxRoundsOverride(
              init.runDir,
              activeMode === 'converge' ? 6 : 8
            );
          }
        }
        const peersOverride = parseListOverride(ownerLaunchNote, 'peers');
        if (peersOverride) peers.splice(0, peers.length, ...peersOverride);
        const consumersOverride = parseListOverride(ownerLaunchNote, 'consumers');
        if (consumersOverride) consumers.splice(0, consumers.length, ...consumersOverride);
        const outOfScopeOverride = parseListOverride(
          ownerLaunchNote,
          'outOfScope|out-of-scope|scope-exclude'
        );
        if (outOfScopeOverride) outOfScope.splice(0, outOfScope.length, ...outOfScopeOverride);
        activeGoal = `${activeGoal}\n\nOwner launch refinement (must follow): ${ownerLaunchNote}`;
        activeContextNotes = activeContextNotes
          ? `${activeContextNotes}\n\nOwner launch refinement: ${ownerLaunchNote}`
          : `Owner launch refinement: ${ownerLaunchNote}`;
        yield* step(
          'record-launch-refinement',
          { returns: Schema.Void },
          Effect.sync(() => {
            appendRoadmapLines(init.runDir, '## Owner Launch Refinement', [
              `- Mode: \`${activeMode}\` | Peers: ${peers.join(', ') || '(default)'} | Consumers: ${consumers.join(', ') || '(default)'} | Note: ${ownerLaunchNote}`,
            ]);
          })
        );
      }
    }

    let workerThread: { readonly threadId: string } | undefined = attachedBuilderThreadId
      ? { threadId: attachedBuilderThreadId }
      : undefined;
    let worktreePath = isV8 && payload.worktreePath ? payload.worktreePath : init.projectRoot;
    let currentBranch = init.branch;
    let branchBaseSha = isV8 && payload.worktreePath ? '' : (payload.initialPrevHeadSha ?? '');
    let prevHeadSha = payload.initialPrevHeadSha ?? '';
    let lastFastScoredSha = isV8 ? (payload.initialPrevHeadSha ?? '') : '';
    let lastFullScoredSha = '';
    let lastDiffStat = '';
    let lastCommitMsg = '';
    let lastRoundElapsedMinutes: number | null = null;
    let measureSummary = init.baselineMeasure;
    const landedCuts: string[] = [];
    let cumulativeNetProdLoc = 0;
    let trackedCeilingFiles: Array<{ path: string; lines: number }> = [];
    let roundsSinceLand = 0;
    let roundsOnCurrentThread = 0;
    let consecutiveStallRounds = 0;
    let tasteRolloverBumps = 0;
    let lastChallengerGaps: Array<typeof ChallengerGapSchema.Type> = [];
    let approvedTasteForRound: string | null = null;
    const productTasteDenied = /\bproductTaste:\s*deny\b/i.test(init.policyTable);
    const pendingTasteItems: Array<typeof ScoutTasteItemSchema.Type> = [];
    const askedTasteTitles = new Set<string>();
    let metaResolved = Boolean(isV8 && payload.worktreePath);

    if (fastScoreCmd && measureSummary === '__DEFERRED_BASELINE_SCORE__') {
      const baseline = yield* within(
        'pandora-score',
        { limit: 1 },
        step(
          'score-baseline',
          { returns: MeasureSchema },
          Effect.tryPromise(() => runShell(fastScoreCmd, init.projectRoot))
        )
      );
      measureSummary = baseline.output;
    }

    const resolveWorkerMeta = (stepName: string) =>
      step(
        stepName,
        { returns: WorkerMetaSchema },
        Effect.tryPromise(async () => {
          let wt: string | null = null;
          let br = currentBranch;
          if (workerThread) {
            const res = await execAsync('t3', [
              'thread',
              'show',
              '--json',
              '--messages',
              '1',
              workerThread.threadId,
            ]);
            if (res.exitCode === 0) {
              const shown = JSON.parse(res.stdout) as {
                thread?: { worktreePath?: string; branch?: string };
              };
              wt = shown.thread?.worktreePath || null;
              br = shown.thread?.branch || br;
            }
          }
          if (!wt) {
            wt = await resolveWorktreeByBranch(init.projectRoot, br);
          }
          const resolvedWt = wt || init.projectRoot;
          const sha = await runGit(resolvedWt, ['rev-parse', 'HEAD']);
          return { worktreePath: resolvedWt, branch: br, headSha: sha };
        })
      );

    const settleBuilderThread = (
      stepName: string,
      threadId: string,
      newTitle: string,
      reason: string
    ) =>
      agent.try(stepName, {
        project: init.projectRoot,
        brief: [
          `Call t3_thread_update with { threadId: "${threadId}", action: "rename", title: "${newTitle}" } so the finished Pandora Builder (${reason}) drops its 🔥 marker.`,
          `Then call t3_thread_organize with { threadId: "${threadId}", action: "settle" }.`,
          `Make no other tool calls and reply "done".`,
        ].join(' '),
        model: resolveAntigravityModel(DEFAULT_LIGHT_MODEL),
        runtimeMode: 'full-access',
        title: `pandora-settle ${init.slug}`,
        timeout: '5 minutes',
      });

    const closeoutAndPrune = (reason: string) =>
      Effect.gen(function* () {
        if (landedCuts.length > 0 && workerThread) {
          yield* agent.try('closeout-clip-and-notify', {
            thread: workerThread,
            brief: [
              `Pandora run "${init.slug}" finished (${reason}) with ${landedCuts.length} landed cut(s).`,
              `Before closing out, check whether the landed commits shipped user-facing or visible UI/editor behavior that has not yet been clipped and announced to the team (using the repo's clip + notify workflow if present).`,
              `- If visible behavior shipped without clips or a team post: record concise clip(s), visually inspect every rendered still, and post a plain-English summary with the clip(s).`,
              `- If all landed cuts were strictly internal/headless/perf-only or clips and team posts already went out, reply with a 1-line confirmation and skip.`,
              `Do not start new feature work or edit code.`,
            ].join('\n'),
            timeout: '20 minutes',
          });
        }
        if (workerThread) {
          yield* settleBuilderThread(
            'finalize-title',
            workerThread.threadId,
            `⚪ ${init.slug}`,
            reason
          );
        }
        if (worktreePath && worktreePath !== init.projectRoot) {
          yield* step(
            'prune-worktree-finalize',
            { returns: Schema.Struct({ pruned: Schema.Boolean }) },
            Effect.tryPromise(async () => {
              if (!existsSync(worktreePath)) return { pruned: true };
              const dirty = await runGit(worktreePath, ['status', '--porcelain']);
              if (dirty) return { pruned: false };
              const headSha = await runGit(worktreePath, ['rev-parse', 'HEAD']);
              if (!headSha) return { pruned: false };
              const safeToPrune =
                init.baseRef.includes('/') &&
                (await checkLanded({
                  cwd: worktreePath,
                  prevSha: '',
                  headSha,
                  baseRef: init.baseRef,
                  requireRemoteLanding: true,
                  branchName: currentBranch,
                }));
              if (!safeToPrune) return { pruned: false };
              const rmRes = await execAsync('git', ['worktree', 'remove', worktreePath], {
                cwd: init.projectRoot,
              });
              if (rmRes.exitCode !== 0) return { pruned: false };
              if (currentBranch && currentBranch !== 'main' && currentBranch !== 'next') {
                await execAsync('git', ['branch', '-d', currentBranch], {
                  cwd: init.projectRoot,
                });
              }
              return { pruned: true };
            })
          );
        }
      });

    const runBlindChallenger = (stepSuffix: string, round: number, inspectPath: string) =>
      Effect.gen(function* () {
        const roadmapForChallenger = yield* step(
          `read-roadmap-challenger-${stepSuffix}`,
          { returns: Schema.String },
          Effect.sync(() => readRoadmap(init.runDir))
        );
        const challengerBrief = buildBlindChallengerPrompt({
          goal: activeGoal,
          visionDigest,
          peers,
          consumers,
          outOfScope,
          roadmap: roadmapForChallenger,
          cumulativeNetProdLoc,
          maxNetProdLoc,
          round,
        });
        const modelsToTry = [challengerModel, FALLBACK_CHALLENGER_MODEL, DEFAULT_XHIGH_MODEL];
        let result: typeof ChallengerSchema.Type | null = null;
        for (let mIdx = 0; mIdx < modelsToTry.length; mIdx += 1) {
          const attempt = yield* agent.try(`challenger-${stepSuffix}-m${mIdx}`, {
            project: init.projectRoot,
            brief: challengerBrief,
            model: resolveAntigravityModel(modelsToTry[mIdx]),
            workspace: { type: 'existing_worktree', worktreePath: inspectPath },
            runtimeMode: 'full-access',
            title: `⚖️ pandora-challenger r${round}`,
            returns: ChallengerSchema,
            timeout: '30 minutes',
          });
          if (attempt.outcome === 'done') {
            result = attempt.value;
            break;
          }
        }
        if (!result) {
          return {
            verdict: 'unavailable' as const,
            summary:
              'Blind challenger failed across all configured providers; refusing to declare unverified convergence.',
            majorGaps: [] as Array<typeof ChallengerGapSchema.Type>,
            remainingP2AndBlocked: [] as string[],
          };
        }
        const normalizedVerdict =
          result.verdict === 'converged' && result.majorGaps.length === 0
            ? ('converged' as const)
            : ('gaps_remain' as const);
        const normalizedResult = { ...result, verdict: normalizedVerdict };
        yield* step(
          `save-challenger-${stepSuffix}`,
          { returns: Schema.Void },
          Effect.sync(() => {
            writeFileSync(
              resolve(init.runDir, `challenger-${stepSuffix}.json`),
              `${JSON.stringify(normalizedResult, null, 2)}\n`
            );
            if (normalizedResult.verdict === 'gaps_remain') {
              const gapBullets =
                normalizedResult.majorGaps.length > 0
                  ? normalizedResult.majorGaps.map(
                      (g) =>
                        `- [${g.severity} ${g.layer}] ${g.summary} (${g.evidence}) -> ${g.fixDirection}`
                    )
                  : [`- [r${round}] Gaps remain: ${normalizedResult.summary}`];
              appendRoadmapLines(init.runDir, `## Challenger Proven Gaps (r${round})`, gapBullets);
            } else {
              appendRoadmapLines(init.runDir, '## Convergence Verification', [
                `- [r${round}] Converged: ${normalizedResult.summary}`,
              ]);
            }
          })
        );
        return normalizedResult;
      });

    const handleTasteBatchOnConverge = (
      round: number,
      suffix: string,
      challengerSummary: string
    ) =>
      Effect.gen(function* () {
        if (productTasteDenied) return { continueWithNote: null as string | null };
        const unasked = pendingTasteItems.filter(
          (item) => !askedTasteTitles.has(item.title.toLowerCase())
        );
        if (unasked.length === 0) return { continueWithNote: null as string | null };
        for (const item of unasked) askedTasteTitles.add(item.title.toLowerCase());
        const waitName = `taste-batch-r${round}-${suffix}`;
        yield* step(
          `notify-${waitName}`,
          { returns: DoorNotifySchema },
          Effect.tryPromise(async () => {
            const settledTitle = `taste: ${init.slug}`;
            const prompt = buildTasteBatchConciergePrompt({
              slug: init.slug,
              round,
              items: unasked,
              challengerSummary,
              runId: run.id,
              waitName,
              settledTitle,
            });
            const res = await execAsync(
              't3',
              [
                'thread',
                'start',
                '--title',
                `🟠 ${settledTitle}`,
                '--provider',
                resolveActiveAntigravityInstanceId(),
                '--model',
                'gemini-4-hydrogen',
                '--option',
                'thought_level=low',
                '--json',
                init.projectRoot,
                '-',
              ],
              { input: prompt }
            );
            if (res.exitCode !== 0) {
              return { threadId: null, error: (res.stderr || res.stdout).slice(0, 400) };
            }
            try {
              const parsed = JSON.parse(res.stdout) as { threadId?: string; id?: string };
              return { threadId: parsed.threadId ?? parsed.id ?? null, error: null };
            } catch {
              return { threadId: null, error: null };
            }
          })
        );

        const tasteAnswer = yield* ask(waitName, {
          kind: 'taste-batch',
          title: `Pandora converged on P0/P1 (${init.slug}): review ${unasked.length} optional taste bet(s)`,
          choices: [
            { value: 'done', description: 'Finish converged and drop optional taste bets' },
            {
              value: 'continue',
              description: 'Approve specific taste bets for the next round',
              requireReason: true,
            },
          ],
          data: { slug: init.slug, items: unasked, summary: challengerSummary },
          timeout: '7 days',
        });

        if (
          Option.isSome(tasteAnswer) &&
          tasteAnswer.value.choice === 'continue' &&
          tasteAnswer.value.reason?.trim()
        ) {
          const approvedNote = tasteAnswer.value.reason.trim();
          activeContextNotes = activeContextNotes
            ? `${activeContextNotes}\n\nOwner approved taste bets (r${round}): ${approvedNote}`
            : `Owner approved taste bets (r${round}): ${approvedNote}`;
          yield* step(
            `record-${waitName}`,
            { returns: Schema.Void },
            Effect.sync(() => {
              appendRoadmapLines(init.runDir, '## Owner Approved Taste Bets', [
                `- [r${round}] ${approvedNote}`,
              ]);
            })
          );
          return { continueWithNote: approvedNote };
        }
        return { continueWithNote: null as string | null };
      });

    // Cohesive Milestone / Exit Quality Gate: runs ONCE per wave or at exit (full score -> 3-model review ->
    // Blind Challenger for converge -> single clean land to baseRef). Eliminates per-round ceremony and mid-surgery reverts.
    const runMilestoneQualityGate = (args: {
      tag: string;
      round: number;
      isExitAttempt: boolean;
      forceLandOnGaps: boolean;
    }) =>
      Effect.gen(function* () {
        const inspectPath = worktreePath || init.projectRoot;
        const gateInfo = yield* step(
          `milestone-check-${args.tag}`,
          {
            returns: Schema.Struct({
              headSha: Schema.String,
              hasUnlanded: Schema.Boolean,
              patchPath: Schema.String,
              diffStat: Schema.String,
            }),
          },
          Effect.tryPromise(async () => {
            const headSha = await runGit(inspectPath, ['rev-parse', 'HEAD']);
            if (!headSha) {
              return { headSha: '', hasUnlanded: false, patchPath: '', diffStat: '' };
            }
            const alreadyLanded = await checkLanded({
              cwd: inspectPath,
              prevSha: '',
              headSha,
              baseRef: init.baseRef,
              requireRemoteLanding: init.baseRef.includes('/'),
              branchName: currentBranch,
            });
            if (alreadyLanded || (branchBaseSha && headSha === branchBaseSha)) {
              return { headSha, hasUnlanded: false, patchPath: '', diffStat: '' };
            }
            const range = await resolveMilestoneDiffRange(
              inspectPath,
              branchBaseSha,
              headSha,
              init.baseRef
            );
            const patchPath = resolve(init.runDir, `milestone-${args.tag}.patch`);
            const patch = await runGit(inspectPath, ['diff', range]);
            const diffStat = await runGit(inspectPath, ['diff', '--stat', range]);
            writeFileSync(patchPath, patch);
            return { headSha, hasUnlanded: Boolean(patch.trim()), patchPath, diffStat };
          })
        );

        let currentHead = gateInfo.headSha;
        let milestoneAuditVerdict = 'clean';

        if (isV10 && !gateInfo.hasUnlanded && gateInfo.headSha) {
          branchBaseSha = gateInfo.headSha;
          prevHeadSha = gateInfo.headSha;
          roundsSinceLand = 0;
        }

        if (
          scoreCmd &&
          gateInfo.hasUnlanded &&
          (fastScoreCmd !== scoreCmd || lastFullScoredSha !== currentHead)
        ) {
          const fullScore = yield* within(
            'pandora-score',
            { limit: 1 },
            step(
              `score-full-${args.tag}`,
              { returns: MeasureSchema },
              Effect.tryPromise(() => runShell(scoreCmd, inspectPath))
            )
          );
          measureSummary = fullScore.output;
          lastFullScoredSha = currentHead;
          yield* step(
            `save-full-score-${args.tag}`,
            { returns: Schema.Void },
            Effect.sync(() => {
              writeFileSync(
                resolve(init.runDir, `score-milestone-${args.tag}.log`),
                `${measureSummary}\n`
              );
            })
          );
        }

        if (runAudit && gateInfo.hasUnlanded && workerThread) {
          const roadmapForAudit = yield* step(
            `milestone-audit-roadmap-${args.tag}`,
            { returns: Schema.String },
            Effect.sync(() => readRoadmap(init.runDir))
          );
          const auditRes = yield* agent(`audit-milestone-${args.tag}`, {
            project: init.projectRoot,
            brief: buildReviewerPrompt({
              goal: activeGoal,
              commitSha: currentHead,
              patchPath: gateInfo.patchPath,
              policyTable: init.policyTable,
              roadmap: roadmapForAudit,
              isRecheck: false,
              visionDigest,
              scopeLabel: 'cumulative milestone diff',
            }),
            model: resolveAntigravityModel(auditorModel),
            workspace: { type: 'existing_worktree', worktreePath: inspectPath },
            runtimeMode: 'full-access',
            title: `👁️ pandora-reviewer milestone ${args.tag}`,
            returns: AuditSchema,
            quiet: '30 minutes',
            timeout: '2 hours',
          });
          milestoneAuditVerdict = auditRes.value.verdict;

          if (auditRes.value.verdict !== 'clean') {
            const repairBrief = [
              auditRes.value.repairMessage || auditRes.value.summary,
              '',
              'ANTI-REVERT LAW: Fix these proven crashes, correctness bugs, or security defects FORWARD on this branch and commit locally. Do NOT revert the core architectural/performance wins to silence a non-crash finding.',
              localCheckCmd
                ? `Run local checks (\`${localCheckCmd}\`) before committing locally (do not push yet).`
                : 'Run fast local affected tests before committing locally (do not push yet).',
            ].join('\n');
            yield* agent(`worker-milestone-${args.tag}-repair`, {
              thread: workerThread,
              brief: repairBrief,
              timeout: '4 hours',
            });
            milestoneAuditVerdict = 'fixed';
            const postRepairSha = yield* step(
              `post-repair-sha-${args.tag}`,
              { returns: Schema.String },
              Effect.tryPromise(() => runGit(inspectPath, ['rev-parse', 'HEAD']))
            );
            if (postRepairSha && postRepairSha !== currentHead) {
              currentHead = postRepairSha;
              if (scoreCmd) {
                const reScore = yield* within(
                  'pandora-score',
                  { limit: 1 },
                  step(
                    `score-post-repair-${args.tag}`,
                    { returns: MeasureSchema },
                    Effect.tryPromise(() => runShell(scoreCmd, inspectPath))
                  )
                );
                measureSummary = reScore.output;
                lastFullScoredSha = currentHead;
              }
            }
          } else if (auditRes.value.findings.length > 0) {
            yield* step(
              `milestone-debt-${args.tag}`,
              { returns: Schema.Void },
              Effect.sync(() => {
                appendAuditDebt(init.runDir, args.round, auditRes.value.findings);
              })
            );
          }
        }

        let continueWithTaste: string | null = null;
        if (args.isExitAttempt && (activeMode === 'converge' || isV9)) {
          const challengerRes = yield* runBlindChallenger(args.tag, args.round, inspectPath);
          if (challengerRes.verdict === 'unavailable') {
            return {
              outcome: 'challenger_unavailable' as const,
              approvedTaste: null as string | null,
            };
          }
          if (challengerRes.verdict === 'gaps_remain' && !args.forceLandOnGaps) {
            lastChallengerGaps = [...challengerRes.majorGaps];
            return { outcome: 'gaps_remain' as const, approvedTaste: null as string | null };
          }
          if (challengerRes.verdict === 'converged') {
            const tasteDecision = yield* handleTasteBatchOnConverge(
              args.round,
              args.tag,
              challengerRes.summary
            );
            if (tasteDecision.continueWithNote) {
              continueWithTaste = tasteDecision.continueWithNote;
            }
          }
        }

        if (gateInfo.hasUnlanded && workerThread && !continueWithTaste) {
          const landBrief = [
            `Milestone \`${args.tag}\` passed full review and verification on branch \`${currentBranch}\`.`,
            `Rebase onto latest \`${init.baseRef}\` if needed and land cleanly now: ${payload.landHint || V5_PRE_LAND_GATE}`,
            `Preserve every architectural and performance win on this branch; do NOT drop or revert cuts during landing.`,
            `Run the real land command (NOT \`--dry\` only) and WAIT until it exits 0 and prints the landed SHA on \`${init.baseRef}\` before ending your turn. Do NOT end your turn while \`land.mjs\` is still running in the background or with uncommitted files or an unfinished rebase.`,
          ].join('\n');
          yield* agent(`worker-land-${args.tag}`, {
            thread: workerThread,
            brief: landBrief,
            timeout: '4 hours',
          });

          let landCheck = yield* step(
            `verify-land-${args.tag}`,
            {
              returns: Schema.Struct({
                headSha: Schema.String,
                landed: Schema.Boolean,
                commitMsg: Schema.String,
              }),
            },
            Effect.tryPromise(() =>
              waitForPendingLandAndCheck({
                cwd: inspectPath,
                baseRef: init.baseRef,
                branchName: currentBranch,
                requireRemoteLanding: init.baseRef.includes('/'),
              })
            )
          );

          if (isV10 && !landCheck.landed) {
            const diag = yield* step(
              `diagnose-land-failed-${args.tag}`,
              {
                returns: Schema.Struct({
                  inProgressOp: Schema.NullOr(Schema.String),
                  dirtyTrackedCount: Schema.Number,
                  detachedHead: Schema.Boolean,
                  branchTipSha: Schema.String,
                }),
              },
              Effect.tryPromise(() => describeLandingBlockers(inspectPath, currentBranch))
            );
            const blockerNotes = [
              diag.inProgressOp ? `git ${diag.inProgressOp} is still in progress` : null,
              diag.dirtyTrackedCount > 0
                ? `${diag.dirtyTrackedCount} tracked file(s) have uncommitted changes`
                : null,
              diag.detachedHead ? `HEAD is detached instead of on branch ${currentBranch}` : null,
            ]
              .filter(Boolean)
              .join('; ');
            yield* agent(`worker-land-${args.tag}-retry`, {
              thread: workerThread,
              brief: [
                `Landing verification FAILED for milestone \`${args.tag}\` (${blockerNotes || `commits on ${currentBranch} are not on ${init.baseRef}`}).`,
                `Finish any in-progress rebase/merge, commit all intended changes on \`${currentBranch}\`, run the real land command (not \`--dry\`), and wait until it exits 0 and pushes to \`${init.baseRef}\` before ending your turn.`,
              ].join('\n'),
              timeout: '4 hours',
            });
            landCheck = yield* step(
              `verify-land-${args.tag}-retry`,
              {
                returns: Schema.Struct({
                  headSha: Schema.String,
                  landed: Schema.Boolean,
                  commitMsg: Schema.String,
                }),
              },
              Effect.tryPromise(() =>
                waitForPendingLandAndCheck({
                  cwd: inspectPath,
                  baseRef: init.baseRef,
                  branchName: currentBranch,
                  requireRemoteLanding: init.baseRef.includes('/'),
                })
              )
            );
            if (!landCheck.landed) {
              const landAnswer = yield* ask(`land-blocked-${args.tag}`, {
                kind: 'land-blocked',
                title: `Pandora ${init.slug} (${args.tag}): landing failed twice`,
                choices: [
                  {
                    value: 'retry',
                    description: 'Retry landing once more (optional guidance in reason)',
                  },
                  {
                    value: 'continue',
                    description: 'Continue to the next round unlanded',
                  },
                  {
                    value: 'stop',
                    description: 'Stop this Pandora run and preserve the worktree',
                  },
                ],
                data: {
                  tag: args.tag,
                  branch: currentBranch,
                  worktreePath: inspectPath,
                  blockers: blockerNotes || 'branch tip not on baseRef',
                },
                timeout: '7 days',
              });
              if (Option.isNone(landAnswer) || landAnswer.value.choice === 'stop') {
                yield* closeoutAndPrune('land_blocked_stop');
                return yield* stop(
                  `Landing blocked at ${args.tag} (${blockerNotes || 'unlanded'}); worktree preserved at ${inspectPath}.`
                );
              }
              if (landAnswer.value.choice === 'retry') {
                const ownerHint = landAnswer.value.reason?.trim();
                yield* agent(`worker-land-${args.tag}-owner-retry`, {
                  thread: workerThread,
                  brief: [
                    `Owner requested one more landing attempt for milestone \`${args.tag}\`.`,
                    ownerHint ? `Owner guidance: ${ownerHint}` : '',
                    `Resolve all blockers, run the real land command, and wait until it pushes to \`${init.baseRef}\`.`,
                  ]
                    .filter(Boolean)
                    .join('\n'),
                  timeout: '4 hours',
                });
                landCheck = yield* step(
                  `verify-land-${args.tag}-owner-retry`,
                  {
                    returns: Schema.Struct({
                      headSha: Schema.String,
                      landed: Schema.Boolean,
                      commitMsg: Schema.String,
                    }),
                  },
                  Effect.tryPromise(() =>
                    waitForPendingLandAndCheck({
                      cwd: inspectPath,
                      baseRef: init.baseRef,
                      branchName: currentBranch,
                      requireRemoteLanding: init.baseRef.includes('/'),
                    })
                  )
                );
              }
            }
          }

          if (landCheck.landed) {
            branchBaseSha = landCheck.headSha;
            prevHeadSha = landCheck.headSha;
            roundsSinceLand = 0;
            const milestoneCard = yield* step(
              `cut-inbox-milestone-${args.tag}`,
              { returns: Schema.String },
              Effect.tryPromise(async () => {
                const logArgs = [
                  init.policyScript,
                  'log-cut',
                  '--inbox',
                  init.inboxFile,
                  '--run-name',
                  init.slug,
                  '--round',
                  String(args.round),
                  '--title',
                  `Milestone ${args.tag} landed`,
                  '--commit',
                  landCheck.headSha.slice(0, 10),
                  '--doors',
                  'internalOnly',
                  '--summary',
                  (landCheck.commitMsg || gateInfo.diffStat || `Milestone ${args.tag}`).slice(0, 180),
                  '--audit',
                  milestoneAuditVerdict,
                ];
                if (scoreCmd && measureSummary) {
                  const scorePath = resolve(init.runDir, `score-milestone-${args.tag}.log`);
                  writeFileSync(scorePath, `${measureSummary}\n`);
                  logArgs.push('--score-file', scorePath);
                }
                const res = await execAsync('node', logArgs);
                if (res.exitCode !== 0) return `Milestone ${args.tag} landed (${landCheck.headSha.slice(0, 10)})`;
                const parsed = JSON.parse(res.stdout) as { card?: string };
                return (parsed.card ?? res.stdout).trim();
              })
            );
            landedCuts.push(milestoneCard);

            if (!args.isExitAttempt) {
              // Roll fresh Builder thread on the SAME persistent worktree after a clean milestone land
              yield* settleBuilderThread(
                `settle-milestone-${args.tag}`,
                workerThread.threadId,
                `⚪ ${init.slug} ${args.tag}`,
                `milestone ${args.tag} landed`
              );
              workerThread = undefined;
              roundsOnCurrentThread = 0;
            }
          }
        }

        if (continueWithTaste) {
          return { outcome: 'continue_with_taste' as const, approvedTaste: continueWithTaste };
        }
        return {
          outcome: args.isExitAttempt ? ('done' as const) : ('checkpoint_landed' as const),
          approvedTaste: null as string | null,
        };
      });

    for (let round = startRound; round <= maxRounds; round += 1) {
      const antiBloat = isV8
        ? { banner: '', triggered: false }
        : buildAntiBloatBanner({
            cumulativeNetProdLoc,
            maxNetProdLoc,
            nearCeilingFiles: trackedCeilingFiles,
          });
      const inspectWorktreePath = worktreePath || init.projectRoot;
      const roundStart = yield* step(
        `round-start-r${round}`,
        { returns: RoundStartSchema },
        Effect.sync(() => ({ startedAtMs: Date.now() }))
      );
      const isAttachWaitExec =
        round === startRound && attachPhase === 'wait_exec' && Boolean(workerThread);
      const isAttachWaitConfess =
        round === startRound && attachPhase === 'wait_confess' && Boolean(workerThread);

      if (round > startRound && payload.goalCheckCmd) {
        const check = yield* step(
          `goal-check-r${round}`,
          { returns: MeasureSchema },
          Effect.tryPromise(() => runShell(payload.goalCheckCmd!, inspectWorktreePath))
        );
        if (check.exitCode === 0) {
          const gate = yield* runMilestoneQualityGate({
            tag: `goal-r${round}`,
            round,
            isExitAttempt: true,
            forceLandOnGaps: false,
          });
          if (gate.outcome === 'challenger_unavailable') {
            yield* closeoutAndPrune('challenger_unavailable');
            return { status: 'challenger_unavailable', rounds: round - 1, landedCuts };
          }
          if (gate.outcome === 'done') {
            yield* closeoutAndPrune('goal_achieved');
            return { status: 'goal_achieved', rounds: round - 1, landedCuts };
          }
          if (gate.outcome === 'continue_with_taste' && gate.approvedTaste) {
            approvedTasteForRound = gate.approvedTaste;
          }
        }
      }

      if ((isAttachWaitExec || isAttachWaitConfess) && !metaResolved) {
        const meta = yield* resolveWorkerMeta(`worker-meta-r${round}`);
        worktreePath = meta.worktreePath;
        currentBranch = meta.branch;
        if (!prevHeadSha) prevHeadSha = meta.headSha;
        if (!branchBaseSha) branchBaseSha = meta.headSha;
        metaResolved = true;
      }

      if (isV8 && !isAttachWaitExec && worktreePath !== init.projectRoot) {
        const preHead = yield* step(
          `pre-head-r${round}`,
          {
            returns: Schema.Struct({
              headSha: Schema.String,
              mergeBaseSha: Schema.String,
              commitMsg: Schema.String,
            }),
          },
          Effect.tryPromise(async () => {
            const headSha = await runGit(worktreePath, ['rev-parse', 'HEAD']);
            const mergeBaseSha =
              branchBaseSha ||
              (await runGit(worktreePath, ['merge-base', init.baseRef, 'HEAD']));
            const commitMsg = headSha
              ? await runGit(worktreePath, ['log', '-1', '--format=%s'])
              : '';
            return { headSha, mergeBaseSha, commitMsg };
          })
        );
        if (!branchBaseSha && preHead.mergeBaseSha) {
          branchBaseSha = preHead.mergeBaseSha;
        }
        if (fastScoreCmd && preHead.headSha && preHead.headSha !== lastFastScoredSha) {
          const preMeasured = yield* within(
            'pandora-score',
            { limit: 1 },
            step(
              `score-pre-r${round}`,
              { returns: MeasureSchema },
              Effect.tryPromise(() => runShell(fastScoreCmd, worktreePath))
            )
          );
          measureSummary = preMeasured.output;
          lastFastScoredSha = preHead.headSha;
          prevHeadSha = preHead.headSha;
          if (preHead.commitMsg) lastCommitMsg = preHead.commitMsg;
          if (fastScoreCmd === scoreCmd) {
            lastFullScoredSha = preHead.headSha;
          }
          yield* step(
            `save-pre-score-r${round}`,
            { returns: Schema.Void },
            Effect.sync(() => {
              writeFileSync(resolve(init.runDir, `score-pre-r${round}.log`), `${measureSummary}\n`);
            })
          );
        } else if (preHead.headSha && !prevHeadSha) {
          prevHeadSha = preHead.headSha;
        }
      }

      let approvedVerdict: typeof VerdictSchema.Type | null = null;
      let roundScout: typeof ScoutSchema.Type | null = null;

      if (isAttachWaitExec) {
        yield* step(
          `wait-inflight-exec-r${round}`,
          { returns: Schema.Void },
          Effect.tryPromise(async () => {
            const res = await execAsync('node', [
              init.policyScript,
              'wait-thread',
              '--threads',
              workerThread!.threadId,
            ]);
            if (res.exitCode !== 0) {
              throw new Error(
                `wait-thread failed (exit ${res.exitCode}): ${res.stderr || res.stdout}`
              );
            }
          })
        );
      } else {
        let workerReply = '';
        if (isAttachWaitConfess) {
          workerReply = yield* step(
            `wait-inflight-confess-r${round}`,
            { returns: Schema.String },
            Effect.tryPromise(async () => {
              const waitRes = await execAsync('node', [
                init.policyScript,
                'wait-thread',
                '--threads',
                workerThread!.threadId,
              ]);
              if (waitRes.exitCode !== 0) {
                throw new Error(
                  `wait-thread failed (exit ${waitRes.exitCode}): ${waitRes.stderr || waitRes.stdout}`
                );
              }
              const showRes = await execAsync('t3', [
                'thread',
                'show',
                '--json',
                '--messages',
                '8',
                workerThread!.threadId,
              ]);
              const shown = JSON.parse(showRes.stdout) as {
                messages?: Array<{ role?: string; text?: string }>;
              };
              const lastAssistant = [...(shown.messages ?? [])]
                .reverse()
                .find((m) => m.role === 'assistant' && m.text?.trim());
              return lastAssistant?.text ?? '';
            })
          );
        } else {
          const shouldRunScout =
            runScout &&
            (!isV8 ||
              (round === startRound && !payload.skipInitialScout) ||
              consecutiveStallRounds >= 1 ||
              lastChallengerGaps.length > 0);
          if (shouldRunScout) {
            const roadmapForScout = yield* step(
              `read-roadmap-scout-r${round}`,
              { returns: Schema.String },
              Effect.sync(() => readRoadmap(init.runDir))
            );
            const scoutBrief =
              activeMode === 'converge'
                ? buildConvergeScoutPrompt({
                    goal: activeGoal,
                    visionDigest,
                    peers,
                    consumers,
                    outOfScope,
                    measureSummary,
                    roadmap: roadmapForScout,
                    lastDiffStat,
                    lastCommitMsg,
                    researchHints: payload.researchHints ?? '',
                    antiBloatBanner: antiBloat.banner,
                    challengerGaps: lastChallengerGaps,
                    round,
                    consecutiveStallRounds,
                  })
                : buildScoutPrompt({
                    goal: activeGoal,
                    measureSummary,
                    roadmap: roadmapForScout,
                    lastDiffStat,
                    lastCommitMsg,
                    researchHints: payload.researchHints ?? '',
                    round,
                    visionDigest,
                    antiBloatBanner: antiBloat.banner,
                    consecutiveStallRounds,
                  });
            const scoutAttempt = yield* agent.try(`scout-r${round}`, {
              project: init.projectRoot,
              brief: scoutBrief,
              model: resolveAntigravityModel(scoutModel),
              workspace: { type: 'existing_worktree', worktreePath: inspectWorktreePath },
              runtimeMode: 'full-access',
              title: `🔭 pandora-scout r${round}`,
              returns: ScoutSchema,
              timeout: '25 minutes',
            });
            if (scoutAttempt.outcome === 'done') {
              roundScout = scoutAttempt.value;
              yield* step(
                `save-scout-r${round}`,
                { returns: Schema.Void },
                Effect.sync(() => {
                  writeFileSync(
                    resolve(init.runDir, `scout-r${round}.json`),
                    `${JSON.stringify(roundScout, null, 2)}\n`
                  );
                  appendScoutPriors(
                    init.runDir,
                    round,
                    roundScout!.targetsMined,
                    roundScout!.smokingGun
                  );
                })
              );

              if (activeMode === 'converge') {
                for (const item of roundScout.askTasteItems ?? []) {
                  const key = item.title.toLowerCase();
                  if (
                    !askedTasteTitles.has(key) &&
                    !pendingTasteItems.some((existing) => existing.title.toLowerCase() === key)
                  ) {
                    pendingTasteItems.push(item);
                  }
                }
                if (roundScout.readyForConvergenceCheck && !approvedTasteForRound) {
                  const gate = yield* runMilestoneQualityGate({
                    tag: `pre-r${round}`,
                    round,
                    isExitAttempt: true,
                    forceLandOnGaps: false,
                  });
                  if (gate.outcome === 'challenger_unavailable') {
                    yield* closeoutAndPrune('challenger_unavailable');
                    return { status: 'challenger_unavailable', rounds: round - 1, landedCuts };
                  }
                  if (gate.outcome === 'done') {
                    yield* closeoutAndPrune('goal_met');
                    return { status: 'goal_met', rounds: round - 1, landedCuts };
                  }
                  if (gate.outcome === 'continue_with_taste' && gate.approvedTaste) {
                    approvedTasteForRound = gate.approvedTaste;
                    roundScout = {
                      ...roundScout,
                      readyForConvergenceCheck: false,
                      confessionDirective: `Owner approved these optional bets to build next: ${gate.approvedTaste}. Propose the single cleanest cohesive cut.`,
                    };
                  }
                }
              }
            }
          }

          // Roll fresh Builder thread on the SAME persistent worktree every 4 rounds so context stays crisp
          if (workerThread && roundsOnCurrentThread >= 4) {
            yield* settleBuilderThread(
              `settle-context-roll-r${round}`,
              workerThread.threadId,
              `⚪ ${init.slug} r${round - 1}`,
              'context rollover on persistent branch'
            );
            workerThread = undefined;
            roundsOnCurrentThread = 0;
          }

          const roadmapForConfess =
            workerThread === undefined
              ? yield* step(
                  `read-roadmap-confess-r${round}`,
                  { returns: Schema.String },
                  Effect.sync(() => readRoadmap(init.runDir))
                )
              : '';

          const confessPrompt = buildConfessionPrompt({
            goal: activeGoal,
            measureSummary,
            round,
            priorHeadDiff: lastDiffStat,
            contextNotes: activeContextNotes,
            roadmap: roadmapForConfess,
            freshRound: workerThread === undefined,
            scout: roundScout,
            v2: true,
            mode: activeMode,
            visionDigest,
            antiBloatBanner: antiBloat.banner,
            antiBloatTriggered: antiBloat.triggered,
            challengerGaps: lastChallengerGaps,
            persistentBranch: true,
            uncagedFirstPrinciples: isV9 && publicApiAllowed,
          });

          if (workerThread === undefined && worktreePath === init.projectRoot) {
            // Create the ONE persistent worktree and branch for this entire Pandora run
            const started = yield* step(
              `start-builder-r${round}`,
              { returns: Schema.Struct({ threadId: Schema.String, branch: Schema.String }) },
              Effect.tryPromise(async () => {
                if (init.baseRef.includes('/')) {
                  const slash = init.baseRef.indexOf('/');
                  await execAsync(
                    'git',
                    [
                      'fetch',
                      init.baseRef.slice(0, slash),
                      init.baseRef.slice(slash + 1),
                      '--quiet',
                    ],
                    { cwd: init.projectRoot }
                  );
                }
                const startArgs = [
                  'thread',
                  'start',
                  '--title',
                  `🔥 ${init.slug} r${round}`,
                  '--worktree',
                  init.baseRef,
                  '--branch',
                  currentBranch,
                  '--provider',
                  resolveAntigravityModel(workerModel).instanceId,
                  '--model',
                  workerModel.model,
                ];
                for (const opt of workerModel.options ?? []) {
                  startArgs.push('--option', `${opt.id}=${String(opt.value)}`);
                }
                startArgs.push('--json', init.projectRoot, '-');
                const res = await execAsync('t3', startArgs, { input: confessPrompt });
                if (res.exitCode !== 0) {
                  throw new Error(
                    `t3 thread start failed for r${round} (exit ${res.exitCode}): ${res.stderr || res.stdout}`
                  );
                }
                const parsed = JSON.parse(res.stdout) as { threadId?: string; id?: string };
                const tid = parsed.threadId ?? parsed.id;
                if (!tid) throw new Error(`t3 thread start returned no threadId: ${res.stdout}`);
                return { threadId: tid, branch: currentBranch };
              })
            );
            workerThread = { threadId: started.threadId };
            currentBranch = started.branch;
            workerReply = yield* step(
              `wait-confess-r${round}`,
              { returns: Schema.String },
              Effect.tryPromise(async () => {
                const waitRes = await execAsync('node', [
                  init.policyScript,
                  'wait-thread',
                  '--threads',
                  started.threadId,
                ]);
                if (waitRes.exitCode !== 0) {
                  throw new Error(
                    `wait-thread failed (exit ${waitRes.exitCode}): ${waitRes.stderr || waitRes.stdout}`
                  );
                }
                const showRes = await execAsync('t3', [
                  'thread',
                  'show',
                  '--json',
                  '--messages',
                  '8',
                  started.threadId,
                ]);
                const shown = JSON.parse(showRes.stdout) as {
                  messages?: Array<{ role?: string; text?: string }>;
                };
                const lastAssistant = [...(shown.messages ?? [])]
                  .reverse()
                  .find((m) => m.role === 'assistant' && m.text?.trim());
                const replyText = lastAssistant?.text ?? '';
                if (!replyText.trim() || isQuotaOrTransientReply(replyText)) {
                  throw new Error(
                    `Builder thread ${started.threadId} ended on a quota/transient stop: ${replyText.slice(0, 200)}`
                  );
                }
                return replyText;
              })
            );
            const meta = yield* resolveWorkerMeta(`worker-meta-r${round}`);
            worktreePath = meta.worktreePath;
            currentBranch = meta.branch;
            branchBaseSha = meta.headSha;
            prevHeadSha = meta.headSha;
            metaResolved = true;
          } else if (workerThread === undefined) {
            // Roll fresh Builder thread on the SAME existing persistent worktree
            const confess = yield* agent(`worker-r${round}-confess`, {
              project: init.projectRoot,
              brief: confessPrompt,
              model: resolveAntigravityModel(workerModel),
              workspace: { type: 'existing_worktree', worktreePath },
              runtimeMode: 'full-access',
              title: `🔥 ${init.slug} r${round}`,
              timeout: '4 hours',
            });
            workerThread = confess.thread;
            workerReply = confess.value;
          } else {
            // Continue on the SAME persistent Builder thread and worktree
            const confess = yield* agent(`worker-r${round}-confess`, {
              thread: workerThread,
              brief: confessPrompt,
              timeout: '4 hours',
            });
            workerReply = confess.value;
          }
        }

        for (let attempt = 1; attempt <= maxRejections + 1; attempt += 1) {
          const roadmap = yield* step(
            `read-roadmap-r${round}-a${attempt}`,
            { returns: Schema.String },
            Effect.sync(() => readRoadmap(init.runDir))
          );

          const founder = yield* agent(`founder-r${round}-a${attempt}`, {
            project: init.projectRoot,
            brief: buildFounderPrompt({
              goal: activeGoal,
              policyTable: init.policyTable,
              measureSummary,
              lastDiffStat,
              lastCommitMsg,
              lastRoundElapsedMinutes,
              scout: roundScout,
              workerReply:
                isQuotaOrTransientReply(workerReply) && workerThread?.threadId
                  ? `[NOTE: Cached reply captured during a transient stop. Run \`t3 thread show --messages 4 ${workerThread.threadId}\` first to read the resumed proposal.]\n\n${workerReply}`
                  : workerReply,
              roadmap,
              round,
              attempt,
              landHint: payload.landHint ?? V5_PRE_LAND_GATE,
              mode: activeMode,
              visionDigest,
              antiBloatBanner: antiBloat.banner,
              antiBloatTriggered: antiBloat.triggered,
              approvedTasteForRound,
              persistentBranch: true,
              consecutiveStallRounds,
              autonomousStallPivot: isV8,
              uncagedFirstPrinciples: isV9 && publicApiAllowed,
              stretchMomentum: isV9,
            }),
            model: resolveAntigravityModel(founderModel),
            workspace: { type: 'existing_worktree', worktreePath },
            runtimeMode: 'full-access',
            title: `🧠 pandora-founder r${round}${attempt > 1 ? `-${attempt}` : ''}`,
            returns: VerdictSchema,
            timeout: '30 minutes',
          });

          const verdict = founder.value;

          yield* step(
            `save-roadmap-r${round}-a${attempt}`,
            { returns: Schema.Void },
            Effect.sync(() => {
              writeRoadmap(init.runDir, verdict.roadmapMarkdown);
            })
          );

          const enforced = yield* step(
            `enforce-r${round}-a${attempt}`,
            { returns: EnforceResultSchema },
            Effect.tryPromise(async () => {
              const verdictPath = resolve(init.runDir, `verdict-r${round}-a${attempt}.json`);
              writeFileSync(verdictPath, `${JSON.stringify(verdict, null, 2)}\n`);
              const enforceArgs = [
                init.policyScript,
                'enforce',
                '--verdict-file',
                verdictPath,
                ...policyDoorArgs(payload),
              ];
              if (approvedTasteForRound) {
                enforceArgs.push('--approve-door', 'productTaste');
              }
              const res = await execAsync('node', enforceArgs);
              if (res.exitCode !== 0 && res.exitCode !== 2) {
                throw new Error(
                  `policy.mjs enforce failed (exit ${res.exitCode}): ${res.stderr || res.stdout}`
                );
              }
              const parsed = JSON.parse((res.stdout || '{}').trim()) as {
                verdict?: { action?: string; humanDecisionSummary?: string | null };
                needsHumanAsk?: string[];
                blockedByDeny?: string[];
              };
              return {
                action: parsed.verdict?.action ?? verdict.action,
                askDoors: parsed.needsHumanAsk ?? [],
                denyDoors: parsed.blockedByDeny ?? [],
                reason: parsed.verdict?.humanDecisionSummary ?? null,
              };
            })
          );

          if (enforced.denyDoors.length > 0) {
            yield* closeoutAndPrune('denied_door');
            return yield* stop(
              `Denied door(s) crossed in r${round}: ${enforced.denyDoors.join(', ')}`
            );
          }

          if (enforced.action === 'goal_met') {
            if (approvedTasteForRound && attempt <= maxRejections) {
              const remindPush = yield* agent(`worker-r${round}-taste-remind-${attempt}`, {
                thread: workerThread!,
                brief: `Owner explicitly approved these optional bets: ${approvedTasteForRound}\n\nDo not skip them. Propose ONE cohesive cut implementing the top approved bet cleanly.`,
                timeout: '4 hours',
              });
              workerReply = remindPush.value;
              continue;
            }
            const gate = yield* runMilestoneQualityGate({
              tag: `exit-r${round}-a${attempt}`,
              round,
              isExitAttempt: true,
              forceLandOnGaps: false,
            });
            if (gate.outcome === 'challenger_unavailable') {
              yield* closeoutAndPrune('challenger_unavailable');
              return { status: 'challenger_unavailable', rounds: round - 1, landedCuts };
            }
            if (gate.outcome === 'done') {
              yield* closeoutAndPrune('goal_met');
              return { status: 'goal_met', rounds: round - 1, landedCuts };
            }
            if (gate.outcome === 'continue_with_taste' && gate.approvedTaste) {
              approvedTasteForRound = gate.approvedTaste;
              if (round === maxRounds && tasteRolloverBumps < 1) {
                maxRounds += 1;
                tasteRolloverBumps += 1;
              }
              const tastePush = yield* agent(`worker-r${round}-taste-${attempt}`, {
                thread: workerThread!,
                brief: `Owner approved these optional bets to build next: ${gate.approvedTaste}\n\nDo NOT edit files yet. Give me your top cohesive cut(s).`,
                timeout: '4 hours',
              });
              workerReply = tastePush.value;
              continue;
            }
            if (gate.outcome === 'gaps_remain' && attempt <= maxRejections) {
              const gapLines = lastChallengerGaps
                .map(
                  (g, i) =>
                    `${i + 1}. [${g.severity} ${g.layer}] ${g.summary} (${g.evidence}) -> ${g.fixDirection}`
                )
                .join('\n');
              const gapPush = yield* agent(`worker-r${round}-challenger-${attempt}`, {
                thread: workerThread!,
                brief: `Hold on, independent verification found proven P0/P1 gaps still open:\n${gapLines}\n\nDo NOT edit files yet. Propose ONE cohesive cut fixing the highest-leverage gap cleanly from first principles.`,
                timeout: '4 hours',
              });
              workerReply = gapPush.value;
              continue;
            }
            approvedVerdict = null;
            break;
          }

          // v8/v9 only escalate to the owner when a real "ask" door is crossed; stall pivots run autonomously.
          // v10 keeps autonomous pivots for rounds 1-4 of a stall, then triggers a sustained-plateau ask at >=5.
          // v7 preserves its original 2-round stall pivot escalation for replay compatibility.
          const v10SustainedPlateau =
            isV10 && consecutiveStallRounds >= 5 && Boolean(roundScout?.plateauAlert);
          const isStallPivot = isV10
            ? (enforced.action === 'escalate_human' && enforced.askDoors.length > 0) ||
              v10SustainedPlateau
            : isV8
              ? enforced.action === 'escalate_human' && enforced.askDoors.length > 0
              : enforced.action === 'escalate_human' ||
                (enforced.action === 'execute' &&
                  consecutiveStallRounds >= 2 &&
                  Boolean(roundScout?.plateauAlert));

          if (
            isV8 &&
            !v10SustainedPlateau &&
            enforced.action === 'escalate_human' &&
            enforced.askDoors.length === 0
          ) {
            if (verdict.chosenCutTitle && verdict.founderMessage.trim()) {
              consecutiveStallRounds = 0;
              approvedVerdict = { ...verdict, action: 'execute' };
              break;
            }
          }

          if (isStallPivot) {
            const isStallOnly = enforced.action !== 'escalate_human' || enforced.askDoors.length === 0;
            const waitName = isStallOnly
              ? `stall-pivot-r${round}-a${attempt}`
              : `door-r${round}-a${attempt}`;
            const cutLabel = (verdict.chosenCutTitle ?? init.slug).slice(0, 48);
            const settledTitle = isStallOnly ? `pivot: ${init.slug}` : `${init.slug}: ${cutLabel}`;
            const askKind = isStallOnly ? 'stall-pivot' : 'one-way-door';
            const askDoorsList =
              enforced.askDoors.length > 0 ? enforced.askDoors : ['stall-pivot'];
            const pivotSummary =
              verdict.humanDecisionSummary ??
              (isStallOnly
                ? `${consecutiveStallRounds} consecutive rounds stalled (${roundScout?.plateauReason || 'plateau detected'}). Proposed next cut: ${verdict.chosenCutTitle || '(unnamed)'}.\n\n${verdict.founderMessage}`
                : verdict.founderMessage);

            yield* step(
              `notify-${waitName}`,
              { returns: DoorNotifySchema },
              Effect.tryPromise(async () => {
                const prompt = buildDoorConciergePrompt({
                  slug: init.slug,
                  round,
                  cutTitle: verdict.chosenCutTitle ?? init.slug,
                  askDoors: askDoorsList,
                  summary: pivotSummary,
                  runId: run.id,
                  waitName,
                  settledTitle,
                });
                const res = await execAsync(
                  't3',
                  [
                    'thread',
                    'start',
                    '--title',
                    `🟠 ${settledTitle}`,
                    '--provider',
                    resolveActiveAntigravityInstanceId(),
                    '--model',
                    'gemini-4-hydrogen',
                    '--option',
                    'thought_level=low',
                    '--json',
                    init.projectRoot,
                    '-',
                  ],
                  { input: prompt }
                );
                if (res.exitCode !== 0) {
                  return { threadId: null, error: (res.stderr || res.stdout).slice(0, 400) };
                }
                try {
                  const parsed = JSON.parse(res.stdout) as { threadId?: string; id?: string };
                  return { threadId: parsed.threadId ?? parsed.id ?? null, error: null };
                } catch {
                  return { threadId: null, error: null };
                }
              })
            );

            const answer = yield* ask(waitName, {
              kind: askKind,
              title: `Pandora r${round}: ${verdict.chosenCutTitle ?? init.slug} (${askDoorsList.join(', ')})`,
              choices: [
                { value: 'approve', description: 'Approve and execute this cut/pivot' },
                {
                  value: 'dig_deeper',
                  description: 'Reject this cut and push Builder for a different bet',
                  requireReason: true,
                },
                { value: 'stop', description: 'Stop this Pandora run', requireReason: true },
              ],
              data: { cut: verdict.chosenCutTitle, askDoors: askDoorsList, summary: pivotSummary },
              timeout: '7 days',
            });

            if (Option.isNone(answer) || answer.value.choice === 'stop') {
              yield* closeoutAndPrune('owner_stopped');
              return yield* stop(
                `Owner stopped at r${round}: ${Option.isSome(answer) ? (answer.value.reason ?? 'stopped') : 'timed out'}`
              );
            }

            if (answer.value.choice === 'approve') {
              consecutiveStallRounds = 0;
              const ownerNote = answer.value.reason?.trim();
              approvedVerdict = {
                ...verdict,
                action: 'execute',
                founderMessage: ownerNote
                  ? `${verdict.founderMessage}\n\nOwner refinement (must follow): ${ownerNote}`
                  : verdict.founderMessage,
              };
              break;
            }

            consecutiveStallRounds = 0;
            const push = yield* agent(`worker-r${round}-pushback-owner-${attempt}`, {
              thread: workerThread!,
              brief:
                answer.value.reason ||
                'Skip that cut. Give me a bolder whole-layer architectural cut inside our boundaries.',
              timeout: '4 hours',
            });
            workerReply = push.value;
            continue;
          }

          if (enforced.action === 'reject_dig_deeper') {
            if (attempt > maxRejections) {
              consecutiveStallRounds += 1;
              approvedVerdict = null;
              break;
            }
            const push = yield* agent(`worker-r${round}-pushback-${attempt}`, {
              thread: workerThread!,
              brief: verdict.founderMessage,
              timeout: '4 hours',
            });
            workerReply = push.value;
            continue;
          }

          if (enforced.action === 'reset_worker') {
            if (workerThread) {
              yield* settleBuilderThread(
                `settle-reset-r${round}`,
                workerThread.threadId,
                `⚪ ${init.slug} r${round}`,
                'worker_reset'
              );
            }
            const reset = yield* agent(`worker-r${round}-reset`, {
              project: init.projectRoot,
              brief: verdict.founderMessage,
              model: resolveAntigravityModel(workerModel),
              workspace: { type: 'existing_worktree', worktreePath },
              runtimeMode: 'full-access',
              title: `🔥 ${init.slug} (reset r${round})`,
              timeout: '4 hours',
            });
            workerThread = reset.thread;
            roundsOnCurrentThread = 0;
            approvedVerdict = null;
            break;
          }

          approvedVerdict = verdict;
          break;
        }

        if (!approvedVerdict) continue;

        const innerVerifyLine = localCheckCmd
          ? `Run fast local checks (\`${localCheckCmd}\`) and commit cleanly to this persistent branch (\`${currentBranch}\`). Do NOT push or land to \`${init.baseRef}\` yet.`
          : `Run fast targeted unit/invariant tests for the touched subsystem and commit cleanly to this persistent branch (\`${currentBranch}\`). Do NOT push or land to \`${init.baseRef}\` yet; full 3-model review and landing run once at milestone/exit.`;

        const execBrief = [
          approvedVerdict.founderMessage,
          '',
          innerVerifyLine,
          'ANTI-REVERT LAW: Fix real correctness bugs forward on this branch. NEVER revert the core architectural or performance win to dodge an edge-case test failure; drop a cut only if it fails to move the target metric or close the gap.',
          'Work directly with synchronous/native tools so your turn ends only after local checks pass and the commit is on this branch.',
        ].join('\n');

        yield* agent(`worker-r${round}-exec`, {
          thread: workerThread!,
          brief: execBrief,
          timeout: '4 hours',
        });

        if (isV8 && workerThread) {
          const dirtyCheck = yield* step(
            `dirty-check-r${round}`,
            { returns: Schema.Struct({ needsCommitNudge: Schema.Boolean }) },
            Effect.tryPromise(async () => {
              const headSha = await runGit(worktreePath, ['rev-parse', 'HEAD']);
              if (headSha && headSha !== prevHeadSha) {
                return { needsCommitNudge: false };
              }
              const porcelain = await runGit(worktreePath, ['status', '--porcelain']);
              return { needsCommitNudge: porcelain.trim().length > 0 };
            })
          );
          if (dirtyCheck.needsCommitNudge) {
            yield* agent(`worker-r${round}-commit-nudge`, {
              thread: workerThread,
              brief: `Your last turn paused with uncommitted edits on \`${currentBranch}\`. Finish fast local verification and commit your r${round} changes cleanly to this branch now (do NOT push or land to \`${init.baseRef}\`).`,
              timeout: '2 hours',
            });
          }
        }

        if (isV9 && verifyCmd && workerThread) {
          const verifyRes = yield* step(
            `verify-r${round}`,
            { returns: MeasureSchema },
            Effect.tryPromise(() => runShell(verifyCmd, worktreePath))
          );
          if (verifyRes.exitCode !== 0) {
            yield* agent(`worker-r${round}-verify-fix`, {
              thread: workerThread,
              brief: [
                `Your r${round} build/behavior gate failed (\`${verifyCmd}\`, exit ${verifyRes.exitCode}):`,
                '```',
                truncateTail(verifyRes.output, 4000),
                '```',
                `Fix these build or UX/behavior failures FORWARD on \`${currentBranch}\` without reverting your architectural cut, re-run \`${verifyCmd}\` until exit 0, and commit cleanly to this branch (do NOT push or land to \`${init.baseRef}\`).`,
              ].join('\n'),
              timeout: '2 hours',
            });
          }
        }
      }

      roundsOnCurrentThread += 1;

      const diff = yield* step(
        `diff-r${round}`,
        { returns: DiffSchema },
        Effect.tryPromise(async () => {
          const headSha = await runGit(worktreePath, ['rev-parse', 'HEAD']);
          const committed = Boolean(headSha && headSha !== prevHeadSha);
          const commitMsg = headSha ? await runGit(worktreePath, ['log', '-1', '--format=%s']) : '';
          const diffRange = await resolveDiffRange(worktreePath, prevHeadSha, headSha);
          const diffStat = committed ? await runGit(worktreePath, ['diff', '--stat', diffRange]) : '';
          const patchPath = resolve(init.runDir, `round-${round}.patch`);
          const patch = committed ? await runGit(worktreePath, ['diff', diffRange]) : '';
          writeFileSync(patchPath, patch);
          return { headSha, commitMsg, diffStat, patchPath, landed: committed };
        })
      );

      if (fastScoreCmd && diff.landed) {
        const measured = yield* within(
          'pandora-score',
          { limit: 1 },
          step(
            `score-r${round}`,
            { returns: MeasureSchema },
            Effect.tryPromise(() => runShell(fastScoreCmd, worktreePath))
          )
        );
        measureSummary = measured.output;
        if (isV8) {
          lastFastScoredSha = diff.headSha;
        }
        if (fastScoreCmd === scoreCmd) {
          lastFullScoredSha = diff.headSha;
        }
        yield* step(
          `save-inner-score-r${round}`,
          { returns: Schema.Void },
          Effect.sync(() => {
            writeFileSync(resolve(init.runDir, `score-r${round}.log`), `${measureSummary}\n`);
          })
        );
      }

      if (diff.landed) {
        roundsSinceLand += 1;
        if (!isV8) {
          const roundLocDelta = yield* step(
            `loc-delta-r${round}`,
            { returns: LocDeltaSchema },
            Effect.tryPromise(async () => {
              const range = await resolveDiffRange(worktreePath, prevHeadSha, diff.headSha);
              const showRes = await execAsync(
                'git',
                ['diff', '--numstat', '-z', range],
                { cwd: worktreePath }
              );
              const numstatPath = resolve(init.runDir, `round-${round}.numstat`);
              writeFileSync(numstatPath, showRes.stdout || '');
              const res = await execAsync('node', [
                init.policyScript,
                'loc-delta',
                '--numstat-file',
                numstatPath,
                '--cwd',
                worktreePath,
              ]);
              if (res.exitCode !== 0) {
                throw new Error(`policy.mjs loc-delta failed: ${res.stderr || res.stdout}`);
              }
              return JSON.parse(res.stdout) as typeof LocDeltaSchema.Type;
            })
          );
          cumulativeNetProdLoc += roundLocDelta.net;
          const byPath = new Map(trackedCeilingFiles.map((f) => [f.path, f]));
          for (const d of roundLocDelta.fileDeltas ?? []) {
            if (!d.exists || d.lines < 900 || d.net < 0) byPath.delete(d.path);
            else if (d.net > 0 && d.lines >= 900) byPath.set(d.path, { path: d.path, lines: d.lines });
          }
          trackedCeilingFiles = [...byPath.values()];
          yield* step(
            `save-loc-r${round}`,
            { returns: Schema.Void },
            Effect.sync(() => {
              const rSign = roundLocDelta.net >= 0 ? '+' : '';
              const cSign = cumulativeNetProdLoc >= 0 ? '+' : '';
              appendRoadmapLines(init.runDir, '## Cumulative Net Prod LOC', [
                `- [r${round} branch] ${rSign}${roundLocDelta.net} prod LOC (+${roundLocDelta.added}/-${roundLocDelta.deleted} across ${roundLocDelta.prodFiles} files) | Total: ${cSign}${cumulativeNetProdLoc}`,
              ]);
            })
          );
        }
        approvedTasteForRound = null;
        if (lastChallengerGaps.length <= 1) lastChallengerGaps = [];

        if (roundScout?.plateauAlert) {
          consecutiveStallRounds += 1;
        } else {
          consecutiveStallRounds = 0;
        }

        const summary = yield* step(
          `round-summary-r${round}`,
          { returns: RoundSummarySchema },
          Effect.tryPromise(async () => ({
            fullDiffStat: diff.diffStat,
            elapsedMinutes: Math.max(1, Math.round((Date.now() - roundStart.startedAtMs) / 60000)),
          }))
        );
        lastDiffStat = summary.fullDiffStat;
        lastRoundElapsedMinutes = summary.elapsedMinutes;
        prevHeadSha = diff.headSha;
        lastCommitMsg = diff.commitMsg;

        maxRounds = readMaxRoundsOverride(init.runDir, maxRounds);
        const shouldCheckpointLand =
          Boolean(approvedVerdict?.checkpointLand) ||
          (checkpointEvery > 0 && roundsSinceLand >= checkpointEvery);

        if (shouldCheckpointLand && round < maxRounds) {
          yield* runMilestoneQualityGate({
            tag: `m-r${round}`,
            round,
            isExitAttempt: false,
            forceLandOnGaps: false,
          });
        }
      } else {
        consecutiveStallRounds += 1;
      }

      maxRounds = readMaxRoundsOverride(init.runDir, maxRounds);

      if (isV10) {
        const stopSignal = yield* step(
          `check-stop-after-round-r${round}`,
          {
            returns: Schema.Struct({
              stop: Schema.Boolean,
              targetRound: Schema.NullOr(Schema.Number),
            }),
          },
          Effect.sync(() => readStopAfterRound(init.runDir))
        );
        if (stopSignal.stop && (stopSignal.targetRound === null || round >= stopSignal.targetRound)) {
          yield* runMilestoneQualityGate({
            tag: `stop-r${round}`,
            round,
            isExitAttempt: true,
            forceLandOnGaps: true,
          });
          yield* closeoutAndPrune('stopped_by_owner');
          return { status: 'stopped_by_owner', rounds: round, landedCuts };
        }
      }
    }

    // Final Exit Quality Gate: review + verify + land any remaining clean commits on the persistent branch
    yield* runMilestoneQualityGate({
      tag: `final-r${maxRounds}`,
      round: maxRounds,
      isExitAttempt: true,
      forceLandOnGaps: true,
    });
    yield* closeoutAndPrune('max_rounds_reached');
    return { status: 'max_rounds_reached', rounds: maxRounds, landedCuts };
  });
}

workflow(
  'pandora',
  {
    version: 6,
    payload: PayloadSchema,
    asks: {
      'one-way-door': 'Pandora one-way door',
      'launch-proposal': 'Pandora launch proposal',
      'taste-batch': 'Pandora batched taste & scope calls',
    },
  },
  makePandoraBody(6)
);

workflow(
  'pandora',
  {
    version: 7,
    payload: PayloadSchema,
    asks: {
      'one-way-door': 'Pandora one-way door',
      'launch-proposal': 'Pandora launch proposal',
      'taste-batch': 'Pandora batched taste & scope calls',
      'stall-pivot': 'Pandora sustained-plateau pivot',
    },
  },
  makePandoraV7Body(7)
);

workflow(
  'pandora',
  {
    version: 8,
    payload: PayloadSchema,
    asks: {
      'one-way-door': 'Pandora one-way door',
      'launch-proposal': 'Pandora launch proposal',
      'taste-batch': 'Pandora batched taste & scope calls',
    },
  },
  makePandoraV7Body(8)
);

workflow(
  'pandora',
  {
    version: 9,
    payload: PayloadSchema,
    asks: {
      'one-way-door': 'Pandora one-way door',
      'launch-proposal': 'Pandora launch proposal',
      'taste-batch': 'Pandora batched taste & scope calls',
    },
  },
  makePandoraV7Body(9)
);

export default workflow(
  'pandora',
  {
    version: 10,
    payload: PayloadSchema,
    asks: {
      'one-way-door': 'Pandora one-way door',
      'launch-proposal': 'Pandora launch proposal',
      'taste-batch': 'Pandora batched taste & scope calls',
      'stall-pivot': 'Pandora sustained-plateau pivot',
      'land-blocked': 'Pandora blocked milestone landing',
    },
  },
  makePandoraV7Body(10)
);
