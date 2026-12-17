import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { LocDelta, Verdict } from './schemas.ts';
import {
  AuditSchema,
  DiffSchema,
  LocDeltaSchema,
  MeasureSchema,
  RoundSummarySchema,
} from './schemas.ts';
import {
  V5_PRE_LAND_GATE,
  appendAuditDebt,
  appendRoadmapLines,
  checkLanded,
  execAsync,
  readMaxRoundsOverride,
  readRoadmap,
  resolveAntigravityModel,
  resolveDiffRange,
  runGit,
  runShell,
} from './runtime.ts';
import { buildReviewerPrompt } from './prompts-core.ts';
import type { V6Context, V6Helpers, V6RunResult, V6State } from './body-v6-confess.ts';

const { step, agent, within } = T3;

export function runV6PostExecPhase(args: {
  ctx: V6Context;
  state: V6State;
  helpers: V6Helpers;
  round: number;
  antiBloat: { triggered: boolean; banner: string };
  roundStart: { readonly startedAtMs: number } | null;
  approvedVerdict: Verdict | null;
  runWorkerExec: boolean;
}) {
  return Effect.gen(function* () {
    const { ctx, state, helpers, round, antiBloat, roundStart, approvedVerdict } = args;
    const { isV2, isV3, isV5, isV6, init, payload, scoreCmd } = ctx;

    if (args.runWorkerExec && approvedVerdict) {
      const antiBloatExecGuard =
        isV6 && antiBloat.triggered
          ? `\n\nANTI-BLOAT PRE-LAND REQUIREMENT: Before landing, verify via \`git diff --numstat\` that your net production LOC delta (excluding tests/docs) is <= 0. Do not land an additive commit while the anti-bloat ratchet is active.`
          : '';

      const execBrief = isV5
        ? `${approvedVerdict.founderMessage}${antiBloatExecGuard}\n\n${payload.landHint || V5_PRE_LAND_GATE}\nWork directly or with synchronous/native tools so your turn ends only after checks pass and the commit is landed.`
        : `${approvedVerdict.founderMessage}\n\nWork directly or with synchronous/native tools so your turn ends only after checks pass and the commit is landed.`;

      yield* agent(`worker-r${round}-exec`, {
        thread: state.workerThread!,
        brief: execBrief,
        timeout: '4 hours',
      });
    }

    const requireRemoteLanding =
      isV3 && Boolean(payload.landHint && init.baseRef.startsWith('origin/'));
    let diff = yield* step(
      `diff-r${round}`,
      { returns: DiffSchema },
      Effect.tryPromise(async () => {
        const headSha = await runGit(state.worktreePath, ['rev-parse', 'HEAD']);
        const landed = await checkLanded({
          cwd: state.worktreePath,
          prevSha: state.prevHeadSha,
          headSha,
          baseRef: init.baseRef,
          requireRemoteLanding,
        });
        const commitMsg = headSha
          ? await runGit(state.worktreePath, ['log', '-1', '--format=%s'])
          : '';
        const diffRange = await resolveDiffRange(state.worktreePath, state.prevHeadSha, headSha);
        const diffStat = headSha
          ? await runGit(state.worktreePath, ['diff', '--stat', diffRange])
          : '';
        const patchPath = resolve(init.runDir, `round-${round}.patch`);
        const patch = headSha ? await runGit(state.worktreePath, ['diff', diffRange]) : '';
        writeFileSync(patchPath, patch);
        return { headSha, commitMsg, diffStat, patchPath, landed };
      })
    );
    const execHeadSha = diff.landed ? diff.headSha : '';
    const execCommitMsg = diff.commitMsg;
    let repairHeadSha = '';
    let repairAttempted = false;
    let repairLanded = false;
    let roundAuditVerdict = 'clean';

    if (ctx.runAudit && diff.landed) {
      const roadmapForAudit = yield* step(
        `audit-roadmap-r${round}`,
        { returns: Schema.String },
        Effect.sync(() => readRoadmap(init.runDir))
      );

      const auditRes = yield* agent(`audit-r${round}`, {
        project: init.projectRoot,
        brief: buildReviewerPrompt({
          goal: isV6 ? state.activeGoal : payload.goal,
          commitSha: diff.headSha,
          patchPath: diff.patchPath,
          policyTable: init.policyTable,
          roadmap: roadmapForAudit,
          isRecheck: false,
          visionDigest: isV6 ? ctx.visionDigest : undefined,
        }),
        model: resolveAntigravityModel(ctx.auditorModel),
        workspace: { type: 'existing_worktree', worktreePath: state.worktreePath },
        runtimeMode: 'full-access',
        title: isV2 ? `👁️ pandora-reviewer r${round}` : `👁️ pandora-audit r${round}`,
        returns: AuditSchema,
        quiet: '30 minutes',
        timeout: '2 hours',
      });
      roundAuditVerdict = auditRes.value.verdict;

      if (auditRes.value.verdict !== 'clean') {
        repairAttempted = true;
        const antiBloatRepairGuard =
          isV6 && antiBloat.triggered
            ? `\nKeep net production LOC <= 0 while fixing these issues.`
            : '';
        const repairBrief = isV5
          ? `${auditRes.value.repairMessage || auditRes.value.summary}${antiBloatRepairGuard}\n\n${payload.landHint || V5_PRE_LAND_GATE}\nFix these exact issues cleanly and land the follow-up commit before ending your turn.`
          : `${auditRes.value.repairMessage || auditRes.value.summary}\n\nFix these exact issues cleanly and land the follow-up commit before ending your turn.`;
        yield* agent(`worker-r${round}-repair`, {
          thread: state.workerThread!,
          brief: repairBrief,
          timeout: '4 hours',
        });

        const repairDiff = yield* step(
          `diff-r${round}-repair`,
          { returns: DiffSchema },
          Effect.tryPromise(async () => {
            const headSha = await runGit(state.worktreePath, ['rev-parse', 'HEAD']);
            const landed = await checkLanded({
              cwd: state.worktreePath,
              prevSha: diff.headSha,
              headSha,
              baseRef: init.baseRef,
              requireRemoteLanding,
            });
            const commitMsg = headSha
              ? await runGit(state.worktreePath, ['log', '-1', '--format=%s'])
              : '';
            const diffRange = await resolveDiffRange(state.worktreePath, diff.headSha, headSha);
            const diffStat = headSha
              ? await runGit(state.worktreePath, ['diff', '--stat', diffRange])
              : '';
            const patchPath = resolve(init.runDir, `round-${round}-repair.patch`);
            const patch = headSha ? await runGit(state.worktreePath, ['diff', diffRange]) : '';
            writeFileSync(patchPath, patch);
            return { headSha, commitMsg, diffStat, patchPath, landed };
          })
        );

        if (repairDiff.landed) {
          repairLanded = true;
          repairHeadSha = repairDiff.headSha;
          diff = repairDiff;
          if (!isV2) {
            const recheck = yield* agent(`audit-r${round}-recheck`, {
              project: init.projectRoot,
              brief: buildReviewerPrompt({
                goal: payload.goal,
                commitSha: repairDiff.headSha,
                patchPath: repairDiff.patchPath,
                policyTable: init.policyTable,
                roadmap: roadmapForAudit,
                isRecheck: true,
              }),
              model: resolveAntigravityModel(ctx.auditorModel),
              workspace: { type: 'existing_worktree', worktreePath: state.worktreePath },
              runtimeMode: 'full-access',
              title: `👁️ pandora-audit r${round}-recheck`,
              returns: AuditSchema,
              quiet: '30 minutes',
              timeout: '2 hours',
            });
            roundAuditVerdict = recheck.value.verdict;

            if (recheck.value.findings.length > 0) {
              yield* step(
                `debt-r${round}-recheck`,
                { returns: Schema.Void },
                Effect.sync(() => {
                  appendAuditDebt(init.runDir, round, recheck.value.findings);
                })
              );
            }
          } else {
            roundAuditVerdict = 'fixed';
          }
        }
      } else if (auditRes.value.findings.length > 0) {
        yield* step(
          `debt-r${round}`,
          { returns: Schema.Void },
          Effect.sync(() => {
            appendAuditDebt(init.runDir, round, auditRes.value.findings);
          })
        );
      }
    }

    if (scoreCmd) {
      const measured = isV2
        ? yield* within(
            'pandora-score',
            { limit: 1 },
            step(
              `score-r${round}`,
              { returns: MeasureSchema },
              Effect.tryPromise(() => runShell(scoreCmd, state.worktreePath))
            )
          )
        : yield* step(
            `measure-r${round}`,
            { returns: MeasureSchema },
            Effect.tryPromise(() => runShell(scoreCmd, state.worktreePath))
          );
      state.measureSummary = measured.output;
    }

    let roundLocDelta: LocDelta | null = null;

    if (diff.landed) {
      if (isV6) {
        roundLocDelta = yield* step(
          `loc-delta-r${round}`,
          { returns: LocDeltaSchema },
          Effect.tryPromise(async () => {
            const shas = [...new Set([execHeadSha, repairHeadSha].filter(Boolean))];
            const chunks: string[] = [];
            for (const sha of shas) {
              const showRes = await execAsync(
                'git',
                ['show', '--numstat', '-z', '--format=', sha],
                { cwd: state.worktreePath }
              );
              if (showRes.exitCode === 0 && showRes.stdout) {
                chunks.push(showRes.stdout);
              }
            }
            const numstatPath = resolve(init.runDir, `round-${round}.numstat`);
            writeFileSync(numstatPath, chunks.join('\0'));
            const res = await execAsync('node', [
              init.policyScript,
              'loc-delta',
              '--numstat-file',
              numstatPath,
              '--cwd',
              state.worktreePath,
            ]);
            if (res.exitCode !== 0) {
              throw new Error(
                `policy.mjs loc-delta failed (exit ${res.exitCode}): ${res.stderr || res.stdout}`
              );
            }
            return JSON.parse(res.stdout) as LocDelta;
          })
        );
        state.cumulativeNetProdLoc += roundLocDelta.net;
        const byPath = new Map(state.trackedCeilingFiles.map((f) => [f.path, f]));
        for (const d of roundLocDelta.fileDeltas ?? []) {
          if (!d.exists || d.lines < 900 || d.net < 0) {
            byPath.delete(d.path);
          } else if (d.net > 0 && d.lines >= 900) {
            byPath.set(d.path, { path: d.path, lines: d.lines });
          }
        }
        for (const f of roundLocDelta.filesNearCeiling) {
          byPath.set(f.path, f);
        }
        state.trackedCeilingFiles = [...byPath.values()];
        state.approvedTasteForRound = null;
        if (state.lastChallengerGaps.length <= 1) {
          state.lastChallengerGaps = [];
        }
        state.zeroProgressRounds = 0;
        yield* step(
          `save-loc-r${round}`,
          { returns: Schema.Void },
          Effect.sync(() => {
            const rSign = roundLocDelta!.net >= 0 ? '+' : '';
            const cSign = state.cumulativeNetProdLoc >= 0 ? '+' : '';
            appendRoadmapLines(init.runDir, '## Cumulative Net Prod LOC', [
              `- [r${round}] ${rSign}${roundLocDelta!.net} prod LOC (+${roundLocDelta!.added}/-${roundLocDelta!.deleted} across ${roundLocDelta!.prodFiles} files) | Total: ${cSign}${state.cumulativeNetProdLoc}`,
            ]);
          })
        );
      }

      const card = yield* step(
        `cut-inbox-r${round}`,
        { returns: Schema.String },
        Effect.tryPromise(async () => {
          const cutTitle =
            approvedVerdict?.chosenCutTitle ||
            execCommitMsg ||
            diff.commitMsg ||
            `Round ${round}`;
          const cutSummary = (
            approvedVerdict?.reasoning ||
            execCommitMsg ||
            diff.commitMsg ||
            `Round ${round}`
          ).slice(0, 180);
          const logArgs = [
            init.policyScript,
            'log-cut',
            '--inbox',
            init.inboxFile,
            '--run-name',
            init.slug,
            '--round',
            String(round),
            '--title',
            cutTitle,
            '--commit',
            diff.headSha.slice(0, 10),
            '--doors',
            approvedVerdict?.crossedDoors.join(',') || 'internalOnly',
            '--summary',
            cutSummary,
            '--audit',
            roundAuditVerdict,
          ];
          if (scoreCmd && state.measureSummary) {
            const scoreLogPath = resolve(init.runDir, `score-r${round}.log`);
            writeFileSync(scoreLogPath, `${state.measureSummary}\n`);
            logArgs.push('--score-file', scoreLogPath);
          } else if (!scoreCmd) {
            if (isV6 && roundLocDelta) {
              const rSign = roundLocDelta.net >= 0 ? '+' : '';
              const cSign = state.cumulativeNetProdLoc >= 0 ? '+' : '';
              logArgs.push(
                '--impact',
                `${state.activeMode} (net prod LOC ${rSign}${roundLocDelta.net}, total ${cSign}${state.cumulativeNetProdLoc})`
              );
            } else {
              logArgs.push('--impact', 'n/a (no scoreCmd)');
            }
          }
          const res = await execAsync('node', logArgs);
          if (res.exitCode !== 0) {
            throw new Error(
              `policy.mjs log-cut failed (exit ${res.exitCode}): ${res.stderr || res.stdout}`
            );
          }
          const parsed = JSON.parse(res.stdout) as { card?: string };
          return (parsed.card ?? res.stdout).trim();
        })
      );
      state.landedCuts.push(card);

      if (isV2 && roundStart) {
        const summary = yield* step(
          `round-summary-r${round}`,
          { returns: RoundSummarySchema },
          Effect.tryPromise(async () => {
            const fullRange = await resolveDiffRange(
              state.worktreePath,
              state.prevHeadSha,
              diff.headSha
            );
            const fullDiffStat =
              (await runGit(state.worktreePath, ['diff', '--stat', fullRange])) || diff.diffStat;
            const elapsedMinutes = Math.max(
              1,
              Math.round((Date.now() - roundStart.startedAtMs) / 60000)
            );
            return { fullDiffStat, elapsedMinutes };
          })
        );
        state.lastDiffStat = summary.fullDiffStat;
        state.lastRoundElapsedMinutes = summary.elapsedMinutes;
      } else {
        state.lastDiffStat = diff.diffStat;
      }
      state.prevHeadSha = diff.headSha;
      state.lastCommitMsg = diff.commitMsg;
    } else if (isV6 && state.activeMode === 'converge') {
      state.zeroProgressRounds += 1;
      if (state.zeroProgressRounds >= 2) {
        yield* helpers.finalizeBuilderTitle('diminishing_returns');
        return {
          status: 'diminishing_returns',
          rounds: round,
          landedCuts: state.landedCuts,
        } as V6RunResult;
      }
    }

    state.maxRounds = readMaxRoundsOverride(init.runDir, state.maxRounds);
    if (isV5 && round < state.maxRounds && state.workerThread) {
      const finishedThreadId = state.workerThread.threadId;
      const finishedWorktree = state.worktreePath;
      const finishedBranch = state.currentBranch;
      yield* helpers.settleBuilderThread(
        `settle-builder-r${round}`,
        finishedThreadId,
        `⚪ ${init.slug} r${round}`,
        `r${round} rollover`
      );
      if (isV6) {
        const allRoundWorkLanded = diff.landed && (!repairAttempted || repairLanded);
        if (allRoundWorkLanded && finishedWorktree && finishedWorktree !== init.projectRoot) {
          state.pendingPrune = {
            worktreePath: finishedWorktree,
            branch: finishedBranch,
            headSha: diff.headSha,
          };
          state.reuseExistingWorktree = false;
        } else {
          state.reuseExistingWorktree = finishedWorktree !== init.projectRoot;
          state.metaResolved = true;
        }
        state.workerThread = undefined;
      } else {
        const pruneRes = yield* step(
          `prune-worktree-r${round}`,
          { returns: Schema.Struct({ pruned: Schema.Boolean }) },
          Effect.tryPromise(async () => {
            if (!diff.landed || !finishedWorktree || finishedWorktree === init.projectRoot) {
              return { pruned: false };
            }
            const safeToPrune =
              init.baseRef.includes('/') &&
              (await checkLanded({
                cwd: finishedWorktree,
                prevSha: '',
                headSha: diff.headSha,
                baseRef: init.baseRef,
                requireRemoteLanding: true,
              }));
            if (!safeToPrune) {
              return { pruned: false };
            }
            await execAsync('git', ['worktree', 'remove', '--force', finishedWorktree], {
              cwd: init.projectRoot,
            });
            if (finishedBranch && finishedBranch !== 'main' && finishedBranch !== 'next') {
              await execAsync('git', ['branch', '-D', finishedBranch], {
                cwd: init.projectRoot,
              });
            }
            return { pruned: true };
          })
        );
        if (pruneRes.pruned) {
          state.worktreePath = init.projectRoot;
          state.reuseExistingWorktree = false;
          state.metaResolved = false;
        } else {
          state.reuseExistingWorktree = true;
        }
        state.workerThread = undefined;
      }
    }

    return null;
  });
}
