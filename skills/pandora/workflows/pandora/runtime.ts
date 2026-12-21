import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

export const DEFAULT_WORKER_MODEL = { instanceId: 'auto', model: 'gemini-4-neon', options: [{ id: 'thought_level', value: 'high' }] };
export const DEFAULT_XHIGH_MODEL = { instanceId: 'auto', model: 'gemini-4-neon', options: [{ id: 'thought_level', value: 'xhigh' }] };
export const DEFAULT_LIGHT_MODEL = { instanceId: 'auto', model: 'gemini-4-hydrogen', options: [{ id: 'thought_level', value: 'low' }] };
export const DEFAULT_CHALLENGER_MODEL = { instanceId: 'codex', model: 'gpt-6.3-astra', options: [{ id: 'reasoningEffort', value: 'high' }] };
export const FALLBACK_CHALLENGER_MODEL = { instanceId: 'claudeAgent', model: 'claude-opus-5-6', options: [{ id: 'effort', value: 'xhigh' }] };

export const PRE_LAND_GATE =
  "Before landing, run this repo's fast affected checks (from .agents/pstack.json or package.json) and land via `node .agents/pstack/land.mjs` (or this repo's landing command) so Local CI stays green.";

const QUOTA_OR_TRANSIENT_REPLY_RE =
  /Individual quota reached|Quota exceeded|provider event stream closed unexpectedly|You've hit your (?:usage )?limit/iu;

export const isQuotaOrTransientReply = (text: string): boolean =>
  QUOTA_OR_TRANSIENT_REPLY_RE.test(text || '');

export function readJsonFileSafe<T>(filePath: string): T | null {
  try {
    return existsSync(filePath) ? (JSON.parse(readFileSync(filePath, 'utf-8')) as T) : null;
  } catch {
    return null;
  }
}

export function loadAntigravityPool() {
  const home = homedir();
  const settings = readJsonFileSafe<{
    defaultModelSelection?: { instanceId?: string };
    providerInstances?: Record<string, { displayName?: string; driver?: string; enabled?: boolean; provider?: string }>;
  }>(resolve(home, '.t3/userdata/settings.json'));
  const cooldownState = readJsonFileSafe<{
    activeInstanceId?: string;
    cooldowns?: Record<string, { untilMs?: number }>;
  }>(resolve(home, 'Library/Caches/zstack/aswap-cooldowns.json'));
  const config = readJsonFileSafe<{ manualOnly?: string[] }>(
    resolve(home, 'Library/Caches/zstack/aswap-config.json')
  );

  const nowMs = Date.now();
  const coolingDown = new Set(
    Object.entries(cooldownState?.cooldowns ?? {})
      .filter(([, e]) => typeof e?.untilMs === 'number' && e.untilMs > nowMs)
      .map(([id]) => id)
  );
  const manualLabels = new Set(
    (config?.manualOnly ?? []).map((s) => String(s ?? '').trim().toLowerCase()).filter(Boolean)
  );
  const orderedEnabled: Array<{ displayName: string; instanceId: string }> = [];
  const enabledIds = new Set<string>();
  const manualOnly = new Set<string>();

  for (const [instanceId, cfg] of Object.entries(settings?.providerInstances ?? {})) {
    if ((cfg?.driver ?? cfg?.provider ?? null) !== 'antigravity' || cfg?.enabled === false) continue;
    const displayName = String(cfg?.displayName ?? instanceId);
    orderedEnabled.push({ displayName, instanceId });
    enabledIds.add(instanceId);
    if (manualLabels.has(instanceId.toLowerCase()) || manualLabels.has(displayName.toLowerCase())) {
      manualOnly.add(instanceId);
    }
  }

  const pickEnabled = (raw?: string) => {
    const id = raw?.trim() || null;
    return id && enabledIds.has(id) ? id : null;
  };
  return {
    activeInstanceId: pickEnabled(cooldownState?.activeInstanceId),
    coolingDown,
    defaultInstanceId: pickEnabled(settings?.defaultModelSelection?.instanceId),
    enabledIds,
    manualOnly,
    orderedEnabled,
  };
}

