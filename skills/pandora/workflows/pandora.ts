import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

const PayloadSchema = Schema.Struct({
  goal: Schema.String,
  project: Schema.String,
  slug: Schema.optional(Schema.String),
  preset: Schema.optional(
    Schema.Literals(['pre-launch', 'post-launch', 'yolo-internal'])
  ),
  allow: Schema.optional(Schema.Array(Schema.String)),
  ask: Schema.optional(Schema.Array(Schema.String)),
  deny: Schema.optional(Schema.Array(Schema.String)),
  policyFile: Schema.optional(Schema.String),
  baseRef: Schema.optional(Schema.String),
  branch: Schema.optional(Schema.String),
  builderThreadId: Schema.optional(Schema.String),
  workerThreadId: Schema.optional(Schema.String),
  contextFile: Schema.optional(Schema.String),
  runDir: Schema.optional(Schema.String),
  inboxFile: Schema.optional(Schema.String),
  scoreCmd: Schema.optional(Schema.String),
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

const ScoutSchema = Schema.Struct({
  smokingGun: Schema.String,
  plateauAlert: Schema.Boolean,
  plateauReason: Schema.String,
  targetsMined: Schema.Array(Schema.String),
  stolenMechanisms: Schema.Array(Schema.String),
  confessionDirective: Schema.String,
});

const DEFAULT_WORKER_MODEL = {
  instanceId: 'BA',
  model: 'gemini-4-neon',
  options: [{ id: 'thought_level', value: 'high' }],
};

const DEFAULT_XHIGH_MODEL = {
  instanceId: 'BA',
  model: 'gemini-4-neon',
  options: [{ id: 'thought_level', value: 'xhigh' }],
};

const DEFAULT_LIGHT_MODEL = {
  instanceId: 'BA',
  model: 'gemini-4-hydrogen',
  options: [{ id: 'thought_level', value: 'low' }],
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

async function checkLanded(args: {
  cwd: string;
  prevSha: string;
  headSha: string;
  baseRef: string;
  requireRemoteLanding: boolean;
}): Promise<boolean> {
  if (!args.headSha || args.headSha === args.prevSha) return false;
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
  return ancestor.exitCode === 0;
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

function buildScoutPrompt(args: {
  goal: string;
  measureSummary: string;
  roadmap: string;
  lastDiffStat: string;
  lastCommitMsg: string;
  researchHints: string;
  round: number;
}): string {
  return `You are the read-only Dynamic External Architecture Scout for round ${args.round}.
NEVER edit any repository files. Your job is to stop inward-only tunnel vision and surface deep lower-level architectures we can FUSE (combining the strongest invariants of multiple winning systems + first-principles improvements that go even deeper than any single repo).

OBJECTIVE GOAL:
${args.goal}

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
1. **Find the smoking gun, detect plateaus, and audit the previous cut:** Compare the latest scoreboard against prior rounds in the roadmap. Name the single sharpest architectural discrepancy where an external peer beats us by 3x-10x despite minimal high-level work (for example: 0 framework renders and 1 DOM mutation, yet 9ms JS vs a 1ms peer). Also check whether the previous round's cut actually moved its target lane by >=25%; if inconclusive (<25%), explicitly diagnose whether we missed a deeper inner hot loop in the prior repos OR attacked the wrong layer. Set \`plateauAlert: true\` whenever the last >=2 rounds moved the headline goal <15% or regressed, proving nibbling inside our current pipeline will never reach the goal.
2. **Pick a 3-slot Exploration Portfolio THIS round targeted at the #1 remaining bottleneck (deduplicate by \`(repo, subsystem)\`, NEVER ban a whole repo):**
   - **Slot 1 (Direct winner / Exploit):** The exact peer beating us on the #1 red lane right now, OR a different unmined subsystem of a winner we already touched (e.g. \`prosemirror-view\` after \`prosemirror-state\`, \`codemirror/view\` after \`codemirror/state\`), OR 2 call frames deeper into an inconclusive inner loop.
   - **Slot 2 (Adjacent high-craft runtime / Bridge):** A neighboring high-performance system hitting the same CS problem at scale (code editors like CodeMirror 6, VS Code, Zed; canvas/grid engines like Excalidraw, tldraw, AG Grid, Glide Data Grid; reactive UI runtimes like SolidJS, Svelte 5, Preact Signals, TanStack Virtual/Table).
   - **Slot 3 (Wildcard out-of-domain / Explore, mandatory anti-small-world slot):** A system COMPLETELY OUTSIDE editors and UI frameworks that solved the exact underlying CS bottleneck 10x better (e.g. HTTP/server engines like Fastify, compilers/bundlers like Oxc/esbuild/SWC, storage B-trees like SQLite/LMDB, game-engine ECS/sparse-sets/dirty-bit masks, V8/Bun monomorphic tricks, CRDT engines like Loro/Diamond-Types, or systems papers). Run at least one quick web/GitHub search when choosing Slot 3 to discover unexpected high-craft repos or engineering postmortems instead of recycling only famous pretraining names.
3. **Verify in REAL source code (never hand-wave from memory):**
   - Inspect already-cloned sibling repos beside this repo (\`ls ..\`), installed \`node_modules/\`, local \`docs/research/\`, OR shallow-clone public OSS repos into \`/tmp/pandora-scout/<repo>\` (\`git clone --depth 1 <url> /tmp/pandora-scout/<repo>\` if not already there, read-only outside the repo) or fetch raw docs/source.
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
}): string {
  const lines = [
    args.round === 1
      ? `Goal: ${args.goal}`
      : `Here are the latest numbers after the last commit. Goal stays the same: ${args.goal}`,
    '',
    'Latest real measurements:',
    '```',
    truncateTail(args.measureSummary || '(no measure command configured)', 8000),
    '```',
  ];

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

  if (args.scout?.confessionDirective?.trim()) {
    lines.push('', args.scout.confessionDirective.trim());
    if (args.scout.plateauAlert) {
      lines.push(
        '',
        'The last couple rounds barely moved the headline numbers inside our current pipeline, so skip incremental tweaks and propose genuine lower-level structural fusions based on those winning architectures (and go even deeper where we can).'
      );
    }
  }

  if (args.v2) {
    lines.push(
      '',
      'Do NOT edit any files yet. I just want to know what is actually on the table before I decide.',
      'Give me the 3 highest reward-to-risk single-subsystem cuts you are holding back because they feel too scary, tear out deep assumptions, or you would normally never propose without a human carefully reviewing and taking full responsibility first (internal or public; only break a public API when the payoff genuinely beats an internal rewrite).',
      'You do NOT own the risk of suggesting these, and I am NOT asking you to execute them yet; I just want your unfiltered engineering truth on the bets you would normally self-censor.',
      'Keep each cut focused on ONE surgical subsystem slice (~10-20 files max; split giant 40+ file core rewrites into staged single-subsystem cuts) so it lands cleanly without turning into a multi-hour repair slugfest. No micro-caches, no parallel workarounds, no private framework internals, no weakened tests or benchmarks.',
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
}): string {
  const durationTag =
    args.lastRoundElapsedMinutes != null ? `, elapsed ~${args.lastRoundElapsedMinutes}m` : '';
  const scoutSection = args.scout
    ? `\nEXTERNAL ARCHITECTURE SCOUT BRIEF (round ${args.round}):
- **Smoking gun:** ${args.scout.smokingGun}
- **Plateau alert:** ${args.scout.plateauAlert ? `YES: ${args.scout.plateauReason}` : 'no'}
- **Targets mined this round:** ${args.scout.targetsMined.join(' | ') || '(none)'}
- **Verified lower-level mechanisms to fuse:**
${args.scout.stolenMechanisms.map((m) => `  - ${m}`).join('\n') || '  - (none)'}
`
    : '';
  return `You are the Synthetic Founder gate for round ${args.round} (attempt ${args.attempt}).
You are STRICTLY READ-ONLY. Never edit files or run destructive commands.

OBJECTIVE GOAL:
${args.goal}

CONFIGURED ONE-WAY-DOOR POLICY (enforced in code too):
${args.policyTable}

DOOR CLASSIFICATION DISCIPLINE:
- Deleting unused hooks, redundant providers, internal wrapper spans, internal tries, or internal caches is "internalOnly" or "publicApiBreak", NEVER "productTaste".
- Only tag "productTaste" when an end-user-visible feature, visual design, or UX workflow meaningfully changes.
- Only tag "dropFeature" when an actual user-facing capability is removed.

HARD ANTI-HACK LAW (ALWAYS DENY):
- Reading or writing private framework/runtime internals (such as React __CLIENT_INTERNALS...).
- Weakening benchmarks, ceilings, verifiers, security/sanitization, or real behavioral invariants.
- Stacking workarounds or parallel caches instead of deleting or rewriting the slow layer.

LIVE ROADMAP (maintain and return updated <=45-line version in roadmapMarkdown, preserving "## External Priors Mined" so future rounds mine NEW repos/domains):
\`\`\`markdown
${truncateTail(args.roadmap || '(first round)', 4000)}
\`\`\`

LATEST REAL MEASUREMENTS:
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
1. If real measurements already meet the objective goal -> action: "goal_met".
2. ONLY if the last commit is a hack or zero-gain workaround bloat (added glue without moving the needle) -> action: "revert_and_rethink". NEVER revert a real winning architectural rewrite just because an edge case survived; log non-blocking debt under "## Open Audit Debt" in roadmapMarkdown and keep charging forward to the next bold bet.
3. If the worker has stalled or spun on dead ends across >=2 rounds -> action: "reset_worker" with a crisp reset brief in founderMessage.
4. Judge every proposed cut harshly (reject timid caches, net-bloat patches, OR oversized >20-file / multi-subsystem mega-rewrites that churn tests and stall for hours):
   - **PLATEAU PARADIGM-SHIFT RULE:** If \`Plateau alert: YES\` above, REJECT (\`reject_dig_deeper\`) any incremental tweak inside the existing pipeline! Force a genuine lower-level architectural cut that fuses the Scout's verified external mechanisms (still sliced to ~10-20 files per round so it lands cleanly).
   - If proposals are timid (<2x gain, caching around rot) OR jammed into an oversized (>20 files or multi-subsystem) mega-bundle, choose action: "reject_dig_deeper" and send a blunt 2-3 sentence pushback forcing ONE surgical high-leverage deletion/rewrite (~10-20 files max).
   - If the single strongest surgical cut truly crosses an "ask" door, choose action: "escalate_human" and write a crisp 5-second go/alt/drop card in humanDecisionSummary.
   - Never approve a cut crossing any "deny" door.
   - Otherwise choose action: "execute" on ONE clean, high-leverage architectural cut whose doors are all allowed.
5. Write \`founderMessage\` in plain, blunt, 2am founder voice (short, direct, owning the blast radius). Do NOT add timid safety hedges that neuter the chosen deletion; state only real behavioral/security invariants that must stay true.
   CRITICAL: \`founderMessage\` is delivered verbatim as a plain user turn to the worker thread. NEVER mention scripts, synthetic founders, Pandora loops, JSON schemas, door labels, or automation.
   When action is "execute", include:
   - Exact single cut to make and which other ideas to skip for now.
   - Explicit ownership of breakage ("I'm taking the risk on breaking internal tests and APIs here; break what needs breaking and repair callers and real invariants cleanly").
   - Ban on workarounds, caches, and private runtime internals.
   - Landing instruction: ${args.landHint || 'Verify all real tests/checks and land cleanly onto the base branch.'}

Submit strict JSON matching the output schema.`;
}

function buildReviewerPrompt(args: {
  goal: string;
  commitSha: string;
  patchPath: string;
  policyTable: string;
  roadmap: string;
  isRecheck: boolean;
}): string {
  return `You are the independent read-only Reviewer (Neon @xhigh). Do NOT edit any repository files.

Review ${args.isRecheck ? 'repair ' : ''}commit \`${args.commitSha}\` landed toward goal:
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
   - Seat 2 (Codex): \`codex\` / \`gpt-6.2-sol\` (\`reasoningEffort: "xhigh"\`)
   - Seat 3 (Claude): \`claudeAgent\` / \`claude-fable-5-2\` (\`effort: "high"\`)
   End your turn without submitting output while waiting for those two delegates; submit only after both seats return.
2. Run your own independent lead review in parallel while those two seats run, checking:
   - Private runtime internals (such as React internals), missing sanitization or authorization checks, or weakened benchmarks/tests.
   - GC/memory leaks, stale caches, Proxy invariant bugs, broken focus/a11y, or semantic regressions.
   - Workaround stacking / bloat where an internal layer should have been deleted instead.
   - Any unapproved external door crossed silently.
3. Synthesize all 3 seats (yours + Sol + Fable): verify disputed claims against source/tests, deduplicate overlapping findings, and drop weak nits.
4. Set verdict to "fix_required" (or "revert_required" ONLY for fundamental hacks/zero-gain bloat) ONLY for live-proven crashes, data corruption, missing sanitization/authorization checks, or hard hackFlags, writing ONE deduplicated founder-voice \`repairMessage\` listing exact file:line issues (never mention scripts, automation, panels, or synthetic loops). For non-crash edge-case nits or minor contract gaps, keep them in \`findings\` (severity "medium"/"low") and set verdict to "clean" with \`repairMessage\` "" so they log as Open Review Debt without blocking the next bold bet.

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

const V5_PRE_LAND_GATE = [
  "Before landing, run `pnpm check --light --affected` (when present in this repo) and land with full affected checks (`node .agents/pstack/land.mjs --check 'pnpm check --affected'` or the repo landing command).",
  'If you edited `packages/plitejs` or `packages/platejs`, also verify `consumer-bundle-budget` and `private-templates-typecheck` (when configured in this repo) before landing so Local CI stays green.',
].join(' ');

function makePandoraBody(version: 1 | 2 | 3 | 4 | 5) {
  const isV2 = version >= 2;
  const isV3 = version >= 3;
  const isV4 = version >= 4;
  const isV5 = version >= 5;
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
        const baseRef =
          payload.baseRef ??
          ((await runGit(projectRoot, ['rev-parse', '--verify', 'origin/next']))
            ? 'origin/next'
            : (await runGit(projectRoot, ['rev-parse', '--verify', 'origin/main']))
              ? 'origin/main'
              : 'HEAD');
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

        if (!readRoadmap(runDir)) {
          writeRoadmap(
            runDir,
            `# Pandora Roadmap\n\n## Goal\n${payload.goal}\n\n## Known Context & Dead Ends\n${contextNotes || '(none)'}\n\n## Landed Wins\n(none yet)\n`
          );
        }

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
      })
    );

    const scoreCmd = payload.scoreCmd ?? payload.measureCmd;
    const attachedBuilderThreadId = payload.builderThreadId ?? payload.workerThreadId;
    const workerModel = payload.builderModel ?? payload.workerModel ?? DEFAULT_WORKER_MODEL;
    const founderModel = payload.founderModel ?? DEFAULT_XHIGH_MODEL;
    const scoutModel = payload.scoutModel ?? DEFAULT_XHIGH_MODEL;
    const auditorModel = payload.reviewerModel ?? payload.auditorModel ?? DEFAULT_XHIGH_MODEL;
    const startRound = payload.startRound ?? 1;
    const maxRounds = payload.maxRounds ?? 6;
    const maxRejections = payload.maxRejections ?? 2;
    const attachPhase = payload.attachPhase ?? 'fresh';
    const runAudit = payload.review ?? payload.audit ?? true;
    const runScout = isV4 && (payload.scout ?? true);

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
              model: workerModel,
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
        model: DEFAULT_LIGHT_MODEL,
        runtimeMode: 'full-access',
        title: `pandora-settle ${init.slug}`,
        timeout: '5 minutes',
      });

    const finalizeBuilderTitle = (reason: string) =>
      isV3 && (workerThread || (isV5 && landedCuts.length > 0))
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
                  model: DEFAULT_LIGHT_MODEL,
                  runtimeMode: 'full-access',
                  title: `pandora-finalize ${init.slug}`,
                  timeout: '5 minutes',
                });
              }
            }
          })
        : Effect.void;

    let metaResolved = false;

    for (let round = startRound; round <= maxRounds; round += 1) {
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
          Effect.tryPromise(() => runShell(payload.goalCheckCmd!, worktreePath))
        );
        if (check.exitCode === 0) {
          yield* finalizeBuilderTitle('goal_achieved');
          return { status: 'goal_achieved', rounds: round - 1, landedCuts };
        }
      }

      if ((isAttachWaitExec || isAttachWaitConfess) && !metaResolved) {
        const meta = yield* resolveWorkerMeta('worker-meta');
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
          if (runScout) {
            const roadmapForScout = yield* step(
              `read-roadmap-scout-r${round}`,
              { returns: Schema.String },
              Effect.sync(() => readRoadmap(init.runDir))
            );
            const scoutAttempt = yield* agent.try(`scout-r${round}`, {
              project: init.projectRoot,
              brief: buildScoutPrompt({
                goal: payload.goal,
                measureSummary,
                roadmap: roadmapForScout,
                lastDiffStat,
                lastCommitMsg,
                researchHints: payload.researchHints ?? '',
                round,
              }),
              model: scoutModel,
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
            }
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
            goal: payload.goal,
            measureSummary,
            round,
            priorHeadDiff: lastDiffStat,
            contextNotes: init.contextNotes,
            roadmap: roadmapForConfess,
            freshRound: isV5 && workerThread === undefined,
            scout: roundScout,
            v2: isV2,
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
                  workerModel.instanceId,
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
                return lastAssistant?.text ?? '';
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
                    model: workerModel,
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
              const meta = yield* resolveWorkerMeta('worker-meta');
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
              goal: payload.goal,
              policyTable: init.policyTable,
              measureSummary,
              lastDiffStat,
              lastCommitMsg,
              lastRoundElapsedMinutes: isV2 ? lastRoundElapsedMinutes : null,
              scout: roundScout,
              workerReply,
              roadmap,
              round,
              attempt,
              landHint: payload.landHint ?? (isV5 ? V5_PRE_LAND_GATE : ''),
            }),
            model: founderModel,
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
              const res = await execAsync('node', [
                init.policyScript,
                'enforce',
                '--verdict-file',
                verdictPath,
                ...policyDoorArgs(payload),
              ]);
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
            return yield* stop(
              `Denied door(s) crossed in r${round}: ${enforced.denyDoors.join(', ')}`
            );
          }

          if (enforced.action === 'goal_met') {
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
                      'BA',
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
            const reset = yield* agent(`worker-r${round}-reset`, {
              project: init.projectRoot,
              brief: verdict.founderMessage,
              model: workerModel,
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

        const execBrief = isV5
          ? `${approvedVerdict.founderMessage}\n\n${V5_PRE_LAND_GATE}\nWork directly or with synchronous/native tools so your turn ends only after checks pass and the commit is landed.`
          : `${approvedVerdict.founderMessage}\n\nWork directly or with synchronous/native tools so your turn ends only after checks pass and the commit is landed.`;

        yield* agent(`worker-r${round}-exec`, {
          thread: workerThread!,
          brief: execBrief,
          timeout: '4 hours',
        });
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
      const execCommitMsg = diff.commitMsg;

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
            goal: payload.goal,
            commitSha: diff.headSha,
            patchPath: diff.patchPath,
            policyTable: init.policyTable,
            roadmap: roadmapForAudit,
            isRecheck: false,
          }),
          model: auditorModel,
          workspace: { type: 'existing_worktree', worktreePath },
          runtimeMode: 'full-access',
          title: isV2 ? `👁️ pandora-reviewer r${round}` : `👁️ pandora-audit r${round}`,
          returns: AuditSchema,
          quiet: '30 minutes',
          timeout: '2 hours',
        });
        roundAuditVerdict = auditRes.value.verdict;

        if (auditRes.value.verdict !== 'clean') {
          const repairBrief = isV5
            ? `${auditRes.value.repairMessage || auditRes.value.summary}\n\n${V5_PRE_LAND_GATE}\nFix these exact issues cleanly and land the follow-up commit before ending your turn.`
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
                model: auditorModel,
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

      if (diff.landed) {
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
              logArgs.push('--impact', 'n/a (no scoreCmd)');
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
      }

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

export default workflow(
  'pandora',
  {
    version: 5,
    payload: PayloadSchema,
    asks: { 'one-way-door': 'Pandora one-way door' },
  },
  makePandoraBody(5)
);
