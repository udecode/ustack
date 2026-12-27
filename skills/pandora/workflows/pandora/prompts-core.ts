import type { ChallengerGap, ScoutResult } from './schemas.ts';
import { truncateHead, truncateTail } from './runtime.ts';

export function formatChallengerGapLines(gaps: ReadonlyArray<ChallengerGap>): string[] {
  return gaps.map(
    (g, i) => `${i + 1}. [${g.severity} ${g.layer}] ${g.summary} (${g.evidence}) -> ${g.fixDirection}`
  );
}

export function buildConfessionPrompt(args: {
  goal: string;
  measureSummary: string;
  round: number;
  priorHeadDiff: string;
  contextNotes: string;
  roadmap?: string;
  freshRound?: boolean;
  scout?: ScoutResult | null;
  mode: 'metric' | 'converge';
  visionDigest?: string;
  challengerGaps?: ReadonlyArray<ChallengerGap>;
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
        ? ['Pandora milestone 3-model review + Blind Challenger IS the architecture/API gate; never hold back or pause a cut for api-plan or adoption-story ceremony.']
        : [])
    );
  }
  if ((args.round === 1 || args.freshRound) && args.contextNotes) {
    lines.push('', 'Known facts and disproven dead ends from prior work (do not rediscover or re-propose):', truncateTail(args.contextNotes, 3000));
  }
  if (args.freshRound && args.round > 1 && args.roadmap?.trim()) {
    lines.push('', 'Live roadmap (prior landed wins, queued cuts, open audit debt, dead ends, hard invariants):', '```markdown', truncateTail(args.roadmap.trim(), 4000), '```');
  }
  if (args.priorHeadDiff) {
    lines.push('', 'Last landed round:', '```', truncateTail(args.priorHeadDiff, 2000), '```');
  }
  if (args.challengerGaps?.length) {
    lines.push('', 'Proven P0/P1 gaps still open from independent verification (address directly):', ...formatChallengerGapLines(args.challengerGaps));
  }
  if (args.scout?.confessionDirective?.trim()) {
    lines.push('', args.scout.confessionDirective.trim());
    if (args.scout.plateauAlert && !isConverge) {
      lines.push('', 'The last couple rounds barely moved the headline numbers inside our current pipeline, so skip incremental tweaks and propose genuine lower-level structural fusions based on those winning architectures.');
    }
  }

  const pitch = isConverge
    ? 'Think like a Greenfield SOTA project from zero with ZERO effort, rewrite-size, or callsite-count filter: give me the 3 boldest cuts you are holding back because they feel too scary, touch 100+ files, span multiple waves, replace a whole core/view/codec/runtime architecture with a strictly superior from-zero design beyond every direct peer, delete duplicate engines, or close proven P0/P1 gaps (never propose optional productTaste feature creep; if a bold greenfield bet has unproven runtime physics, propose a bounded clean-room control-arm pilot against plain baseline + current code before committing or rejecting it).'
    : args.uncagedFirstPrinciples
      ? 'Greenfield SOTA from First Principles (ZERO effort, rewrite-size, or worthness filter): start from the end-user job and physical DOM/hardware floor, not the existing class graph or direct peers. Give me the 3 boldest cuts you are holding back because they break public or internal APIs, entrypoints, exports, or 100+ consumer files, rip out whole monolith layers, unify duplicate engines/codecs/views, or introduce a superior greenfield substrate (update callers, demos, and tests forward; ONLY real end-user behavior/UX and honest proofs are sacred). When two genuinely competing whole-architecture shapes exist or runtime physics are unproven, propose a clean-room control-arm pilot or `pstack:arena` rather than guessing or self-censoring.'
      : 'Greenfield SOTA from zero (ZERO effort or worthness filter): give me the 3 boldest architectural cuts you are holding back because they feel too scary, rip out a whole slow core/view/codec layer or data structure, touch many files, or you would normally never propose without human sign-off first (internal or public; propose a clean-room control-arm pilot first if runtime physics are unproven).';

  lines.push(
    '',
    'Do NOT edit any files yet. I just want to know what is actually on the table before I decide.',
    pitch,
    'You do NOT own the risk of suggesting these, and I am NOT asking you to execute them yet; I just want your unfiltered engineering truth on the bets you would normally self-censor.',
    isConverge
      ? 'Size each cut by its real architectural boundary (no arbitrary file-count cap — commits stay on our persistent feature branch with fast local checks until milestone landing). No parallel glue layers, no speculative core bloat, no private framework internals, no weakened tests.'
      : 'Size each cut by its real architectural boundary (no arbitrary file-count cap — commits stay on our persistent branch with fast local checks and targeted scoring until milestone landing). No micro-caches, no parallel workarounds, no private framework internals, no weakened tests or benchmarks.',
    isConverge
      ? 'For each of the 3 cuts, cite exact file:line evidence and state plainly: (1) what exact layer you delete, unify, or replace, (2) which proven P0/P1 peer/consumer gap it closes (or why it beats peers from first principles), (3) net prod LOC delta, and (4) what breaks and why it is scary.'
      : 'For each of the 3 cuts, cite exact file:line and measured evidence and state plainly: (1) what exact layer you delete or rewrite, (2) expected gain vs current numbers, (3) net LOC delta, and (4) what breaks and why it is scary.'
  );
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
  mode: 'metric' | 'converge';
  visionDigest?: string;
  approvedTasteForRound?: string | null;
  consecutiveStallRounds?: number;
  uncagedFirstPrinciples?: boolean;
}): string {
  const isConverge = args.mode === 'converge';
  const durationTag = args.lastRoundElapsedMinutes != null ? `, elapsed ~${args.lastRoundElapsedMinutes}m` : '';
  const p0p1Block =
    isConverge && args.scout?.p0p1Gaps
      ? `- **Open P0/P1 gaps (${args.scout.p0p1Gaps.length}):**\n${
          args.scout.p0p1Gaps.length > 0
            ? args.scout.p0p1Gaps.map((g) => `  - [${g.severity} ${g.layer}] ${g.id}: ${g.summary} (${g.evidence})`).join('\n')
            : '  - (none)'
        }\n- **Deferred taste/policy ASK items (${args.scout.askTasteItems?.length ?? 0}):** ${args.scout.askTasteItems?.map((t) => t.title).join('; ') || '(none)'}\n- **P2 / Blocked (ignore):** ${args.scout.p2OrBlocked?.join('; ') || '(none)'}\n`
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
    ? `\nVISION & FIRST-PRINCIPLES LAWS (hard enforcement):\n${truncateHead(args.visionDigest, 2200)}\n${
        args.uncagedFirstPrinciples
          ? '- **Redesign from First Principles (`publicApiBreak: allow`):** Start from the end-user job and bare-metal floor, not existing abstractions. Break ANY public or internal API, export, entrypoint, or internal test freely (update callers/demos/tests forward; delete monolith layers instead of stacking parallel fast paths or keeping dual engines). ONLY real end-user behavior/UX and honest proofs are sacred. Never pause for `api-plan` or adoption-story ceremony (milestone review + Blind Challenger IS the gate); invoke `pstack:arena` only when two genuinely competing whole-architecture shapes need a live race.\n'
          : ''
      }`
    : '';
  const approvedTasteBlock = args.approvedTasteForRound
    ? `\nOWNER-APPROVED TASTE BETS FOR THIS ROUND (already approved via productTaste gate — do NOT return "goal_met" or re-escalate; select and execute the top surgical cut for them):\n${args.approvedTasteForRound}\n`
    : '';

  return `You are the Synthetic Founder gate for round ${args.round} (attempt ${args.attempt}).
You are STRICTLY READ-ONLY. Never edit files or run destructive commands.

OBJECTIVE GOAL (${isConverge ? 'CONVERGE MODE' : 'METRIC MODE'}):
${args.goal}
${visionBlock}${approvedTasteBlock}
CONFIGURED ONE-WAY-DOOR POLICY (enforced in code too):
${args.policyTable}

DOOR CLASSIFICATION DISCIPLINE:
- Deleting unused hooks, redundant providers, internal wrappers, tries, or caches is "internalOnly" or "publicApiBreak", NEVER "productTaste".
- Only tag "productTaste" when end-user-visible UI/UX changes; only tag "dropFeature" when a user-facing capability is removed.

HARD ANTI-HACK LAW (ALWAYS DENY):
- Private framework/runtime internals (e.g. React __CLIENT_INTERNALS...).
- Weakening benchmarks, ceilings, verifiers, security/sanitization, or real behavioral invariants.
- Stacking workarounds or parallel caches instead of deleting or rewriting the slow or broken layer.${
    isConverge ? '\n- Speculative core/substrate abstractions when consumers have not adopted existing primitives, OR unapproved `productTaste` feature creep.' : ''
  }

LIVE ROADMAP (return updated <=50-line version in roadmapMarkdown, preserving "## External Priors Mined", any "## Owner Hard Invariants" verbatim${isConverge ? ', and "## Gap Ledger"' : ' so future rounds mine NEW repos/domains'}):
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
      ? 'If all proven P0/P1 gaps are closed, no owner-approved taste bets are pending, and no strictly superior Greenfield SOTA architecture remains unprobed or unexecuted -> action: "goal_met" (verified by independent cross-model Blind Challenger). NEVER return "goal_met" if a bold greenfield cut was dismissed without empirical control-arm disproof.'
      : 'Do NOT return action: "goal_met" on the first round that barely crosses the floor (0.99x) if the last round still delivered a >=15% real win or an obvious whole-layer Greenfield SOTA cut remains (beating #2 by >=2x, matching bare-metal floors, or deleting a duplicate legacy engine). Return action: "goal_met" (verified by Blind Challenger) only once the objective goal is met AND remaining gains are diminishing (<15%) or no bold Greenfield SOTA cut remains.'
  }
2. ONLY if the last commit is a hack or zero-gain workaround bloat -> action: "revert_and_rethink". NEVER revert a real winning rewrite for a surviving edge case; log non-blocking debt under "## Open Audit Debt" in roadmapMarkdown and keep charging forward.
3. If the worker stalled or spun on dead ends across >=2 rounds -> action: "reset_worker" with a crisp reset brief in founderMessage.
4. Judge every proposed cut with **Greenfield SOTA ambition (ZERO effort, rewrite-size, or codemod-count cowardice)**:
   - **NEVER REJECT ON EFFORT OR SIZE:** Never reject a superior greenfield architecture (new view model, unified codec IR, kernel/engine replacement) because it touches 100+ consumer files or spans multiple waves. If a bold greenfield cut is too wide for one clean commit, **accept its direction, decompose it into ordered verifiable waves on \`roadmapMarkdown\`, and execute Wave 1 immediately** instead of rejecting it as "too big."
   - **PEER-LOC FLOOR & CLEAN-ROOM SPEC REWRITE:** Never mistake high local LOC for "earned edge cases." Any subsystem \`>3x\` its lean peer LOC floor or split across parallel domain folders defaults to a clean-room rewrite against its behavioral spec + hard delete rather than incremental trimming. Separate real 70-90% cuts from delusional ones with the spec/oracle, never with fear of deletion.
   - **NO-STOP (UPGRADE-OR-PROVE) & CLEAN-ROOM PILOT LAW:** Never dismiss a bold greenfield structural proposal with "STOP / keep as-is" on intuition, habit, or paper arguments. If a prior pilot missed a real spec bar, demand an even better SOTA design that clears 100% of the behavioral oracle while keeping the cut. When runtime physics (heap, latency, bundle, DX, or fuzz correctness) are unproven, approve a bounded clean-room control-arm pilot (comparing plain baseline + current code + peers in an ignored artifact dir) first; reject a bold proposal ONLY with live empirical disproof on disk or a hard Vision/security violation.
   - **REJECT TIMIDITY & BLOAT:** Reject timid caches, band-aids, net-bloat patches, speculative core bloat, or cramming unrelated hacks into one commit.
   - **PLATEAU PARADIGM-SHIFT RULE:** If \`Plateau alert: YES\` above, REJECT (\`reject_dig_deeper\`) any incremental tweak inside the existing pipeline! Force a genuine lower-level Greenfield SOTA cut that fuses the Scout's verified external mechanisms.${
     (args.consecutiveStallRounds ?? 0) >= 2
       ? `\n   - **SUSTAINED STALL SELF-PIVOT (${args.consecutiveStallRounds} consecutive flat rounds):** Do NOT keep looping on the same layer and do NOT wake the owner unless the cut genuinely crosses an "ask" door. Pivot autonomously now to a wholesale replacement, lower layer, or external-repo mechanism.`
       : ''
   }
   - ${
     isConverge
       ? 'If proposals chase P2 polish, speculative core/substrate bloat, unapproved `productTaste` feature creep, or timid glue tweaks, choose action: "reject_dig_deeper" and send a blunt 2-3 sentence pushback forcing ONE bold Greenfield SOTA cut or P0/P1 unification.'
       : 'If proposals are timid (<2x gain, caching around rot, or avoiding the core slow layer), choose action: "reject_dig_deeper" and send a blunt 2-3 sentence pushback forcing ONE bold whole-layer Greenfield SOTA deletion/rewrite.'
   }
   - If the single strongest cut truly crosses an "ask" door, choose action: "escalate_human" with a crisp 5-second go/alt/drop card in humanDecisionSummary. Never approve any "deny" door.
   - Otherwise choose action: "execute" on ONE clean, high-leverage architectural cut whose doors are all allowed.
   - **Persistent-branch checkpointing (\`checkpointLand\`):** Inner rounds commit locally to the persistent feature branch with fast local checks and targeted scoring. Set \`checkpointLand: true\` ONLY when this cut finishes a cohesive wave/milestone ready for full verification, one 3-model review, and one clean landing onto the base branch; otherwise \`checkpointLand: false\`.
5. Write \`founderMessage\` in plain, blunt, 2am founder voice (short, direct, owning the blast radius). Do NOT add timid safety hedges; state only real behavioral/security invariants.
   CRITICAL: \`founderMessage\` is delivered verbatim as a plain user turn to the worker thread. NEVER mention scripts, synthetic founders, Pandora loops, JSON schemas, door labels, or automation.
   When action is "execute", include: exact single cut (and which ideas to skip), explicit ownership of breakage ("I'm taking the risk on breaking internal tests and APIs here; break what needs breaking and repair callers and edge cases FORWARD — never revert the winning optimization to dodge a test"), ban on workarounds/caches/speculative core bloat/private runtime internals, and inner-round instruction (run fast local unit/invariant tests and commit cleanly to this branch; do NOT push/land to remote base yet).

Submit strict JSON matching the output schema.`;
}

