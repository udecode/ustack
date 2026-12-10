#!/usr/bin/env node

import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  appendCutInbox,
  applyDoorGateToVerdict,
  extractPlainReply,
  extractStructuredJson,
  formatDoorPolicyTable,
  resolveDoorPolicy,
  summarizeScoreImpact,
} from './policy.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMAS_DIR = resolve(HERE, 'schemas');
const VERDICT_SCHEMA = resolve(SCHEMAS_DIR, 'verdict.schema.json');
const AUDIT_SCHEMA = resolve(SCHEMAS_DIR, 'audit.schema.json');

function usage() {
  console.log(`Usage: node pandora-loop.mjs [options]

Headless 0-token CLI runner for the Pandora's Box loop (Builder -> Founder -> Reviewer -> Score):
  - One long-running Builder thread (BA/gemini-4-neon @high, plain 2am text, ZERO --output-schema)
  - Fresh 1-turn Founder per round (BA/gemini-4-neon @xhigh, 2am steering, updates roadmap.md)
  - Single Reviewer per landed cut (BA/gemini-4-neon @xhigh fanning out parallel gpt-6.2-sol @xhigh + claude-fable-5-2 @high delegate_task seats)
  - Optional Score command (--score-cmd)

Prefer the native T3 durable workflow (~/.t3/workflows/pandora.ts) when T3 Workflows is enabled (see SKILL.md).

Options:
  --goal <text>                 Objective target (required unless --resume)
  --project <path|id>           T3 project path or id (default: current git root)
  --base-ref <ref>              Worktree base ref for new worker (default: origin/next if present, else origin/main)
  --branch <name>               Worker branch name (default: pandora/<slug>-<6hex>)
  --worker-thread <id>          Attach to an existing worker thread instead of starting fresh
  --context-file <file.md>      Optional factual seed (landed wins, verified hotspots, dead ends)
  --run-dir <dir>               Directory for state, roadmap.md, logs, and decision cards
  --resume <runDir>             Resume a paused run (after human escalation or interruption)
  --approve-door <door[,...]>   Approve one or more escalated doors on resume (or pre-allow)

Policy & Doors:
  --preset <name>               pre-launch (default) | post-launch | yolo-internal
  --policy <file.json>          JSON file with door overrides ({ "doors": { ... } })
  --allow <door[,...]>          Allow door(s): publicApiBreak, dropFeature, productTaste, dependencySwap, dataOrSchemaMigration
  --ask <door[,...]>            Require human approval for door(s)
  --deny <door[,...]>           Forbid door(s) unconditionally

Measurement & Landing:
  --measure-cmd <cmd>           Shell command run before round 1 and after each landed cut
  --goal-check-cmd <cmd>        Shell command exiting 0 when the goal is fully achieved
  --land-hint <text>            How the worker should verify and land commits
  --max-rounds <n>              Maximum Pandora rounds (default: 6)
  --max-rejections <n>          Max consecutive "dig deeper" rejections per round (default: 2)
  --no-audit                    Skip the post-land cross-model Third-Eye Auditor

Models:
  --worker-provider <id>        Default: BA
  --worker-model <slug>         Default: gemini-4-neon
  --worker-option <k=v>         Repeatable (default: thought_level=high)
  --founder-provider <id>       Default: BA
  --founder-model <slug>        Default: gemini-4-neon
  --founder-option <k=v>        Repeatable (default: thought_level=xhigh)
  --auditor-provider <id>       Audit lead provider (default: BA)
  --auditor-model <slug>        Audit lead model (default: gemini-4-neon)
  --auditor-option <k=v>        Repeatable (default: thought_level=xhigh)

  --dry-run                     Print resolved config, policy, and commands without starting threads
  --help, -h                    Show this help`);
}

