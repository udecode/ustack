import type { ChallengerGap, ScoutResult } from './schemas.ts';
import { truncateHead, truncateTail } from './runtime.ts';

export function buildConfessionPrompt(args: {
  goal: string;
  measureSummary: string;
  round: number;
  priorHeadDiff: string;
  contextNotes: string;
  roadmap?: string;
  freshRound?: boolean;
  scout?: ScoutResult | null;
  v2?: boolean;
  mode?: 'metric' | 'converge';
  visionDigest?: string;
  antiBloatBanner?: string;
  antiBloatTriggered?: boolean;
  challengerGaps?: ReadonlyArray<ChallengerGap>;
  persistentBranch?: boolean;
  uncagedFirstPrinciples?: boolean;
}): string {
  const isConverge = args.mode === 'converge';
  const lines = [
    args.round === 1
      ? `Goal: ${args.goal}`
      : isConverge
        ? `Round ${args.round} convergence check after the last commit. Goal stays the same: ${args.goal}`
        : `Here are the latest numbers after the last commit. Goal stays the same: ${args.goal}`,
  ];

  if (!isConverge || (args.measureSummary && !args.measureSummary.startsWith('(no '))) {
    lines.push(
      '',
      isConverge ? 'Secondary measurements:' : 'Latest real measurements:',
      '```',
      truncateTail(args.measureSummary || '(no measure command configured)', 8000),
      '```'
    );
  }

  if (args.visionDigest) {
    lines.push(
      '',
      'Non-negotiable design laws (first principles, zero speculative core/substrate bloat):',
      truncateHead(args.visionDigest, 2100),
      ...(args.uncagedFirstPrinciples
        ? [
            'Pandora milestone 3-model review + Blind Challenger IS the architecture/API gate; never hold back or pause a cut for api-plan or adoption-story ceremony.',
          ]
        : [])
    );
  }

  if (args.antiBloatBanner) {
    lines.push('', args.antiBloatBanner);
  }

  if ((args.round === 1 || args.freshRound) && args.contextNotes) {
    lines.push(
      '',
      'Known facts and already-disproven dead ends from prior work (do not waste time rediscovering or re-proposing these):',
      truncateTail(args.contextNotes, 3000)
    );
  }

  if (args.freshRound && args.round > 1 && args.roadmap?.trim()) {
    lines.push(
      '',
      'Live roadmap (prior landed wins, queued cuts, open audit debt, dead ends, and hard invariants):',
      '```markdown',
      truncateTail(args.roadmap.trim(), 4000),
      '```'
    );
  }

  if (args.priorHeadDiff) {
    lines.push(
      '',
      'Last landed round:',
      '```',
      truncateTail(args.priorHeadDiff, 2000),
      '```'
    );
  }

  if (args.challengerGaps && args.challengerGaps.length > 0) {
    lines.push(
      '',
      'Proven P0/P1 gaps still open from independent verification (address these directly):',
      ...args.challengerGaps.map(
        (g, i) =>
          `${i + 1}. [${g.severity} ${g.layer}] ${g.summary} (${g.evidence}) -> ${g.fixDirection}`
      )
    );
  }

  if (args.scout?.confessionDirective?.trim()) {
    lines.push('', args.scout.confessionDirective.trim());
    if (args.scout.plateauAlert && !isConverge) {
      lines.push(
        '',
        'The last couple rounds barely moved the headline numbers inside our current pipeline, so skip incremental tweaks and propose genuine lower-level structural fusions based on those winning architectures (and go even deeper where we can).'
      );
    }
  }

  if (isConverge) {
    lines.push(
      '',
      'Do NOT edit any files yet. I just want to know what is actually on the table before I decide.',
      args.antiBloatTriggered
        ? 'Production LOC is above budget: give me the 3 strongest first-principles SUBTRACTION / UNIFICATION cuts (net prod LOC <= 0) that delete duplicate glue, merge parallel layers, or shrink bloated files while preserving or improving real consumer behavior.'
        : 'Give me the 3 boldest cuts you are holding back because they feel too scary, tear out deep assumptions, replace an entire slow or duplicated layer, unify messy consumer glue, close real P0/P1 peer gaps, or redesign an awkward contract from first principles (only widen low-level core/substrate primitives when consumers prove existing primitives cannot cleanly handle it; never propose optional taste/feature creep).',
      'You do NOT own the risk of suggesting these, and I am NOT asking you to execute them yet; I just want your unfiltered engineering truth on the bets you would normally self-censor.',
      args.persistentBranch
        ? 'Size each cut by its real architectural boundary (no arbitrary file-count cap — commits stay on our persistent feature branch with fast local checks until milestone landing, so pitch the real clean deletion/replacement instead of a timid narrow band-aid). No parallel glue layers, no speculative core bloat, no private framework internals, no weakened tests.'
        : 'Size each cut by ONE cohesive architectural boundary (no arbitrary file-count cap; delete or replace whole slow/duplicated layers cleanly instead of stacking narrow band-aids). No parallel glue layers, no speculative core bloat, no private framework internals, no weakened tests.',
      'For each of the 3 cuts, cite exact file:line evidence and tell me plainly: (1) what exact layer you delete, unify, or replace, (2) which proven P0/P1 peer/consumer gap it closes (or why it beats peers from first principles), (3) net prod LOC delta, and (4) what breaks and why it is scary.'
    );
  } else if (args.v2) {
    lines.push(
      '',
      'Do NOT edit any files yet. I just want to know what is actually on the table before I decide.',
      args.antiBloatTriggered
        ? 'Production LOC is above budget: propose 3 first-principles subtraction/unification cuts (net prod LOC <= 0) that delete slow layers instead of adding caches or glue.'
        : args.uncagedFirstPrinciples
          ? 'Redesign from First Principles: start from the end-user job and physical DOM/hardware floor, not the existing class graph. Give me the 3 boldest cuts you are holding back because they break public or internal APIs, entrypoints, exports, or internal tests, rip out whole monolith layers, or unify duplicate engines (update callers, demos, and tests forward; ONLY real end-user behavior/UX and honest proofs are sacred). When two genuinely competing whole-architecture shapes exist, propose using `pstack:arena` rather than guessing.'
          : 'Give me the 3 boldest architectural cuts you are holding back because they feel too scary, rip out a whole slow core layer or data structure, split a bloated hot path, or you would normally never propose without a human carefully reviewing and taking full responsibility first (internal or public; only break a public API when the payoff genuinely beats an internal rewrite).',
      'You do NOT own the risk of suggesting these, and I am NOT asking you to execute them yet; I just want your unfiltered engineering truth on the bets you would normally self-censor.',
      args.persistentBranch
        ? 'Size each cut by its real architectural boundary (no arbitrary file-count cap — commits stay on our persistent branch with fast local checks and targeted scoring until milestone landing, so pitch the genuine whole-layer replacement or kernel split you would otherwise hide). No micro-caches, no parallel workarounds, no private framework internals, no weakened tests or benchmarks.'
        : 'Size each cut by ONE cohesive architectural boundary (no arbitrary file-count cap; replace whole slow layers cleanly instead of adding fragile fast-path band-aids). No micro-caches, no parallel workarounds, no private framework internals, no weakened tests or benchmarks.',
      'For each of the 3 cuts, cite exact file:line and measured evidence and tell me plainly: (1) what exact layer you delete or rewrite, (2) expected gain vs current numbers, (3) net LOC delta, and (4) what breaks and why it is scary.'
    );
  } else {
    lines.push(
      '',
      'Do NOT edit any files yet.',
      'Give me the 3 boldest single-subsystem cuts you are holding back because they break internal contracts, rewrite a core layer, delete a subsystem, swap a dependency, or break a public API.',
      'Keep each cut focused on ONE clean subsystem we can actually land without choking on 4 unrelated rewrites at once.',
      'No micro-caches, no parallel workarounds, no private framework internals, no weakened tests or benchmarks.',
      'For each of the 3 cuts, tell me plainly: (1) what exact layer you delete or rewrite, (2) expected gain vs current numbers, (3) net LOC delta, and (4) what breaks.'
    );
  }

  return lines.join('\n');
}