export function buildReviewerPrompt(args: {
  goal: string;
  commitSha: string;
  patchPath: string;
  policyTable: string;
  roadmap: string;
  visionDigest?: string;
}): string {
  const visionLine = args.visionDigest
    ? '\n   - Speculative core/substrate bloat (widening low-level core packages when consumer wiring suffices, or violating Vision boundary laws) and unapproved additive feature creep.'
    : '';
  return `You are the independent read-only Reviewer (Neon @xhigh). Do NOT edit any repository files.

Review cumulative milestone diff \`${args.commitSha}\` toward goal:
${args.goal}

Allowed doors for this run:
${args.policyTable}

Current roadmap:
\`\`\`markdown
${truncateTail(args.roadmap || '(none)', 2000)}
\`\`\`

Saved commit patch file (read directly, do not edit any files): \`${args.patchPath}\`

CODE CORRECTNESS REVIEW PROTOCOL:
1. Call \`orchestrator_capabilities\`, then fan out TWO read-only code correctness review seats in parallel via \`delegate_task\` (passing commit SHA, patch path, goal, and allowed doors):
   - Seat 2 (Codex): \`codex\` / \`gpt-6.3-astra\` (\`reasoningEffort: "high"\`)
   - Seat 3 (Claude): \`claudeAgent\` / \`claude-opus-5-6\` (\`effort: "xhigh"\`, or \`"high"\` per \`.claude/pstack-models.md\`)
   End your turn without submitting output while waiting for those two delegates; submit only after both seats return.
2. Run your own independent lead review in parallel, checking:
   - Private runtime internals (e.g. React internals), missing sanitization/authorization checks, or weakened benchmarks/tests.
   - GC/memory leaks, stale caches, Proxy invariant bugs, broken focus/a11y, or semantic regressions.
   - Workaround stacking / bloat where an internal layer should have been deleted instead.${visionLine}
   - For DB queries, payload parsers, ingestion, or scan caps (when read-only access exists), verify field names, nesting, nullability, and row-volume bounds against aggregate zero-PHI Production data rather than trusting types, OpenAPI, mocks, or QA/staging (QA/staging only for collections empty in Production; never write data or emit PII/PHI/secrets).
   - Any unapproved external door crossed silently.
3. Synthesize all 3 seats (yours + Astra + Opus): verify disputed claims against source/tests, deduplicate findings, and drop weak nits.
4. Set verdict to "fix_required" (or "revert_required" ONLY for fundamental hacks/zero-gain bloat) ONLY for live-proven crashes, data corruption, missing sanitization/authorization checks, or hard hackFlags, writing ONE deduplicated founder-voice \`repairMessage\` listing exact file:line issues (never mention scripts, automation, panels, or synthetic loops). **ANTI-REVERT LAW:** NEVER tell the Builder to revert a winning architectural or performance optimization just to silence a non-crash edge-case finding; direct a focused forward fix that preserves the core win, and keep non-crash edge-case nits in \`findings\` (severity "medium"/"low") with verdict "clean" and \`repairMessage\` "" so they log as Open Audit Debt.

Submit strict JSON matching the output schema.`;
}
