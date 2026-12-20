import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ChallengerGap, ScoutResult, Verdict } from './schemas.ts';
import {
  DoorNotifySchema,
  MeasureSchema,
  ScoutSchema,
  VerdictSchema,
} from './schemas.ts';
import {
  V5_PRE_LAND_GATE,
  appendScoutPriors,
  execAsync,
  isQuotaOrTransientReply,
  readRoadmap,
  resolveAntigravityModel,
  runGit,
  runShell,
  startConciergeThread,
  writeRoadmap,
} from './runtime.ts';
import {
  buildConvergeScoutPrompt,
  buildDoorConciergePrompt,
  buildScoutPrompt,
} from './prompts-scout.ts';
import { buildConfessionPrompt, buildFounderPrompt } from './prompts-core.ts';
import {
  enforceVerdictStep,
  waitInflightConfessStep,
  waitInflightExecStep,
} from './shared-steps.ts';
import type {
  V7Context,
  V7Helpers,
  V7RunResult,
  V7State,
} from './body-v7-milestone.ts';

const { step, agent, ask, within } = T3;

export type V7ConfessOutcome =
  | { kind: 'return'; value: V7RunResult }
  | { kind: 'stop'; reason: string }
  | { kind: 'continue' }
  | { kind: 'attached_exec'; roundScout: ScoutResult | null }
  | { kind: 'execute'; approvedVerdict: Verdict; roundScout: ScoutResult | null };

