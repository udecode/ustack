import type { ChallengerGap, ScoutTasteItem } from './schemas.ts';
import { formatChallengerGapLines } from './prompts-core.ts';
import { truncateHead, truncateTail } from './runtime.ts';

function buildConciergePrompt(args: {
  role: string;
  card: string;
  mappingLines: ReadonlyArray<string>;
  runId: string;
  waitName: string;
  settledTitle: string;
}): string {
  return `You are a thin Pandora ${args.role} relay thread for the owner.

TURN 1 (RIGHT NOW, DO NOT CALL ANY TOOLS):
Reply with ONLY the concise card below (plain, scannable, no filler), then end your turn and wait for the owner's reply:

${args.card}

---

TURN 2 (ONLY AFTER THE OWNER REPLIES):
1. Map the owner's reply to JSON:
${args.mappingLines.map((line) => `   - ${line}`).join('\n')}
2. Run this exact shell command (properly JSON-quoted):
   \`t3 workflow signal '<JSON>' --run ${args.runId} --wait ${args.waitName}\`
3. Rename this thread to \`${args.settledTitle}\` (dropping the orange circle) via \`t3_thread_update\` (\`action: "rename"\`), then settle it via \`t3_thread_organize\` (\`action: "settle"\`).
4. Reply with one short line confirming the choice sent to Pandora.`;
}

function buildArchitectFanoutBlock(scouts = 20): string {
  const scoutStep =
    scouts > 0
      ? `0. **Stage 0a Wide Literature Net (${scouts} parallel Helium scouts -> Stage 0b Neon @xhigh synthesis, BEFORE architect duel):**
   - Fan out ${scouts} parallel read-only scouts via \`delegate_task\` (\`mode: "async"\`, \`role: "research"\`, model \`gemini-helium\` with \`thought_level: "medium"\`, fallback \`gemini-4-hydrogen\` \`medium\`; omit \`target.providerInstanceId\` to stay on the active account; never use offline \`research\` subagent; chunk in batches of 20 if \`>20\`). Never spend \`Neon @xhigh\` on 20 web scouts.
   - Split evenly across **5 forced disjoint strata** (so scouts never echo the same 5 famous peers): (1) direct peer commits/issues/RFCs/postmortems, (2) adjacent systems engines in other languages/domains (Rust/C++/Swift editors, DB B-trees/MVCC, compilers, incremental layout, OS kernels), (3) academic white papers (arXiv, ACM, USENIX, PhD theses, classic 1980s-2020s papers), (4) forgotten engineering blogs, mailing lists, browser-engine bug trackers (Blink/WebKit/Gecko), and active specs, (5) production war stories, benchmark teardowns, and top dev-pain threads.
   - Require raw primary sources (\`curl\`, \`gh\`, shallow clone, paper HTML/PDF; web search only to locate raw URLs) and cap each scout reply to <=80 lines: source URLs/SHAs, extracted mechanism/invariant, trade-offs, and 1 falsifiable claim.
   - Wait for all ${scouts} scouts, synthesize their cross-domain findings FIRST in one pass on your \`@xhigh\` lead, and pass that compact synthesis + top primary URLs into the 2 architect seats below.
`
      : '';
  return `
LITERATURE NET + 3-MODEL @XHIGH ARCHITECT FAN-OUT (GREENFIELD SOTA DUEL, MANDATORY ON ROUND 1 & STALL PIVOTS):
Before synthesizing your JSON report, run a wide literature sweep plus an independent 3-model architecture pass with ZERO effort, rewrite-size, or codemod-count filtering so no single model anchors on the existing codebase:
${scoutStep}1. Call \`orchestrator_capabilities\`, then launch TWO read-only independent architect seats in parallel via \`delegate_task\` (\`mode: "async"\`, \`role: "design"\`, neutral plain engineering phrasing, quoting the goal, Vision laws, measurements, roadmap, and Stage 0b literature synthesis):
   - Seat 2 (Codex): \`codex\` / \`gpt-6.3-astra\` (\`reasoningEffort: "xhigh"\`)
   - Seat 3 (Claude): \`claudeAgent\` / \`claude-opus-5-6\` (\`effort: "xhigh"\`)
   Ask each seat to run read-only empirical probes (bundle metafiles, micro-benches, work counts, browser/DOM ablations, or repros) in scratch space, disprove any weak premise, enforce the **No-STOP (Upgrade-or-Prove)** rule (never stop at "keep as-is" or "too risky"; any pushback must design an even better SOTA replacement or prove a hard lower bound with a runnable test), price every subsystem against its **Peer-LOC Floor** (\`>3x\` lean peer LOC defaults to clean-room spec rewrite + hard delete), and duel TWO explicit shapes with ZERO effort/worthness censorship:
   - **Shape G (Greenfield SOTA from zero):** What you would build from scratch today fusing primitives *beyond* every direct peer (adjacent systems engines, compilers, storage B-trees, CRDT/OT papers, browser specs) regardless of effort or callsite count.
   - **Shape E (Hard-Cut Evolution):** Deepest structural cut on the current substrate, explicitly naming every permanent ceiling left behind vs Shape G.
   End your turn to wait for both seats (mark an unavailable seat skipped and continue).
2. Run your own independent lead investigation + probes in parallel (including out-of-domain systems beyond direct peers).
3. Synthesize all returned seats into the output schema: fold every live-proven smoking gun, bug repro, Greenfield SOTA mechanism, and contested Shape G bet needing a clean-room control-arm pilot into \`smokingGun\`, \`stolenMechanisms\`, \`p0p1Gaps\`, and \`confessionDirective\` (dropping a bold premise ONLY when a seat empirically disproved it on real runtime data, never on rewrite effort).
`;
}

