import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type {
  ChallengerGap,
  InitData,
  ModelSpec,
  Payload,
  ScoutTasteItem,
  Verdict,
} from './schemas.ts';
import {
  ChallengerSchema,
  DoorNotifySchema,
  EnforceResultSchema,
  InitSchema,
} from './schemas.ts';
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
  runShell,
  startConciergeThread,
  truncateTail,
  writeRoadmap,
} from './runtime.ts';
import {
  buildBlindChallengerPrompt,
  buildLaunchProposalConciergePrompt,
  buildTasteBatchConciergePrompt,
} from './prompts-scout.ts';

const { step, agent, ask } = T3;

export function runInitStep(args: {
  payload: Payload;
  runId: string;
  slug: string;
  isV2: boolean;
  isV6: boolean;
  isV7Plus: boolean;
}) {
  const { payload, runId, slug, isV2, isV6, isV7Plus } = args;
  return step(
    'init',
    { returns: InitSchema },
    Effect.tryPromise(async () => {
      const projectRoot =
        (await runGit(payload.project, ['rev-parse', '--show-toplevel'])) ||
        resolve(payload.project);
      const policyScript = findPolicyScript(projectRoot);
      const baseRef = payload.baseRef ?? (await resolveDefaultBaseRef(projectRoot));
      const shortRun = runId.replace(/[^a-zA-Z0-9]/g, '').slice(-6) || 'run';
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
        const modeLine = isV7Plus
          ? `- Mode: \`${parsedMode.mode}\` (${parsedMode.reason}) | Persistent branch -> Milestone 3-Model Review & Land`
          : `- Mode: \`${parsedMode.mode}\` (${parsedMode.reason})`;
        writeRoadmap(
          runDir,
          [
            '# Pandora Roadmap',
            '',
            '## Goal',
            payload.goal,
            '',
            '## Mode & Boundaries',
            modeLine,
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
  fastScoreCmd?: string | undefined;
  maxRounds: number;
  maxNetProdLoc: number;
  convergeDefaultRounds: number;
  metricDefaultRounds: number;
  updateMaxNetProdLocOnModeOverride: boolean;
}) {
  return Effect.gen(function* () {
    const { init, payload, peers, consumers, outOfScope } = args;
    let activeMode = args.activeMode;
    let activeGoal = args.activeGoal;
    let activeContextNotes = args.activeContextNotes;
    let maxRounds = args.maxRounds;
    let maxNetProdLoc = args.maxNetProdLoc;

    const proposalCard = yield* step(
      'format-launch-proposal',
      { returns: Schema.String },
      Effect.tryPromise(async () => {
        const proposalInputPath = resolve(init.runDir, 'proposal-input.json');
        const proposalPayload: Record<string, unknown> = {
          slug: init.slug,
          goal: activeGoal,
          resolvedMode: activeMode,
          modeReason: init.modeReason ?? '',
          preset: payload.preset ?? 'pre-launch',
          policyTable: init.policyTable,
          peers,
          consumers,
          scoreCmd: args.scoreCmd ?? '',
          ...(args.fastScoreCmd !== undefined ? { fastScoreCmd: args.fastScoreCmd ?? '' } : {}),
          outOfScope,
          maxRounds,
          maxNetProdLoc,
          visionSource: init.visionSource ?? null,
        };
        writeFileSync(proposalInputPath, `${JSON.stringify(proposalPayload, null, 2)}\n`);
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
          runId: args.runId,
          settledTitle,
        });
        return startConciergeThread(init.projectRoot, settledTitle, prompt);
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
      return {
        kind: 'stop' as const,
        reason: `Launch proposal declined before Round 1: ${
          Option.isSome(proposalAnswer)
            ? (proposalAnswer.value.reason ?? 'owner cancelled')
            : 'timed out'
        }`,
      };
    }

    const ownerLaunchNote = proposalAnswer.value.reason?.trim();
    if (ownerLaunchNote) {
      const modeOverride = parseOwnerModeOverride(ownerLaunchNote);
      if (modeOverride) {
        activeMode = modeOverride;
        if (payload.maxRounds === undefined) {
          maxRounds = readMaxRoundsOverride(
            init.runDir,
            activeMode === 'converge' ? args.convergeDefaultRounds : args.metricDefaultRounds
          );
        }
        if (args.updateMaxNetProdLocOnModeOverride && payload.maxNetProdLoc === undefined) {
          maxNetProdLoc = activeMode === 'converge' ? 1500 : 800;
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

    return {
      kind: 'ok' as const,
      activeMode,
      activeGoal,
      activeContextNotes,
      maxRounds,
      maxNetProdLoc,
    };
  });
}

export function settleBuilderThreadStep(args: {
  projectRoot: string;
  slug: string;
  stepName: string;
  threadId: string;
  newTitle: string;
  reason: string;
}) {
  return agent.try(args.stepName, {
    project: args.projectRoot,
    brief: [
      `Call t3_thread_update with { threadId: "${args.threadId}", action: "rename", title: "${args.newTitle}" } so the finished Pandora Builder (${args.reason}) drops its 🔥 marker.`,
      `Then call t3_thread_organize with { threadId: "${args.threadId}", action: "settle" }.`,
      `Make no other tool calls and reply "done".`,
    ].join(' '),
    model: resolveAntigravityModel(DEFAULT_LIGHT_MODEL),
    runtimeMode: 'full-access',
    title: `pandora-settle ${args.slug}`,
    timeout: '5 minutes',
  });
}

export function runBlindChallengerStep(args: {
  init: InitData;
  activeGoal: string;
  visionDigest: string;
  peers: ReadonlyArray<string>;
  consumers: ReadonlyArray<string>;
  outOfScope: ReadonlyArray<string>;
  cumulativeNetProdLoc: number;
  maxNetProdLoc: number;
  challengerModel: ModelSpec;
  stepSuffix: string;
  round: number;
  inspectPath: string;
  includeP2InRoadmap: boolean;
}) {
  return Effect.gen(function* () {
    const { init, stepSuffix, round, inspectPath } = args;
    const roadmapForChallenger = yield* step(
      `read-roadmap-challenger-${stepSuffix}`,
      { returns: Schema.String },
      Effect.sync(() => readRoadmap(init.runDir))
    );
    const challengerBrief = buildBlindChallengerPrompt({
      goal: args.activeGoal,
      visionDigest: args.visionDigest,
      peers: args.peers,
      consumers: args.consumers,
      outOfScope: args.outOfScope,
      roadmap: roadmapForChallenger,
      cumulativeNetProdLoc: args.cumulativeNetProdLoc,
      maxNetProdLoc: args.maxNetProdLoc,
      round,
    });
    const modelsToTry = [args.challengerModel, FALLBACK_CHALLENGER_MODEL, DEFAULT_XHIGH_MODEL];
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
        majorGaps: [] as Array<ChallengerGap>,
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
              : [
                  args.includeP2InRoadmap
                    ? `- [r${round}] Gaps remain (unlisted): ${normalizedResult.summary}`
                    : `- [r${round}] Gaps remain: ${normalizedResult.summary}`,
                ];
          appendRoadmapLines(init.runDir, `## Challenger Proven Gaps (r${round})`, gapBullets);
        } else {
          appendRoadmapLines(init.runDir, '## Convergence Verification', [
            `- [r${round}] Converged: ${normalizedResult.summary}`,
            ...(args.includeP2InRoadmap && normalizedResult.remainingP2AndBlocked.length > 0
              ? [`- Remaining P2 / Blocked: ${normalizedResult.remainingP2AndBlocked.join('; ')}`]
              : []),
          ]);
        }
      })
    );
    return normalizedResult;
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
    if (args.productTasteDenied) {
      return { continueWithNote: null as string | null };
    }
    const unasked = args.pendingTasteItems.filter(
      (item) => !args.askedTasteTitles.has(item.title.toLowerCase())
    );
    if (unasked.length === 0) {
      return { continueWithNote: null as string | null };
    }
    for (const item of unasked) {
      args.askedTasteTitles.add(item.title.toLowerCase());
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
          runId: args.runId,
          waitName,
          settledTitle,
        });
        return startConciergeThread(init.projectRoot, settledTitle, prompt);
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
      args.onApprovedNote(approvedNote);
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
}

export function waitInflightExecStep(args: {
  round: number;
  policyScript: string;
  threadId: string;
}) {
  return step(
    `wait-inflight-exec-r${args.round}`,
    { returns: Schema.Void },
    Effect.tryPromise(async () => {
      const res = await execAsync('node', [
        args.policyScript,
        'wait-thread',
        '--threads',
        args.threadId,
      ]);
      if (res.exitCode !== 0) {
        throw new Error(
          `wait-thread failed (exit ${res.exitCode}): ${res.stderr || res.stdout}`
        );
      }
    })
  );
}

export function waitInflightConfessStep(args: {
  round: number;
  policyScript: string;
  threadId: string;
  strictShowExit: boolean;
}) {
  return step(
    `wait-inflight-confess-r${args.round}`,
    { returns: Schema.String },
    Effect.tryPromise(async () => {
      const waitRes = await execAsync('node', [
        args.policyScript,
        'wait-thread',
        '--threads',
        args.threadId,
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
        args.threadId,
      ]);
      if (args.strictShowExit && showRes.exitCode !== 0) {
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
}

export function enforceVerdictStep(args: {
  round: number;
  attempt: number;
  runDir: string;
  policyScript: string;
  payload: Payload;
  verdict: Verdict;
  approveProductTaste: boolean;
}) {
  return step(
    `enforce-r${args.round}-a${args.attempt}`,
    { returns: EnforceResultSchema },
    Effect.tryPromise(async () => {
      const verdictPath = resolve(
        args.runDir,
        `verdict-r${args.round}-a${args.attempt}.json`
      );
      writeFileSync(verdictPath, `${JSON.stringify(args.verdict, null, 2)}\n`);
      const enforceArgs = [
        args.policyScript,
        'enforce',
        '--verdict-file',
        verdictPath,
        ...policyDoorArgs(args.payload),
      ];
      if (args.approveProductTaste) {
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
        action: parsed.verdict?.action ?? args.verdict.action,
        askDoors: parsed.needsHumanAsk ?? [],
        denyDoors: parsed.blockedByDeny ?? [],
        reason: parsed.verdict?.humanDecisionSummary ?? null,
      };
    })
  );
}
