import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { ChallengerGap, InitData, ModelSpec, Payload, ScoutTasteItem, Verdict } from './schemas.ts';
import { ChallengerSchema, DoorNotifySchema, EnforceResultSchema, InitSchema, MeasureSchema } from './schemas.ts';
import {
  DEFAULT_LIGHT_MODEL,
  DEFAULT_XHIGH_MODEL,
  FALLBACK_CHALLENGER_MODEL,
  appendRoadmapLines,
  execAsync,
  findPolicyScript,
  parseListOverride,
  parseOwnerModeOverride,
  policyDoorArgs,
  readMaxRoundsOverride,
  readRoadmap,
  resolveAntigravityModel,
  resolveDefaultBaseRef,
  runGit,
  runPolicyJson,
  runShell,
  startConciergeThread,
  truncateTail,
  waitThreadAndReadReply,
  writeRoadmap,
} from './runtime.ts';
import {
  buildBlindChallengerPrompt,
  buildLaunchProposalConciergePrompt,
  buildTasteBatchConciergePrompt,
} from './prompts-scout.ts';

const { step, agent, ask, within } = T3;

export const runScoredShellStep = (stepName: string, cmd: string, cwd: string) =>
  within(
    'pandora-score',
    { limit: 1 },
    step(stepName, { returns: MeasureSchema }, Effect.tryPromise(() => runShell(cmd, cwd)))
  );

export const startConciergeStep = (
  stepName: string,
  projectRoot: string,
  settledTitle: string,
  prompt: string
) =>
  step(
    stepName,
    { returns: DoorNotifySchema },
    Effect.tryPromise(() => startConciergeThread(projectRoot, settledTitle, prompt))
  );

export function runInitStep(args: { payload: Payload; runId: string; slug: string }) {
  const { payload, runId, slug } = args;
  return step(
    'init',
    { returns: InitSchema },
    Effect.tryPromise(async () => {
      const projectRoot = (await runGit(payload.project, ['rev-parse', '--show-toplevel'])) || resolve(payload.project);
      const policyScript = findPolicyScript(projectRoot);
      const baseRef = payload.baseRef ?? (await resolveDefaultBaseRef(projectRoot));
      const shortRun = runId.replace(/[^a-zA-Z0-9]/g, '').slice(-6) || 'run';
      const branch = payload.branch ?? `pandora/${slug}-${shortRun}`;
      const runDir = resolve(payload.runDir ?? resolve(projectRoot, 'docs/plans/artifacts/pandora', `${slug}-${shortRun}`));
      const inboxFile = resolve(payload.inboxFile ?? resolve(projectRoot, 'docs/plans/artifacts/pandora-inbox.md'));
      mkdirSync(runDir, { recursive: true });
      mkdirSync(dirname(inboxFile), { recursive: true });

      const contextNotes =
        payload.contextFile && existsSync(payload.contextFile) ? readFileSync(payload.contextFile, 'utf-8').trim() : '';
      const parsedPolicy = await runPolicyJson<{ doors?: Record<string, string> }>(policyScript, [
        'resolve',
        ...policyDoorArgs(payload),
      ]);
      const policyTable = Object.entries(parsedPolicy.doors ?? {}).map(([k, v]) => `- ${k}: ${v}`).join('\n');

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

      const cleanList = (arr?: ReadonlyArray<string>) => [...(arr ?? [])].map((s) => s.trim()).filter(Boolean);
      const peers = cleanList(payload.peers);
      const consumers = cleanList(payload.consumers);
      const outOfScope = cleanList(payload.outOfScope);

      const modeInputPath = resolve(runDir, 'mode-input.json');
      writeFileSync(
        modeInputPath,
        `${JSON.stringify({ mode: payload.mode ?? 'auto', goal: payload.goal, scoreCmd: scoreCmd ?? '', peers, consumers }, null, 2)}\n`
      );
      const parsedMode = await runPolicyJson<{ mode: 'metric' | 'converge'; reason: string }>(policyScript, [
        'infer-mode',
        '--input-file',
        modeInputPath,
      ]);
      const parsedVision = await runPolicyJson<{ source: string | null; digest: string }>(policyScript, [
        'vision-digest',
        '--project',
        projectRoot,
        ...(payload.visionFile ? ['--vision-file', payload.visionFile] : []),
      ]);
      const maxNetProdLoc = payload.maxNetProdLoc ?? (parsedMode.mode === 'converge' ? 1500 : 800);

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
            `- Peers: ${peers.join(', ') || '(Scout discovers)'}`,
            `- Consumers: ${consumers.join(', ') || '(Scout audits)'}`,
            `- Out of scope / blocked: ${outOfScope.join('; ') || '(none)'}`,
            '',
            '## Known Context & Dead Ends',
            contextNotes || '(none)',
            '',
            '## Gap Ledger',
            '- (populated by Scout r1)',
            '',
            '## Landed Wins',
            '(none yet)',
          ].join('\n')
        );
      }

      return {
        projectRoot, slug, baseRef, branch, runDir, inboxFile, policyScript, policyTable,
        contextNotes, baselineMeasure, resolvedMode: parsedMode.mode, modeReason: parsedMode.reason,
        visionSource: parsedVision.source, visionDigest: parsedVision.digest,
        peers, consumers, outOfScope, maxNetProdLoc,
      };
    })
  );
}