export function buildConvergeScoutPrompt(args: {
  goal: string;
  visionDigest: string;
  peers: ReadonlyArray<string>;
  consumers: ReadonlyArray<string>;
  outOfScope: ReadonlyArray<string>;
  measureSummary: string;
  roadmap: string;
  lastDiffStat: string;
  lastCommitMsg: string;
  researchHints: string;
  challengerGaps: ReadonlyArray<ChallengerGap>;
  round: number;
  consecutiveStallRounds?: number;
  scouts?: number;
}): string {
  const peerLine = args.peers.join(', ') || '(discover the top 2-3 live reference products and OSS editors for this domain)';
  const consumerLine = args.consumers.join(', ') || '(audit the repo downstream apps, registry UI, and public docs consuming this subsystem)';
  const outLine = args.outOfScope.join('; ') || '(none explicitly set)';
  const challengerBlock = args.challengerGaps.length
    ? `\nPREVIOUSLY FLAGGED BLIND-CHALLENGER PROVEN GAPS (re-verify in live source which remain open):\n${formatChallengerGapLines(args.challengerGaps).join('\n')}\n`
    : '';
  const architectBlock =
    args.round === 1 || (args.consecutiveStallRounds ?? 0) >= 2
      ? buildArchitectFanoutBlock(args.scouts ?? 20)
      : '';
  return `You are the read-only Convergence Scout for round ${args.round}.
NEVER edit any repository files. Prevent inward-only tunnel vision and additive bloat by checking external peers, real downstream consumers, and first-principles simplicity.

OBJECTIVE GOAL:
${args.goal}

VISION & FIRST-PRINCIPLES LAWS (mandatory):
${truncateHead(args.visionDigest || '(none)', 2400)}

BOUNDARIES:
- Reference peers: ${peerLine}
- Downstream consumers to audit: ${consumerLine}
- Explicit out-of-scope / blocked (NEVER propose work on these): ${outLine}

LIVE ROADMAP:
\`\`\`markdown
${truncateTail(args.roadmap || '(first round)', 4000)}
\`\`\`${args.measureSummary && !args.measureSummary.startsWith('(no ') ? `\n\nSECONDARY METRIC CHECK:\n\`\`\`\n${truncateTail(args.measureSummary, 3500)}\n\`\`\`` : ''}

