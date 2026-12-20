import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type {
  ChallengerGap,
  InitData,
  ModelSpec,
  Payload,
  ScoutResult,
  ScoutTasteItem,
  Verdict,
} from './schemas.ts';
import { MeasureSchema, ScoutSchema } from './schemas.ts';
import {
  appendScoutPriors,
  execAsync,
  isQuotaOrTransientReply,
  readRoadmap,
  resolveAntigravityModel,
  runShell,
} from './runtime.ts';
import { buildConvergeScoutPrompt, buildScoutPrompt } from './prompts-scout.ts';
import { buildConfessionPrompt } from './prompts-core.ts';
import { waitInflightConfessStep, waitInflightExecStep } from './shared-steps.ts';
import { runV6VerdictLoop } from './body-v6-verdict.ts';

const { step, agent } = T3;

export interface V6RunResult {
  status: string;
  rounds: number;
  landedCuts: string[];
}

export interface V6Context {
  version: 1 | 2 | 3 | 4 | 5 | 6;
  isV2: boolean;
  isV3: boolean;
  isV4: boolean;
  isV5: boolean;
  isV6: boolean;
  payload: Payload;
  runId: string;
  init: InitData;
  scoreCmd: string | undefined;
  attachedBuilderThreadId: string | undefined;
  workerModel: ModelSpec;
  founderModel: ModelSpec;
  scoutModel: ModelSpec;
  auditorModel: ModelSpec;
  challengerModel: ModelSpec;
  startRound: number;
  visionDigest: string;
  peers: string[];
  consumers: string[];
  outOfScope: string[];
  maxRejections: number;
  attachPhase: 'fresh' | 'wait_confess' | 'wait_exec';
  runAudit: boolean;
  runScout: boolean;
  productTasteDenied: boolean;
}

export interface V6State {
  activeMode: 'metric' | 'converge';
  activeGoal: string;
  activeContextNotes: string;
  maxNetProdLoc: number;
  maxRounds: number;
  workerThread: { readonly threadId: string } | undefined;
  worktreePath: string;
  currentBranch: string;
  reuseExistingWorktree: boolean;
  prevHeadSha: string;
  lastDiffStat: string;
  lastCommitMsg: string;
  lastRoundElapsedMinutes: number | null;
  measureSummary: string;
  landedCuts: string[];
  cumulativeNetProdLoc: number;
  trackedCeilingFiles: Array<{ path: string; lines: number }>;
  zeroProgressRounds: number;
  tasteRolloverBumps: number;
  lastChallengerGaps: Array<ChallengerGap>;
  approvedTasteForRound: string | null;
  pendingTasteItems: Array<ScoutTasteItem>;
  askedTasteTitles: Set<string>;
  pendingPrune: { worktreePath: string; branch: string; headSha: string } | null;
  metaResolved: boolean;
}

export interface V6Helpers {
  resolveWorkerMeta: (stepName: string) => any;
  settleBuilderThread: (
    stepName: string,
    threadId: string,
    newTitle: string,
    reason: string
  ) => any;
  prunePendingWorktree: (stepName: string) => any;
  runBlindChallenger: (stepSuffix: string, round: number, inspectPath: string) => any;
  handleTasteBatchOnConverge: (
    round: number,
    suffix: string,
    challengerSummary: string
  ) => any;
  finalizeBuilderTitle: (reason: string) => any;
}

export type V6ConfessOutcome =
  | { kind: 'return'; value: V6RunResult }
  | { kind: 'stop'; reason: string }
  | { kind: 'continue' }
  | { kind: 'attached_exec' }
  | { kind: 'execute'; approvedVerdict: Verdict };