export function runLaunchProposalGate(args: {
  init: InitData;
  payload: Payload;
  runId: string;
  activeGoal: string;
  activeMode: 'metric' | 'converge';
  activeContextNotes: string;
  peers: string[];
  consumers: string[];
  outOfScope: string[];
  scoreCmd: string | undefined;
  fastScoreCmd: string;
  maxRounds: number;
  maxNetProdLoc: number;
}) {
  return Effect.gen(function* () {
    const { init, payload, peers, consumers, outOfScope } = args;
    let { activeMode, activeGoal, activeContextNotes, maxRounds } = args;

    const proposalCard = yield* step(
      'format-launch-proposal',
      { returns: Schema.String },
      Effect.tryPromise(async () => {
        const proposalInputPath = resolve(init.runDir, 'proposal-input.json');
        writeFileSync(
          proposalInputPath,
          `${JSON.stringify(
            {
              slug: init.slug, goal: activeGoal, resolvedMode: activeMode, modeReason: init.modeReason ?? '',
              preset: payload.preset ?? 'pre-launch', policyTable: init.policyTable, peers, consumers,
              scoreCmd: args.scoreCmd ?? '', fastScoreCmd: args.fastScoreCmd, outOfScope,
              maxRounds, maxNetProdLoc: args.maxNetProdLoc, visionSource: init.visionSource ?? null,
            },
            null,
            2
          )}\n`
        );
        const parsed = await runPolicyJson<{ proposal?: string }>(init.policyScript, [
          'format-proposal',
          '--input-file',
          proposalInputPath,
        ]);
        return parsed.proposal ?? activeGoal;
      })
    );

    const settledTitle = `proposal: ${init.slug}`;
    const proposalNotify = yield* startConciergeStep(
      'notify-launch-proposal',
      init.projectRoot,
      settledTitle,
      buildLaunchProposalConciergePrompt({
        slug: init.slug,
        proposalMarkdown: proposalCard,
        runId: args.runId,
        settledTitle,
      })
    );

    const proposalAnswer = yield* ask('launch-proposal', {
      kind: 'launch-proposal',
      title: `Pandora launch proposal: ${init.slug} (${activeMode})`,
      choices: [
        { value: 'approve', description: 'Approve proposal and start Pandora Round 1' },
        { value: 'stop', description: 'Cancel Pandora before Round 1 starts', requireReason: true },
      ],
      data: { slug: init.slug, mode: activeMode, proposal: proposalCard, notifyError: proposalNotify.error, notifyThreadId: proposalNotify.threadId },
      timeout: '7 days',
    });

    if (Option.isNone(proposalAnswer) || proposalAnswer.value.choice === 'stop') {
      return {
        kind: 'stop' as const,
        reason: `Launch proposal declined before Round 1: ${Option.isSome(proposalAnswer) ? (proposalAnswer.value.reason ?? 'owner cancelled') : 'timed out'}`,
      };
    }

    const ownerLaunchNote = proposalAnswer.value.reason?.trim();
    if (ownerLaunchNote) {
      const modeOverride = parseOwnerModeOverride(ownerLaunchNote);
      if (modeOverride) {
        activeMode = modeOverride;
        if (payload.maxRounds === undefined) {
          maxRounds = readMaxRoundsOverride(init.runDir, activeMode === 'converge' ? 6 : 8);
        }
      }
      for (const [key, arr] of [
        ['peers', peers],
        ['consumers', consumers],
        ['outOfScope|out-of-scope|scope-exclude', outOfScope],
      ] as Array<[string, string[]]>) {
        const override = parseListOverride(ownerLaunchNote, key);
        if (override) arr.splice(0, arr.length, ...override);
      }
      activeGoal = `${activeGoal}\n\nOwner launch refinement (must follow): ${ownerLaunchNote}`;
      activeContextNotes = activeContextNotes
        ? `${activeContextNotes}\n\nOwner launch refinement: ${ownerLaunchNote}`
        : `Owner launch refinement: ${ownerLaunchNote}`;
      yield* step(
        'record-launch-refinement',
        { returns: Schema.Void },
        Effect.sync(() =>
          appendRoadmapLines(init.runDir, '## Owner Launch Refinement', [
            `- Mode: \`${activeMode}\` | Peers: ${peers.join(', ') || '(default)'} | Consumers: ${consumers.join(', ') || '(default)'} | Note: ${ownerLaunchNote}`,
          ])
        )
      );
    }

    return { kind: 'ok' as const, activeMode, activeGoal, activeContextNotes, maxRounds };
  });
}

