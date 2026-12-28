import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ScoutResult, Verdict } from './schemas.ts';
import { MeasureSchema, ScoutSchema, VerdictSchema } from './schemas.ts';
import {
  appendScoutPriors,
  execAsync,
  isQuotaOrTransientReply,
  readRoadmap,
  resolveAntigravityModel,
  runGit,
  runShell,
  waitThreadAndReadReply,
  writeRoadmap,
} from './runtime.ts';
import { buildConvergeScoutPrompt, buildDoorConciergePrompt, buildScoutPrompt } from './prompts-scout.ts';
import { buildConfessionPrompt, buildFounderPrompt, formatChallengerGapLines } from './prompts-core.ts';
import {
  enforceVerdictStep,
  runScoredShellStep,
  startConciergeStep,
  waitInflightConfessStep,
  waitInflightExecStep,
} from './shared-steps.ts';
import type { PandoraContext, PandoraHelpers, PandoraRunResult, PandoraState } from './body-v7-milestone.ts';

const { step, agent, ask } = T3;

export type ConfessOutcome =
  | { kind: 'return'; value: PandoraRunResult }
  | { kind: 'stop'; reason: string }
  | { kind: 'continue' }
  | { kind: 'attached_exec'; roundScout: ScoutResult | null }
  | { kind: 'execute'; approvedVerdict: Verdict; roundScout: ScoutResult | null };

