import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type {
  ChallengerGap,
  InitData,
  ModelSpec,
  Payload,
  ScoutTasteItem,
} from './schemas.ts';
import { AuditSchema, MeasureSchema } from './schemas.ts';
import {
  V5_PRE_LAND_GATE,
  appendAuditDebt,
  checkLanded,
  describeLandingBlockers,
  execAsync,
  readRoadmap,
  resolveAntigravityModel,
  resolveMilestoneDiffRange,
  runGit,
  runShell,
  waitForPendingLandAndCheck,
} from './runtime.ts';
import { buildReviewerPrompt } from './prompts-core.ts';
import {
  handleTasteBatchOnConvergeStep,
  runBlindChallengerStep,
  settleBuilderThreadStep,
} from './shared-steps.ts';

const { step, agent, ask, stop, within } = T3;

export interface V7RunResult {
  status: string;
  rounds: number;
  landedCuts: string[];
}

export interface V7Context {
  version: 7 | 8 | 9 | 10;
  isV8: boolean;
  isV9: boolean;
  isV10: boolean;
  payload: Payload;
  runId: string;
  init: InitData;
  scoreCmd: string | undefined;
  fastScoreCmd: string | undefined;
  localCheckCmd: string;
  verifyCmd: string;
  publicApiAllowed: boolean;
  checkpointEvery: number;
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

export interface V7State {
  activeMode: 'metric' | 'converge';
  activeGoal: string;
  activeContextNotes: string;
  maxNetProdLoc: number;
  maxRounds: number;
  workerThread: { readonly threadId: string } | undefined;
  worktreePath: string;
  currentBranch: string;
  branchBaseSha: string;
  prevHeadSha: string;
  lastFastScoredSha: string;
  lastFullScoredSha: string;
  lastDiffStat: string;
  lastCommitMsg: string;
  lastRoundElapsedMinutes: number | null;
  measureSummary: string;
  landedCuts: string[];
  cumulativeNetProdLoc: number;
  trackedCeilingFiles: Array<{ path: string; lines: number }>;
  roundsSinceLand: number;
  roundsOnCurrentThread: number;
  consecutiveStallRounds: number;
  tasteRolloverBumps: number;
  lastChallengerGaps: Array<ChallengerGap>;
  approvedTasteForRound: string | null;
  pendingTasteItems: Array<ScoutTasteItem>;
  askedTasteTitles: Set<string>;
  metaResolved: boolean;
}

export interface V7Helpers {
  resolveWorkerMeta: (stepName: string) => any;
  settleBuilderThread: (
    stepName: string,
    threadId: string,
    newTitle: string,
    reason: string
  ) => any;
  closeoutAndPrune: (reason: string) => any;
  runBlindChallenger: (stepSuffix: string, round: number, inspectPath: string) => any;
  handleTasteBatchOnConverge: (
    round: number,
    suffix: string,
    challengerSummary: string
  ) => any;
  runMilestoneQualityGate: (args: {
    tag: string;
    round: number;
    isExitAttempt: boolean;
    forceLandOnGaps: boolean;
  }) => any;
}

export function createV7MilestoneHelpers(
  ctx: V7Context,
  state: V7State,
  resolveWorkerMeta: (stepName: string) => any
): V7Helpers {
  const { init, payload, scoreCmd, fastScoreCmd, localCheckCmd, isV9, isV10 } = ctx;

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

  const closeoutAndPrune = (reason: string) =>
    Effect.gen(function* () {
      if (state.landedCuts.length > 0 && state.workerThread) {
        yield* agent.try('closeout-clip-and-notify', {
          thread: state.workerThread,
          brief: [
            `Pandora run "${init.slug}" finished (${reason}) with ${state.landedCuts.length} landed cut(s).`,
            `Before closing out, check whether the landed commits shipped user-facing or visible UI/editor behavior that has not yet been clipped and announced to the team (using the repo's clip + notify workflow if present).`,
            `- If visible behavior shipped without clips or a team post: record concise clip(s), visually inspect every rendered still, and post a plain-English summary with the clip(s).`,
            `- If all landed cuts were strictly internal/headless/perf-only or clips and team posts already went out, reply with a 1-line confirmation and skip.`,
            `Do not start new feature work or edit code.`,
          ].join('\n'),
          timeout: '20 minutes',
        });
      }
      if (state.workerThread) {
        yield* settleBuilderThread(
          'finalize-title',
          state.workerThread.threadId,
          `⚪ ${init.slug}`,
          reason
        );
      }
      if (state.worktreePath && state.worktreePath !== init.projectRoot) {
        yield* step(
          'prune-worktree-finalize',
          { returns: Schema.Struct({ pruned: Schema.Boolean }) },
          Effect.tryPromise(async () => {
            if (!existsSync(state.worktreePath)) return { pruned: true };
            const dirty = await runGit(state.worktreePath, ['status', '--porcelain']);
            if (dirty) return { pruned: false };
            const headSha = await runGit(state.worktreePath, ['rev-parse', 'HEAD']);
            if (!headSha) return { pruned: false };
            const safeToPrune =
              init.baseRef.includes('/') &&
              (await checkLanded({
                cwd: state.worktreePath,
                prevSha: '',
                headSha,
                baseRef: init.baseRef,
                requireRemoteLanding: true,
                branchName: state.currentBranch,
              }));
            if (!safeToPrune) return { pruned: false };
            const rmRes = await execAsync('git', ['worktree', 'remove', state.worktreePath], {
              cwd: init.projectRoot,
            });
            if (rmRes.exitCode !== 0) return { pruned: false };
            if (
              state.currentBranch &&
              state.currentBranch !== 'main' &&
              state.currentBranch !== 'next'
            ) {
              await execAsync('git', ['branch', '-d', state.currentBranch], {
                cwd: init.projectRoot,
              });
            }
            return { pruned: true };
          })
        );
      }
    });

  const runBlindChallenger = (stepSuffix: string, round: number, inspectPath: string) =>
    runBlindChallengerStep({
      init,
      activeGoal: state.activeGoal,
      visionDigest: ctx.visionDigest,
      peers: ctx.peers,
      consumers: ctx.consumers,
      outOfScope: ctx.outOfScope,
      cumulativeNetProdLoc: state.cumulativeNetProdLoc,
      maxNetProdLoc: state.maxNetProdLoc,
      challengerModel: ctx.challengerModel,
      stepSuffix,
      round,
      inspectPath,
      includeP2InRoadmap: false,
    });

  const handleTasteBatchOnConverge = (
    round: number,
    suffix: string,
    challengerSummary: string
  ) =>
    handleTasteBatchOnConvergeStep({
      init,
      runId: ctx.runId,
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

  // Cohesive Milestone / Exit Quality Gate: runs ONCE per wave or at exit (full score -> 3-model review ->
  // Blind Challenger for converge -> single clean land to baseRef). Eliminates per-round ceremony and mid-surgery reverts.
  const runMilestoneQualityGate = (args: {
    tag: string;
    round: number;
    isExitAttempt: boolean;
    forceLandOnGaps: boolean;
  }) =>
    Effect.gen(function* () {
      const inspectPath = state.worktreePath || init.projectRoot;
      const gateInfo = yield* step(
        `milestone-check-${args.tag}`,
        {
          returns: Schema.Struct({
            headSha: Schema.String,
            hasUnlanded: Schema.Boolean,
            patchPath: Schema.String,
            diffStat: Schema.String,
          }),
        },
        Effect.tryPromise(async () => {
          const headSha = await runGit(inspectPath, ['rev-parse', 'HEAD']);
          if (!headSha) {
            return { headSha: '', hasUnlanded: false, patchPath: '', diffStat: '' };
          }
          const alreadyLanded = await checkLanded({
            cwd: inspectPath,
            prevSha: '',
            headSha,
            baseRef: init.baseRef,
            requireRemoteLanding: init.baseRef.includes('/'),
            branchName: state.currentBranch,
          });
          if (alreadyLanded || (state.branchBaseSha && headSha === state.branchBaseSha)) {
            return { headSha, hasUnlanded: false, patchPath: '', diffStat: '' };
          }
          const range = await resolveMilestoneDiffRange(
            inspectPath,
            state.branchBaseSha,
            headSha,
            init.baseRef
          );
          const patchPath = resolve(init.runDir, `milestone-${args.tag}.patch`);
          const patch = await runGit(inspectPath, ['diff', range]);
          const diffStat = await runGit(inspectPath, ['diff', '--stat', range]);
          writeFileSync(patchPath, patch);
          return { headSha, hasUnlanded: Boolean(patch.trim()), patchPath, diffStat };
        })
      );

      let currentHead = gateInfo.headSha;
      let milestoneAuditVerdict = 'clean';

      if (isV10 && !gateInfo.hasUnlanded && gateInfo.headSha) {
        state.branchBaseSha = gateInfo.headSha;
        state.prevHeadSha = gateInfo.headSha;
        state.roundsSinceLand = 0;
      }

      if (
        scoreCmd &&
        gateInfo.hasUnlanded &&
        (fastScoreCmd !== scoreCmd || state.lastFullScoredSha !== currentHead)
      ) {
        const fullScore = yield* within(
          'pandora-score',
          { limit: 1 },
          step(
            `score-full-${args.tag}`,
            { returns: MeasureSchema },
            Effect.tryPromise(() => runShell(scoreCmd, inspectPath))
          )
        );
        state.measureSummary = fullScore.output;
        state.lastFullScoredSha = currentHead;
        yield* step(
          `save-full-score-${args.tag}`,
          { returns: Schema.Void },
          Effect.sync(() => {
            writeFileSync(
              resolve(init.runDir, `score-milestone-${args.tag}.log`),
              `${state.measureSummary}\n`
            );
          })
        );
      }

      if (ctx.runAudit && gateInfo.hasUnlanded && state.workerThread) {
        const roadmapForAudit = yield* step(
          `milestone-audit-roadmap-${args.tag}`,
          { returns: Schema.String },
          Effect.sync(() => readRoadmap(init.runDir))
        );
        const auditRes = yield* agent(`audit-milestone-${args.tag}`, {
          project: init.projectRoot,
          brief: buildReviewerPrompt({
            goal: state.activeGoal,
            commitSha: currentHead,
            patchPath: gateInfo.patchPath,
            policyTable: init.policyTable,
            roadmap: roadmapForAudit,
            isRecheck: false,
            visionDigest: ctx.visionDigest,
            scopeLabel: 'cumulative milestone diff',
          }),
          model: resolveAntigravityModel(ctx.auditorModel),
          workspace: { type: 'existing_worktree', worktreePath: inspectPath },
          runtimeMode: 'full-access',
          title: `👁️ pandora-reviewer milestone ${args.tag}`,
          returns: AuditSchema,
          quiet: '30 minutes',
          timeout: '2 hours',
        });
        milestoneAuditVerdict = auditRes.value.verdict;

        if (auditRes.value.verdict !== 'clean') {
          const repairBrief = [
            auditRes.value.repairMessage || auditRes.value.summary,
            '',
            'ANTI-REVERT LAW: Fix these proven crashes, correctness bugs, or security defects FORWARD on this branch and commit locally. Do NOT revert the core architectural/performance wins to silence a non-crash finding.',
            localCheckCmd
              ? `Run local checks (\`${localCheckCmd}\`) before committing locally (do not push yet).`
              : 'Run fast local affected tests before committing locally (do not push yet).',
          ].join('\n');
          yield* agent(`worker-milestone-${args.tag}-repair`, {
            thread: state.workerThread,
            brief: repairBrief,
            timeout: '4 hours',
          });
          milestoneAuditVerdict = 'fixed';
          const postRepairSha = yield* step(
            `post-repair-sha-${args.tag}`,
            { returns: Schema.String },
            Effect.tryPromise(() => runGit(inspectPath, ['rev-parse', 'HEAD']))
          );
          if (postRepairSha && postRepairSha !== currentHead) {
            currentHead = postRepairSha;
            if (scoreCmd) {
              const reScore = yield* within(
                'pandora-score',
                { limit: 1 },
                step(
                  `score-post-repair-${args.tag}`,
                  { returns: MeasureSchema },
                  Effect.tryPromise(() => runShell(scoreCmd, inspectPath))
                )
              );
              state.measureSummary = reScore.output;
              state.lastFullScoredSha = currentHead;
            }
          }
        } else if (auditRes.value.findings.length > 0) {
          yield* step(
            `milestone-debt-${args.tag}`,
            { returns: Schema.Void },
            Effect.sync(() => {
              appendAuditDebt(init.runDir, args.round, auditRes.value.findings);
            })
          );
        }
      }

      let continueWithTaste: string | null = null;
      if (args.isExitAttempt && (state.activeMode === 'converge' || isV9)) {
        const challengerRes = yield* runBlindChallenger(args.tag, args.round, inspectPath);
        if (challengerRes.verdict === 'unavailable') {
          return {
            outcome: 'challenger_unavailable' as const,
            approvedTaste: null as string | null,
          };
        }
        if (challengerRes.verdict === 'gaps_remain' && !args.forceLandOnGaps) {
          state.lastChallengerGaps = [...challengerRes.majorGaps];
          return { outcome: 'gaps_remain' as const, approvedTaste: null as string | null };
        }
        if (challengerRes.verdict === 'converged') {
          const tasteDecision = yield* handleTasteBatchOnConverge(
            args.round,
            args.tag,
            challengerRes.summary
          );
          if (tasteDecision.continueWithNote) {
            continueWithTaste = tasteDecision.continueWithNote;
          }
        }
      }

      if (gateInfo.hasUnlanded && state.workerThread && !continueWithTaste) {
        const landBrief = [
          `Milestone \`${args.tag}\` passed full review and verification on branch \`${state.currentBranch}\`.`,
          `Rebase onto latest \`${init.baseRef}\` if needed and land cleanly now: ${payload.landHint || V5_PRE_LAND_GATE}`,
          `Preserve every architectural and performance win on this branch; do NOT drop or revert cuts during landing.`,
          `Run the real land command (NOT \`--dry\` only) and WAIT until it exits 0 and prints the landed SHA on \`${init.baseRef}\` before ending your turn. Do NOT end your turn while \`land.mjs\` is still running in the background or with uncommitted files or an unfinished rebase.`,
        ].join('\n');
        yield* agent(`worker-land-${args.tag}`, {
          thread: state.workerThread,
          brief: landBrief,
          timeout: '4 hours',
        });

        let landCheck = yield* step(
          `verify-land-${args.tag}`,
          {
            returns: Schema.Struct({
              headSha: Schema.String,
              landed: Schema.Boolean,
              commitMsg: Schema.String,
            }),
          },
          Effect.tryPromise(() =>
            waitForPendingLandAndCheck({
              cwd: inspectPath,
              baseRef: init.baseRef,
              branchName: state.currentBranch,
              requireRemoteLanding: init.baseRef.includes('/'),
            })
          )
        );

        if (isV10 && !landCheck.landed) {
          const diag = yield* step(
            `diagnose-land-failed-${args.tag}`,
            {
              returns: Schema.Struct({
                inProgressOp: Schema.NullOr(Schema.String),
                dirtyTrackedCount: Schema.Number,
                detachedHead: Schema.Boolean,
                branchTipSha: Schema.String,
              }),
            },
            Effect.tryPromise(() => describeLandingBlockers(inspectPath, state.currentBranch))
          );
          const blockerNotes = [
            diag.inProgressOp ? `git ${diag.inProgressOp} is still in progress` : null,
            diag.dirtyTrackedCount > 0
              ? `${diag.dirtyTrackedCount} tracked file(s) have uncommitted changes`
              : null,
            diag.detachedHead ? `HEAD is detached instead of on branch ${state.currentBranch}` : null,
          ]
            .filter(Boolean)
            .join('; ');
          yield* agent(`worker-land-${args.tag}-retry`, {
            thread: state.workerThread,
            brief: [
              `Landing verification FAILED for milestone \`${args.tag}\` (${blockerNotes || `commits on ${state.currentBranch} are not on ${init.baseRef}`}).`,
              `Finish any in-progress rebase/merge, commit all intended changes on \`${state.currentBranch}\`, run the real land command (not \`--dry\`), and wait until it exits 0 and pushes to \`${init.baseRef}\` before ending your turn.`,
            ].join('\n'),
            timeout: '4 hours',
          });
          landCheck = yield* step(
            `verify-land-${args.tag}-retry`,
            {
              returns: Schema.Struct({
                headSha: Schema.String,
                landed: Schema.Boolean,
                commitMsg: Schema.String,
              }),
            },
            Effect.tryPromise(() =>
              waitForPendingLandAndCheck({
                cwd: inspectPath,
                baseRef: init.baseRef,
                branchName: state.currentBranch,
                requireRemoteLanding: init.baseRef.includes('/'),
              })
            )
          );
          if (!landCheck.landed) {
            const landAnswer = yield* ask(`land-blocked-${args.tag}`, {
              kind: 'land-blocked',
              title: `Pandora ${init.slug} (${args.tag}): landing failed twice`,
              choices: [
                {
                  value: 'retry',
                  description: 'Retry landing once more (optional guidance in reason)',
                },
                {
                  value: 'continue',
                  description: 'Continue to the next round unlanded',
                },
                {
                  value: 'stop',
                  description: 'Stop this Pandora run and preserve the worktree',
                },
              ],
              data: {
                tag: args.tag,
                branch: state.currentBranch,
                worktreePath: inspectPath,
                blockers: blockerNotes || 'branch tip not on baseRef',
              },
              timeout: '7 days',
            });
            if (Option.isNone(landAnswer) || landAnswer.value.choice === 'stop') {
              yield* closeoutAndPrune('land_blocked_stop');
              return yield* stop(
                `Landing blocked at ${args.tag} (${blockerNotes || 'unlanded'}); worktree preserved at ${inspectPath}.`
              );
            }
            if (landAnswer.value.choice === 'retry') {
              const ownerHint = landAnswer.value.reason?.trim();
              yield* agent(`worker-land-${args.tag}-owner-retry`, {
                thread: state.workerThread,
                brief: [
                  `Owner requested one more landing attempt for milestone \`${args.tag}\`.`,
                  ownerHint ? `Owner guidance: ${ownerHint}` : '',
                  `Resolve all blockers, run the real land command, and wait until it pushes to \`${init.baseRef}\`.`,
                ]
                  .filter(Boolean)
                  .join('\n'),
                timeout: '4 hours',
              });
              landCheck = yield* step(
                `verify-land-${args.tag}-owner-retry`,
                {
                  returns: Schema.Struct({
                    headSha: Schema.String,
                    landed: Schema.Boolean,
                    commitMsg: Schema.String,
                  }),
                },
                Effect.tryPromise(() =>
                  waitForPendingLandAndCheck({
                    cwd: inspectPath,
                    baseRef: init.baseRef,
                    branchName: state.currentBranch,
                    requireRemoteLanding: init.baseRef.includes('/'),
                  })
                )
              );
            }
          }
        }

        if (landCheck.landed) {
          state.branchBaseSha = landCheck.headSha;
          state.prevHeadSha = landCheck.headSha;
          state.roundsSinceLand = 0;
          const milestoneCard = yield* step(
            `cut-inbox-milestone-${args.tag}`,
            { returns: Schema.String },
            Effect.tryPromise(async () => {
              const logArgs = [
                init.policyScript,
                'log-cut',
                '--inbox',
                init.inboxFile,
                '--run-name',
                init.slug,
                '--round',
                String(args.round),
                '--title',
                `Milestone ${args.tag} landed`,
                '--commit',
                landCheck.headSha.slice(0, 10),
                '--doors',
                'internalOnly',
                '--summary',
                (landCheck.commitMsg || gateInfo.diffStat || `Milestone ${args.tag}`).slice(0, 180),
                '--audit',
                milestoneAuditVerdict,
              ];
              if (scoreCmd && state.measureSummary) {
                const scorePath = resolve(init.runDir, `score-milestone-${args.tag}.log`);
                writeFileSync(scorePath, `${state.measureSummary}\n`);
                logArgs.push('--score-file', scorePath);
              }
              const res = await execAsync('node', logArgs);
              if (res.exitCode !== 0) {
                return `Milestone ${args.tag} landed (${landCheck.headSha.slice(0, 10)})`;
              }
              const parsed = JSON.parse(res.stdout) as { card?: string };
              return (parsed.card ?? res.stdout).trim();
            })
          );
          state.landedCuts.push(milestoneCard);

          if (!args.isExitAttempt) {
            // Roll fresh Builder thread on the SAME persistent worktree after a clean milestone land
            yield* settleBuilderThread(
              `settle-milestone-${args.tag}`,
              state.workerThread.threadId,
              `⚪ ${init.slug} ${args.tag}`,
              `milestone ${args.tag} landed`
            );
            state.workerThread = undefined;
            state.roundsOnCurrentThread = 0;
          }
        }
      }

      if (continueWithTaste) {
        return { outcome: 'continue_with_taste' as const, approvedTaste: continueWithTaste };
      }
      return {
        outcome: args.isExitAttempt ? ('done' as const) : ('checkpoint_landed' as const),
        approvedTaste: null as string | null,
      };
    });

  return {
    resolveWorkerMeta,
    settleBuilderThread,
    closeoutAndPrune,
    runBlindChallenger,
    handleTasteBatchOnConverge,
    runMilestoneQualityGate,
  };
}