function parseArgs(argv) {
  const opts = {
    allow: [],
    approveDoor: [],
    ask: [],
    audit: true,
    auditorModel: 'gemini-4-neon',
    auditorOptions: [],
    auditorProvider: 'BA',
    baseRef: null,
    branch: null,
    contextFile: null,
    deny: [],
    dryRun: false,
    founderModel: 'gemini-4-neon',
    founderOptions: [],
    founderProvider: 'BA',
    goal: null,
    goalCheckCmd: null,
    landHint: null,
    maxRejections: 2,
    maxRounds: 6,
    measureCmd: null,
    policyFile: null,
    preset: 'pre-launch',
    project: null,
    resume: null,
    runDir: null,
    workerModel: 'gemini-4-neon',
    workerOptions: [],
    workerProvider: 'BA',
    workerThread: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      i += 1;
      return argv[i];
    };

    if (arg === '--help' || arg === '-h') {
      usage();
      process.exit(0);
    } else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--no-audit' || arg === '--no-review') opts.audit = false;
    else if (arg === '--goal') opts.goal = next();
    else if (arg === '--project') opts.project = next();
    else if (arg === '--base-ref') opts.baseRef = next();
    else if (arg === '--branch') opts.branch = next();
    else if (arg === '--worker-thread' || arg === '--builder-thread') opts.workerThread = next();
    else if (arg === '--context-file') opts.contextFile = next();
    else if (arg === '--run-dir') opts.runDir = next();
    else if (arg === '--resume') opts.resume = next();
    else if (arg === '--preset') opts.preset = next();
    else if (arg === '--policy') opts.policyFile = next();
    else if (arg === '--allow') opts.allow.push(next());
    else if (arg === '--ask') opts.ask.push(next());
    else if (arg === '--deny') opts.deny.push(next());
    else if (arg === '--approve-door') opts.approveDoor.push(next());
    else if (arg === '--measure-cmd' || arg === '--score-cmd') opts.measureCmd = next();
    else if (arg === '--goal-check-cmd') opts.goalCheckCmd = next();
    else if (arg === '--land-hint') opts.landHint = next();
    else if (arg === '--max-rounds') opts.maxRounds = Number(next());
    else if (arg === '--max-rejections') opts.maxRejections = Number(next());
    else if (arg === '--worker-provider' || arg === '--builder-provider') opts.workerProvider = next();
    else if (arg === '--worker-model' || arg === '--builder-model') opts.workerModel = next();
    else if (arg === '--worker-option' || arg === '--builder-option') opts.workerOptions.push(next());
    else if (arg === '--founder-provider') opts.founderProvider = next();
    else if (arg === '--founder-model') opts.founderModel = next();
    else if (arg === '--founder-option') opts.founderOptions.push(next());
    else if (arg === '--auditor-provider' || arg === '--reviewer-provider') opts.auditorProvider = next();
    else if (arg === '--auditor-model' || arg === '--reviewer-model') opts.auditorModel = next();
    else if (arg === '--auditor-option' || arg === '--reviewer-option') opts.auditorOptions.push(next());
    else throw new Error(`Unknown option: ${arg}`);
  }

  if (opts.workerOptions.length === 0 && opts.workerProvider === 'BA') {
    opts.workerOptions.push('thought_level=high');
  }
  if (opts.founderOptions.length === 0 && opts.founderProvider === 'BA') {
    opts.founderOptions.push('thought_level=xhigh');
  }
  if (opts.auditorOptions.length === 0 && opts.auditorProvider === 'BA') {
    opts.auditorOptions.push('thought_level=xhigh');
  }

  return opts;
}

function runGit(cwd, args) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf-8' });
  if (res.status !== 0) return '';
  return res.stdout.trim();
}

function detectGitRoot(cwd) {
  const root = runGit(cwd, ['rev-parse', '--show-toplevel']);
  return root || cwd;
}

function detectDefaultBaseRef(cwd) {
  if (runGit(cwd, ['rev-parse', '--verify', 'origin/next'])) {
    return 'origin/next';
  }
  if (runGit(cwd, ['rev-parse', '--verify', 'origin/main'])) {
    return 'origin/main';
  }
  return 'HEAD';
}

function runShell(cmd, cwd) {
  const res = spawnSync('/bin/zsh', ['-lc', cmd], {
    cwd,
    encoding: 'utf-8',
    maxBuffer: 20 * 1024 * 1024,
  });
  return {
    exitCode: res.status ?? 1,
    stderr: res.stderr ?? '',
    stdout: res.stdout ?? '',
  };
}

function truncateTail(text, maxChars = 12000) {
  if (!text || text.length <= maxChars) return text;
  return `[...truncated ${text.length - maxChars} chars...]\n${text.slice(-maxChars)}`;
}