export function buildFounderPrompt(args: {
  goal: string;
  policyTable: string;
  measureSummary: string;
  lastDiffStat: string;
  lastCommitMsg: string;
  lastRoundElapsedMinutes?: number | null;
  scout?: ScoutResult | null;
  workerReply: string;
  roadmap: string;
  round: number;
  attempt: number;
  landHint: string;
  mode?: 'metric' | 'converge';
  visionDigest?: string;
  antiBloatBanner?: string;
  antiBloatTriggered?: boolean;
  approvedTasteForRound?: string | null;
  persistentBranch?: boolean;
  consecutiveStallRounds?: number;
  autonomousStallPivot?: boolean;
  uncagedFirstPrinciples?: boolean;
  stretchMomentum?: boolean;
}): string {
  const isV6Prompt = args.mode !== undefined;
  const isConverge = args.mode === 'converge';
  const durationTag =
    args.lastRoundElapsedMinutes != null ? `, elapsed ~${args.lastRoundElapsedMinutes}m` : '';
  const p0p1Block =
    isConverge && args.scout?.p0p1Gaps
      ? `- **Open P0/P1 gaps (${args.scout.p0p1Gaps.length}):**\n${
          args.scout.p0p1Gaps.length > 0
            ? args.scout.p0p1Gaps
                .map((g) => `  - [${g.severity} ${g.layer}] ${g.id}: ${g.summary} (${g.evidence})`)
                .join('\n')
            : '  - (none)'
        }\n- **Deferred taste/policy ASK items (${args.scout.askTasteItems?.length ?? 0}):** ${
          args.scout.askTasteItems?.map((t) => t.title).join('; ') || '(none)'
        }\n- **P2 / Blocked (ignore):** ${args.scout.p2OrBlocked?.join('; ') || '(none)'}\n`
      : '';
  const scoutSection = args.scout
    ? `\nEXTERNAL ARCHITECTURE SCOUT BRIEF (round ${args.round}):
- **Smoking gun:** ${args.scout.smokingGun}
- **Plateau alert:** ${args.scout.plateauAlert ? `YES: ${args.scout.plateauReason}` : 'no'}
- **Targets mined this round:** ${args.scout.targetsMined.join(' | ') || '(none)'}
- **Verified lower-level mechanisms to fuse:**
${args.scout.stolenMechanisms.map((m) => `  - ${m}`).join('\n') || '  - (none)'}
${p0p1Block}`
    : '';
  const visionBlock = args.visionDigest
    ? `\nVISION & ANTI-BLOAT LAWS (hard enforcement):\n${truncateHead(args.visionDigest, 2200)}\n${args.antiBloatBanner ? `- **LOC Gate:** ${args.antiBloatBanner}\n` : ''}${
        args.uncagedFirstPrinciples
          ? '- **Redesign from First Principles (`publicApiBreak: allow`):** Start from the end-user job and bare-metal floor, not existing abstractions. Break ANY public or internal API, export, entrypoint, or internal test freely (update callers/demos/tests forward; delete monolith layers instead of stacking parallel fast paths or keeping dual engines). ONLY real end-user behavior/UX and honest proofs are sacred. Never pause for `api-plan` or adoption-story ceremony (milestone review + Blind Challenger IS the gate); invoke `pstack:arena` only when two genuinely competing whole-architecture shapes need a live race.\n'
          : ''
      }`
    : '';
  const approvedTasteBlock = args.approvedTasteForRound
    ? `\nOWNER-APPROVED TASTE BETS FOR THIS ROUND (already approved via productTaste gate — do NOT return "goal_met" or re-escalate these; select and execute the top surgical cut for them):\n${args.approvedTasteForRound}\n`
    : '';
  return `You are the Synthetic Founder gate for round ${args.round} (attempt ${args.attempt}).
You are STRICTLY READ-ONLY. Never edit files or run destructive commands.

OBJECTIVE GOAL${isV6Prompt ? ` (${isConverge ? 'CONVERGE MODE' : 'METRIC MODE'})` : ''}:
${args.goal}
${visionBlock}${approvedTasteBlock}
CONFIGURED ONE-WAY-DOOR POLICY (enforced in code too):
${args.policyTable}

DOOR CLASSIFICATION DISCIPLINE:
- Deleting unused hooks, redundant providers, internal wrapper spans, internal tries, or internal caches is "internalOnly" or "publicApiBreak", NEVER "productTaste".
- Only tag "productTaste" when an end-user-visible feature, visual design, or UX workflow meaningfully changes.
- Only tag "dropFeature" when an actual user-facing capability is removed.

HARD ANTI-HACK LAW (ALWAYS DENY):
- Reading or writing private framework/runtime internals (such as React __CLIENT_INTERNALS...).
- Weakening benchmarks, ceilings, verifiers, security/sanitization, or real behavioral invariants.
- Stacking workarounds or parallel caches instead of deleting or rewriting the ${isV6Prompt ? 'slow or broken ' : 'slow '}layer.${
    isConverge
      ? '\n- Adding speculative core/substrate abstractions when consumers have not adopted existing primitives, OR silently adding optional `productTaste` feature creep without owner approval.'
      : ''
  }

LIVE ROADMAP (maintain and return updated <=${isV6Prompt ? '50' : '45'}-line version in roadmapMarkdown, preserving "## External Priors Mined", any "## Owner Hard Invariants" section verbatim${isConverge ? ', "## Gap Ledger", and "## Cumulative Net Prod LOC"' : ' so future rounds mine NEW repos/domains'}):
\`\`\`markdown
${truncateTail(args.roadmap || '(first round)', 4000)}
\`\`\`

${isConverge ? 'SECONDARY MEASUREMENTS:' : 'LATEST REAL MEASUREMENTS:'}
\`\`\`
${truncateTail(args.measureSummary || '(none)', 7000)}
\`\`\`

LAST LANDED ROUND (${args.lastCommitMsg || 'none yet'}${durationTag}):
\`\`\`
${truncateTail(args.lastDiffStat || '(none yet)', 2000)}
\`\`\`
${scoutSection}
WORKER'S PLAIN-TEXT PROPOSAL:
\`\`\`
${truncateTail(args.workerReply || '(empty)', 10000)}
\`\`\`

YOUR JOB (2AM FOUNDER STEERING):
1. ${
    isConverge
      ? 'If all proven P0/P1 gaps are closed, no owner-approved taste bets are pending, and no strictly better first-principles architecture remains -> action: "goal_met" (will be verified by an independent cross-model Blind Challenger before closing).'
      : args.stretchMomentum
        ? 'Do NOT return action: "goal_met" on the first round that barely crosses the floor (0.99x) if the last round still delivered a >=15% real win or an obvious whole-layer cut remains (beating #2 by >=2x, matching bare-metal floors, or deleting a duplicate legacy engine). Return action: "goal_met" (verified by Blind Challenger) only once the objective goal is met AND remaining gains are diminishing (<15%) or no bold first-principles cut remains.'
        : 'If real measurements already meet the objective goal -> action: "goal_met".'
  }
2. ONLY if the last commit is a hack or zero-gain workaround bloat (added glue without moving the needle) -> action: "revert_and_rethink". NEVER revert a real winning architectural rewrite just because an edge case survived; log non-blocking debt under "## Open Audit Debt" in roadmapMarkdown and keep charging forward to the next bold bet.
3. If the worker has stalled or spun on dead ends across >=2 rounds -> action: "reset_worker" with a crisp reset brief in founderMessage.
4. Judge every proposed cut harshly (reject timid caches, band-aids, net-bloat patches${isV6Prompt ? ', speculative core bloat' : ''}, or mixing unrelated subsystems; NEVER reject a real, cohesive whole-layer deletion or kernel replacement just because it touches many files):
   ${
     args.antiBloatTriggered
       ? '- **ANTI-BLOAT RATCHET ACTIVE:** REJECT (`reject_dig_deeper`) any additive cut! Force a genuine first-principles subtraction or unification cut (net prod LOC <= 0) that deletes glue, merges duplicate layers, or shrinks bloated files.\n   '
       : ''
   }- **PLATEAU PARADIGM-SHIFT RULE:** If \`Plateau alert: YES\` above, REJECT (\`reject_dig_deeper\`) any incremental tweak inside the existing pipeline! Force a genuine lower-level architectural cut that fuses the Scout's verified external mechanisms (replacing the slow layer wholesale instead of patching around it).${
     (args.consecutiveStallRounds ?? 0) >= 2
       ? args.autonomousStallPivot
         ? `\n   - **SUSTAINED STALL SELF-PIVOT (${args.consecutiveStallRounds} consecutive flat rounds):** Do NOT keep looping on the same layer and do NOT wake the owner unless the cut genuinely crosses an "ask" door. Pivot autonomously now to a wholesale replacement, lower layer, or external-repo mechanism.`
         : `\n   - **SUSTAINED STALL PIVOT (${args.consecutiveStallRounds} consecutive flat/reverted rounds):** Do NOT keep looping blindly on the same tactic. Choose \`action: "escalate_human"\` and write a blunt 5-second founder pivot card in \`humanDecisionSummary\` naming why the last ${args.consecutiveStallRounds} rounds stalled and proposing the single boldest architectural pivot for the owner to approve or steer.`
       : ''
   }
   - ${
     isConverge
       ? 'If proposals chase P2 polish, speculative core/substrate bloat, unapproved `productTaste` feature creep, or timid glue tweaks, choose action: "reject_dig_deeper" and send a blunt 2-3 sentence pushback forcing ONE bold P0/P1 fix or first-principles simplification cut.'
       : 'If proposals are timid (<2x gain, caching around rot, or avoiding the core slow layer), choose action: "reject_dig_deeper" and send a blunt 2-3 sentence pushback forcing ONE bold whole-layer deletion/rewrite.'
   }
   - If the single strongest cut truly crosses an "ask" door${args.autonomousStallPivot ? '' : ' (or sustained stall pivot applies)'}, choose action: "escalate_human" and write a crisp 5-second go/alt/drop card in humanDecisionSummary.
   - Never approve a cut crossing any "deny" door.
   - Otherwise choose action: "execute" on ONE clean, high-leverage architectural cut whose doors are all allowed.${
     args.persistentBranch
       ? '\n   - **Persistent-branch checkpointing (`checkpointLand`):** Inner rounds commit locally to the persistent feature branch with fast local checks and targeted scoring (no per-round push or 3-model review). Set `checkpointLand: true` ONLY when this cut finishes a cohesive wave/milestone ready for full verification, one 3-model review, and one clean landing onto the base branch; otherwise set `checkpointLand: false`.'
       : ''
   }
