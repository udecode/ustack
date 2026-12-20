import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

export const DEFAULT_WORKER_MODEL = {
  instanceId: 'auto',
  model: 'gemini-4-neon',
  options: [{ id: 'thought_level', value: 'high' }],
};

export const DEFAULT_XHIGH_MODEL = {
  instanceId: 'auto',
  model: 'gemini-4-neon',
  options: [{ id: 'thought_level', value: 'xhigh' }],
};

export const DEFAULT_LIGHT_MODEL = {
  instanceId: 'auto',
  model: 'gemini-4-hydrogen',
  options: [{ id: 'thought_level', value: 'low' }],
};

export const DEFAULT_CHALLENGER_MODEL = {
  instanceId: 'codex',
  model: 'gpt-6.3-astra',
  options: [{ id: 'reasoningEffort', value: 'high' }],
};

export const FALLBACK_CHALLENGER_MODEL = {
  instanceId: 'claudeAgent',
  model: 'claude-fable-5-2',
  options: [{ id: 'effort', value: 'high' }],
};

export const V5_PRE_LAND_GATE =
  "Before landing, run this repo's fast affected checks (from .agents/pstack.json or package.json) and land via `node .agents/pstack/land.mjs` (or this repo's landing command) so Local CI stays green.";

const QUOTA_OR_TRANSIENT_REPLY_RE =
  /Individual quota reached|Quota exceeded|provider event stream closed unexpectedly|You've hit your (?:usage )?limit/iu;

export function isQuotaOrTransientReply(text: string): boolean {
  return QUOTA_OR_TRANSIENT_REPLY_RE.test(text || '');
}

export function readJsonFileSafe<T>(filePath: string): T | null {
  try {
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, 'utf-8')) as T;
  } catch {
    return null;
  }
}

export function loadAntigravityPool(): {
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

export function resolveActiveAntigravityInstanceId(fallback = 'antigravity'): string {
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

const CODEX_OVER_HIGH = new Set(['xhigh', 'max', 'ultra', 'persistent']);

export function resolveAntigravityModel<
  T extends { instanceId: string; model: string; options?: ReadonlyArray<{ id: string; value: string | boolean }> }
>(model: T): T {
  if (model.instanceId === 'codex' || model.model.startsWith('gpt-')) {
    const options = model.options?.map((o) =>
      o.id === 'reasoningEffort' && typeof o.value === 'string' && CODEX_OVER_HIGH.has(o.value)
        ? { ...o, value: 'high' }
        : o
    );
    return options ? ({ ...model, options } as T) : model;
  }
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

export function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 28) || 'pandora'
  );
}

export function truncateTail(text: string, maxChars = 10000): string {
  if (!text || text.length <= maxChars) return text;
  return `[...truncated ${text.length - maxChars} chars...]\n${text.slice(-maxChars)}`;
}

export function truncateHead(text: string, maxChars = 2200): string {
  if (!text || text.length <= maxChars) return text;
  return `${text.slice(0, maxChars).trimEnd()}\n[...truncated ${text.length - maxChars} chars...]`;
}

// Always spawn asynchronously inside workflow steps so long commands and t3 CLI calls
// never block the T3 server event loop.
export function execAsync(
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

export async function runGit(cwd: string, args: ReadonlyArray<string>): Promise<string> {
  const res = await execAsync('git', args, { cwd });
  return res.exitCode === 0 ? res.stdout.trim() : '';
}

export async function resolveWorktreeByBranch(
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

export async function resolveDiffRange(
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

export async function resolveMilestoneDiffRange(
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

const IN_PROGRESS_GIT_MARKERS = [
  'rebase-merge',
  'rebase-apply',
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
] as const;

export async function findInProgressGitOp(cwd: string): Promise<string | null> {
  for (const marker of IN_PROGRESS_GIT_MARKERS) {
    const markerPath = await runGit(cwd, ['rev-parse', '--git-path', marker]);
    if (markerPath && existsSync(resolve(cwd, markerPath))) {
      return marker;
    }
  }
  return null;
}

export async function describeLandingBlockers(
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

export async function checkLanded(args: {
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

export async function waitForPendingLandAndCheck(args: {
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

export function readStopAfterRound(runDir: string): {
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

export async function runShell(
  cmd: string,
  cwd: string
): Promise<{ exitCode: number; output: string }> {
  const res = await execAsync('/bin/zsh', ['-lc', cmd], { cwd });
  const combined = `${res.stdout}${res.stderr ? `\n${res.stderr}` : ''}`.trim();
  return { exitCode: res.exitCode, output: truncateTail(combined, 12000) };
}

export async function resolveDefaultBaseRef(projectRoot: string): Promise<string> {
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

export async function startConciergeThread(
  projectRoot: string,
  settledTitle: string,
  prompt: string
): Promise<{ threadId: string | null; error: string | null }> {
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
      projectRoot,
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
}

export function findPolicyScript(projectRoot: string): string {
  const candidates = [
    resolve(projectRoot, '.agents/skills/pandora/scripts/policy.mjs'),
    resolve(homedir(), '.agents/skills/pandora/scripts/policy.mjs'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`Pandora policy.mjs not found in: ${candidates.join(', ')}`);
}

export function readRoadmap(runDir: string): string {
  const p = resolve(runDir, 'roadmap.md');
  return existsSync(p) ? readFileSync(p, 'utf-8') : '';
}

// Monotonic upward override only so replay of already-completed rounds never diverges.
export function readMaxRoundsOverride(runDir: string, currentMax: number): number {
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

export function writeRoadmap(runDir: string, markdown: string): void {
  if (!markdown || !markdown.trim()) return;
  mkdirSync(runDir, { recursive: true });
  writeFileSync(resolve(runDir, 'roadmap.md'), `${markdown.trim()}\n`);
}

export function appendAuditDebt(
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

export function policyDoorArgs(payload: {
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

export function appendScoutPriors(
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

export function parseOwnerModeOverride(note: string): 'metric' | 'converge' | null {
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

export function parseListOverride(note: string, key: string): string[] | null {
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

export function appendRoadmapLines(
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

export function buildAntiBloatBanner(args: {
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