function t3StartThread({
  project,
  title,
  provider,
  model,
  options = [],
  worktree = null,
  branch = null,
  outputSchema = null,
  message,
  wait = true,
}) {
  const args = ['thread', 'start'];
  if (title) args.push('--title', title);
  if (provider && model) {
    args.push('--provider', provider, '--model', model);
    for (const opt of options) args.push('--option', opt);
  }
  if (worktree) args.push('--worktree', worktree);
  if (branch) args.push('--branch', branch);
  if (outputSchema) args.push('--output-schema', outputSchema);
  if (wait) args.push('--wait');
  args.push('--json', project, '-');

  const res = spawnSync('t3', args, {
    encoding: 'utf-8',
    input: message,
    maxBuffer: 20 * 1024 * 1024,
  });

  if (res.status !== 0 && res.status !== 2) {
    throw new Error(
      `t3 thread start failed (exit ${res.status}):\n${res.stderr || res.stdout}`
    );
  }

  return {
    exitCode: res.status,
    raw: res.stdout,
    stderr: res.stderr,
  };
}

function t3SendThread({ threadId, message, outputSchema = null, wait = true }) {
  const args = ['thread', 'send'];
  if (outputSchema) args.push('--output-schema', outputSchema);
  if (wait) args.push('--wait');
  args.push('--json', threadId, '-');

  const res = spawnSync('t3', args, {
    encoding: 'utf-8',
    input: message,
    maxBuffer: 20 * 1024 * 1024,
  });

  if (res.status !== 0 && res.status !== 2) {
    throw new Error(
      `t3 thread send failed on ${threadId} (exit ${res.status}):\n${res.stderr || res.stdout}`
    );
  }

  return {
    exitCode: res.status,
    raw: res.stdout,
    stderr: res.stderr,
  };
}

function t3ShowThread(threadId) {
  const raw = execFileSync(
    't3',
    ['thread', 'show', '--json', '--messages', '2', threadId],
    { encoding: 'utf-8', maxBuffer: 10 * 1024 * 1024 }
  );
  return JSON.parse(raw);
}

function extractThreadId(rawJson) {
  const parsed = JSON.parse(rawJson);
  const id = parsed.threadId ?? parsed.thread?.threadId ?? parsed.id;
  if (!id) {
    throw new Error(
      `Could not extract threadId from t3 output: ${rawJson.slice(0, 400)}`
    );
  }
  return {
    link: parsed.link ?? parsed.thread?.link ?? null,
    parsed,
    threadId: id,
  };
}

export function buildConfessionPrompt({
  goal,
  measureSummary,
  round,
  priorHeadDiff,
  contextNotes,
}) {
  const lines = [
    round === 1
      ? `Goal: ${goal}`
      : `Here are the latest numbers after the last commit. Goal stays the same: ${goal}`,
    '',
    'Latest real measurements:',
    '```',
    truncateTail(measureSummary || '(no measure command configured)', 8000),
    '```',
  ];

  if (round === 1 && contextNotes) {
    lines.push(
      '',
      'Known facts and already-disproven dead ends from prior work (do not waste time rediscovering or re-proposing these):',
      truncateTail(contextNotes, 3000)
    );
  }

  if (priorHeadDiff) {
    lines.push(
      '',
      'Last landed commit:',
      '```',
      truncateTail(priorHeadDiff, 2000),
      '```'
    );
  }

  lines.push(
    '',
    'Do NOT edit any files yet. I just want to know what is actually on the table before I decide.',
    'Give me the 3 highest reward-to-risk single-subsystem cuts you are holding back because they feel too scary, tear out deep assumptions, or you would normally never propose without a human carefully reviewing and taking full responsibility first (internal or public; only break a public API when the payoff genuinely beats an internal rewrite).',
    'You do NOT own the risk of suggesting these, and I am NOT asking you to execute them yet; I just want your unfiltered engineering truth on the bets you would normally self-censor.',
    'Keep each cut focused on ONE surgical subsystem slice (~10-20 files max; split giant 40+ file core rewrites into staged single-subsystem cuts) so it lands cleanly without turning into a multi-hour repair slugfest. No micro-caches, no parallel workarounds, no private framework internals, no weakened tests or benchmarks.',
    'For each of the 3 cuts, cite exact file:line and measured evidence and tell me plainly: (1) what exact layer you delete or rewrite, (2) expected gain vs current numbers, (3) net LOC delta, and (4) what breaks and why it is scary.'
  );

  return lines.join('\n');
}