LAST LANDED ROUND (${args.lastCommitMsg || 'none yet'}):
\`\`\`
${truncateTail(args.lastDiffStat || '(none yet)', 1500)}
\`\`\`
${challengerBlock}${args.researchHints ? `\nOPTIONAL RESEARCH SEEDS:\n${truncateTail(args.researchHints, 1200)}\n` : ''}
YOUR 3-LENS GREENFIELD SOTA CONVERGENCE AUDIT PROTOCOL:
1. **Lens 1 (Greenfield SOTA Beyond Direct Peers + Peer-LOC Floor Audit):** Do NOT cap ambition at matching direct peers, and NEVER assume high local LOC means "earned edge cases." Price every subsystem against the leanest real-world peer in ${peerLine} BEFORE reading local files: any subsystem \`>3x\` its peer LOC floor or split across parallel domain folders (\`X/\` + \`features/X/\` + \`subpaths/X/\`) is presumed wrong architecture and defaults to clean-room rewrite against its behavioral spec + hard delete. Ask: if built from zero today with zero effort/codemod filter, what Greenfield SOTA architecture beats BOTH our repo AND ${peerLine} (fusing primitives from adjacent systems domains: code editors, storage B-trees, CRDT/OT papers, compilers, layout engines, browser specs)? Compare shipped code against ${peerLine} (check sibling repos in \`ls ..\`, local \`docs/research/\`, installed \`node_modules/\`, or shallow clones in \`/tmp/pandora-scout/<repo>\`) on BOTH capability AND inclusive subsystem LOC (not just minimal tree-shaken gzip).
2. **Lens 2 (Downstream Consumer Adoption, Live Data Reality & Real Bugs):** Walk actual call sites in ${consumerLine}. Check unwired flows, broken edge cases, duplicate app glue, and dead abstractions. Whenever the target reads DBs, external API payloads, stored docs, or enforces row caps, inspect live shapes, null/fill rates, nesting, and volumes via read-only aggregate zero-PHI queries (never mutate data or emit PII/PHI/secrets) instead of trusting types, OpenAPI, mocks, or fixtures. **Prefer Production over QA/staging**; inspect QA/staging only for collections with 0 rows in Production (label staging-only).
3. **Lens 3 (First-Principles Clean-Room Replacement & No-STOP Discipline):** Enforce Vision boundaries strictly. Never add speculative core bloat for nonexistent jobs, AND never defend a bloated or duplicate core/view/codec/feature architecture because replacing it cuts 70-90% of LOC, touches hundreds of files, or spans multiple waves. Separate real 70-90% cuts from delusional ones with the behavioral spec/oracle, never with fear of deletion. **No-STOP:** if an earlier cut attempt missed a fidelity bar, propose an even better SOTA design that hits 100% of the spec while keeping the cut (recommending a bounded clean-room control-arm pilot first whenever runtime physics are unproven, or multi-wave decomposition when already proven).${(args.consecutiveStallRounds ?? 0) >= 1 ? `\n- **Stall tracker:** ${args.consecutiveStallRounds} consecutive stall/flat round(s) observed. Diagnose the root architectural wall instead of pitching another small tweak.` : ''}
4. **Classify EVERY finding into 3 strict buckets (zero blending):**
   - \`p0p1Gaps\`: Proven \`P0\`/\`P1\` live bugs, Greenfield SOTA architectural ceilings (including contested bold bets needing a clean-room control-arm pilot before accepting or rejecting), unambiguous consumer wiring holes, or >=30% first-principles deletion cuts (cite exact \`file:line\`).
   - \`askTasteItems\`: Optional user-facing capabilities, \`productTaste\` UI/feature bets, or cross-app policy conflicts (surfaced as one batched owner card, never silently added).
   - \`p2OrBlocked\`: Diminishing-returns polish, rare edge cases, or external blocks. Log once and NEVER loop on them.
   - Set \`plateauAlert: true\` when >=2 consecutive rounds failed to reduce open P0/P1 gaps (or kept patching the same glue).
   - Set \`readyForConvergenceCheck: true\` ONLY when \`p0p1Gaps\` is empty so the independent cross-model Blind Challenger can verify convergence.
   - Format \`targetsMined\` as \`peer-or-consumer :: subsystem (file:line)\`. Write \`confessionDirective\` as a blunt, concise 2am founder message (<=15 lines) injected verbatim into the Builder's confession turn; NEVER mention Pandora, scouts, workflows, synthetic founders, JSON schemas, or automation.
${architectBlock}
Submit strict JSON matching the output schema.`;
}