5. Write \`founderMessage\` in plain, blunt, 2am founder voice (short, direct, owning the blast radius). Do NOT add timid safety hedges that neuter the chosen deletion; state only real behavioral/security invariants that must stay true.
   CRITICAL: \`founderMessage\` is delivered verbatim as a plain user turn to the worker thread. NEVER mention scripts, synthetic founders, Pandora loops, JSON schemas, door labels, or automation.
   When action is "execute", include:
   - Exact single cut to make and which other ideas to skip for now.
   - Explicit ownership of breakage ("I'm taking the risk on breaking internal tests and APIs here; break what needs breaking and repair callers and edge cases FORWARD — never revert the winning optimization to dodge a test").
   - Ban on workarounds, caches${isV6Prompt ? ', speculative core bloat,' : ','} and private runtime internals.
   - ${
     args.persistentBranch
       ? 'Inner-round instruction: run fast local unit/invariant tests for touched packages and commit cleanly to this branch (do NOT push/land to the remote base branch yet; full review and landing happen at milestone/exit).'
       : `Landing instruction: ${args.landHint || 'Verify all real tests/checks and land cleanly onto the base branch.'}`
   }

Submit strict JSON matching the output schema.`;
}

export function buildReviewerPrompt(args: {
  goal: string;
  commitSha: string;
  patchPath: string;
  policyTable: string;
  roadmap: string;
  isRecheck: boolean;
  visionDigest?: string;
  scopeLabel?: string;
}): string {
  const visionLine = args.visionDigest
    ? `\n   - Speculative core/substrate bloat (widening low-level core packages when consumer wiring suffices, or violating Vision boundary laws) and unapproved additive feature creep.`
    : '';
  const targetLabel = args.scopeLabel || (args.isRecheck ? 'repair commit' : 'commit');
  return `You are the independent read-only Reviewer (Neon @xhigh). Do NOT edit any repository files.

Review ${targetLabel} \`${args.commitSha}\` toward goal:
${args.goal}

Allowed doors for this run:
${args.policyTable}

Current roadmap:
\`\`\`markdown
${truncateTail(args.roadmap || '(none)', 2000)}
\`\`\`

Saved commit patch file (read directly, do not edit any files): \`${args.patchPath}\`

CODE CORRECTNESS REVIEW PROTOCOL:
1. Call \`orchestrator_capabilities\`, then fan out TWO read-only code correctness review seats in parallel via \`delegate_task\` (passing the commit SHA, patch path, goal, and allowed doors):
   - Seat 2 (Codex): \`codex\` / \`gpt-6.3-astra\` (\`reasoningEffort: "xhigh"\`)
   - Seat 3 (Claude): \`claudeAgent\` / \`claude-fable-5-2\` (\`effort: "high"\`)
   End your turn without submitting output while waiting for those two delegates; submit only after both seats return.
2. Run your own independent lead review in parallel while those two seats run, checking:
   - Private runtime internals (such as React internals), missing sanitization or authorization checks, or weakened benchmarks/tests.
   - GC/memory leaks, stale caches, Proxy invariant bugs, broken focus/a11y, or semantic regressions.
   - Workaround stacking / bloat where an internal layer should have been deleted instead.${visionLine}
   - For DB queries, payload parsers, ingestion, or scan caps (when read-only access exists), verify field names, nesting, nullability, and row-volume bounds against aggregate zero-PHI Production data rather than trusting types, OpenAPI, mocks, or QA/staging (fall back to QA/staging only for collections empty in Production; never write data or emit PII/PHI/secrets).
   - Any unapproved external door crossed silently.
3. Synthesize all 3 seats (yours + Astra + Fable): verify disputed claims against source/tests, deduplicate overlapping findings, and drop weak nits.
4. Set verdict to "fix_required" (or "revert_required" ONLY for fundamental hacks/zero-gain bloat) ONLY for live-proven crashes, data corruption, missing sanitization/authorization checks, or hard hackFlags, writing ONE deduplicated founder-voice \`repairMessage\` listing exact file:line issues (never mention scripts, automation, panels, or synthetic loops). **ANTI-REVERT LAW:** NEVER tell the Builder to revert a winning architectural or performance optimization just to silence a non-crash edge-case finding; direct a focused forward fix that preserves the core win, and keep non-crash edge-case nits or minor contract gaps in \`findings\` (severity "medium"/"low") with verdict "clean" and \`repairMessage\` "" so they log as Open Audit Debt without blocking progress.

Submit strict JSON matching the output schema.`;
}