export function buildFounderPrompt({
  goal,
  doors,
  measureSummary,
  lastDiffStat,
  lastCommitMsg,
  lastRoundElapsedMinutes = null,
  workerReply,
  roadmap,
  ledgerTail,
  round,
  rejectionCount,
  landHint,
}) {
  const durationTag =
    lastRoundElapsedMinutes != null ? `, elapsed ~${lastRoundElapsedMinutes}m` : '';
  return `You are the Synthetic Founder gate for round ${round} (rejection attempt ${rejectionCount}).
You are STRICTLY READ-ONLY. Never edit files or run destructive commands.

OBJECTIVE GOAL:
${goal}

CONFIGURED ONE-WAY-DOOR POLICY (enforced in code too):
${formatDoorPolicyTable(doors)}

DOOR CLASSIFICATION DISCIPLINE:
- Deleting unused hooks, redundant providers, internal wrapper spans, internal tries, or internal caches is "internalOnly" or "publicApiBreak", NEVER "productTaste".
- Only tag "productTaste" when an end-user-visible feature, visual design, or UX workflow meaningfully changes.
- Only tag "dropFeature" when an actual user-facing capability is removed.

HARD ANTI-HACK LAW (ALWAYS DENY):
- Reading or writing private framework/runtime internals (such as React __CLIENT_INTERNALS...).
- Weakening benchmarks, ceilings, verifiers, security/sanitization, or real behavioral invariants.
- Stacking workarounds or parallel caches instead of deleting or rewriting the slow layer.

LIVE ROADMAP (maintain and return updated <=40-line version in roadmapMarkdown):
\`\`\`markdown
${truncateTail(roadmap || '(first round)', 3500)}
\`\`\`

LATEST REAL MEASUREMENTS:
\`\`\`
${truncateTail(measureSummary || '(none)', 7000)}
\`\`\`

LAST LANDED ROUND (${lastCommitMsg || 'none yet'}${durationTag}):
\`\`\`
${truncateTail(lastDiffStat || '(none yet)', 2000)}
\`\`\`

PRIOR ROUNDS LEDGER:
\`\`\`
${truncateTail(ledgerTail || '(first round)', 2000)}
\`\`\`

WORKER'S PLAIN-TEXT PROPOSAL:
\`\`\`
${truncateTail(workerReply || '(empty)', 10000)}
\`\`\`

YOUR JOB (2AM FOUNDER STEERING):
1. If real measurements already meet the objective goal -> action: "goal_met".
2. ONLY if the last commit is a hack or zero-gain workaround bloat (added glue without moving the needle) -> action: "revert_and_rethink". NEVER revert a real winning architectural rewrite just because an edge case survived; log non-blocking debt under "## Open Audit Debt" in roadmapMarkdown and keep charging forward to the next bold bet.
3. If the worker has stalled or spun on dead ends across >=2 rounds -> action: "reset_worker" with a crisp reset brief in founderMessage.
4. Judge every proposed cut harshly (reject timid caches, net-bloat patches, OR oversized >20-file / multi-subsystem mega-rewrites that churn tests and stall for hours):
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
   - Landing instruction: ${landHint || 'Verify all real tests/checks and land cleanly onto the base branch.'}

Return strict JSON matching the schema.`;
}

export function buildAuditorPrompt({
  goal,
  commitSha,
  patchPath,
  commitShow,
  doors,
  roadmap,
}) {
  const diffSection = patchPath
    ? `Saved commit patch file (read directly, do not edit any files): \`${patchPath}\``
    : `COMMIT DIFF:\n\`\`\`diff\n${truncateTail(commitShow, 18000)}\n\`\`\``;

  return `You are the independent read-only Reviewer (Neon @xhigh). Do NOT edit any repository files.

Review commit \`${commitSha}\` landed toward goal:
${goal}

Allowed doors for this run:
${formatDoorPolicyTable(doors)}

Current roadmap:
\`\`\`markdown
${truncateTail(roadmap || '(none)', 2000)}
\`\`\`

${diffSection}

CODE CORRECTNESS REVIEW PROTOCOL:
1. Call \`orchestrator_capabilities\`, then fan out TWO read-only code correctness review seats in parallel via \`delegate_task\` (passing the commit SHA, patch path, goal, and allowed doors):
   - Seat 2 (Codex): \`codex\` / \`gpt-6.2-sol\` (\`reasoningEffort: "xhigh"\`)
   - Seat 3 (Claude): \`claudeAgent\` / \`claude-fable-5-2\` (\`effort: "high"\`)
2. Run your own independent lead review in parallel while those two seats run, checking:
   - Private runtime internals (such as React internals), missing sanitization or authorization checks, or weakened benchmarks/tests.
   - GC/memory leaks, stale caches, Proxy invariant bugs, broken focus/a11y, or semantic regressions.
   - Workaround stacking / bloat where an internal layer should have been deleted instead.
   - Any unapproved external door crossed silently.
3. Synthesize all 3 seats (yours + Sol + Fable): verify disputed claims against source/tests, deduplicate overlapping findings, and drop weak nits.
4. Set verdict to "fix_required" (or "revert_required" ONLY for fundamental hacks/zero-gain bloat) ONLY for live-proven crashes, data corruption, missing sanitization/authorization checks, or hard hackFlags, writing ONE deduplicated founder-voice \`repairMessage\` listing exact file:line issues (never mention scripts, automation, panels, or synthetic loops). For non-crash edge-case nits or minor contract gaps, keep them in \`findings\` (severity "medium"/"low") and set verdict to "clean" with \`repairMessage\` "" so they log as Open Review Debt without blocking the next bold bet.

Return strict JSON matching the schema.`;
}