export function resolveActiveAntigravityInstanceId(fallback = 'antigravity'): string {
  const pool = loadAntigravityPool();
  const ready = (manual: boolean) =>
    pool.orderedEnabled.filter(
      (i) => pool.manualOnly.has(i.instanceId) === manual && !pool.coolingDown.has(i.instanceId)
    );
  for (const bucket of [ready(false), ready(true)]) {
    if (pool.activeInstanceId && bucket.some((i) => i.instanceId === pool.activeInstanceId)) {
      return pool.activeInstanceId;
    }
    if (bucket.length > 0) return bucket[0].instanceId;
  }
  return pool.defaultInstanceId ?? pool.orderedEnabled[0]?.instanceId ?? fallback;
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
  const isCoolingAg = pool.enabledIds.has(model.instanceId) && pool.coolingDown.has(model.instanceId);
  const isUnknownGemini = !pool.enabledIds.has(model.instanceId) && model.model.startsWith('gemini-');
  return isAuto || isCoolingAg || isUnknownGemini
    ? { ...model, instanceId: resolveActiveAntigravityInstanceId(isAuto ? 'antigravity' : model.instanceId) }
    : model;
}

export const slugify = (text: string): string =>
  text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 28) || 'pandora';

export const truncateTail = (text: string, maxChars = 10000): string =>
  !text || text.length <= maxChars ? text : `[...truncated ${text.length - maxChars} chars...]\n${text.slice(-maxChars)}`;

export const truncateHead = (text: string, maxChars = 2200): string =>
  !text || text.length <= maxChars ? text : `${text.slice(0, maxChars).trimEnd()}\n[...truncated ${text.length - maxChars} chars...]`;

// Always spawn asynchronously inside workflow steps so long commands never block the T3 event loop.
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
    if (options.input !== undefined && child.stdin) child.stdin.end(options.input);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.stderr.on('data', (c: Buffer) => err.push(c));
    child.on('error', rejectPromise);
    child.on('close', (code) =>
      resolvePromise({
        exitCode: code ?? 1,
        stdout: Buffer.concat(out).toString('utf-8'),
        stderr: Buffer.concat(err).toString('utf-8'),
      })
    );
  });
}

export async function runPolicyJson<T>(
  policyScript: string,
  args: ReadonlyArray<string>,
  allowedExitCodes: ReadonlyArray<number> = [0]
): Promise<T> {
  const res = await execAsync('node', [policyScript, ...args]);
  if (!allowedExitCodes.includes(res.exitCode)) {
    throw new Error(`policy.mjs ${args[0] ?? ''} failed (exit ${res.exitCode}): ${res.stderr || res.stdout}`);
  }
  return JSON.parse((res.stdout || '{}').trim()) as T;
}

export async function runGit(cwd: string, args: ReadonlyArray<string>): Promise<string> {
  const res = await execAsync('git', args, { cwd });
  return res.exitCode === 0 ? res.stdout.trim() : '';
}

const isAncestor = async (cwd: string, a: string, b: string) =>
  (await execAsync('git', ['merge-base', '--is-ancestor', a, b], { cwd })).exitCode === 0;

export async function resolveWorktreeByBranch(projectRoot: string, branch: string): Promise<string | null> {
  const porcelain = await runGit(projectRoot, ['worktree', 'list', '--porcelain']);
  let currentPath: string | null = null;
  for (const line of porcelain.split('\n')) {
    if (line.startsWith('worktree ')) currentPath = line.slice('worktree '.length).trim();
    else if (line.trim() === `branch refs/heads/${branch}` && currentPath) return currentPath;
    else if (line.trim() === '') currentPath = null;
  }
  return null;
}

export async function resolveDiffRange(cwd: string, prevSha: string, headSha: string): Promise<string> {
  if (!prevSha || prevSha === headSha || !(await isAncestor(cwd, prevSha, headSha))) return 'HEAD~1..HEAD';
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
  if (baseSha && baseSha !== headSha && (await isAncestor(cwd, baseSha, headSha))) {
    if (mergeBase && mergeBase !== headSha && mergeBase !== baseSha && (await isAncestor(cwd, baseSha, mergeBase))) {
      return `${mergeBase}..${headSha}`;
    }
    return `${baseSha}..${headSha}`;
  }
  return mergeBase && mergeBase !== headSha ? `${mergeBase}..${headSha}` : 'HEAD~1..HEAD';
}