export function runV7ConfessPhase(args: {
  ctx: V7Context;
  state: V7State;
  helpers: V7Helpers;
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
    const { isV8, isV9, isV10, init, payload, scoreCmd, fastScoreCmd } = ctx;

    if (round > ctx.startRound && payload.goalCheckCmd) {
      const check = yield* step(
        `goal-check-r${round}`,
        { returns: MeasureSchema },
        Effect.tryPromise(() => runShell(payload.goalCheckCmd!, inspectWorktreePath))
      );
      if (check.exitCode === 0) {
        const gate = yield* helpers.runMilestoneQualityGate({
          tag: `goal-r${round}`,
          round,
          isExitAttempt: true,
          forceLandOnGaps: false,
        });
        if (gate.outcome === 'challenger_unavailable') {
          yield* helpers.closeoutAndPrune('challenger_unavailable');
          return {
            kind: 'return' as const,
            value: {
              status: 'challenger_unavailable',
              rounds: round - 1,
              landedCuts: state.landedCuts,
            },
          };
        }
        if (gate.outcome === 'done') {
          yield* helpers.closeoutAndPrune('goal_achieved');
          return {
            kind: 'return' as const,
            value: { status: 'goal_achieved', rounds: round - 1, landedCuts: state.landedCuts },
          };
        }
        if (gate.outcome === 'continue_with_taste' && gate.approvedTaste) {
          state.approvedTasteForRound = gate.approvedTaste;
        }
      }
    }

    if ((isAttachWaitExec || isAttachWaitConfess) && !state.metaResolved) {
      const meta = yield* helpers.resolveWorkerMeta(`worker-meta-r${round}`);
      state.worktreePath = meta.worktreePath;
      state.currentBranch = meta.branch;
      if (!state.prevHeadSha) state.prevHeadSha = meta.headSha;
      if (!state.branchBaseSha) state.branchBaseSha = meta.headSha;
      state.metaResolved = true;
    }

    if (isV8 && !isAttachWaitExec && state.worktreePath !== init.projectRoot) {
      const preHead = yield* step(
        `pre-head-r${round}`,
        {
          returns: Schema.Struct({
            headSha: Schema.String,
            mergeBaseSha: Schema.String,
            commitMsg: Schema.String,
          }),
        },
        Effect.tryPromise(async () => {
          const headSha = await runGit(state.worktreePath, ['rev-parse', 'HEAD']);
          const mergeBaseSha =
            state.branchBaseSha ||
            (await runGit(state.worktreePath, ['merge-base', init.baseRef, 'HEAD']));
          const commitMsg = headSha
            ? await runGit(state.worktreePath, ['log', '-1', '--format=%s'])
            : '';
          return { headSha, mergeBaseSha, commitMsg };
        })
      );
      if (!state.branchBaseSha && preHead.mergeBaseSha) {
        state.branchBaseSha = preHead.mergeBaseSha;
      }
      if (fastScoreCmd && preHead.headSha && preHead.headSha !== state.lastFastScoredSha) {
        const preMeasured = yield* within(
          'pandora-score',
          { limit: 1 },
          step(
            `score-pre-r${round}`,
            { returns: MeasureSchema },
            Effect.tryPromise(() => runShell(fastScoreCmd, state.worktreePath))
          )
        );
        state.measureSummary = preMeasured.output;
        state.lastFastScoredSha = preHead.headSha;
        state.prevHeadSha = preHead.headSha;
        if (preHead.commitMsg) state.lastCommitMsg = preHead.commitMsg;
        if (fastScoreCmd === scoreCmd) {
          state.lastFullScoredSha = preHead.headSha;
        }
        yield* step(
          `save-pre-score-r${round}`,
          { returns: Schema.Void },
          Effect.sync(() => {
            writeFileSync(
              resolve(init.runDir, `score-pre-r${round}.log`),
              `${state.measureSummary}\n`
            );
          })
        );
      } else if (preHead.headSha && !state.prevHeadSha) {
        state.prevHeadSha = preHead.headSha;
      }
    }

    let approvedVerdict: Verdict | null = null;
    let roundScout: ScoutResult | null = null;

    if (isAttachWaitExec) {
      yield* waitInflightExecStep({
        round,
        policyScript: init.policyScript,
        threadId: state.workerThread!.threadId,
      });
      return { kind: 'attached_exec' as const, roundScout };
    }

    let workerReply = '';
    if (isAttachWaitConfess) {
      workerReply = yield* waitInflightConfessStep({
        round,
        policyScript: init.policyScript,
        threadId: state.workerThread!.threadId,
        strictShowExit: false,
      });
    } else {
      const shouldRunScout =
        ctx.runScout &&
        (!isV8 ||
          (round === ctx.startRound && !payload.skipInitialScout) ||
          state.consecutiveStallRounds >= 1 ||
          state.lastChallengerGaps.length > 0);
      if (shouldRunScout) {
        const roadmapForScout = yield* step(
          `read-roadmap-scout-r${round}`,
          { returns: Schema.String },
          Effect.sync(() => readRoadmap(init.runDir))
        );
        const scoutBrief =
          state.activeMode === 'converge'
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
                consecutiveStallRounds: state.consecutiveStallRounds,
              })
            : buildScoutPrompt({
                goal: state.activeGoal,
                measureSummary: state.measureSummary,
                roadmap: roadmapForScout,
                lastDiffStat: state.lastDiffStat,
                lastCommitMsg: state.lastCommitMsg,
                researchHints: payload.researchHints ?? '',
                round,
                visionDigest: ctx.visionDigest,
                antiBloatBanner: antiBloat.banner,
                consecutiveStallRounds: state.consecutiveStallRounds,
              });
        const scoutAttempt = yield* agent.try(`scout-r${round}`, {
          project: init.projectRoot,
          brief: scoutBrief,
          model: resolveAntigravityModel(ctx.scoutModel),
          workspace: { type: 'existing_worktree', worktreePath: inspectWorktreePath },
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

          if (state.activeMode === 'converge') {
            for (const item of roundScout.askTasteItems ?? []) {
              const key = item.title.toLowerCase();
              if (
                !state.askedTasteTitles.has(key) &&
                !state.pendingTasteItems.some((existing) => existing.title.toLowerCase() === key)
              ) {
                state.pendingTasteItems.push(item);
              }
            }
            if (roundScout.readyForConvergenceCheck && !state.approvedTasteForRound) {
              const gate = yield* helpers.runMilestoneQualityGate({
                tag: `pre-r${round}`,
                round,
                isExitAttempt: true,
                forceLandOnGaps: false,
              });
              if (gate.outcome === 'challenger_unavailable') {
                yield* helpers.closeoutAndPrune('challenger_unavailable');
                return {
                  kind: 'return' as const,
                  value: {
                    status: 'challenger_unavailable',
                    rounds: round - 1,
                    landedCuts: state.landedCuts,
                  },
                };
              }
              if (gate.outcome === 'done') {
                yield* helpers.closeoutAndPrune('goal_met');
                return {
                  kind: 'return' as const,
                  value: { status: 'goal_met', rounds: round - 1, landedCuts: state.landedCuts },
                };
              }
              if (gate.outcome === 'continue_with_taste' && gate.approvedTaste) {
                state.approvedTasteForRound = gate.approvedTaste;
                roundScout = {
                  ...roundScout,
                  readyForConvergenceCheck: false,
                  confessionDirective: `Owner approved these optional bets to build next: ${gate.approvedTaste}. Propose the single cleanest cohesive cut.`,
                };
              }
            }
          }
        }
      }

      // Roll fresh Builder thread on the SAME persistent worktree every 4 rounds so context stays crisp
      if (state.workerThread && state.roundsOnCurrentThread >= 4) {
        yield* helpers.settleBuilderThread(
          `settle-context-roll-r${round}`,
          state.workerThread.threadId,
          `⚪ ${init.slug} r${round - 1}`,
          'context rollover on persistent branch'
        );
        state.workerThread = undefined;
        state.roundsOnCurrentThread = 0;
      }

      const roadmapForConfess =
        state.workerThread === undefined
          ? yield* step(
              `read-roadmap-confess-r${round}`,
              { returns: Schema.String },
              Effect.sync(() => readRoadmap(init.runDir))
            )
          : '';

      const confessPrompt = buildConfessionPrompt({
        goal: state.activeGoal,
        measureSummary: state.measureSummary,
        round,
        priorHeadDiff: state.lastDiffStat,
        contextNotes: state.activeContextNotes,
        roadmap: roadmapForConfess,
        freshRound: state.workerThread === undefined,
        scout: roundScout,
        v2: true,
        mode: state.activeMode,
        visionDigest: ctx.visionDigest,
        antiBloatBanner: antiBloat.banner,
        antiBloatTriggered: antiBloat.triggered,
        challengerGaps: state.lastChallengerGaps,
        persistentBranch: true,
        uncagedFirstPrinciples: isV9 && ctx.publicApiAllowed,
      });

      if (state.workerThread === undefined && state.worktreePath === init.projectRoot) {
        // Create the ONE persistent worktree and branch for this entire Pandora run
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
              state.currentBranch,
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
            if (!tid) throw new Error(`t3 thread start returned no threadId: ${res.stdout}`);
            return { threadId: tid, branch: state.currentBranch };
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
            const shown = JSON.parse(showRes.stdout) as {
              messages?: Array<{ role?: string; text?: string }>;
            };
            const lastAssistant = [...(shown.messages ?? [])]
              .reverse()
              .find((m) => m.role === 'assistant' && m.text?.trim());
            const replyText = lastAssistant?.text ?? '';
            if (!replyText.trim() || isQuotaOrTransientReply(replyText)) {
              throw new Error(
                `Builder thread ${started.threadId} ended on a quota/transient stop: ${replyText.slice(0, 200)}`
              );
            }
            return replyText;
          })
        );
        const meta = yield* helpers.resolveWorkerMeta(`worker-meta-r${round}`);
        state.worktreePath = meta.worktreePath;
        state.currentBranch = meta.branch;
        state.branchBaseSha = meta.headSha;
        state.prevHeadSha = meta.headSha;
        state.metaResolved = true;
      } else if (state.workerThread === undefined) {
        // Roll fresh Builder thread on the SAME existing persistent worktree
        const confess = yield* agent(`worker-r${round}-confess`, {
          project: init.projectRoot,
          brief: confessPrompt,
          model: resolveAntigravityModel(ctx.workerModel),
          workspace: { type: 'existing_worktree', worktreePath: state.worktreePath },
          runtimeMode: 'full-access',
          title: `🔥 ${init.slug} r${round}`,
          timeout: '4 hours',
        });
        state.workerThread = confess.thread;
        workerReply = confess.value;
      } else {
        // Continue on the SAME persistent Builder thread and worktree
        const confess = yield* agent(`worker-r${round}-confess`, {
          thread: state.workerThread,
          brief: confessPrompt,
          timeout: '4 hours',
        });
        workerReply = confess.value;
      }
    }

    for (let attempt = 1; attempt <= ctx.maxRejections + 1; attempt += 1) {
      const roadmap = yield* step(
        `read-roadmap-r${round}-a${attempt}`,
        { returns: Schema.String },
        Effect.sync(() => readRoadmap(init.runDir))
      );

      const founder = yield* agent(`founder-r${round}-a${attempt}`, {
        project: init.projectRoot,
        brief: buildFounderPrompt({
          goal: state.activeGoal,
          policyTable: init.policyTable,
          measureSummary: state.measureSummary,
          lastDiffStat: state.lastDiffStat,
          lastCommitMsg: state.lastCommitMsg,
          lastRoundElapsedMinutes: state.lastRoundElapsedMinutes,
          scout: roundScout,
          workerReply:
            isQuotaOrTransientReply(workerReply) && state.workerThread?.threadId
              ? `[NOTE: Cached reply captured during a transient stop. Run \`t3 thread show --messages 4 ${state.workerThread.threadId}\` first to read the resumed proposal.]\n\n${workerReply}`
              : workerReply,
          roadmap,
          round,
          attempt,
          landHint: payload.landHint ?? V5_PRE_LAND_GATE,
          mode: state.activeMode,
          visionDigest: ctx.visionDigest,
          antiBloatBanner: antiBloat.banner,
          antiBloatTriggered: antiBloat.triggered,
          approvedTasteForRound: state.approvedTasteForRound,
          persistentBranch: true,
          consecutiveStallRounds: state.consecutiveStallRounds,
          autonomousStallPivot: isV8,
          uncagedFirstPrinciples: isV9 && ctx.publicApiAllowed,
          stretchMomentum: isV9,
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
        approveProductTaste: Boolean(state.approvedTasteForRound),
      });

      if (enforced.denyDoors.length > 0) {
        yield* helpers.closeoutAndPrune('denied_door');
        return {
          kind: 'stop' as const,
          reason: `Denied door(s) crossed in r${round}: ${enforced.denyDoors.join(', ')}`,
        };
      }

      if (enforced.action === 'goal_met') {
        if (state.approvedTasteForRound && attempt <= ctx.maxRejections) {
          const remindPush = yield* agent(`worker-r${round}-taste-remind-${attempt}`, {
            thread: state.workerThread!,
            brief: `Owner explicitly approved these optional bets: ${state.approvedTasteForRound}\n\nDo not skip them. Propose ONE cohesive cut implementing the top approved bet cleanly.`,
            timeout: '4 hours',
          });
          workerReply = remindPush.value;
          continue;
        }
        const gate = yield* helpers.runMilestoneQualityGate({
          tag: `exit-r${round}-a${attempt}`,
          round,
          isExitAttempt: true,
          forceLandOnGaps: false,
        });
        if (gate.outcome === 'challenger_unavailable') {
          yield* helpers.closeoutAndPrune('challenger_unavailable');
          return {
            kind: 'return' as const,
            value: {
              status: 'challenger_unavailable',
              rounds: round - 1,
              landedCuts: state.landedCuts,
            },
          };
        }
        if (gate.outcome === 'done') {
          yield* helpers.closeoutAndPrune('goal_met');
          return {
            kind: 'return' as const,
            value: { status: 'goal_met', rounds: round - 1, landedCuts: state.landedCuts },
          };
        }
        if (gate.outcome === 'continue_with_taste' && gate.approvedTaste) {
          state.approvedTasteForRound = gate.approvedTaste;
          if (round === state.maxRounds && state.tasteRolloverBumps < 1) {
            state.maxRounds += 1;
            state.tasteRolloverBumps += 1;
          }
          const tastePush = yield* agent(`worker-r${round}-taste-${attempt}`, {
            thread: state.workerThread!,
            brief: `Owner approved these optional bets to build next: ${gate.approvedTaste}\n\nDo NOT edit files yet. Give me your top cohesive cut(s).`,
            timeout: '4 hours',
          });
          workerReply = tastePush.value;
          continue;
        }
        if (gate.outcome === 'gaps_remain' && attempt <= ctx.maxRejections) {
          const gapLines = state.lastChallengerGaps
            .map(
              (g: ChallengerGap, i: number) =>
                `${i + 1}. [${g.severity} ${g.layer}] ${g.summary} (${g.evidence}) -> ${g.fixDirection}`
            )
            .join('\n');
          const gapPush = yield* agent(`worker-r${round}-challenger-${attempt}`, {
            thread: state.workerThread!,
            brief: `Hold on, independent verification found proven P0/P1 gaps still open:\n${gapLines}\n\nDo NOT edit files yet. Propose ONE cohesive cut fixing the highest-leverage gap cleanly from first principles.`,
            timeout: '4 hours',
          });
          workerReply = gapPush.value;
          continue;
        }
        approvedVerdict = null;
        break;
      }

      // v8/v9 only escalate to the owner when a real "ask" door is crossed; stall pivots run autonomously.
      // v10 keeps autonomous pivots for rounds 1-4 of a stall, then triggers a sustained-plateau ask at >=5.
      // v7 preserves its original 2-round stall pivot escalation for replay compatibility.
      const v10SustainedPlateau =
        isV10 && state.consecutiveStallRounds >= 5 && Boolean(roundScout?.plateauAlert);
      const isStallPivot = isV10
        ? (enforced.action === 'escalate_human' && enforced.askDoors.length > 0) ||
          v10SustainedPlateau
        : isV8
          ? enforced.action === 'escalate_human' && enforced.askDoors.length > 0
          : enforced.action === 'escalate_human' ||
            (enforced.action === 'execute' &&
              state.consecutiveStallRounds >= 2 &&
              Boolean(roundScout?.plateauAlert));

      if (
        isV8 &&
        !v10SustainedPlateau &&
        enforced.action === 'escalate_human' &&
        enforced.askDoors.length === 0
      ) {
        if (verdict.chosenCutTitle && verdict.founderMessage.trim()) {
          state.consecutiveStallRounds = 0;
          approvedVerdict = { ...verdict, action: 'execute' };
          break;
        }
      }

      if (isStallPivot) {
        const isStallOnly =
          enforced.action !== 'escalate_human' || enforced.askDoors.length === 0;
        const waitName = isStallOnly
          ? `stall-pivot-r${round}-a${attempt}`
          : `door-r${round}-a${attempt}`;
        const cutLabel = (verdict.chosenCutTitle ?? init.slug).slice(0, 48);
        const settledTitle = isStallOnly ? `pivot: ${init.slug}` : `${init.slug}: ${cutLabel}`;
        const askKind = isStallOnly ? 'stall-pivot' : 'one-way-door';
        const askDoorsList =
          enforced.askDoors.length > 0 ? enforced.askDoors : ['stall-pivot'];
        const pivotSummary =
          verdict.humanDecisionSummary ??
          (isStallOnly
            ? `${state.consecutiveStallRounds} consecutive rounds stalled (${roundScout?.plateauReason || 'plateau detected'}). Proposed next cut: ${verdict.chosenCutTitle || '(unnamed)'}.\n\n${verdict.founderMessage}`
            : verdict.founderMessage);

        yield* step(
          `notify-${waitName}`,
          { returns: DoorNotifySchema },
          Effect.tryPromise(async () => {
            const prompt = buildDoorConciergePrompt({
              slug: init.slug,
              round,
              cutTitle: verdict.chosenCutTitle ?? init.slug,
              askDoors: askDoorsList,
              summary: pivotSummary,
              runId: ctx.runId,
              waitName,
              settledTitle,
            });
            return startConciergeThread(init.projectRoot, settledTitle, prompt);
          })
        );

        const answer = yield* ask(waitName, {
          kind: askKind,
          title: `Pandora r${round}: ${verdict.chosenCutTitle ?? init.slug} (${askDoorsList.join(', ')})`,
          choices: [
            { value: 'approve', description: 'Approve and execute this cut/pivot' },
            {
              value: 'dig_deeper',
              description: 'Reject this cut and push Builder for a different bet',
              requireReason: true,
            },
            { value: 'stop', description: 'Stop this Pandora run', requireReason: true },
          ],
          data: { cut: verdict.chosenCutTitle, askDoors: askDoorsList, summary: pivotSummary },
          timeout: '7 days',
        });

        if (Option.isNone(answer) || answer.value.choice === 'stop') {
          yield* helpers.closeoutAndPrune('owner_stopped');
          return {
            kind: 'stop' as const,
            reason: `Owner stopped at r${round}: ${Option.isSome(answer) ? (answer.value.reason ?? 'stopped') : 'timed out'}`,
          };
        }

        if (answer.value.choice === 'approve') {
          state.consecutiveStallRounds = 0;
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

        state.consecutiveStallRounds = 0;
        const push = yield* agent(`worker-r${round}-pushback-owner-${attempt}`, {
          thread: state.workerThread!,
          brief:
            answer.value.reason ||
            'Skip that cut. Give me a bolder whole-layer architectural cut inside our boundaries.',
          timeout: '4 hours',
        });
        workerReply = push.value;
        continue;
      }

      if (enforced.action === 'reject_dig_deeper') {
        if (attempt > ctx.maxRejections) {
          state.consecutiveStallRounds += 1;
          approvedVerdict = null;
          break;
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
        if (state.workerThread) {
          yield* helpers.settleBuilderThread(
            `settle-reset-r${round}`,
            state.workerThread.threadId,
            `⚪ ${init.slug} r${round}`,
            'worker_reset'
          );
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
        state.roundsOnCurrentThread = 0;
        approvedVerdict = null;
        break;
      }

      approvedVerdict = verdict;
      break;
    }

    if (!approvedVerdict) {
      return { kind: 'continue' as const };
    }
    return { kind: 'execute' as const, approvedVerdict, roundScout };
  });
}