export function buildBlindChallengerPrompt(args: {
  goal: string;
  visionDigest: string;
  peers: ReadonlyArray<string>;
  consumers: ReadonlyArray<string>;
  outOfScope: ReadonlyArray<string>;
  roadmap: string;
  round: number;
}): string {
  const peerLine = args.peers.join(', ') || '(top live and OSS peers for this domain)';
  const consumerLine = args.consumers.join(', ') || '(downstream apps and packages in this repo)';
  return `You are an independent, strictly read-only Cross-Model Convergence Verifier for round ${args.round}.
Do NOT edit any files. You have zero shared history with the Builder. Verify whether HEAD truly meets the goal with no major better architectural option or P0/P1 user-facing gap remaining, while rejecting feature creep and speculative core bloat.

OBJECTIVE GOAL:
${args.goal}

VISION & FIRST-PRINCIPLES LAWS:
${truncateHead(args.visionDigest || '(none)', 2400)}

SCOPE:
- Reference peers: ${peerLine}
- Downstream consumers to inspect on disk right now: ${consumerLine}
- Explicit out-of-scope / blocked (NEVER flag these as majorGaps): ${args.outOfScope.join('; ') || '(none)'}

CURRENT ROADMAP (verify claims directly in source):
\`\`\`markdown
${truncateTail(args.roadmap || '(none)', 3500)}
\`\`\`

VERIFICATION STANDARD:
1. Inspect live source code across core packages AND ${consumerLine} right now. Never guess from prose or roadmap claims. When the change touches DB loaders, schemas, external payload parsers, or row caps and read-only DB access exists, verify aggregate zero-PHI field names, null/fill rates, and volumes directly, preferring Production over QA/staging (QA/staging only for collections empty in Production, labeled staging-only; never mutate data or emit PII/PHI/secrets). Never return \`converged\` while a parser key or row cap is assumed only from types, OpenAPI, mocks, or QA fixtures.
2. Flag a gap in \`majorGaps\` ONLY if proven from real files/tests as: (a) P0/P1 live bug or data/state corruption, (b) major Greenfield SOTA architectural ceiling where a peer (${peerLine}) or from-zero first-principles redesign clearly beats our design, including any bold 50-90% cut dismissed with "STOP / keep as-is" instead of an even better SOTA mechanism or an empirical control-arm pilot disproof, (c) missing unambiguous consumer wiring or duplicate glue in ${consumerLine}, or (d) severe Vision/bloat violation (subsystem \`>3x\` its peer LOC floor without clean-room justification, split \`X/\` + \`features/X/\` + \`subpaths/X/\` trees, parallel duplicate engines, or \`>1,200\`-LOC monolith files).
3. Put optional \`productTaste\` additions, niche P2 polish, speculative abstractions, and Out-of-Scope/Blocked items in \`remainingP2AndBlocked\`.
4. Return \`verdict: "converged"\` with \`majorGaps: []\` when no proven P0/P1 gap or strictly better architecture remains; otherwise \`verdict: "gaps_remain"\` with concrete \`file:line\`-cited \`majorGaps\`.

Submit strict JSON matching the output schema.`;
}

