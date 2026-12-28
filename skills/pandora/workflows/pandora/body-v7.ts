import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Payload } from './schemas.ts';
import {
  DiffSchema,
  MeasureSchema,
  RoundStartSchema,
  RoundSummarySchema,
  WorkerMetaSchema,
} from './schemas.ts';
import {
  DEFAULT_CHALLENGER_MODEL,
  DEFAULT_WORKER_MODEL,
  DEFAULT_XHIGH_MODEL,
  execAsync,
  readMaxRoundsOverride,
  readStopAfterRound,
  resolveDiffRange,
  resolveWorktreeByBranch,
  runGit,
  runShell,
  slugify,
  truncateTail,
} from './runtime.ts';
import {
  runInitStep,
  runLaunchProposalGate,
  runScoredShellStep,
} from './shared-steps.ts';
import type { PandoraContext, PandoraState } from './body-v7-milestone.ts';
import { createMilestoneHelpers } from './body-v7-milestone.ts';
import { runConfessPhase } from './body-v7-confess.ts';

const { step, agent, stop, title, tags } = T3;

export function makePandoraBody() {
  return Effect.fn(function* (payload: Payload, run: { readonly id: string }) {
    const slug = payload.slug ?? slugify(payload.goal);
    yield* title(`🔥 Pandora: ${slug}`);
    yield* tags(['pandora', slug]);

    const init = yield* runInitStep({ payload, runId: run.id, slug });

    const scoreCmd = payload.scoreCmd ?? payload.measureCmd;
    const fastScoreCmd = payload.fastScoreCmd ?? scoreCmd;
    const localCheckCmd = payload.localCheckCmd ?? '';
    const verifyCmd = payload.verifyCmd ?? localCheckCmd;
    const attachedBuilderThreadId = payload.builderThreadId ?? payload.workerThreadId;
    const startRound = payload.startRound ?? 1;
    const initialMode: 'metric' | 'converge' = init.resolvedMode ?? 'converge';
    const peers = [...(init.peers ?? [])];
    const consumers = [...(init.consumers ?? [])];
    const outOfScope = [...(init.outOfScope ?? [])];
    const initialMaxNetProdLoc = init.maxNetProdLoc ?? (initialMode === 'converge' ? 1500 : 800);
    const initialMaxRounds = readMaxRoundsOverride(
      init.runDir,
      payload.maxRounds ?? (initialMode === 'converge' ? 6 : 8)
    );
    const attachPhase = payload.attachPhase ?? 'fresh';

    if (attachPhase !== 'fresh' && !attachedBuilderThreadId) {
      return yield* stop(
        `Invalid Pandora payload: attachPhase "${attachPhase}" requires builderThreadId.`
      );
    }

    const ctx: PandoraContext = {
      payload,
      runId: run.id,
      init,
      scoreCmd,
      fastScoreCmd,
      localCheckCmd,
      verifyCmd,
      publicApiAllowed: /\bpublicApiBreak:\s*allow\b/i.test(init.policyTable),
      checkpointEvery: payload.checkpointEvery ?? 0,
      attachedBuilderThreadId,
      workerModel: payload.builderModel ?? payload.workerModel ?? DEFAULT_WORKER_MODEL,
      founderModel: payload.founderModel ?? DEFAULT_XHIGH_MODEL,
      scoutModel: payload.scoutModel ?? DEFAULT_XHIGH_MODEL,
      auditorModel: payload.reviewerModel ?? payload.auditorModel ?? DEFAULT_XHIGH_MODEL,
      challengerModel: payload.challengerModel ?? DEFAULT_CHALLENGER_MODEL,
      startRound,
      visionDigest: init.visionDigest ?? '',
      peers,
      consumers,
      outOfScope,
      maxRejections: payload.maxRejections ?? 2,
      attachPhase,
      runAudit: payload.review ?? payload.audit ?? true,
      runScout: payload.scout ?? true,
      scouts: Math.max(0, Math.trunc(payload.scouts ?? 20)),
      productTasteDenied: /\bproductTaste:\s*deny\b/i.test(init.policyTable),
    };

    const state: PandoraState = {
      activeMode: initialMode,
      activeGoal: payload.goal,
      activeContextNotes: init.contextNotes,
      maxRounds: initialMaxRounds,
      workerThread: attachedBuilderThreadId ? { threadId: attachedBuilderThreadId } : undefined,
      worktreePath: payload.worktreePath || init.projectRoot,
      currentBranch: init.branch,
      branchBaseSha: payload.worktreePath ? '' : (payload.initialPrevHeadSha ?? ''),
      prevHeadSha: payload.initialPrevHeadSha ?? '',
      lastFastScoredSha: payload.initialPrevHeadSha ?? '',
      lastFullScoredSha: '',
      lastDiffStat: '',
      lastCommitMsg: '',
      lastRoundElapsedMinutes: null,
      measureSummary: init.baselineMeasure,
      landedCuts: [],
      roundsSinceLand: 0,
      roundsOnCurrentThread: 0,
      consecutiveStallRounds: 0,
      tasteRolloverBumps: 0,
      lastChallengerGaps: [],
      approvedTasteForRound: null,
      pendingTasteItems: [],
      askedTasteTitles: new Set<string>(),
      metaResolved: Boolean(payload.worktreePath),
    };

    if (!payload.preApproved) {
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
        fastScoreCmd: fastScoreCmd ?? '',
        maxRounds: state.maxRounds,
        maxNetProdLoc: initialMaxNetProdLoc,
      });
      if (proposalRes.kind === 'stop') return yield* stop(proposalRes.reason);
      state.activeMode = proposalRes.activeMode;
      state.activeGoal = proposalRes.activeGoal;
      state.activeContextNotes = proposalRes.activeContextNotes;
      state.maxRounds = proposalRes.maxRounds;
    }

    if (fastScoreCmd && state.measureSummary === '__DEFERRED_BASELINE_SCORE__') {
      const baseline = yield* runScoredShellStep('score-baseline', fastScoreCmd, init.projectRoot);
      state.measureSummary = baseline.output;
    }

    const resolveWorkerMeta = (stepName: string) =>
      step(
        stepName,
        { returns: WorkerMetaSchema },
        Effect.tryPromise(async () => {
          let wt: string | null = null;
          let br = state.currentBranch;
          if (state.workerThread) {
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
          const resolvedWt = wt || (await resolveWorktreeByBranch(init.projectRoot, br)) || init.projectRoot;
          const sha = await runGit(resolvedWt, ['rev-parse', 'HEAD']);
          return { worktreePath: resolvedWt, branch: br, headSha: sha };
        })
      );

    const helpers = createMilestoneHelpers(ctx, state, resolveWorkerMeta);

    for (let round = startRound; round <= state.maxRounds; round += 1) {
      const inspectWorktreePath = state.worktreePath || init.projectRoot;
      const roundStart = yield* step(
        `round-start-r${round}`,
        { returns: RoundStartSchema },
        Effect.sync(() => ({ startedAtMs: Date.now() }))
      );
      const isAttachWaitExec =
        round === startRound && attachPhase === 'wait_exec' && Boolean(state.workerThread);
      const isAttachWaitConfess =
        round === startRound && attachPhase === 'wait_confess' && Boolean(state.workerThread);

      const confessRes = yield* runConfessPhase({
        ctx,
        state,
        helpers,
        round,
        inspectWorktreePath,
        isAttachWaitExec,
        isAttachWaitConfess,
      });

      if (confessRes.kind === 'stop') return yield* stop(confessRes.reason);
      if (confessRes.kind === 'return') return confessRes.value;
      if (confessRes.kind === 'continue') continue;

      const approvedVerdict = confessRes.kind === 'execute' ? confessRes.approvedVerdict : null;
      const roundScout = confessRes.roundScout;

      if (confessRes.kind === 'execute' && approvedVerdict) {
        const innerVerifyLine = localCheckCmd
          ? `Run fast local checks (\`${localCheckCmd}\`) and commit cleanly to this persistent branch (\`${state.currentBranch}\`). Do NOT push or land to \`${init.baseRef}\` yet.`
          : `Run fast targeted unit/invariant tests for the touched subsystem and commit cleanly to this persistent branch (\`${state.currentBranch}\`). Do NOT push or land to \`${init.baseRef}\` yet; full 3-model review and landing run once at milestone/exit.`;

        yield* agent(`worker-r${round}-exec`, {
          thread: state.workerThread!,
          brief: [
            approvedVerdict.founderMessage,
            '',
            innerVerifyLine,
            'ANTI-REVERT LAW: Fix real correctness bugs forward on this branch. NEVER revert the core architectural or performance win to dodge an edge-case test failure; drop a cut only if it fails to move the target metric or close the gap.',
            'Work directly with synchronous/native tools so your turn ends only after local checks pass and the commit is on this branch.',
          ].join('\n'),
          timeout: '4 hours',
        });

        if (state.workerThread) {
          const dirtyCheck = yield* step(
            `dirty-check-r${round}`,
            { returns: Schema.Struct({ needsCommitNudge: Schema.Boolean }) },
            Effect.tryPromise(async () => {
              const headSha = await runGit(state.worktreePath, ['rev-parse', 'HEAD']);
              if (headSha && headSha !== state.prevHeadSha) return { needsCommitNudge: false };
              const porcelain = await runGit(state.worktreePath, ['status', '--porcelain']);
              return { needsCommitNudge: porcelain.trim().length > 0 };
            })
          );
          if (dirtyCheck.needsCommitNudge) {
            yield* agent(`worker-r${round}-commit-nudge`, {
              thread: state.workerThread,
              brief: `Your last turn paused with uncommitted edits on \`${state.currentBranch}\`. Finish fast local verification and commit your r${round} changes cleanly to this branch now (do NOT push or land to \`${init.baseRef}\`).`,
              timeout: '2 hours',
            });
          }

          if (verifyCmd) {
            const verifyRes = yield* step(
              `verify-r${round}`,
              { returns: MeasureSchema },
              Effect.tryPromise(() => runShell(verifyCmd, state.worktreePath))
            );
            if (verifyRes.exitCode !== 0) {
              yield* agent(`worker-r${round}-verify-fix`, {
                thread: state.workerThread,
                brief: [
                  `Your r${round} build/behavior gate failed (\`${verifyCmd}\`, exit ${verifyRes.exitCode}):`,
                  '```',
                  truncateTail(verifyRes.output, 4000),
                  '```',
                  `Fix these build or UX/behavior failures FORWARD on \`${state.currentBranch}\` without reverting your architectural cut, re-run \`${verifyCmd}\` until exit 0, and commit cleanly to this branch (do NOT push or land to \`${init.baseRef}\`).`,
                ].join('\n'),
                timeout: '2 hours',
              });
            }
          }
        }
      }

      state.roundsOnCurrentThread += 1;

      const diff = yield* step(
        `diff-r${round}`,
        { returns: DiffSchema },
        Effect.tryPromise(async () => {
          const headSha = await runGit(state.worktreePath, ['rev-parse', 'HEAD']);
          const committed = Boolean(headSha && headSha !== state.prevHeadSha);
          const commitMsg = headSha
            ? await runGit(state.worktreePath, ['log', '-1', '--format=%s'])
            : '';
          const diffRange = await resolveDiffRange(state.worktreePath, state.prevHeadSha, headSha);
          const diffStat = committed ? await runGit(state.worktreePath, ['diff', '--stat', diffRange]) : '';
          const patchPath = resolve(init.runDir, `round-${round}.patch`);
          writeFileSync(patchPath, committed ? await runGit(state.worktreePath, ['diff', diffRange]) : '');
          return { headSha, commitMsg, diffStat, patchPath, landed: committed };
        })
      );

      if (fastScoreCmd && diff.landed) {
        const measured = yield* runScoredShellStep(`score-r${round}`, fastScoreCmd, state.worktreePath);
        state.measureSummary = measured.output;
        state.lastFastScoredSha = diff.headSha;
        if (fastScoreCmd === scoreCmd) state.lastFullScoredSha = diff.headSha;
        yield* step(
          `save-inner-score-r${round}`,
          { returns: Schema.Void },
          Effect.sync(() => {
            writeFileSync(resolve(init.runDir, `score-r${round}.log`), `${state.measureSummary}\n`);
          })
        );
      }

      if (diff.landed) {
        state.roundsSinceLand += 1;
        state.approvedTasteForRound = null;
        if (state.lastChallengerGaps.length <= 1) state.lastChallengerGaps = [];
        state.consecutiveStallRounds = roundScout?.plateauAlert ? state.consecutiveStallRounds + 1 : 0;

        const summary = yield* step(
          `round-summary-r${round}`,
          { returns: RoundSummarySchema },
          Effect.sync(() => ({
            fullDiffStat: diff.diffStat,
            elapsedMinutes: Math.max(1, Math.round((Date.now() - roundStart.startedAtMs) / 60000)),
          }))
        );
        state.lastDiffStat = summary.fullDiffStat;
        state.lastRoundElapsedMinutes = summary.elapsedMinutes;
        state.prevHeadSha = diff.headSha;
        state.lastCommitMsg = diff.commitMsg;

        state.maxRounds = readMaxRoundsOverride(init.runDir, state.maxRounds);
        const shouldCheckpointLand =
          Boolean(approvedVerdict?.checkpointLand) ||
          (ctx.checkpointEvery > 0 && state.roundsSinceLand >= ctx.checkpointEvery);

        if (shouldCheckpointLand && round < state.maxRounds) {
          yield* helpers.runMilestoneQualityGate({
            tag: `m-r${round}`,
            round,
            isExitAttempt: false,
            forceLandOnGaps: false,
          });
        }
      } else {
        state.consecutiveStallRounds += 1;
      }

      state.maxRounds = readMaxRoundsOverride(init.runDir, state.maxRounds);

      const stopSignal = yield* step(
        `check-stop-after-round-r${round}`,
        { returns: Schema.Struct({ stop: Schema.Boolean, targetRound: Schema.NullOr(Schema.Number) }) },
        Effect.sync(() => readStopAfterRound(init.runDir))
      );
      if (stopSignal.stop && (stopSignal.targetRound === null || round >= stopSignal.targetRound)) {
        yield* helpers.runMilestoneQualityGate({
          tag: `stop-r${round}`,
          round,
          isExitAttempt: true,
          forceLandOnGaps: true,
        });
        yield* helpers.closeoutAndPrune('stopped_by_owner');
        return { status: 'stopped_by_owner', rounds: round, landedCuts: state.landedCuts };
      }
    }

    yield* helpers.runMilestoneQualityGate({
      tag: `final-r${state.maxRounds}`,
      round: state.maxRounds,
      isExitAttempt: true,
      forceLandOnGaps: true,
    });
    yield* helpers.closeoutAndPrune('max_rounds_reached');
    return { status: 'max_rounds_reached', rounds: state.maxRounds, landedCuts: state.landedCuts };
  });
}
