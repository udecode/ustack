import type { ChallengerGap, ScoutResult, Verdict } from './schemas.ts';
import { DoorNotifySchema, VerdictSchema } from './schemas.ts';
import {
  V5_PRE_LAND_GATE,
  isQuotaOrTransientReply,
  readRoadmap,
  resolveAntigravityModel,
  startConciergeThread,
  writeRoadmap,
} from './runtime.ts';
import { buildDoorConciergePrompt } from './prompts-scout.ts';
import { buildFounderPrompt } from './prompts-core.ts';
import { enforceVerdictStep } from './shared-steps.ts';
import type {
  V6ConfessOutcome,
  V6Context,
  V6Helpers,
  V6State,
} from './body-v6-confess.ts';

const { step, agent, ask } = T3;

export function runV6VerdictLoop(args: {
  ctx: V6Context;
  state: V6State;
  helpers: V6Helpers;
  round: number;
  antiBloat: { triggered: boolean; banner: string };
  roundScout: ScoutResult | null;
  initialWorkerReply: string;
}) {
  return Effect.gen(function* () {
    const { ctx, state, helpers, round, antiBloat, roundScout } = args;
    const { isV2, isV3, isV5, isV6, init, payload } = ctx;
    let workerReply = args.initialWorkerReply;
    let approvedVerdict: Verdict | null = null;

    for (let attempt = 1; attempt <= ctx.maxRejections + 1; attempt += 1) {
      const roadmap = yield* step(
        `read-roadmap-r${round}-a${attempt}`,
        { returns: Schema.String },
        Effect.sync(() => readRoadmap(init.runDir))
      );

      const founder = yield* agent(`founder-r${round}-a${attempt}`, {
        project: init.projectRoot,
        brief: buildFounderPrompt({
          goal: isV6 ? state.activeGoal : payload.goal,
          policyTable: init.policyTable,
          measureSummary: state.measureSummary,
          lastDiffStat: state.lastDiffStat,
          lastCommitMsg: state.lastCommitMsg,
          lastRoundElapsedMinutes: isV2 ? state.lastRoundElapsedMinutes : null,
          scout: roundScout,
          workerReply:
            isQuotaOrTransientReply(workerReply) && state.workerThread?.threadId
              ? `[NOTE: The cached builder reply below was captured during a transient quota stop before failover. Run \`t3 thread show --messages 4 ${state.workerThread.threadId}\` first to read the builder's actual resumed proposal before deciding.]\n\n${workerReply}`
              : workerReply,
          roadmap,
          round,
          attempt,
          landHint: payload.landHint ?? (isV5 ? V5_PRE_LAND_GATE : ''),
          mode: isV6 ? state.activeMode : undefined,
          visionDigest: isV6 ? ctx.visionDigest : undefined,
          antiBloatBanner: isV6 ? antiBloat.banner : undefined,
          antiBloatTriggered: isV6 ? antiBloat.triggered : undefined,
          approvedTasteForRound: isV6 ? state.approvedTasteForRound : undefined,
        }),
        model: resolveAntigravityModel(ctx.founderModel),
        workspace: { type: 'existing_worktree', worktreePath: state.worktreePath },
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

      const enforced = yield* enforceVerdictStep({
        round,
        attempt,
        runDir: init.runDir,
        policyScript: init.policyScript,
        payload,
        verdict,
        approveProductTaste: Boolean(isV6 && state.approvedTasteForRound),
      });

      if (enforced.denyDoors.length > 0) {
        if (isV5 && state.workerThread) {
          yield* helpers.settleBuilderThread(
            `settle-denied-r${round}`,
            state.workerThread.threadId,
            `⚪ ${init.slug} r${round}`,
            'denied_door'
          );
        }
        yield* helpers.prunePendingWorktree(`prune-denied-r${round}`);
        return {
          kind: 'stop' as const,
          reason: `Denied door(s) crossed in r${round}: ${enforced.denyDoors.join(', ')}`,
        } as V6ConfessOutcome;
      }

      if (enforced.action === 'goal_met') {
        if (isV6 && state.activeMode === 'converge') {
          if (state.approvedTasteForRound) {
            if (attempt <= ctx.maxRejections) {
              const remindPush = yield* agent(`worker-r${round}-taste-remind-${attempt}`, {
                thread: state.workerThread!,
                brief: `Owner explicitly approved these optional bets for this round: ${state.approvedTasteForRound}\n\nDo not skip them. Propose ONE cohesive cut implementing the top approved bet cleanly.`,
                timeout: '4 hours',
              });
              workerReply = remindPush.value;
              continue;
            }
            state.zeroProgressRounds += 1;
            if (state.zeroProgressRounds >= 2) {
              yield* helpers.finalizeBuilderTitle('diminishing_returns');
              return {
                kind: 'return' as const,
                value: {
                  status: 'diminishing_returns',
                  rounds: round,
                  landedCuts: state.landedCuts,
                },
              } as V6ConfessOutcome;
            }
            if (round === state.maxRounds && state.tasteRolloverBumps < 1) {
              state.maxRounds += 1;
              state.tasteRolloverBumps += 1;
            }
            if (state.workerThread) {
              yield* helpers.settleBuilderThread(
                `settle-taste-rollover-r${round}`,
                state.workerThread.threadId,
                `⚪ ${init.slug} r${round}`,
                'taste_rollover'
              );
              state.workerThread = undefined;
            }
            state.reuseExistingWorktree = state.worktreePath !== init.projectRoot;
            state.metaResolved = true;
            approvedVerdict = null;
            break;
          }
          const challengerRes = yield* helpers.runBlindChallenger(
            `founder-r${round}-a${attempt}`,
            round,
            state.worktreePath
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
              `founder-a${attempt}`,
              challengerRes.summary
            );
            if (!tasteDecision.continueWithNote) {
              yield* helpers.finalizeBuilderTitle('goal_met');
              return {
                kind: 'return' as const,
                value: { status: 'goal_met', rounds: round - 1, landedCuts: state.landedCuts },
              } as V6ConfessOutcome;
            }
            state.approvedTasteForRound = tasteDecision.continueWithNote;
            if (attempt > ctx.maxRejections) {
              if (round === state.maxRounds && state.tasteRolloverBumps < 1) {
                state.maxRounds += 1;
                state.tasteRolloverBumps += 1;
              }
              if (state.workerThread) {
                yield* helpers.settleBuilderThread(
                  `settle-taste-next-r${round}`,
                  state.workerThread.threadId,
                  `⚪ ${init.slug} r${round}`,
                  'taste_approved_next_round'
                );
                state.workerThread = undefined;
              }
              state.reuseExistingWorktree = state.worktreePath !== init.projectRoot;
              state.metaResolved = true;
              approvedVerdict = null;
              break;
            }
            const tastePush = yield* agent(`worker-r${round}-taste-${attempt}`, {
              thread: state.workerThread!,
              brief: `Owner approved these optional bets to build next: ${tasteDecision.continueWithNote}\n\nDo NOT edit files yet. Give me your top cohesive cut(s) (no arbitrary file-count cap, no speculative core bloat).`,
              timeout: '4 hours',
            });
            workerReply = tastePush.value;
            continue;
          }
          state.lastChallengerGaps = [...challengerRes.majorGaps];
          if (attempt > ctx.maxRejections) {
            state.zeroProgressRounds += 1;
            if (state.zeroProgressRounds >= 2) {
              yield* helpers.finalizeBuilderTitle('diminishing_returns');
              return {
                kind: 'return' as const,
                value: {
                  status: 'diminishing_returns',
                  rounds: round,
                  landedCuts: state.landedCuts,
                },
              } as V6ConfessOutcome;
            }
            if (isV5 && state.workerThread) {
              yield* helpers.settleBuilderThread(
                `settle-challenger-r${round}`,
                state.workerThread.threadId,
                `⚪ ${init.slug} r${round}`,
                'challenger_rollover'
              );
              state.workerThread = undefined;
            }
            state.reuseExistingWorktree = state.worktreePath !== init.projectRoot;
            state.metaResolved = true;
            approvedVerdict = null;
            break;
          }
          const gapLines = challengerRes.majorGaps
            .map(
              (g: ChallengerGap, i: number) =>
                `${i + 1}. [${g.severity} ${g.layer}] ${g.summary} (${g.evidence}) -> ${g.fixDirection}`
            )
            .join('\n');
          const gapPush = yield* agent(`worker-r${round}-challenger-${attempt}`, {
            thread: state.workerThread!,
            brief: `Hold on, independent verification against live source and consumers found proven P0/P1 gaps still open:\n${gapLines}\n\nDo NOT edit files yet. Propose ONE cohesive cut fixing the highest-leverage gap cleanly from first principles.`,
            timeout: '4 hours',
          });
          workerReply = gapPush.value;
          continue;
        }
        yield* helpers.finalizeBuilderTitle('goal_met');
        return {
          kind: 'return' as const,
          value: { status: 'goal_met', rounds: round - 1, landedCuts: state.landedCuts },
        } as V6ConfessOutcome;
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
                runId: ctx.runId,
                waitName,
                settledTitle,
              });
              return startConciergeThread(init.projectRoot, settledTitle, prompt);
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
          if (isV5 && state.workerThread) {
            yield* helpers.settleBuilderThread(
              `settle-stopped-r${round}`,
              state.workerThread.threadId,
              `⚪ ${init.slug} r${round}`,
              'owner_stopped'
            );
          }
          yield* helpers.prunePendingWorktree(`prune-stopped-r${round}`);
          return {
            kind: 'stop' as const,
            reason: `Owner stopped at r${round} door: ${Option.isSome(answer) ? (answer.value.reason ?? 'stopped') : 'timed out'}`,
          } as V6ConfessOutcome;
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
          thread: state.workerThread!,
          brief:
            answer.value.reason ||
            'Skip that cut. Give me a different high-leverage architectural cut that stays inside allowed boundaries.',
          timeout: '4 hours',
        });
        workerReply = push.value;
        continue;
      }

      if (enforced.action === 'reject_dig_deeper') {
        if (attempt > ctx.maxRejections) {
          if (isV5 && state.workerThread) {
            yield* helpers.settleBuilderThread(
              `settle-rejected-r${round}`,
              state.workerThread.threadId,
              `⚪ ${init.slug} r${round}`,
              'max_rejections'
            );
          }
          yield* helpers.prunePendingWorktree(`prune-rejected-r${round}`);
          return {
            kind: 'stop' as const,
            reason: `Worker failed to propose a bold non-workaround cut after ${ctx.maxRejections + 1} tries in r${round}.`,
          } as V6ConfessOutcome;
        }
        const push = yield* agent(`worker-r${round}-pushback-${attempt}`, {
          thread: state.workerThread!,
          brief: verdict.founderMessage,
          timeout: '4 hours',
        });
        workerReply = push.value;
        continue;
      }

      if (enforced.action === 'reset_worker') {
        if (isV6 && state.workerThread) {
          yield* helpers.settleBuilderThread(
            `settle-reset-r${round}`,
            state.workerThread.threadId,
            `⚪ ${init.slug} r${round}`,
            'worker_reset'
          );
          state.zeroProgressRounds += 1;
          if (state.zeroProgressRounds >= 2) {
            state.workerThread = undefined;
            yield* helpers.finalizeBuilderTitle('diminishing_returns');
            return {
              kind: 'return' as const,
              value: {
                status: 'diminishing_returns',
                rounds: round,
                landedCuts: state.landedCuts,
              },
            } as V6ConfessOutcome;
          }
        }
        const reset = yield* agent(`worker-r${round}-reset`, {
          project: init.projectRoot,
          brief: verdict.founderMessage,
          model: resolveAntigravityModel(ctx.workerModel),
          workspace: { type: 'existing_worktree', worktreePath: state.worktreePath },
          runtimeMode: 'full-access',
          title: `🔥 ${init.slug} (reset r${round})`,
          timeout: '4 hours',
        });
        state.workerThread = reset.thread;
        approvedVerdict = null;
        break;
      }

      approvedVerdict = verdict;
      break;
    }

    if (!approvedVerdict) {
      return { kind: 'continue' as const } as V6ConfessOutcome;
    }
    return { kind: 'execute' as const, approvedVerdict } as V6ConfessOutcome;
  });
}