const IN_PROGRESS_GIT_MARKERS = ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD'] as const;

export async function findInProgressGitOp(cwd: string): Promise<string | null> {
  for (const marker of IN_PROGRESS_GIT_MARKERS) {
    const markerPath = await runGit(cwd, ['rev-parse', '--git-path', marker]);
    if (markerPath && existsSync(resolve(cwd, markerPath))) return marker;
  }
  return null;
}

export async function describeLandingBlockers(cwd: string, branchName?: string) {
  const [inProgressOp, dirtyRaw, currentBranchName, branchTipSha] = await Promise.all([
    findInProgressGitOp(cwd),
    runGit(cwd, ['status', '--porcelain', '--untracked-files=no']),
    runGit(cwd, ['branch', '--show-current']),
    branchName ? runGit(cwd, ['rev-parse', '--verify', `refs/heads/${branchName}`]) : Promise.resolve(''),
  ]);
  return {
    inProgressOp,
    dirtyTrackedCount: dirtyRaw ? dirtyRaw.split('\n').filter(Boolean).length : 0,
    detachedHead: !currentBranchName,
    branchTipSha,
  };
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
  if (await findInProgressGitOp(args.cwd)) return false;
  if (await runGit(args.cwd, ['status', '--porcelain', '--untracked-files=no'])) return false;
  if (!args.requireRemoteLanding) return true;
  const slash = args.baseRef.indexOf('/');
  if (slash <= 0) return true;
  const fetched = await execAsync(
    'git',
    ['fetch', args.baseRef.slice(0, slash), args.baseRef.slice(slash + 1), '--quiet'],
    { cwd: args.cwd }
  );
  if (fetched.exitCode !== 0 || !(await isAncestor(args.cwd, args.headSha, args.baseRef))) return false;
  if (args.branchName) {
    const branchSha = await runGit(args.cwd, ['rev-parse', '--verify', `refs/heads/${args.branchName}`]);
    if (branchSha && branchSha !== args.headSha && !(await isAncestor(args.cwd, branchSha, args.baseRef))) {
      return false;
    }
  }
  return true;
}

const normalizeRealPath = (target: string) => {
  try {
    return realpathSync(target);
  } catch {
    return resolve(target);
  }
};

