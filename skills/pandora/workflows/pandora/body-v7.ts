import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { LocDelta, Payload } from './schemas.ts';
import {
  DiffSchema,
  LocDeltaSchema,
  MeasureSchema,
  RoundStartSchema,
  RoundSummarySchema,
  WorkerMetaSchema,
} from './schemas.ts';
import {
  DEFAULT_CHALLENGER_MODEL,
  DEFAULT_WORKER_MODEL,
  DEFAULT_XHIGH_MODEL,
  appendRoadmapLines,
  buildAntiBloatBanner,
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
import { runInitStep, runLaunchProposalGate } from './shared-steps.ts';
import type { V7Context, V7State } from './body-v7-milestone.ts';
import { createV7MilestoneHelpers } from './body-v7-milestone.ts';
import { runV7ConfessPhase } from './body-v7-confess.ts';

const { step, agent, stop, title, tags, within } = T3;

export function makePandoraV7Body(version: 7 | 8 | 9 | 10 = 7) {
  const isV8 = version >= 8;
  const isV9 = version >= 9;
  const isV10 = version >= 10;
  return Effect.fn(function* (payload: Payload, run: { readonly id: string }) {
    const slug = payload.slug ?? slugify(payload.goal);
    yield* title(`🔥 Pandora: ${slug}`);
    yield* tags(['pandora', slug]);

    const init = yield* runInitStep({
      payload,
      runId: run.id,
      slug,
      isV2: true,
      isV6: true,
      isV7Plus: true,
    });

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
    const initialMode: 'metric' | 'converge' = init.resolvedMode ?? 'converge';
    const visionDigest = init.visionDigest ?? '';
    const peers = [...(init.peers ?? [])];
    const consumers = [...(init.consumers ?? [])];
    const outOfScope = [...(init.outOfScope ?? [])];
    const initialMaxNetProdLoc = init.maxNetProdLoc ?? (initialMode === 'converge' ? 1500 : 800);
    const initialMaxRounds = readMaxRoundsOverride(
      init.runDir,
      payload.maxRounds ?? (initialMode === 'converge' ? 6 : 8)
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

    const ctx: V7Context = {
      version,
      isV8,
      isV9,
      isV10,
      payload,
      runId: run.id,
      init,
      scoreCmd,
      fastScoreCmd,
      localCheckCmd,
      verifyCmd,
      publicApiAllowed,
      checkpointEvery,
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

    const state: V7State = {
      activeMode: initialMode,
      activeGoal: payload.goal,
      activeContextNotes: init.contextNotes,
      maxNetProdLoc: initialMaxNetProdLoc,
      maxRounds: initialMaxRounds,
      workerThread: attachedBuilderThreadId ? { threadId: attachedBuilderThreadId } : undefined,
      worktreePath: isV8 && payload.worktreePath ? payload.worktreePath : init.projectRoot,
      currentBranch: init.branch,
      branchBaseSha: isV8 && payload.worktreePath ? '' : (payload.initialPrevHeadSha ?? ''),
      prevHeadSha: payload.initialPrevHeadSha ?? '',
      lastFastScoredSha: isV8 ? (payload.initialPrevHeadSha ?? '') : '',
      lastFullScoredSha: '',
      lastDiffStat: '',
      lastCommitMsg: '',
      lastRoundElapsedMinutes: null,
      measureSummary: init.baselineMeasure,
      landedCuts: [],
      cumulativeNetProdLoc: 0,
      trackedCeilingFiles: [],
      roundsSinceLand: 0,
      roundsOnCurrentThread: 0,
      consecutiveStallRounds: 0,
      tasteRolloverBumps: 0,
      lastChallengerGaps: [],
      approvedTasteForRound: null,
      pendingTasteItems: [],
      askedTasteTitles: new Set<string>(),
      metaResolved: Boolean(isV8 && payload.worktreePath),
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
        maxNetProdLoc: state.maxNetProdLoc,
        convergeDefaultRounds: 6,
        metricDefaultRounds: 8,
        updateMaxNetProdLocOnModeOverride: false,
      });
      if (proposalRes.kind === 'stop') {
        return yield* stop(proposalRes.reason);
      }
      state.activeMode = proposalRes.activeMode;
      state.activeGoal = proposalRes.activeGoal;
      state.activeContextNotes = proposalRes.activeContextNotes;
      state.maxRounds = proposalRes.maxRounds;
    }

    if (fastScoreCmd && state.measureSummary === '__DEFERRED_BASELINE_SCORE__') {
      const baseline = yield* within(
        'pandora-score',
        { limit: 1 },
        step(
          'score-baseline',
          { returns: MeasureSchema },
          Effect.tryPromise(() => runShell(fastScoreCmd, init.projectRoot))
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
          if (!wt) {
            wt = await resolveWorktreeByBranch(init.projectRoot, br);
          }
          const resolvedWt = wt || init.projectRoot;
          const sha = await runGit(resolvedWt, ['rev-parse', 'HEAD']);
          return { worktreePath: resolvedWt, branch: br, headSha: sha };
        })
      );

    const helpers = createV7MilestoneHelpers(ctx, state, resolveWorkerMeta);

    for (let round = startRound; round <= state.maxRounds; round += 1) {
      const antiBloat = isV8
        ? { banner: '', triggered: false }
        : buildAntiBloatBanner({
            cumulativeNetProdLoc: state.cumulativeNetProdLoc,
            maxNetProdLoc: state.maxNetProdLoc,
            nearCeilingFiles: state.trackedCeilingFiles,
          });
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

      const confessRes = yield* runV7ConfessPhase({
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

      const approvedVerdict =
        confessRes.kind === 'execute' ? confessRes.approvedVerdict : null;
      const roundScout = confessRes.roundScout;

      if (confessRes.kind === 'execute' && approvedVerdict) {
        const innerVerifyLine = localCheckCmd
          ? `Run fast local checks (\`${localCheckCmd}\`) and commit cleanly to this persistent branch (\`${state.currentBranch}\`). Do NOT push or land to \`${init.baseRef}\` yet.`
          : `Run fast targeted unit/invariant tests for the touched subsystem and commit cleanly to this persistent branch (\`${state.currentBranch}\`). Do NOT push or land to \`${init.baseRef}\` yet; full 3-model review and landing run once at milestone/exit.`;

        const execBrief = [
          approvedVerdict.founderMessage,
          '',
          innerVerifyLine,
          'ANTI-REVERT LAW: Fix real correctness bugs forward on this branch. NEVER revert the core architectural or performance win to dodge an edge-case test failure; drop a cut only if it fails to move the target metric or close the gap.',
          'Work directly with synchronous/native tools so your turn ends only after local checks pass and the commit is on this branch.',
        ].join('\n');

        yield* agent(`worker-r${round}-exec`, {
          thread: state.workerThread!,
          brief: execBrief,
          timeout: '4 hours',
        });

        if (isV8 && state.workerThread) {
          const dirtyCheck = yield* step(
            `dirty-check-r${round}`,
            { returns: Schema.Struct({ needsCommitNudge: Schema.Boolean }) },
            Effect.tryPromise(async () => {
              const headSha = await runGit(state.worktreePath, ['rev-parse', 'HEAD']);
              if (headSha && headSha !== state.prevHeadSha) {
                return { needsCommitNudge: false };
              }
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
        }

        if (isV9 && verifyCmd && state.workerThread) {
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
          const diffStat = committed
            ? await runGit(state.worktreePath, ['diff', '--stat', diffRange])
            : '';
          const patchPath = resolve(init.runDir, `round-${round}.patch`);
          const patch = committed ? await runGit(state.worktreePath, ['diff', diffRange]) : '';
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
            Effect.tryPromise(() => runShell(fastScoreCmd, state.worktreePath))
          )
        );
        state.measureSummary = measured.output;
        if (isV8) {
          state.lastFastScoredSha = diff.headSha;
        }
        if (fastScoreCmd === scoreCmd) {
          state.lastFullScoredSha = diff.headSha;
        }
        yield* step(
          `save-inner-score-r${round}`,
          { returns: Schema.Void },
          Effect.sync(() => {
            writeFileSync(
              resolve(init.runDir, `score-r${round}.log`),
              `${state.measureSummary}\n`
            );
          })
        );
      }

      if (diff.landed) {
        state.roundsSinceLand += 1;
        if (!isV8) {
          const roundLocDelta = yield* step(
            `loc-delta-r${round}`,
            { returns: LocDeltaSchema },
            Effect.tryPromise(async () => {
              const range = await resolveDiffRange(
                state.worktreePath,
                state.prevHeadSha,
                diff.headSha
              );
              const showRes = await execAsync('git', ['diff', '--numstat', '-z', range], {
                cwd: state.worktreePath,
              });
              const numstatPath = resolve(init.runDir, `round-${round}.numstat`);
              writeFileSync(numstatPath, showRes.stdout || '');
              const res = await execAsync('node', [
                init.policyScript,
                'loc-delta',
                '--numstat-file',
                numstatPath,
                '--cwd',
                state.worktreePath,
              ]);
              if (res.exitCode !== 0) {
                throw new Error(`policy.mjs loc-delta failed: ${res.stderr || res.stdout}`);
              }
              return JSON.parse(res.stdout) as LocDelta;
            })
          );
          state.cumulativeNetProdLoc += roundLocDelta.net;
          const byPath = new Map(state.trackedCeilingFiles.map((f) => [f.path, f]));
          for (const d of roundLocDelta.fileDeltas ?? []) {
            if (!d.exists || d.lines < 900 || d.net < 0) byPath.delete(d.path);
            else if (d.net > 0 && d.lines >= 900) {
              byPath.set(d.path, { path: d.path, lines: d.lines });
            }
          }
          state.trackedCeilingFiles = [...byPath.values()];
          yield* step(
            `save-loc-r${round}`,
            { returns: Schema.Void },
            Effect.sync(() => {
              const rSign = roundLocDelta.net >= 0 ? '+' : '';
              const cSign = state.cumulativeNetProdLoc >= 0 ? '+' : '';
              appendRoadmapLines(init.runDir, '## Cumulative Net Prod LOC', [
                `- [r${round} branch] ${rSign}${roundLocDelta.net} prod LOC (+${roundLocDelta.added}/-${roundLocDelta.deleted} across ${roundLocDelta.prodFiles} files) | Total: ${cSign}${state.cumulativeNetProdLoc}`,
              ]);
            })
          );
        }
        state.approvedTasteForRound = null;
        if (state.lastChallengerGaps.length <= 1) state.lastChallengerGaps = [];

        if (roundScout?.plateauAlert) {
          state.consecutiveStallRounds += 1;
        } else {
          state.consecutiveStallRounds = 0;
        }

        const summary = yield* step(
          `round-summary-r${round}`,
          { returns: RoundSummarySchema },
          Effect.tryPromise(async () => ({
            fullDiffStat: diff.diffStat,
            elapsedMinutes: Math.max(
              1,
              Math.round((Date.now() - roundStart.startedAtMs) / 60000)
            ),
          }))
        );
        state.lastDiffStat = summary.fullDiffStat;
        state.lastRoundElapsedMinutes = summary.elapsedMinutes;
        state.prevHeadSha = diff.headSha;
        state.lastCommitMsg = diff.commitMsg;

        state.maxRounds = readMaxRoundsOverride(init.runDir, state.maxRounds);
        const shouldCheckpointLand =
          Boolean(approvedVerdict?.checkpointLand) ||
          (checkpointEvery > 0 && state.roundsSinceLand >= checkpointEvery);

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
    }

    // Final Exit Quality Gate: review + verify + land any remaining clean commits on the persistent branch
    yield* helpers.runMilestoneQualityGate({
      tag: `final-r${state.maxRounds}`,
      round: state.maxRounds,
      isExitAttempt: true,
      forceLandOnGaps: true,
    });
    yield* helpers.closeoutAndPrune('max_rounds_reached');
    return {
      status: 'max_rounds_reached',
      rounds: state.maxRounds,
      landedCuts: state.landedCuts,
    };
  });
}