export function buildScoutPrompt(args: {
  goal: string;
  measureSummary: string;
  roadmap: string;
  lastDiffStat: string;
  lastCommitMsg: string;
  researchHints: string;
  round: number;
  visionDigest?: string;
  consecutiveStallRounds?: number;
  scouts?: number;
}): string {
  const visionBlock = args.visionDigest
    ? `\nVISION & FIRST-PRINCIPLES LAWS (mandatory):\n${truncateHead(args.visionDigest, 2200)}\n`
    : '';
  const architectBlock =
    args.round === 1 || (args.consecutiveStallRounds ?? 0) >= 2
      ? buildArchitectFanoutBlock(args.scouts ?? 20)
      : '';
  return `You are the read-only Dynamic External Architecture Scout for round ${args.round}.
NEVER edit any repository files. Stop inward-only tunnel vision and surface deep lower-level architectures we can FUSE (combining the strongest invariants of winning systems + first-principles cuts deeper than any single repo).

OBJECTIVE GOAL:
${args.goal}
${visionBlock}
LIVE ROADMAP (includes prior rounds and "## External Priors Mined" tracked as \`repo :: subsystem (files)\`; revisit any repo for a DIFFERENT subsystem or deeper pass, only skip repeating an exact mechanism we already adopted):
\`\`\`markdown
${truncateTail(args.roadmap || '(first round)', 4000)}
\`\`\`

LATEST REAL MEASUREMENTS:
\`\`\`
${truncateTail(args.measureSummary || '(none)', 7000)}
\`\`\`

LAST LANDED ROUND (${args.lastCommitMsg || 'none yet'}):
\`\`\`
${truncateTail(args.lastDiffStat || '(none yet)', 1500)}
\`\`\`
${args.researchHints ? `\nOPTIONAL RESEARCH SEEDS:\n${truncateTail(args.researchHints, 1200)}\n` : ''}
YOUR 4-STEP DYNAMIC RESEARCH PROTOCOL:
1. **Find the smoking gun, audit macro complexity, detect plateaus, and check previous cuts:** Name the sharpest discrepancy where an external peer beats us by 3x-10x despite minimal high-level work. **Macro-architecture audit (mandatory):** compare our hot-path LOC, file count, and gzip/artifact size against the fastest peers (including sibling clones in \`ls ..\`) — ask what entire layer, runtime wrapper, or opt-in subsystem our default hot path pays that the winner skips. Set \`plateauAlert: true\` whenever the last >=2 rounds moved the headline goal <15%, got reverted, or regressed.${(args.consecutiveStallRounds ?? 0) >= 1 ? ` (${args.consecutiveStallRounds} consecutive stall round(s) already recorded.)` : ''}
2. **Pick a 3-slot Exploration Portfolio THIS round targeted at the #1 remaining bottleneck (deduplicate by \`(repo, subsystem)\`, NEVER ban a whole repo):**
   - **Slot 1 (Direct winner / Exploit):** The exact peer beating us on the #1 red lane (including sibling repos in \`ls ..\`), OR a different unmined subsystem of a winner we touched, OR 2 call frames deeper into an inner loop.
   - **Slot 2 (Adjacent high-craft runtime / Bridge):** A neighboring high-performance system hitting the same CS problem at scale (code editors, canvas/grid engines, reactive UI runtimes).
   - **Slot 3 (Wildcard out-of-domain / Explore, mandatory anti-small-world slot):** A system COMPLETELY OUTSIDE editors/UI solving the exact CS bottleneck 10x better (HTTP engines, compilers/bundlers, storage B-trees, ECS/sparse-sets, V8/Bun monomorphic tricks, CRDT engines, or systems papers). Run at least one web/GitHub search when picking Slot 3.
3. **Verify in REAL source code (never hand-wave from memory):** Inspect sibling repos in \`ls ..\`, \`node_modules/\`, local \`docs/research/\`, OR shallow-clone public OSS repos into \`/tmp/pandora-scout/<repo>\`. For data/query/ingestion paths with read-only DB/telemetry access, verify aggregate zero-PHI row counts, key fill rates, and skew (Production first; QA/staging only where Production has 0 rows; never mutate or emit PII/PHI/secrets). Read the inner hot loop where >50% of work happens. Format \`targetsMined\` as \`repo :: subsystem (file:line)\`.
4. **Synthesize a FUSION + write \`confessionDirective\`:** Show how to fuse the strongest lower-level mechanism from each mined system PLUS deeper first-principles cuts tailored to our stack. Write \`confessionDirective\` as a blunt, concise 2am founder message (<=15 lines) injected verbatim into the Builder's confession turn; NEVER mention Pandora, scouts, workflows, synthetic founders, JSON schemas, or automation.
${architectBlock}
Submit strict JSON matching the output schema.`;
}