export const settleBuilderThreadStep = (args: {
  projectRoot: string;
  slug: string;
  stepName: string;
  threadId: string;
  newTitle: string;
  reason: string;
}) =>
  agent.try(args.stepName, {
    project: args.projectRoot,
    brief: `Call t3_thread_update with { threadId: "${args.threadId}", action: "rename", title: "${args.newTitle}" } so the finished Pandora Builder (${args.reason}) drops its 🔥 marker. Then call t3_thread_organize with { threadId: "${args.threadId}", action: "settle" }. Make no other tool calls and reply "done".`,
    model: resolveAntigravityModel(DEFAULT_LIGHT_MODEL),
    runtimeMode: 'full-access',
    title: `pandora-settle ${args.slug}`,
    timeout: '5 minutes',
  });

export function runBlindChallengerStep(args: {
  init: InitData;
  activeGoal: string;
  visionDigest: string;
  peers: ReadonlyArray<string>;
  consumers: ReadonlyArray<string>;
  outOfScope: ReadonlyArray<string>;
  challengerModel: ModelSpec;
  stepSuffix: string;
  round: number;
  inspectPath: string;
}) {
  return Effect.gen(function* () {
    const { init, stepSuffix, round, inspectPath } = args;
    const roadmap = yield* step(
      `read-roadmap-challenger-${stepSuffix}`,
      { returns: Schema.String },
      Effect.sync(() => readRoadmap(init.runDir))
    );
    const brief = buildBlindChallengerPrompt({
      goal: args.activeGoal, visionDigest: args.visionDigest, peers: args.peers,
      consumers: args.consumers, outOfScope: args.outOfScope, roadmap, round,
    });
    const models = [args.challengerModel, FALLBACK_CHALLENGER_MODEL, DEFAULT_XHIGH_MODEL];
    let result: typeof ChallengerSchema.Type | null = null;
    for (let mIdx = 0; mIdx < models.length; mIdx += 1) {
      const attempt = yield* agent.try(`challenger-${stepSuffix}-m${mIdx}`, {
        project: init.projectRoot,
        brief,
        model: resolveAntigravityModel(models[mIdx]),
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
        summary: 'Blind challenger failed across all configured providers; refusing to declare unverified convergence.',
        majorGaps: [] as Array<ChallengerGap>,
        remainingP2AndBlocked: [] as string[],
      };
    }
    const normalized = {
      ...result,
      verdict:
        result.verdict === 'converged' && result.majorGaps.length === 0
          ? ('converged' as const)
          : ('gaps_remain' as const),
    };
    yield* step(
      `save-challenger-${stepSuffix}`,
      { returns: Schema.Void },
      Effect.sync(() => {
        writeFileSync(resolve(init.runDir, `challenger-${stepSuffix}.json`), `${JSON.stringify(normalized, null, 2)}\n`);
        if (normalized.verdict === 'gaps_remain') {
          const bullets =
            normalized.majorGaps.length > 0
              ? normalized.majorGaps.map((g) => `- [${g.severity} ${g.layer}] ${g.summary} (${g.evidence}) -> ${g.fixDirection}`)
              : [`- [r${round}] Gaps remain: ${normalized.summary}`];
          appendRoadmapLines(init.runDir, `## Challenger Proven Gaps (r${round})`, bullets);
        } else {
          appendRoadmapLines(init.runDir, '## Convergence Verification', [`- [r${round}] Converged: ${normalized.summary}`]);
        }
      })
    );
    return normalized;
  });
}

export function handleTasteBatchOnConvergeStep(args: {
  init: InitData;
  runId: string;
  productTasteDenied: boolean;
  pendingTasteItems: ReadonlyArray<ScoutTasteItem>;
  askedTasteTitles: Set<string>;
  round: number;
  suffix: string;
  challengerSummary: string;
  onApprovedNote: (approvedNote: string) => void;
}) {
  return Effect.gen(function* () {
    const { init, round, suffix, challengerSummary } = args;
    if (args.productTasteDenied) return { continueWithNote: null as string | null };
    const unasked = args.pendingTasteItems.filter((item) => !args.askedTasteTitles.has(item.title.toLowerCase()));
    if (unasked.length === 0) return { continueWithNote: null as string | null };
    for (const item of unasked) args.askedTasteTitles.add(item.title.toLowerCase());

    const waitName = `taste-batch-r${round}-${suffix}`;
    const settledTitle = `taste: ${init.slug}`;
    yield* startConciergeStep(
      `notify-${waitName}`,
      init.projectRoot,
      settledTitle,
      buildTasteBatchConciergePrompt({
        slug: init.slug,
        round,
        items: unasked,
        challengerSummary,
        runId: args.runId,
        waitName,
        settledTitle,
      })
    );

    const tasteAnswer = yield* ask(waitName, {
      kind: 'taste-batch',
      title: `Pandora converged on P0/P1 (${init.slug}): review ${unasked.length} optional taste bet(s)`,
      choices: [
        { value: 'done', description: 'Finish converged and drop remaining optional taste bets' },
        { value: 'continue', description: 'Approve specific taste bets to build in the next round', requireReason: true },
      ],
      data: { slug: init.slug, items: unasked, summary: challengerSummary },
      timeout: '7 days',
    });

    if (Option.isSome(tasteAnswer) && tasteAnswer.value.choice === 'continue' && tasteAnswer.value.reason?.trim()) {
      const approvedNote = tasteAnswer.value.reason.trim();
      args.onApprovedNote(approvedNote);
      yield* step(
        `record-${waitName}`,
        { returns: Schema.Void },
        Effect.sync(() => appendRoadmapLines(init.runDir, '## Owner Approved Taste Bets', [`- [r${round}] ${approvedNote}`]))
      );
      return { continueWithNote: approvedNote };
    }
    return { continueWithNote: null as string | null };
  });
}

export const waitInflightExecStep = (args: { round: number; policyScript: string; threadId: string }) =>
  step(
    `wait-inflight-exec-r${args.round}`,
    { returns: Schema.Void },
    Effect.tryPromise(async () => {
      const res = await execAsync('node', [args.policyScript, 'wait-thread', '--threads', args.threadId]);
      if (res.exitCode !== 0) {
        throw new Error(`wait-thread failed (exit ${res.exitCode}): ${res.stderr || res.stdout}`);
      }
    })
  );

export const waitInflightConfessStep = (args: { round: number; policyScript: string; threadId: string }) =>
  step(
    `wait-inflight-confess-r${args.round}`,
    { returns: Schema.String },
    Effect.tryPromise(() => waitThreadAndReadReply(args.policyScript, args.threadId))
  );

export const enforceVerdictStep = (args: {
  round: number;
  attempt: number;
  runDir: string;
  policyScript: string;
  payload: Payload;
  verdict: Verdict;
  approveProductTaste: boolean;
}) =>
  step(
    `enforce-r${args.round}-a${args.attempt}`,
    { returns: EnforceResultSchema },
    Effect.tryPromise(async () => {
      const verdictPath = resolve(args.runDir, `verdict-r${args.round}-a${args.attempt}.json`);
      writeFileSync(verdictPath, `${JSON.stringify(args.verdict, null, 2)}\n`);
      const parsed = await runPolicyJson<{
        verdict?: { action?: string; humanDecisionSummary?: string | null };
        needsHumanAsk?: string[];
        blockedByDeny?: string[];
      }>(
        args.policyScript,
        [
          'enforce',
          '--verdict-file',
          verdictPath,
          ...policyDoorArgs(args.payload),
          ...(args.approveProductTaste ? ['--approve-door', 'productTaste'] : []),
        ],
        [0, 2]
      );
      return {
        action: parsed.verdict?.action ?? args.verdict.action,
        askDoors: parsed.needsHumanAsk ?? [],
        denyDoors: parsed.blockedByDeny ?? [],
        reason: parsed.verdict?.humanDecisionSummary ?? null,
      };
    })
  );