async function findActiveLandPidsForWorktree(cwd: string): Promise<string[]> {
  const targetPath = normalizeRealPath(cwd);
  const pgrepRes = await execAsync('pgrep', ['-f', 'pstack/land\\.mjs']);
  const rawPids = pgrepRes.exitCode === 0 ? pgrepRes.stdout.trim().split(/\s+/).filter((p) => /^\d+$/.test(p)) : [];
  if (rawPids.length === 0) return [];
  const psRes = await execAsync('ps', ['-o', 'pid=,command=', '-p', rawPids.join(',')]);
  const livePids =
    psRes.exitCode === 0
      ? psRes.stdout
          .split('\n')
          .map((l) => l.trim().match(/^(\d+)\s+(.+)$/))
          .filter((m): m is RegExpMatchArray => Boolean(m && !/\s--dry(?:\s|$)/.test(m[2])))
          .map((m) => m[1])
      : [];
  if (livePids.length === 0) return [];
  const lsofRes = await execAsync('lsof', ['-a', '-p', livePids.join(','), '-d', 'cwd', '-Fn']);
  if (lsofRes.exitCode !== 0) return [];
  const matched: string[] = [];
  let currentPid = '';
  for (const line of lsofRes.stdout.split('\n')) {
    if (line.startsWith('p')) currentPid = line.slice(1).trim();
    else if (line.startsWith('n') && currentPid) {
      const pidPath = normalizeRealPath(line.slice(1).trim());
      if (pidPath === targetPath || pidPath.startsWith(`${targetPath}/`)) matched.push(currentPid);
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
  const deadline = Date.now() + (args.maxWaitMs ?? 15 * 60_000);
  const pollMs = args.pollMs ?? 15_000;
  while (true) {
    const headSha = await runGit(args.cwd, ['rev-parse', 'HEAD']);
    const landed = await checkLanded({ ...args, prevSha: '', headSha });
    const commitMsg = headSha ? await runGit(args.cwd, ['log', '-1', '--format=%s']) : '';
    if (landed || Date.now() >= deadline) return { headSha, landed, commitMsg };
    if ((await findActiveLandPidsForWorktree(args.cwd)).length === 0) return { headSha, landed: false, commitMsg };
    await new Promise((r) => setTimeout(r, Math.min(pollMs, Math.max(1000, deadline - Date.now()))));
  }
}

export function readStopAfterRound(runDir: string): { readonly stop: boolean; readonly targetRound: number | null } {
  const p = resolve(runDir, 'stop-after-round');
  if (!existsSync(p)) return { stop: false, targetRound: null };
  try {
    const raw = readFileSync(p, 'utf-8').trim().toLowerCase();
    if (raw === 'now' || raw === '0') return { stop: true, targetRound: null };
    if (/^\d+$/.test(raw)) {
      const parsed = Number.parseInt(raw, 10);
      if (Number.isSafeInteger(parsed)) return { stop: true, targetRound: parsed };
    }
  } catch {}
  return { stop: false, targetRound: null };
}

export async function runShell(cmd: string, cwd: string): Promise<{ exitCode: number; output: string }> {
  const res = await execAsync('/bin/zsh', ['-lc', cmd], { cwd });
  return { exitCode: res.exitCode, output: truncateTail(`${res.stdout}${res.stderr ? `\n${res.stderr}` : ''}`.trim(), 12000) };
}

export async function resolveDefaultBaseRef(projectRoot: string): Promise<string> {
  const parsed = readJsonFileSafe<{ branch?: unknown }>(resolve(projectRoot, '.agents/pstack.json'));
  if (typeof parsed?.branch === 'string' && parsed.branch.trim()) {
    const candidate = `origin/${parsed.branch.trim()}`;
    if (await runGit(projectRoot, ['rev-parse', '--verify', candidate])) return candidate;
  }
  const originHead = await runGit(projectRoot, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  if (originHead && (await runGit(projectRoot, ['rev-parse', '--verify', originHead]))) return originHead;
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
      'thread', 'start', '--title', `🟠 ${settledTitle}`,
      '--provider', resolveActiveAntigravityInstanceId(),
      '--model', 'gemini-4-hydrogen', '--option', 'thought_level=low',
      '--json', projectRoot, '-',
    ],
    { input: prompt }
  );
  if (res.exitCode !== 0) {
    return { threadId: null, error: (res.stderr || res.stdout || `exit ${res.exitCode}`).slice(0, 400) };
  }
  try {
    const parsed = JSON.parse(res.stdout) as { threadId?: string; id?: string };
    return { threadId: parsed.threadId ?? parsed.id ?? null, error: null };
  } catch {
    return { threadId: null, error: null };
  }
}

export async function waitThreadAndReadReply(
  policyScript: string,
  threadId: string,
  rejectQuotaStop = false
): Promise<string> {
  const waitRes = await execAsync('node', [policyScript, 'wait-thread', '--threads', threadId]);
  if (waitRes.exitCode !== 0) {
    throw new Error(`wait-thread failed (exit ${waitRes.exitCode}): ${waitRes.stderr || waitRes.stdout}`);
  }
  const showRes = await execAsync('t3', ['thread', 'show', '--json', '--messages', '8', threadId]);
  const shown = JSON.parse(showRes.stdout || '{}') as { messages?: Array<{ role?: string; text?: string }> };
  const replyText = [...(shown.messages ?? [])].reverse().find((m) => m.role === 'assistant' && m.text?.trim())?.text ?? '';
  if (rejectQuotaStop && (!replyText.trim() || isQuotaOrTransientReply(replyText))) {
    throw new Error(`Builder thread ${threadId} ended on a quota/transient stop: ${replyText.slice(0, 200)}`);
  }
  return replyText;
}

export function findPolicyScript(projectRoot: string): string {
  const candidates = [
    resolve(projectRoot, '.agents/skills/pandora/scripts/policy.mjs'),
    resolve(homedir(), '.agents/skills/pandora/scripts/policy.mjs'),
  ];
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error(`Pandora policy.mjs not found in: ${candidates.join(', ')}`);
}

export const readRoadmap = (runDir: string): string => {
  const p = resolve(runDir, 'roadmap.md');
  return existsSync(p) ? readFileSync(p, 'utf-8') : '';
};

export function readMaxRoundsOverride(runDir: string, currentMax: number): number {
  const p = resolve(runDir, 'max-rounds');
  if (!existsSync(p)) return currentMax;
  try {
    const raw = readFileSync(p, 'utf-8').trim();
    const parsed = /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : 0;
    return Number.isSafeInteger(parsed) && parsed > currentMax ? parsed : currentMax;
  } catch {
    return currentMax;
  }
}

export function writeRoadmap(runDir: string, markdown: string): void {
  if (!markdown?.trim()) return;
  mkdirSync(runDir, { recursive: true });
  writeFileSync(resolve(runDir, 'roadmap.md'), `${markdown.trim()}\n`);
}

export function appendRoadmapLines(runDir: string, heading: string, lines: ReadonlyArray<string>): void {
  if (lines.length === 0) return;
  const current = readRoadmap(runDir).trim();
  const block = lines.join('\n');
  writeFileSync(
    resolve(runDir, 'roadmap.md'),
    current.includes(heading) ? `${current}\n${block}\n` : `${current}\n\n${heading}\n${block}\n`
  );
}

export const appendAuditDebt = (
  runDir: string,
  round: number,
  findings: ReadonlyArray<{ severity: string; file: string; issue: string }>
) =>
  appendRoadmapLines(
    runDir,
    '## Open Audit Debt',
    findings.map((f) => `- [r${round} ${f.severity}] \`${f.file}\`: ${f.issue}`)
  );

export const appendScoutPriors = (
  runDir: string,
  round: number,
  targetsMined: ReadonlyArray<string>,
  smokingGun: string
) => {
  if (targetsMined.length === 0 && !smokingGun.trim()) return;
  appendRoadmapLines(runDir, '## External Priors Mined', [
    `- [r${round}] ${targetsMined.join('; ')}${smokingGun ? ` | Smoking gun: ${smokingGun.slice(0, 180)}` : ''}`,
  ]);
};

export function policyDoorArgs(payload: {
  preset?: string;
  policyFile?: string;
  allow?: ReadonlyArray<string>;
  ask?: ReadonlyArray<string>;
  deny?: ReadonlyArray<string>;
}): string[] {
  const args = ['--preset', payload.preset ?? 'pre-launch'];
  if (payload.policyFile) args.push('--policy', payload.policyFile);
  for (const [flag, list] of [
    ['--allow', payload.allow],
    ['--ask', payload.ask],
    ['--deny', payload.deny],
  ] as const) {
    for (const d of list ?? []) args.push(flag, d);
  }
  return args;
}

export function parseOwnerModeOverride(note: string): 'metric' | 'converge' | null {
  const text = String(note || '');
  const re = /\b(?:mode\s*[:=]\s*|use\s+)(metric|converge)\b/gi;
  let match: RegExpExecArray | null;
  let result: 'metric' | 'converge' | null = null;
  while ((match = re.exec(text)) !== null) {
    if (/\b(?:don'?t|do\s+not|never|not|skip|avoid)\s*$/i.test(text.slice(Math.max(0, match.index - 24), match.index))) continue;
    const val = match[1].toLowerCase();
    if (val === 'metric' || val === 'converge') result = val;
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
  const items = m[1].split(',').map((s) => s.trim()).filter((s) => s && !/^(go|ok|approve)$/i.test(s));
  return items.length > 0 ? items : null;
}