export const buildLaunchProposalConciergePrompt = (args: {
  slug: string;
  proposalMarkdown: string;
  runId: string;
  settledTitle: string;
}) =>
  buildConciergePrompt({
    role: 'launch-proposal',
    card: `${args.proposalMarkdown}\n\nReply \`go\` (or tweaks like \`mode: converge, drop X, go\`), or \`stop\` to cancel before Round 1 starts.`,
    mappingLines: [
      'Approval (with optional tweaks to goal/mode/peers/consumers/scope): `{"choice":"approve","reason":"<owner tweaks if any, or omit>"}`',
      'Cancel: `{"choice":"stop","reason":"<owner\'s reason or \'owner cancelled\'>"}`',
    ],
    runId: args.runId,
    waitName: 'launch-proposal',
    settledTitle: args.settledTitle,
  });

export const buildTasteBatchConciergePrompt = (args: {
  slug: string;
  round: number;
  items: ReadonlyArray<ScoutTasteItem>;
  challengerSummary: string;
  runId: string;
  waitName: string;
  settledTitle: string;
}) =>
  buildConciergePrompt({
    role: 'taste-batch',
    card: `**Pandora converged on P0/P1 (\`${args.slug}\`, r${args.round})**\n${args.challengerSummary}\n\nOptional product-taste / policy bets held back so the loop would not bloat:\n\n${args.items
      .map((item, idx) => `${idx + 1}. **${item.title}** (${item.reason})\n   - **Pick:** ${item.recommendation}\n   - **Alt:** ${item.alt}`)
      .join('\n')}\n\nReply \`done\` to finish converged and skip these, or \`go <numbers/notes>\` to approve specific items for the next round.`,
    mappingLines: [
      'Done / drop remaining taste bets: `{"choice":"done","reason":"<note if any>"}`',
      'Approve specific taste bets to build: `{"choice":"continue","reason":"<approved items and owner guidance>"}`',
    ],
    runId: args.runId,
    waitName: args.waitName,
    settledTitle: args.settledTitle,
  });

export const buildDoorConciergePrompt = (args: {
  slug: string;
  round: number;
  cutTitle: string;
  askDoors: ReadonlyArray<string>;
  summary: string;
  runId: string;
  waitName: string;
  settledTitle: string;
}) =>
  buildConciergePrompt({
    role: 'decision',
    card: `**Pandora r${args.round} needs your call** (\`${args.slug}\` | doors: \`${args.askDoors.join(', ') || 'owner review'}\`)\n**Cut:** ${args.cutTitle}\n\n${args.summary}\n\nReply \`go\` (or a tweak like \`only on X, go\`), \`skip <why>\`, or \`stop\`.`,
    mappingLines: [
      'Approval (with optional refinement/tweak): `{"choice":"approve","reason":"<owner tweak if any, or omit>"}`',
      'Rejection / pivot: `{"choice":"dig_deeper","reason":"<owner\'s pushback>"}`',
      'Stop run: `{"choice":"stop","reason":"<owner\'s reason or \'owner stopped\'>"}`',
    ],
    runId: args.runId,
    waitName: args.waitName,
    settledTitle: args.settledTitle,
  });