export function runV6ConfessPhase(args: {
  ctx: V6Context;
  state: V6State;
  helpers: V6Helpers;
  round: number;
  antiBloat: { triggered: boolean; banner: string };
  inspectWorktreePath: string;
  isAttachWaitExec: boolean;
  isAttachWaitConfess: boolean;
}) {
  return Effect.gen(function* () {
    const {
      ctx,
      state,
      helpers,
      round,
      antiBloat,
      inspectWorktreePath,
      isAttachWaitExec,
      isAttachWaitConfess,
    } = args;
    const { isV2, isV5, isV6, init, payload } = ctx;

    if (round > ctx.startRound && payload.goalCheckCmd) {
      const check = yield* step(
        `goal-check-r${round}`,
        { returns: MeasureSchema },
        Effect.tryPromise(() => runShell(payload.goalCheckCmd!, inspectWorktreePath))
      );
      if (check.exitCode === 0) {
        if (isV6 && state.activeMode === 'converge') {
          if (!state.reuseExistingWorktree) {
            const challengerRes = yield* helpers.runBlindChallenger(
              `goal-check-r${round}`,
              round,
              inspectWorktreePath
            );
            if (challengerRes.verdict === 'unavailable') {
              yield* helpers.finalizeBuilderTitle('challenger_unavailable');
              return {
                kind: 'return' as const,
                value: {
                  status: 'challenger_unavailable',
                  rounds: round - 1,
                  landedCuts: state.landedCuts,
                },
              } as V6ConfessOutcome;
            }
            if (challengerRes.verdict === 'converged') {
              const tasteDecision = yield* helpers.handleTasteBatchOnConverge(
                round,
                'goal-check',
                challengerRes.summary
              );
              if (!tasteDecision.continueWithNote) {
                yield* helpers.finalizeBuilderTitle('goal_achieved');
                return {
                  kind: 'return' as const,
                  value: {
                    status: 'goal_achieved',
                    rounds: round - 1,
                    landedCuts: state.landedCuts,
                  },
                } as V6ConfessOutcome;
              }
              state.approvedTasteForRound = tasteDecision.continueWithNote;
            } else {
              state.lastChallengerGaps = [...challengerRes.majorGaps];
            }
          }
        } else {
          yield* helpers.finalizeBuilderTitle('goal_achieved');
          return {
            kind: 'return' as const,
            value: {
              status: 'goal_achieved',
              rounds: round - 1,
              landedCuts: state.landedCuts,
            },
          } as V6ConfessOutcome;
        }
      }
    }

    if ((isAttachWaitExec || isAttachWaitConfess) && !state.metaResolved) {
      const meta = yield* helpers.resolveWorkerMeta(isV6 ? `worker-meta-r${round}` : 'worker-meta');
      state.worktreePath = meta.worktreePath;
      if (!state.prevHeadSha) state.prevHeadSha = meta.headSha;
      state.metaResolved = true;
    }

    if (isAttachWaitExec) {
      yield* waitInflightExecStep({
        round,
        policyScript: init.policyScript,
        threadId: state.workerThread!.threadId,
      });
      return { kind: 'attached_exec' as const } as V6ConfessOutcome;
    }

    let workerReply = '';
    let roundScout: ScoutResult | null = null;

    if (isAttachWaitConfess) {
      workerReply = yield* waitInflightConfessStep({
        round,
        policyScript: init.policyScript,
        threadId: state.workerThread!.threadId,
        strictShowExit: true,
      });
    } else {
      if (ctx.runScout) {
        const roadmapForScout = yield* step(
          `read-roadmap-scout-r${round}`,
          { returns: Schema.String },
          Effect.sync(() => readRoadmap(init.runDir))
        );
        const scoutBrief =
          isV6 && state.activeMode === 'converge'
            ? buildConvergeScoutPrompt({
                goal: state.activeGoal,
                visionDigest: ctx.visionDigest,
                peers: ctx.peers,
                consumers: ctx.consumers,
                outOfScope: ctx.outOfScope,
                measureSummary: state.measureSummary,
                roadmap: roadmapForScout,
                lastDiffStat: state.lastDiffStat,
                lastCommitMsg: state.lastCommitMsg,
                researchHints: payload.researchHints ?? '',
                antiBloatBanner: antiBloat.banner,
                challengerGaps: state.lastChallengerGaps,
                round,
              })
            : buildScoutPrompt({
                goal: isV6 ? state.activeGoal : payload.goal,
                measureSummary: state.measureSummary,
                roadmap: roadmapForScout,
                lastDiffStat: state.lastDiffStat,
                lastCommitMsg: state.lastCommitMsg,
                researchHints: payload.researchHints ?? '',
                round,
                visionDigest: isV6 ? ctx.visionDigest : undefined,
                antiBloatBanner: isV6 ? antiBloat.banner : undefined,
              });
        const scoutAttempt = yield* agent.try(`scout-r${round}`, {
          project: init.projectRoot,
          brief: scoutBrief,
          model: resolveAntigravityModel(ctx.scoutModel),
          ...(isV6
            ? {
                workspace: {
                  type: 'existing_worktree' as const,
                  worktreePath: inspectWorktreePath,
                },
              }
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

          if (isV6 && state.activeMode === 'converge') {
            for (const item of roundScout.askTasteItems ?? []) {
              const key = item.title.toLowerCase();
              if (
                !state.askedTasteTitles.has(key) &&
                !state.pendingTasteItems.some((existing) => existing.title.toLowerCase() === key)
              ) {
                state.pendingTasteItems.push(item);
              }
            }
            if (
              roundScout.readyForConvergenceCheck &&
              !antiBloat.triggered &&
              !state.approvedTasteForRound &&
              !state.reuseExistingWorktree
            ) {
              const challengerRes = yield* helpers.runBlindChallenger(
                `pre-r${round}`,
                round,
                inspectWorktreePath
              );
              if (challengerRes.verdict === 'unavailable') {
                yield* helpers.finalizeBuilderTitle('challenger_unavailable');
                return {
                  kind: 'return' as const,
                  value: {
                    status: 'challenger_unavailable',
                    rounds: round - 1,
                    landedCuts: state.landedCuts,
                  },
                } as V6ConfessOutcome;
              }
              if (challengerRes.verdict === 'converged') {
                const tasteDecision = yield* helpers.handleTasteBatchOnConverge(
                  round,
                  'pre',
                  challengerRes.summary
                );
                if (!tasteDecision.continueWithNote) {
                  yield* helpers.finalizeBuilderTitle('goal_met');
                  return {
                    kind: 'return' as const,
                    value: {
                      status: 'goal_met',
                      rounds: round - 1,
                      landedCuts: state.landedCuts,
                    },
                  } as V6ConfessOutcome;
                }
                state.approvedTasteForRound = tasteDecision.continueWithNote;
                roundScout = {
                  ...roundScout,
                  readyForConvergenceCheck: false,
                  confessionDirective: `Owner approved these optional bets to build next: ${tasteDecision.continueWithNote}. Propose the single cleanest cohesive cut (no arbitrary file-count cap, no speculative core bloat).`,
                };
              } else {
                state.lastChallengerGaps = [...challengerRes.majorGaps];
              }
            }
          }
        }
      }

      if (isV6 && state.pendingPrune) {
        yield* helpers.prunePendingWorktree(`prune-worktree-prev-r${round}`);
      }

      const roadmapForConfess =
        isV5 && state.workerThread === undefined
          ? yield* step(
              `read-roadmap-confess-r${round}`,
              { returns: Schema.String },
              Effect.sync(() => readRoadmap(init.runDir))
            )
          : '';

      const confessPrompt = buildConfessionPrompt({
        goal: isV6 ? state.activeGoal : payload.goal,
        measureSummary: state.measureSummary,
        round,
        priorHeadDiff: state.lastDiffStat,
        contextNotes: isV6 ? state.activeContextNotes : init.contextNotes,
        roadmap: roadmapForConfess,
        freshRound: isV5 && state.workerThread === undefined,
        scout: roundScout,
        v2: isV2,
        mode: isV6 ? state.activeMode : undefined,
        visionDigest: isV6 ? ctx.visionDigest : undefined,
        antiBloatBanner: isV6 ? antiBloat.banner : undefined,
        antiBloatTriggered: isV6 ? antiBloat.triggered : undefined,
        challengerGaps: isV6 ? state.lastChallengerGaps : undefined,
      });

      if (isV5 && state.workerThread === undefined && !state.reuseExistingWorktree) {
        const roundBranch = `${init.branch}-r${round}`;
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
            const resolvedWorker = resolveAntigravityModel(ctx.workerModel);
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
              resolvedWorker.instanceId,
              '--model',
              resolvedWorker.model,
            ];
            for (const opt of resolvedWorker.options ?? []) {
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
        state.workerThread = { threadId: started.threadId };
        state.currentBranch = started.branch;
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
        const meta = yield* helpers.resolveWorkerMeta(`worker-meta-r${round}`);
        state.worktreePath = meta.worktreePath;
        state.currentBranch = meta.branch;
        state.prevHeadSha = meta.headSha;
        state.metaResolved = true;
      } else {
        const confess =
          state.workerThread === undefined
            ? yield* agent(`worker-r${round}-confess`, {
                project: init.projectRoot,
                brief: confessPrompt,
                model: resolveAntigravityModel(ctx.workerModel),
                workspace: state.reuseExistingWorktree
                  ? { type: 'existing_worktree', worktreePath: state.worktreePath }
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
                thread: state.workerThread,
                brief: confessPrompt,
                timeout: '4 hours',
              });

        if (state.workerThread === undefined) {
          state.workerThread = confess.thread;
        }
        workerReply = confess.value;

        if (!state.metaResolved) {
          const meta = yield* helpers.resolveWorkerMeta(
            isV6 ? `worker-meta-r${round}` : 'worker-meta'
          );
          state.worktreePath = meta.worktreePath;
          state.currentBranch = meta.branch;
          if (!state.prevHeadSha) state.prevHeadSha = meta.headSha;
          state.metaResolved = true;
        }
      }
    }

    return yield* runV6VerdictLoop({
      ctx,
      state,
      helpers,
      round,
      antiBloat,
      roundScout,
      initialWorkerReply: workerReply,
    });
  });
}