export function runConfessPhase(args: {
  ctx: PandoraContext;
  state: PandoraState;
  helpers: PandoraHelpers;
  round: number;
  inspectWorktreePath: string;
  isAttachWaitExec: boolean;
  isAttachWaitConfess: boolean;
}) {
  return Effect.gen(function* () {
    const { ctx, state, helpers, round, inspectWorktreePath, isAttachWaitExec, isAttachWaitConfess } = args;
    const { init, payload, scoreCmd, fastScoreCmd } = ctx;
    const sendBuilder = (stepName: string, brief: string) =>
      agent(stepName, { thread: state.workerThread!, brief, timeout: '4 hours' });
    const readRoadmapStep = (stepName: string) =>
      step(stepName, { returns: Schema.String }, Effect.sync(() => readRoadmap(init.runDir)));

    const finishOnGateOutcome = (gate: { outcome: string; approvedTaste: string | null }, doneStatus: string) =>
      Effect.gen(function* () {
        if (gate.outcome === 'challenger_unavailable' || gate.outcome === 'done') {
          const status = gate.outcome === 'done' ? doneStatus : 'challenger_unavailable';
          yield* helpers.closeoutAndPrune(status);
          return { kind: 'return' as const, value: { status, rounds: round - 1, landedCuts: state.landedCuts } };
        }
        return null;
      });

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
        const finished = yield* finishOnGateOutcome(gate, 'goal_achieved');
        if (finished) return finished;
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

    if (!isAttachWaitExec && state.worktreePath !== init.projectRoot) {
      const preHead = yield* step(
        `pre-head-r${round}`,
        { returns: Schema.Struct({ headSha: Schema.String, mergeBaseSha: Schema.String, commitMsg: Schema.String }) },
        Effect.tryPromise(async () => {
          const headSha = await runGit(state.worktreePath, ['rev-parse', 'HEAD']);
          const mergeBaseSha =
            state.branchBaseSha || (await runGit(state.worktreePath, ['merge-base', init.baseRef, 'HEAD']));
          const commitMsg = headSha ? await runGit(state.worktreePath, ['log', '-1', '--format=%s']) : '';
          return { headSha, mergeBaseSha, commitMsg };
        })
      );
      if (!state.branchBaseSha && preHead.mergeBaseSha) state.branchBaseSha = preHead.mergeBaseSha;
      if (fastScoreCmd && preHead.headSha && preHead.headSha !== state.lastFastScoredSha) {
        const preMeasured = yield* runScoredShellStep(`score-pre-r${round}`, fastScoreCmd, state.worktreePath);
        state.measureSummary = preMeasured.output;
        state.lastFastScoredSha = preHead.headSha;
        state.prevHeadSha = preHead.headSha;
        if (preHead.commitMsg) state.lastCommitMsg = preHead.commitMsg;
        if (fastScoreCmd === scoreCmd) state.lastFullScoredSha = preHead.headSha;
        yield* step(
          `save-pre-score-r${round}`,
          { returns: Schema.Void },
          Effect.sync(() => writeFileSync(resolve(init.runDir, `score-pre-r${round}.log`), `${state.measureSummary}\n`))
        );
      } else if (preHead.headSha && !state.prevHeadSha) {
        state.prevHeadSha = preHead.headSha;
      }
    }

    let approvedVerdict: Verdict | null = null;
    let roundScout: ScoutResult | null = null;

    if (isAttachWaitExec) {
      yield* waitInflightExecStep({ round, policyScript: init.policyScript, threadId: state.workerThread!.threadId });
      return { kind: 'attached_exec' as const, roundScout };
    }

    let workerReply = '';
    if (isAttachWaitConfess) {
      workerReply = yield* waitInflightConfessStep({
        round,
        policyScript: init.policyScript,
        threadId: state.workerThread!.threadId,
      });
    } else {
      const shouldRunScout =
        ctx.runScout &&
        ((round === ctx.startRound && !payload.skipInitialScout) ||
          state.consecutiveStallRounds >= 1 ||
          state.lastChallengerGaps.length > 0);
      if (shouldRunScout) {
        const roadmapForScout = yield* readRoadmapStep(`read-roadmap-scout-r${round}`);
        const scoutCommon = {
          goal: state.activeGoal, measureSummary: state.measureSummary, roadmap: roadmapForScout,
          lastDiffStat: state.lastDiffStat, lastCommitMsg: state.lastCommitMsg,
          researchHints: payload.researchHints ?? '', round, visionDigest: ctx.visionDigest,
          consecutiveStallRounds: state.consecutiveStallRounds,
          scouts: ctx.scouts,
        };
        const scoutBrief =
          state.activeMode === 'converge'
            ? buildConvergeScoutPrompt({ ...scoutCommon, peers: ctx.peers, consumers: ctx.consumers, outOfScope: ctx.outOfScope, challengerGaps: state.lastChallengerGaps })
            : buildScoutPrompt(scoutCommon);
        const scoutAttempt = yield* agent.try(`scout-r${round}`, {
          project: init.projectRoot,
          brief: scoutBrief,
          model: resolveAntigravityModel(ctx.scoutModel),
          workspace: { type: 'existing_worktree', worktreePath: inspectWorktreePath },
          runtimeMode: 'full-access',
          title: `🔭 pandora-scout r${round}`,
          returns: ScoutSchema,
          timeout: '35 minutes',
        });
        if (scoutAttempt.outcome === 'done') {
          roundScout = scoutAttempt.value;
          yield* step(
            `save-scout-r${round}`,
            { returns: Schema.Void },
            Effect.sync(() => {
              writeFileSync(resolve(init.runDir, `scout-r${round}.json`), `${JSON.stringify(roundScout, null, 2)}\n`);
              appendScoutPriors(init.runDir, round, roundScout!.targetsMined, roundScout!.smokingGun);
            })
          );
          if (state.activeMode === 'converge') {
            for (const item of roundScout.askTasteItems ?? []) {
              const key = item.title.toLowerCase();
              if (!state.askedTasteTitles.has(key) && !state.pendingTasteItems.some((e) => e.title.toLowerCase() === key)) {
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
              const finished = yield* finishOnGateOutcome(gate, 'goal_met');
              if (finished) return finished;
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

      const roadmapForConfess = state.workerThread === undefined ? yield* readRoadmapStep(`read-roadmap-confess-r${round}`) : '';

      const confessPrompt = buildConfessionPrompt({
        goal: state.activeGoal, measureSummary: state.measureSummary, round,
        priorHeadDiff: state.lastDiffStat, contextNotes: state.activeContextNotes,
        roadmap: roadmapForConfess, freshRound: state.workerThread === undefined,
        scout: roundScout, mode: state.activeMode, visionDigest: ctx.visionDigest,
        challengerGaps: state.lastChallengerGaps, uncagedFirstPrinciples: ctx.publicApiAllowed,
      });

      if (state.workerThread === undefined && state.worktreePath === init.projectRoot) {
        const started = yield* step(
          `start-builder-r${round}`,
          { returns: Schema.Struct({ threadId: Schema.String, branch: Schema.String }) },
          Effect.tryPromise(async () => {
            if (init.baseRef.includes('/')) {
              const slash = init.baseRef.indexOf('/');
              await execAsync('git', ['fetch', init.baseRef.slice(0, slash), init.baseRef.slice(slash + 1), '--quiet'], {
                cwd: init.projectRoot,
              });
            }
            const resolvedModel = resolveAntigravityModel(ctx.workerModel);
            const res = await execAsync(
              't3',
              [
                'thread', 'start', '--title', `🔥 ${init.slug} r${round}`,
                '--worktree', init.baseRef, '--branch', state.currentBranch,
                '--provider', resolvedModel.instanceId, '--model', resolvedModel.model,
                ...(resolvedModel.options ?? []).flatMap((opt) => ['--option', `${opt.id}=${String(opt.value)}`]),
                '--json', init.projectRoot, '-',
              ],
              { input: confessPrompt }
            );
            if (res.exitCode !== 0) {
              throw new Error(`t3 thread start failed for r${round} (exit ${res.exitCode}): ${res.stderr || res.stdout}`);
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
          Effect.tryPromise(() => waitThreadAndReadReply(init.policyScript, started.threadId, true))
        );
        const meta = yield* helpers.resolveWorkerMeta(`worker-meta-r${round}`);
        state.worktreePath = meta.worktreePath;
        state.currentBranch = meta.branch;
        state.branchBaseSha = meta.headSha;
        state.prevHeadSha = meta.headSha;
        state.metaResolved = true;
      } else if (state.workerThread === undefined) {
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
        workerReply = (yield* sendBuilder(`worker-r${round}-confess`, confessPrompt)).value;
      }
    }

    for (let attempt = 1; attempt <= ctx.maxRejections + 1; attempt += 1) {
      const roadmap = yield* readRoadmapStep(`read-roadmap-r${round}-a${attempt}`);
      const founder = yield* agent(`founder-r${round}-a${attempt}`, {
        project: init.projectRoot,
        brief: buildFounderPrompt({
          goal: state.activeGoal, policyTable: init.policyTable, measureSummary: state.measureSummary,
          lastDiffStat: state.lastDiffStat, lastCommitMsg: state.lastCommitMsg,
          lastRoundElapsedMinutes: state.lastRoundElapsedMinutes, scout: roundScout,
          workerReply:
            isQuotaOrTransientReply(workerReply) && state.workerThread?.threadId
              ? `[NOTE: Cached reply captured during a transient stop. Run \`t3 thread show --messages 4 ${state.workerThread.threadId}\` first to read the resumed proposal.]\n\n${workerReply}`
              : workerReply,
          roadmap, round, attempt, mode: state.activeMode, visionDigest: ctx.visionDigest,
          approvedTasteForRound: state.approvedTasteForRound,
          consecutiveStallRounds: state.consecutiveStallRounds,
          uncagedFirstPrinciples: ctx.publicApiAllowed,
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
        Effect.sync(() => writeRoadmap(init.runDir, verdict.roadmapMarkdown))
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
        return { kind: 'stop' as const, reason: `Denied door(s) crossed in r${round}: ${enforced.denyDoors.join(', ')}` };
      }

      if (enforced.action === 'goal_met') {
        if (state.approvedTasteForRound && attempt <= ctx.maxRejections) {
          workerReply = (yield* sendBuilder(
            `worker-r${round}-taste-remind-${attempt}`,
            `Owner explicitly approved these optional bets: ${state.approvedTasteForRound}\n\nDo not skip them. Propose ONE cohesive cut implementing the top approved bet cleanly.`
          )).value;
          continue;
        }
        const gate = yield* helpers.runMilestoneQualityGate({
          tag: `exit-r${round}-a${attempt}`, round, isExitAttempt: true, forceLandOnGaps: false,
        });
        const finished = yield* finishOnGateOutcome(gate, 'goal_met');
        if (finished) return finished;
        if (gate.outcome === 'continue_with_taste' && gate.approvedTaste) {
          state.approvedTasteForRound = gate.approvedTaste;
          if (round === state.maxRounds && state.tasteRolloverBumps < 1) {
            state.maxRounds += 1;
            state.tasteRolloverBumps += 1;
          }
          workerReply = (yield* sendBuilder(
            `worker-r${round}-taste-${attempt}`,
            `Owner approved these optional bets to build next: ${gate.approvedTaste}\n\nDo NOT edit files yet. Give me your top cohesive cut(s).`
          )).value;
          continue;
        }
        if (gate.outcome === 'gaps_remain' && attempt <= ctx.maxRejections) {
          workerReply = (yield* sendBuilder(
            `worker-r${round}-challenger-${attempt}`,
            `Hold on, independent verification found proven P0/P1 gaps still open:\n${formatChallengerGapLines(state.lastChallengerGaps).join('\n')}\n\nDo NOT edit files yet. Propose ONE cohesive cut fixing the highest-leverage gap cleanly from first principles.`
          )).value;
          continue;
        }
        approvedVerdict = null;
        break;
      }

      const sustainedPlateau = state.consecutiveStallRounds >= 5 && Boolean(roundScout?.plateauAlert);
      const needsOwnerAsk = (enforced.action === 'escalate_human' && enforced.askDoors.length > 0) || sustainedPlateau;

      if (
        !sustainedPlateau &&
        enforced.action === 'escalate_human' &&
        enforced.askDoors.length === 0 &&
        verdict.chosenCutTitle &&
        verdict.founderMessage.trim()
      ) {
        state.consecutiveStallRounds = 0;
        approvedVerdict = { ...verdict, action: 'execute' };
        break;
      }

      if (needsOwnerAsk) {
        const isStallOnly = enforced.action !== 'escalate_human' || enforced.askDoors.length === 0;
        const waitName = isStallOnly ? `stall-pivot-r${round}-a${attempt}` : `door-r${round}-a${attempt}`;
        const settledTitle = isStallOnly ? `pivot: ${init.slug}` : `${init.slug}: ${(verdict.chosenCutTitle ?? init.slug).slice(0, 48)}`;
        const askDoorsList = enforced.askDoors.length > 0 ? enforced.askDoors : ['stall-pivot'];
        const pivotSummary =
          verdict.humanDecisionSummary ??
          (isStallOnly
            ? `${state.consecutiveStallRounds} consecutive rounds stalled (${roundScout?.plateauReason || 'plateau detected'}). Proposed next cut: ${verdict.chosenCutTitle || '(unnamed)'}.\n\n${verdict.founderMessage}`
            : verdict.founderMessage);

        yield* startConciergeStep(
          `notify-${waitName}`,
          init.projectRoot,
          settledTitle,
          buildDoorConciergePrompt({
            slug: init.slug,
            round,
            cutTitle: verdict.chosenCutTitle ?? init.slug,
            askDoors: askDoorsList,
            summary: pivotSummary,
            runId: ctx.runId,
            waitName,
            settledTitle,
          })
        );

        const answer = yield* ask(waitName, {
          kind: isStallOnly ? 'stall-pivot' : 'one-way-door',
          title: `Pandora r${round}: ${verdict.chosenCutTitle ?? init.slug} (${askDoorsList.join(', ')})`,
          choices: [
            { value: 'approve', description: 'Approve and execute this cut/pivot' },
            { value: 'dig_deeper', description: 'Reject this cut and push Builder for a different bet', requireReason: true },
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

        state.consecutiveStallRounds = 0;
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
        workerReply = (yield* sendBuilder(
          `worker-r${round}-pushback-owner-${attempt}`,
          answer.value.reason || 'Skip that cut. Give me a bolder whole-layer architectural cut inside our boundaries.'
        )).value;
        continue;
      }

      if (enforced.action === 'reject_dig_deeper') {
        if (attempt > ctx.maxRejections) {
          state.consecutiveStallRounds += 1;
          approvedVerdict = null;
          break;
        }
        workerReply = (yield* sendBuilder(`worker-r${round}-pushback-${attempt}`, verdict.founderMessage)).value;
        continue;
      }

      if (enforced.action === 'reset_worker') {
        if (state.workerThread) {
          yield* helpers.settleBuilderThread(`settle-reset-r${round}`, state.workerThread.threadId, `⚪ ${init.slug} r${round}`, 'worker_reset');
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

    return approvedVerdict
      ? { kind: 'execute' as const, approvedVerdict, roundScout }
      : { kind: 'continue' as const };
  });
}