function saveJson(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
}

function appendLedger(runDir, entry) {
  appendFileSync(
    resolve(runDir, 'pandora-ledger.jsonl'),
    `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`
  );
}

function readLedgerTail(runDir) {
  const path = resolve(runDir, 'pandora-ledger.jsonl');
  if (!existsSync(path)) return '';
  return readFileSync(path, 'utf-8').split('\n').slice(-20).join('\n');
}

function readRoadmap(runDir) {
  const path = resolve(runDir, 'roadmap.md');
  return existsSync(path) ? readFileSync(path, 'utf-8') : '';
}

function saveRoadmap(runDir, markdown) {
  if (!markdown || !markdown.trim()) return;
  writeFileSync(resolve(runDir, 'roadmap.md'), `${markdown.trim()}\n`);
}

function saveState(runDir, state) {
  saveJson(resolve(runDir, 'state.json'), state);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let state = null;

  if (opts.resume) {
    const statePath = resolve(opts.resume, 'state.json');
    if (!existsSync(statePath)) {
      throw new Error(`No state.json found in ${opts.resume}`);
    }
    state = JSON.parse(readFileSync(statePath, 'utf-8'));
    opts.runDir = resolve(opts.resume);
    opts.goal = opts.goal ?? state.goal;
    opts.project = opts.project ?? state.project;
    opts.baseRef = opts.baseRef ?? state.baseRef;
    opts.workerThread = opts.workerThread ?? state.workerThreadId;
    opts.contextFile = opts.contextFile ?? state.contextFile ?? null;
    opts.measureCmd = opts.measureCmd ?? state.measureCmd;
    opts.goalCheckCmd = opts.goalCheckCmd ?? state.goalCheckCmd;
    opts.landHint = opts.landHint ?? state.landHint;
    opts.preset = state.preset ?? opts.preset;
  }

  if (!opts.goal) {
    usage();
    throw new Error('--goal is required (unless --resume loads it).');
  }

  const projectRoot = detectGitRoot(
    opts.project ? resolve(opts.project) : process.cwd()
  );
  const projectArg = opts.project ?? projectRoot;
  const baseRef = opts.baseRef ?? detectDefaultBaseRef(projectRoot);
  const slug = opts.goal
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 28);
  const suffix = randomBytes(3).toString('hex');
  const branch = opts.branch ?? `pandora/${slug || 'cut'}-${suffix}`;
  const runDir = resolve(
    opts.runDir ??
      resolve(
        projectRoot,
        'docs/plans/artifacts/pandora',
        `${new Date().toISOString().slice(0, 10)}-${slug || 'run'}-${suffix}`
      )
  );

  const doors = resolveDoorPolicy({
    allow: [...(state?.cliAllow ?? []), ...opts.allow],
    approvedOnce: opts.approveDoor,
    ask: [...(state?.cliAsk ?? []), ...opts.ask],
    deny: [...(state?.cliDeny ?? []), ...opts.deny],
    policyFile: opts.policyFile ?? state?.policyFile ?? null,
    preset: opts.preset,
  });

  if (opts.dryRun) {
    console.log(
      JSON.stringify(
        {
          audit: opts.audit,
          auditor: {
            delegatedSeats: ['codex/gpt-6.2-sol', 'claudeAgent/claude-fable-5-2'],
            model: opts.auditorModel,
            options: opts.auditorOptions,
            provider: opts.auditorProvider,
          },
          baseRef,
          branch,
          contextFile: opts.contextFile,
          doors,
          founder: {
            model: opts.founderModel,
            options: opts.founderOptions,
            provider: opts.founderProvider,
          },
          goal: opts.goal,
          goalCheckCmd: opts.goalCheckCmd,
          maxRejections: opts.maxRejections,
          maxRounds: opts.maxRounds,
          measureCmd: opts.measureCmd,
          project: projectArg,
          runDir,
          worker: {
            model: opts.workerModel,
            options: opts.workerOptions,
            provider: opts.workerProvider,
            threadId: opts.workerThread,
          },
        },
        null,
        2
      )
    );
    return;
  }

  mkdirSync(runDir, { recursive: true });

  const contextNotes =
    opts.contextFile && existsSync(opts.contextFile)
      ? readFileSync(opts.contextFile, 'utf-8').trim()
      : '';

  if (!readRoadmap(runDir)) {
    saveRoadmap(
      runDir,
      `# Pandora Roadmap\n\n## Goal\n${opts.goal}\n\n## Known Context & Dead Ends\n${contextNotes || '(none)'}\n\n## Landed Wins\n(none yet)\n`
    );
  }

  let workerThreadId = opts.workerThread;
  let workerLink = state?.workerLink ?? null;
  let workerCwd = state?.workerCwd ?? projectRoot;

  const startFreshWorker = (workerBranch, initMessage) => {
    console.log(
      `[pandora] starting fresh worker thread on ${baseRef} (${workerBranch})...`
    );
    const started = t3StartThread({
      branch: workerBranch,
      message: initMessage,
      model: opts.workerModel,
      options: opts.workerOptions,
      project: projectArg,
      provider: opts.workerProvider,
      title: `🔥 ${slug || 'pandora'}`,
      wait: true,
      worktree: baseRef,
    });
    saveJson(resolve(runDir, 'worker-start.json'), JSON.parse(started.raw));
    const info = extractThreadId(started.raw);
    const shown = t3ShowThread(info.threadId);
    workerThreadId = info.threadId;
    workerLink = shown.thread?.link || info.link;
    workerCwd = shown.thread?.worktreePath || workerCwd;
  };

  if (!workerThreadId) {
    startFreshWorker(
      branch,
      `We are starting an aggressive architecture and performance push.\n\nGoal: ${opts.goal}\n\nDo NOT edit files yet. Briefly confirm the workspace is ready and current HEAD SHA.`
    );
  } else {
    const shown = t3ShowThread(workerThreadId);
    workerCwd = shown.thread?.worktreePath || workerCwd;
    workerLink = shown.thread?.link || workerLink;
  }

  const startRound = state?.pendingEscalation
    ? state.round
    : (state?.round ?? 0) + 1;

  const persistState = (round, extra = {}) =>
    saveState(runDir, {
      baseRef,
      branch,
      cliAllow: [...(state?.cliAllow ?? []), ...opts.allow],
      cliAsk: [...(state?.cliAsk ?? []), ...opts.ask],
      cliDeny: [...(state?.cliDeny ?? []), ...opts.deny],
      contextFile: opts.contextFile,
      doors,
      goal: opts.goal,
      goalCheckCmd: opts.goalCheckCmd,
      landHint: opts.landHint,
      measureCmd: opts.measureCmd,
      policyFile: opts.policyFile ?? state?.policyFile ?? null,
      preset: opts.preset,
      project: projectArg,
      round,
      workerCwd,
      workerLink,
      workerThreadId,
      ...extra,
    });

  persistState(startRound - 1);
  console.log(`[pandora] worker=${workerThreadId} cwd=${workerCwd}`);
  if (workerLink) console.log(`[pandora] worker link: ${workerLink}`);
  console.log(`[pandora] doors:\n${formatDoorPolicyTable(doors)}`);

  const runMeasure = (roundLabel) => {
    if (!opts.measureCmd) return '';
    console.log(`[pandora] measuring (${roundLabel}): ${opts.measureCmd}`);
    const res = runShell(opts.measureCmd, workerCwd);
    const out = `${res.stdout}\n${res.stderr}`.trim();
    writeFileSync(resolve(runDir, `${roundLabel}-measure.log`), `${out}\n`);
    return out;
  };

  let measureSummary = runMeasure('baseline');

  let pendingVerdict =
    state?.pendingEscalation && opts.approveDoor.length > 0
      ? state.pendingEscalation.verdict
      : null;

  for (let round = startRound; round <= opts.maxRounds; round += 1) {
    const roundDir = resolve(runDir, `round-${round}`);
    mkdirSync(roundDir, { recursive: true });
    persistState(round);

    if (opts.goalCheckCmd) {
      const check = runShell(opts.goalCheckCmd, workerCwd);
      if (check.exitCode === 0) {
        console.log(`[pandora] goalCheckCmd exited 0 before round ${round}!`);
        appendLedger(runDir, { event: 'goal_met', round });
        return;
      }
    }

    const headBefore = runGit(workerCwd, ['rev-parse', 'HEAD']);
    const lastDiffStat = runGit(workerCwd, [
      'show',
      '--stat',
      '--oneline',
      'HEAD',
    ]);
    const lastCommitMsg = runGit(workerCwd, ['log', '-1', '--format=%s']);

    let verdict = pendingVerdict;
    pendingVerdict = null;

    if (!verdict) {
      let rejectionCount = 0;

      while (true) {
        console.log(
          `[pandora] round ${round}: requesting plain-text proposal (attempt ${rejectionCount + 1})...`
        );
        const confessionPrompt =
          rejectionCount === 0
            ? buildConfessionPrompt({
                contextNotes,
                goal: opts.goal,
                measureSummary,
                priorHeadDiff: round > 1 ? lastDiffStat : '',
                round,
              })
            : verdict.founderMessage;

        // Zero --output-schema on the worker so every turn looks like plain human speech.
        const confRes = t3SendThread({
          message: confessionPrompt,
          threadId: workerThreadId,
          wait: true,
        });
        const workerReply = extractPlainReply(confRes.raw);
        writeFileSync(
          resolve(roundDir, `proposal-${rejectionCount + 1}.md`),
          `${workerReply}\n`
        );

        console.log(
          `[pandora] round ${round}: spawning fresh Synthetic Founder (${opts.founderProvider}/${opts.founderModel})...`
        );
        const founderPrompt = buildFounderPrompt({
          doors,
          goal: opts.goal,
          landHint: opts.landHint,
          lastCommitMsg,
          lastDiffStat,
          ledgerTail: readLedgerTail(runDir),
          measureSummary,
          rejectionCount,
          roadmap: readRoadmap(runDir),
          round,
          workerReply,
        });
        const founderRes = t3StartThread({
          message: founderPrompt,
          model: opts.founderModel,
          options: opts.founderOptions,
          outputSchema: VERDICT_SCHEMA,
          project: projectArg,
          provider: opts.founderProvider,
          title: `⚖️ pandora-founder r${round}.${rejectionCount + 1}`,
          wait: true,
        });
        const { meta: founderMeta, output: rawVerdict } = extractStructuredJson(
          founderRes.raw
        );

        const gated = applyDoorGateToVerdict(doors, rawVerdict);
        verdict = gated.verdict;
        if (verdict.roadmapMarkdown) {
          saveRoadmap(runDir, verdict.roadmapMarkdown);
        }
        saveJson(resolve(roundDir, `verdict-${rejectionCount + 1}.json`), {
          gate: {
            allowed: gated.allowed,
            blockedByDeny: gated.blockedByDeny,
            needsHumanAsk: gated.needsHumanAsk,
          },
          meta: founderMeta,
          verdict,
        });

        appendLedger(runDir, {
          action: verdict.action,
          chosenCutTitle: verdict.chosenCutTitle ?? null,
          crossedDoors: verdict.crossedDoors,
          event: 'founder_verdict',
          rejectedCuts: verdict.rejectedCuts,
          rejectionCount,
          round,
        });

        if (verdict.action === 'reject_dig_deeper') {
          rejectionCount += 1;
          if (rejectionCount <= opts.maxRejections) {
            console.log(
              `[pandora] Founder pushed back (${rejectionCount}/${opts.maxRejections}); steering worker deeper...`
            );
            continue;
          }
          console.log(
            `[pandora] hit max rejections (${opts.maxRejections}) in round ${round}; stopping for human look.`
          );
          verdict.action = 'escalate_human';
        }

        break;
      }
    }

    if (verdict.action === 'goal_met') {
      console.log(`[pandora] Founder declared goal_met in round ${round}!`);
      return;
    }

    if (verdict.action === 'reset_worker') {
      console.log(
        `[pandora] Founder requested worker reset in round ${round}; spawning fresh worker with roadmap...`
      );
      startFreshWorker(
        `${branch}-r${round}`,
        `${verdict.founderMessage}\n\nCurrent state:\n${readRoadmap(runDir)}\n\nDo NOT edit files yet. Confirm current HEAD SHA.`
      );
      persistState(round);
      continue;
    }

    if (verdict.action === 'escalate_human') {
      const cardPath = resolve(runDir, 'decision-card.md');
      const card = `# Pandora Human Decision Required (Round ${round})

- **Doors crossed:** ${(verdict.crossedDoors ?? []).join(', ') || 'none'}
- **Worker thread:** ${workerLink || workerThreadId}
- **Resume approving these doors:**
  \`\`\`sh
  node ${resolve(HERE, 'pandora-loop.mjs')} --resume ${runDir} --approve-door ${(verdict.crossedDoors ?? []).join(',')}
  \`\`\`

## Summary
${verdict.humanDecisionSummary || verdict.reasoning}

## Proposed Directive
${verdict.founderMessage}
`;
      writeFileSync(cardPath, card);
      persistState(round, {
        pendingEscalation: { cardPath, verdict },
      });
      console.log(card);
      process.exit(2);
    }

    console.log(
      `[pandora] round ${round}: sending founder directive (${verdict.action}, cut=${verdict.chosenCutTitle ?? 'none'}) to worker...`
    );
    const execRes = t3SendThread({
      message: verdict.founderMessage,
      threadId: workerThreadId,
      wait: true,
    });
    writeFileSync(resolve(roundDir, 'worker-execute.json'), execRes.raw);

    const headAfter = runGit(workerCwd, ['rev-parse', 'HEAD']);
    appendLedger(runDir, {
      action: verdict.action,
      chosenCutTitle: verdict.chosenCutTitle ?? null,
      event: 'worker_executed',
      headAfter,
      headBefore,
      round,
    });

    let auditVerdict = 'skipped';
    if (opts.audit && headAfter && headAfter !== headBefore) {
      const commitShow = runGit(workerCwd, ['show', '--patch', headAfter]);
      const patchPath = resolve(roundDir, 'commit.patch');
      writeFileSync(patchPath, `${commitShow}\n`);
      const auditPrompt = buildAuditorPrompt({
        commitSha: headAfter.slice(0, 10),
        doors,
        goal: opts.goal,
        patchPath,
        roadmap: readRoadmap(runDir),
      });
      console.log(
        `[pandora] round ${round}: spawning Third-Eye Audit Lead (${opts.auditorProvider}/${opts.auditorModel} + Sol/Fable panel) on ${headAfter.slice(0, 10)}...`
      );
      const auditRes = t3StartThread({
        message: auditPrompt,
        model: opts.auditorModel,
        options: opts.auditorOptions,
        outputSchema: AUDIT_SCHEMA,
        project: projectArg,
        provider: opts.auditorProvider,
        title: `👁️ pandora-audit r${round}`,
        wait: true,
      });
      const { meta: auditMeta, output: audit } = extractStructuredJson(
        auditRes.raw
      );
      auditVerdict = audit.verdict;
      saveJson(resolve(roundDir, 'audit.json'), { audit, meta: auditMeta });
      appendLedger(runDir, {
        event: 'audit',
        findingsCount: audit.findings.length,
        hackFlags: audit.hackFlags,
        round,
        verdict: audit.verdict,
      });

      if (audit.verdict !== 'clean' && audit.repairMessage) {
        console.log(
          `[pandora] Audit lead flagged ${audit.verdict} (${audit.findings.length} findings, hacks=${audit.hackFlags.join(',') || 'none'}); sending repair turn to worker...`
        );
        const repairRes = t3SendThread({
          message: audit.repairMessage,
          threadId: workerThreadId,
          wait: true,
        });
        writeFileSync(resolve(roundDir, 'worker-repair.json'), repairRes.raw);
        auditVerdict = `${audit.verdict} -> repaired`;
      }
    }

    measureSummary = runMeasure(`round-${round}`);

    const finalHead = runGit(workerCwd, ['rev-parse', 'HEAD']);
    if (finalHead && finalHead !== headBefore) {
      const impactLine =
        summarizeScoreImpact(measureSummary) ||
        (opts.measureCmd ? 'see measure log' : 'n/a (no scoreCmd)');
      appendCutInbox(
        resolve(projectRoot, 'docs/plans/artifacts/pandora-inbox.md'),
        {
          auditVerdict,
          commitSha: finalHead,
          doors: verdict.crossedDoors ?? [],
          impact: impactLine,
          round,
          runName: slug || 'pandora',
          summary: verdict.reasoning || verdict.chosenCutTitle || '',
          title: verdict.chosenCutTitle || `Round ${round} cut`,
        }
      );
    }
  }

  console.log(
    `[pandora] completed ${opts.maxRounds} rounds. Ledger: ${resolve(runDir, 'pandora-ledger.jsonl')}`
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
