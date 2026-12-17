import { existsSync } from 'node:fs';
import type { Payload } from './schemas.ts';
import {
  MeasureSchema,
  RoundStartSchema,
  WorkerMetaSchema,
} from './schemas.ts';
import {
  DEFAULT_CHALLENGER_MODEL,
  DEFAULT_LIGHT_MODEL,
  DEFAULT_WORKER_MODEL,
  DEFAULT_XHIGH_MODEL,
  buildAntiBloatBanner,
  checkLanded,
  execAsync,
  readMaxRoundsOverride,
  resolveAntigravityModel,
  resolveWorktreeByBranch,
  runGit,
  runShell,
  slugify,
} from './runtime.ts';
import {
  handleTasteBatchOnConvergeStep,
  runBlindChallengerStep,
  runInitStep,
  runLaunchProposalGate,
  settleBuilderThreadStep,
} from './shared-steps.ts';
import type { V6Context, V6Helpers, V6State } from './body-v6-confess.ts';
import { runV6ConfessPhase } from './body-v6-confess.ts';
import { runV6PostExecPhase } from './body-v6-post.ts';

const { step, agent, stop, title, tags, within } = T3;

export function makePandoraBody(version: 1 | 2 | 3 | 4 | 5 | 6) {
  const isV2 = version >= 2;
  const isV3 = version >= 3;
  const isV4 = version >= 4;
  const isV5 = version >= 5;
  const isV6 = version >= 6;
  return Effect.fn(function* (payload: Payload, run: { readonly id: string }) {
    const slug = payload.slug ?? slugify(payload.goal);
    yield* title(`🔥 Pandora: ${slug}`);
    yield* tags(['pandora', slug]);

    const init = yield* runInitStep({
      payload,
      runId: run.id,
      slug,
      isV2,
      isV6,
      isV7Plus: false,
    });

    const scoreCmd = payload.scoreCmd ?? payload.measureCmd;
    const attachedBuilderThreadId = payload.builderThreadId ?? payload.workerThreadId;
    const workerModel = payload.builderModel ?? payload.workerModel ?? DEFAULT_WORKER_MODEL;
    const founderModel = payload.founderModel ?? DEFAULT_XHIGH_MODEL;
    const scoutModel = payload.scoutModel ?? DEFAULT_XHIGH_MODEL;
    const auditorModel = payload.reviewerModel ?? payload.auditorModel ?? DEFAULT_XHIGH_MODEL;
    const challengerModel = payload.challengerModel ?? DEFAULT_CHALLENGER_MODEL;
    const startRound = payload.startRound ?? 1;
    const initialMode: 'metric' | 'converge' = isV6
      ? (init.resolvedMode ?? 'converge')
      : 'metric';
    const visionDigest = isV6 ? (init.visionDigest ?? '') : '';
    const peers = isV6 ? [...(init.peers ?? [])] : [];
    const consumers = isV6 ? [...(init.consumers ?? [])] : [];
    const outOfScope = isV6 ? [...(init.outOfScope ?? [])] : [];
    const initialMaxNetProdLoc = isV6
      ? (init.maxNetProdLoc ?? (initialMode === 'converge' ? 1500 : 800))
      : 0;
    const initialMaxRounds = readMaxRoundsOverride(
      init.runDir,
      payload.maxRounds ?? (isV6 ? (initialMode === 'converge' ? 4 : 6) : 6)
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

    const ctx: V6Context = {
      version,
      isV2,
      isV3,
      isV4,
      isV5,
      isV6,
      payload,
      runId: run.id,
      init,
      scoreCmd,
      attachedBuilderThreadId,
      workerModel,
      founderModel,
      scoutModel,
      auditorModel,
      challengerModel,
      startRound,
      visionDigest,
      peers,
      consumers,
      outOfScope,
      maxRejections,
      attachPhase,
      runAudit,
      runScout,
      productTasteDenied: /\bproductTaste:\s*deny\b/i.test(init.policyTable),
    };

    const state: V6State = {
      activeMode: initialMode,
      activeGoal: payload.goal,
      activeContextNotes: init.contextNotes,
      maxNetProdLoc: initialMaxNetProdLoc,
      maxRounds: initialMaxRounds,
      workerThread: attachedBuilderThreadId ? { threadId: attachedBuilderThreadId } : undefined,
      worktreePath: init.projectRoot,
      currentBranch: init.branch,
      reuseExistingWorktree: false,
      prevHeadSha: payload.initialPrevHeadSha ?? '',
      lastDiffStat: '',
      lastCommitMsg: '',
      lastRoundElapsedMinutes: null,
      measureSummary: init.baselineMeasure,
      landedCuts: [],
      cumulativeNetProdLoc: 0,
      trackedCeilingFiles: [],
      zeroProgressRounds: 0,
      tasteRolloverBumps: 0,
      lastChallengerGaps: [],
      approvedTasteForRound: null,
      pendingTasteItems: [],
      askedTasteTitles: new Set<string>(),
      pendingPrune: null,
      metaResolved: false,
    };

    if (isV6 && !payload.preApproved) {
      const proposalRes = yield* runLaunchProposalGate({
        init,
        payload,
        runId: run.id,
        activeGoal: state.activeGoal,
        activeMode: state.activeMode,
        activeContextNotes: state.activeContextNotes,
        peers,
        consumers,
        outOfScope,
        scoreCmd,
        maxRounds: state.maxRounds,
        maxNetProdLoc: state.maxNetProdLoc,
        convergeDefaultRounds: 4,
        metricDefaultRounds: 6,
        updateMaxNetProdLocOnModeOverride: true,
      });
      if (proposalRes.kind === 'stop') {
        return yield* stop(proposalRes.reason);
      }
      state.activeMode = proposalRes.activeMode;
      state.activeGoal = proposalRes.activeGoal;
      state.activeContextNotes = proposalRes.activeContextNotes;
      state.maxRounds = proposalRes.maxRounds;
      state.maxNetProdLoc = proposalRes.maxNetProdLoc;
    }

    if (isV2 && scoreCmd && state.measureSummary === '__DEFERRED_BASELINE_SCORE__') {
      const baseline = yield* within(
        'pandora-score',
        { limit: 1 },
        step(
          'score-baseline',
          { returns: MeasureSchema },
          Effect.tryPromise(() => runShell(scoreCmd, init.projectRoot))
        )
      );
      state.measureSummary = baseline.output;
    }

    const resolveWorkerMeta = (stepName: string) =>
      step(
        stepName,
        { returns: WorkerMetaSchema },
        Effect.tryPromise(async () => {
          let wt: string | null = null;
          let br = state.currentBranch;
          if ((isV5 && state.workerThread) || attachedBuilderThreadId) {
            const res = await execAsync('t3', [
              'thread',
              'show',
              '--json',
              '--messages',
              '1',
              state.workerThread!.threadId,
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
          if (!wt && state.workerThread) {
            const res = await execAsync('t3', [
              'thread',
              'show',
              '--json',
              '--messages',
              '1',
              state.workerThread.threadId,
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
      isV4 && state.landedCuts.length > 0 && (state.workerThread || isV5)
        ? state.workerThread
          ? agent.try('closeout-clip-and-notify', {
              thread: state.workerThread,
              brief: [
                `Pandora run "${init.slug}" finished (${reason}) with ${state.landedCuts.length} landed cut(s).`,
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
                `Pandora run "${init.slug}" finished (${reason}) with ${state.landedCuts.length} landed cut(s).`,
                `Landed cuts:\n${state.landedCuts.join('\n')}`,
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

    const settleBuilderThread = (
      stepName: string,
      threadId: string,
      newTitle: string,
      reason: string
    ) =>
      settleBuilderThreadStep({
        projectRoot: init.projectRoot,
        slug: init.slug,
        stepName,
        threadId,
        newTitle,
        reason,
      });

    const prunePendingWorktree = (stepName: string) =>
      isV6 && state.pendingPrune
        ? Effect.gen(function* () {
            const target = state.pendingPrune!;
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
                if (!currentHead) return { pruned: false };
                const dirty = await runGit(target.worktreePath, ['status', '--porcelain']);
                if (dirty) return { pruned: false };
                const branchTip = target.branch
                  ? await runGit(init.projectRoot, [
                      'rev-parse',
                      '--verify',
                      `refs/heads/${target.branch}`,
                    ])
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
                if (!headLanded || !branchLanded) return { pruned: false };
                const removeRes = await execAsync(
                  'git',
                  ['worktree', 'remove', target.worktreePath],
                  { cwd: init.projectRoot }
                );
                if (removeRes.exitCode !== 0) return { pruned: false };
                if (target.branch && target.branch !== 'main' && target.branch !== 'next') {
                  await execAsync('git', ['branch', '-d', target.branch], {
                    cwd: init.projectRoot,
                  });
                }
                return { pruned: true };
              })
            );
            if (pruneRes.pruned) {
              state.pendingPrune = null;
              state.worktreePath = init.projectRoot;
              state.reuseExistingWorktree = false;
              state.metaResolved = false;
            } else {
              state.worktreePath = target.worktreePath;
              state.currentBranch = target.branch;
              state.reuseExistingWorktree = true;
              state.metaResolved = true;
            }
          })
        : Effect.void;

    const runBlindChallenger = (stepSuffix: string, round: number, inspectPath: string) =>
      runBlindChallengerStep({
        init,
        activeGoal: state.activeGoal,
        visionDigest,
        peers,
        consumers,
        outOfScope,
        cumulativeNetProdLoc: state.cumulativeNetProdLoc,
        maxNetProdLoc: state.maxNetProdLoc,
        challengerModel,
        stepSuffix,
        round,
        inspectPath,
        includeP2InRoadmap: true,
      });

    const handleTasteBatchOnConverge = (
      round: number,
      suffix: string,
      challengerSummary: string
    ) =>
      handleTasteBatchOnConvergeStep({
        init,
        runId: run.id,
        productTasteDenied: ctx.productTasteDenied,
        pendingTasteItems: state.pendingTasteItems,
        askedTasteTitles: state.askedTasteTitles,
        round,
        suffix,
        challengerSummary,
        onApprovedNote: (approvedNote) => {
          state.activeContextNotes = state.activeContextNotes
            ? `${state.activeContextNotes}\n\nOwner approved taste bets (r${round}): ${approvedNote}`
            : `Owner approved taste bets (r${round}): ${approvedNote}`;
        },
      });

    const finalizeBuilderTitle = (reason: string) =>
      isV3 &&
      (state.workerThread ||
        (isV5 && state.landedCuts.length > 0) ||
        (isV6 && Boolean(state.pendingPrune)))
        ? Effect.gen(function* () {
            yield* closeoutClipAndNotify(reason);
            if (state.workerThread) {
              if (isV5) {
                yield* settleBuilderThread(
                  'finalize-title',
                  state.workerThread.threadId,
                  `⚪ ${init.slug}`,
                  reason
                );
              } else {
                yield* agent.try('finalize-title', {
                  project: init.projectRoot,
                  brief: `Call t3_thread_update with { threadId: "${state.workerThread.threadId}", action: "rename", title: "⚪ ${init.slug}" } so the finished Pandora Builder (${reason}) drops its 🔥 marker and awaits Local CI settling. Make no other tool calls and reply "done".`,
                  model: resolveAntigravityModel(DEFAULT_LIGHT_MODEL),
                  runtimeMode: 'full-access',
                  title: `pandora-finalize ${init.slug}`,
                  timeout: '5 minutes',
                });
              }
            }
            yield* prunePendingWorktree('prune-pending-finalize');
          })
        : Effect.void;

    const helpers: V6Helpers = {
      resolveWorkerMeta,
      settleBuilderThread,
      prunePendingWorktree,
      runBlindChallenger,
      handleTasteBatchOnConverge,
      finalizeBuilderTitle,
    };

    for (let round = startRound; round <= state.maxRounds; round += 1) {
      const antiBloat = isV6
        ? buildAntiBloatBanner({
            cumulativeNetProdLoc: state.cumulativeNetProdLoc,
            maxNetProdLoc: state.maxNetProdLoc,
            nearCeilingFiles: state.trackedCeilingFiles,
          })
        : { triggered: false, banner: '' };
      const inspectWorktreePath =
        isV6 && state.pendingPrune ? state.pendingPrune.worktreePath : state.worktreePath;
      const roundStart = isV2
        ? yield* step(
            `round-start-r${round}`,
            { returns: RoundStartSchema },
            Effect.sync(() => ({ startedAtMs: Date.now() }))
          )
        : null;
      const isAttachWaitExec =
        round === startRound && attachPhase === 'wait_exec' && Boolean(state.workerThread);
      const isAttachWaitConfess =
        round === startRound && attachPhase === 'wait_confess' && Boolean(state.workerThread);

      const confessRes = yield* runV6ConfessPhase({
        ctx,
        state,
        helpers,
        round,
        antiBloat,
        inspectWorktreePath,
        isAttachWaitExec,
        isAttachWaitConfess,
      });

      if (confessRes.kind === 'stop') {
        return yield* stop(confessRes.reason);
      }
      if (confessRes.kind === 'return') {
        return confessRes.value;
      }
      if (confessRes.kind === 'continue') {
        continue;
      }

      const postReturn = yield* runV6PostExecPhase({
        ctx,
        state,
        helpers,
        round,
        antiBloat,
        roundStart,
        approvedVerdict: confessRes.kind === 'execute' ? confessRes.approvedVerdict : null,
        runWorkerExec: confessRes.kind === 'execute',
      });
      if (postReturn) {
        return postReturn;
      }
    }

    yield* finalizeBuilderTitle('max_rounds_reached');
    return {
      status: 'max_rounds_reached',
      rounds: state.maxRounds,
      landedCuts: state.landedCuts,
    };
  });
}
