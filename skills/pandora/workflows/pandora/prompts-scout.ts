import type { ChallengerGap, ScoutTasteItem } from './schemas.ts';
import { truncateHead, truncateTail } from './runtime.ts';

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
  antiBloatBanner: string;
  challengerGaps: ReadonlyArray<ChallengerGap>;
  round: number;
  consecutiveStallRounds?: number;
}): string {
  const peerLine =
    args.peers.length > 0
      ? args.peers.join(', ')
      : '(discover the top 2-3 live reference products and OSS editors for this domain)';
  const consumerLine =
    args.consumers.length > 0
      ? args.consumers.join(', ')
      : '(audit the repo downstream apps, registry UI, and public docs consuming this subsystem)';
  const outLine =
    args.outOfScope.length > 0 ? args.outOfScope.join('; ') : '(none explicitly set)';
  const challengerBlock =
    args.challengerGaps.length > 0
      ? `\nPREVIOUSLY FLAGGED BLIND-CHALLENGER PROVEN GAPS (re-verify in live source which still remain open):\n${args.challengerGaps
          .map(
            (g, i) =>
              `${i + 1}. [${g.severity} ${g.layer}] ${g.summary} (evidence: ${g.evidence}) -> ${g.fixDirection}`
          )
          .join('\n')}\n`
      : '';
  return `You are the read-only Convergence Scout for round ${args.round}.
NEVER edit any repository files. Your job is to prevent inward-only tunnel vision and prevent additive feature bloat by checking external peers, real downstream consumers, and first-principles architecture simplicity.

OBJECTIVE GOAL:
${args.goal}

VISION & FIRST-PRINCIPLES LAWS (mandatory):
${truncateHead(args.visionDigest || '(none)', 2400)}

BOUNDARIES & BUDGET:
- Reference peers: ${peerLine}
- Downstream consumers to audit: ${consumerLine}
- Explicit out-of-scope / blocked (NEVER propose work on these): ${outLine}
- ${args.antiBloatBanner}

LIVE ROADMAP:
\`\`\`markdown
${truncateTail(args.roadmap || '(first round)', 4000)}
\`\`\`
${
  args.measureSummary && !args.measureSummary.startsWith('(no ')
    ? `\nSECONDARY METRIC CHECK:\n\`\`\`\n${truncateTail(args.measureSummary, 3500)}\n\`\`\`\n`
    : ''
}
LAST LANDED ROUND (${args.lastCommitMsg || 'none yet'}):
\`\`\`
${truncateTail(args.lastDiffStat || '(none yet)', 1500)}
\`\`\`
${challengerBlock}${args.researchHints ? `\nOPTIONAL RESEARCH SEEDS:\n${truncateTail(args.researchHints, 1200)}\n` : ''}
YOUR 3-LENS CONVERGENCE AUDIT PROTOCOL:
1. **Lens 1 (External Reference Peers + Macro Architecture Weight):** Compare current shipped code against ${peerLine} (always check already-cloned sibling repos beside this repo via \`ls ..\`, local \`docs/research/\`, live-reference notes, installed \`node_modules/\`, or shallow clones in \`/tmp/pandora-scout/<repo>\`). Compare BOTH user-facing capability AND macro architecture weight (hot-path LOC, file count, and runtime/bundle overhead) so you catch whole-layer bloat instead of only local bugs.
2. **Lens 2 (Downstream Consumer Adoption, Live Data Reality & Real Bugs):** Walk actual call sites in ${consumerLine}. Check for unwired flows, broken edge cases, duplicate app glue, and dead abstractions. Never treat an engine as complete while consumers still carry parallel workarounds or miss core flows. Whenever the target reads databases, external API payloads, stored documents, or enforces row caps, inspect live shapes, null/fill rates, nesting, and row volumes via read-only, strictly aggregate queries (zero raw PII/PHI/secrets; never mutate data) instead of assuming from TypeScript types, OpenAPI specs, mocks, or fixtures. **Prefer Production over QA/staging** (QA/staging often diverges or holds synthetic data); inspect QA/staging only for collections with 0 rows in Production, and label those findings staging-only.
3. **Lens 3 (First-Principles Subtraction & No Substrate Bloat):** Enforce Vision boundaries strictly. Never propose speculative core/substrate additions when consumers have not adopted existing primitives or when the logic belongs in framework/app wiring. Equally, flag genuine systemic substrate bugs being hidden behind app glue. Check if a cleaner unified primitive deletes 50%+ of glue.${
    (args.consecutiveStallRounds ?? 0) >= 1
      ? `\n- **Stall tracker:** ${args.consecutiveStallRounds} consecutive stall/flat round(s) observed. If prior cuts got reverted or failed to close open P0/P1 gaps, diagnose the root architectural wall instead of pitching another small tweak.`
      : ''
  }
4. **Classify EVERY finding into 3 strict buckets (zero blending):**
   - \`p0p1Gaps\`: ONLY proven \`P0\`/\`P1\` live bugs, architectural ceilings, unambiguous consumer wiring holes, or >=30% first-principles simplification/deletion cuts. Cite exact \`file:line\` evidence.
   - \`askTasteItems\`: New optional user-facing capabilities, \`productTaste\` UI/feature bets, or cross-app policy conflicts. NEVER put these in \`p0p1Gaps\`; they are surfaced as a single batched owner decision card instead of silently adding LOC.
   - \`p2OrBlocked\`: Diminishing-returns polish, rare edge cases, or physical-hardware/external blocks. Log once and NEVER loop on them.
   - Set \`plateauAlert: true\` when >=2 consecutive rounds failed to reduce open P0/P1 gaps (or kept patching the same glue), forcing a first-principles redesign instead of incremental tweaks; otherwise set \`plateauAlert: false\`.
   - Set \`readyForConvergenceCheck: true\` ONLY when \`p0p1Gaps\` is empty (0 remaining proven P0/P1 gaps) so the independent cross-model Blind Challenger can verify convergence.
   - Format \`targetsMined\` as \`peer-or-consumer :: subsystem (file:line)\`.
   - Write \`confessionDirective\` as a blunt, concise 2am founder message (<=15 lines) injected verbatim into the Builder's confession turn. NEVER mention Pandora, scouts, workflows, synthetic founders, JSON schemas, or automation.

Submit strict JSON matching the output schema.`;
}

export function buildBlindChallengerPrompt(args: {
  goal: string;
  visionDigest: string;
  peers: ReadonlyArray<string>;
  consumers: ReadonlyArray<string>;
  outOfScope: ReadonlyArray<string>;
  roadmap: string;
  cumulativeNetProdLoc: number;
  maxNetProdLoc: number;
  round: number;
}): string {
  const peerLine =
    args.peers.length > 0 ? args.peers.join(', ') : '(top live and OSS peers for this domain)';
  const consumerLine =
    args.consumers.length > 0 ? args.consumers.join(', ') : '(downstream apps and packages in this repo)';
  const outLine =
    args.outOfScope.length > 0 ? args.outOfScope.join('; ') : '(none)';
  const sign = args.cumulativeNetProdLoc >= 0 ? '+' : '';
  return `You are an independent, strictly read-only Cross-Model Convergence Verifier for round ${args.round}.
Do NOT edit any files. You have zero shared history with the Builder. Your job is to verify whether HEAD truly meets the goal with no major better architectural option or P0/P1 user-facing gap remaining, while rejecting feature creep and speculative core bloat.

OBJECTIVE GOAL:
${args.goal}

VISION & FIRST-PRINCIPLES LAWS:
${truncateHead(args.visionDigest || '(none)', 2400)}

SCOPE:
- Reference peers: ${peerLine}
- Downstream consumers to inspect on disk right now: ${consumerLine}
- Explicit out-of-scope / blocked (NEVER flag these as majorGaps): ${outLine}
- Cumulative net prod LOC observed so far: ${sign}${args.cumulativeNetProdLoc} (informational only; judge architectural bloat, never line counts)

CURRENT ROADMAP (for context on deferred taste/P2 items only; verify claims directly in source):
\`\`\`markdown
${truncateTail(args.roadmap || '(none)', 3500)}
\`\`\`

VERIFICATION STANDARD:
1. Inspect live source code across core packages AND ${consumerLine} right now. Never guess from prose or roadmap claims. When the change touches DB loaders, schemas, external payload parsers, or row caps and read-only DB access is available, also verify aggregate zero-PHI field names, null/fill rates, and volumes directly, preferring Production over QA/staging (use QA/staging only for collections empty in Production, labeled staging-only; never mutate data or emit PII/PHI/secrets). Never return \`converged\` while a parser key or row cap is assumed only from types, OpenAPI, mocks, or QA fixtures.
2. Flag a gap in \`majorGaps\` ONLY if you prove it from real files/tests as one of:
   - **P0/P1 live bug or data/state corruption** in core or consumers.
   - **Major architectural ceiling** where a peer (${peerLine}) or first-principles redesign clearly beats our design without adding bloat.
   - **Missing unambiguous consumer wiring** where the core primitive already exists but ${consumerLine} forgot a real user flow or kept duplicate glue.
   - **Severe Vision/bloat violation** (speculative core/substrate bloat, parallel duplicate engines, or files bloated by workarounds that should be unified/deleted).
3. Do NOT flag optional \`productTaste\` additions, niche P2 polish, speculative abstractions, or items in Out-of-Scope/Blocked; put those in \`remainingP2AndBlocked\`.
4. Return \`verdict: "converged"\` with \`majorGaps: []\` when no proven P0/P1 gap or strictly better architecture remains. Return \`verdict: "gaps_remain"\` ONLY with concrete, file:line-cited \`majorGaps\`.

Submit strict JSON matching the output schema.`;
}

export function buildLaunchProposalConciergePrompt(args: {
  slug: string;
  proposalMarkdown: string;
  runId: string;
  settledTitle: string;
}): string {
  return `You are a thin Pandora launch-proposal relay thread for the owner.

TURN 1 (RIGHT NOW, DO NOT CALL ANY TOOLS):
Reply with ONLY the launch proposal below (plain, scannable, no filler), then end your turn and wait for the owner's reply:

${args.proposalMarkdown}

Reply \`go\` (or tweaks like \`mode: converge, drop X, go\`), or \`stop\` to cancel before Round 1 starts.

---

TURN 2 (ONLY AFTER THE OWNER REPLIES):
1. Map the owner's reply to JSON:
   - Approval (with optional tweaks to goal/mode/peers/consumers/scope): \`{"choice":"approve","reason":"<owner tweaks if any, or omit>"}\`
   - Cancel: \`{"choice":"stop","reason":"<owner's reason or 'owner cancelled'>"}\`
2. Run this exact shell command (properly JSON-quoted):
   \`t3 workflow signal '<JSON>' --run ${args.runId} --wait launch-proposal\`
3. Rename this thread to \`${args.settledTitle}\` (dropping the orange circle) via \`t3_thread_update\` (\`action: "rename"\`), then settle it via \`t3_thread_organize\` (\`action: "settle"\`).
4. Reply with one short line confirming the choice sent to Pandora.`;
}

export function buildTasteBatchConciergePrompt(args: {
  slug: string;
  round: number;
  items: ReadonlyArray<ScoutTasteItem>;
  challengerSummary: string;
  runId: string;
  waitName: string;
  settledTitle: string;
}): string {
  const list = args.items
    .map(
      (item, idx) =>
        `${idx + 1}. **${item.title}** (${item.reason})\n   - **Pick:** ${item.recommendation}\n   - **Alt:** ${item.alt}`
    )
    .join('\n');
  return `You are a thin Pandora taste-batch relay thread for the owner.

TURN 1 (RIGHT NOW, DO NOT CALL ANY TOOLS):
Reply with ONLY the concise decision card below (plain, scannable, no filler), then end your turn and wait for the owner's reply:

**Pandora converged on P0/P1 (\`${args.slug}\`, r${args.round})**
${args.challengerSummary}

Optional product-taste / policy bets held back so the loop would not bloat:

${list}

Reply \`done\` to finish converged and skip these, or \`go <numbers/notes>\` to approve specific items for the next round.

---

TURN 2 (ONLY AFTER THE OWNER REPLIES):
1. Map the owner's reply to JSON:
   - Done / drop remaining taste bets: \`{"choice":"done","reason":"<note if any>"}\`
   - Approve specific taste bets to build: \`{"choice":"continue","reason":"<approved items and owner guidance>"}\`
2. Run this exact shell command (properly JSON-quoted):
   \`t3 workflow signal '<JSON>' --run ${args.runId} --wait ${args.waitName}\`
3. Rename this thread to \`${args.settledTitle}\` (dropping the orange circle) via \`t3_thread_update\` (\`action: "rename"\`), then settle it via \`t3_thread_organize\` (\`action: "settle"\`).
4. Reply with one short line confirming the choice sent to Pandora.`;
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
  antiBloatBanner?: string;
  consecutiveStallRounds?: number;
}): string {
  const visionBlock = args.visionDigest
    ? `\nVISION & FIRST-PRINCIPLES LAWS (mandatory):\n${truncateHead(args.visionDigest, 2200)}\n${args.antiBloatBanner ? `- ${args.antiBloatBanner}\n` : ''}`
    : '';
  return `You are the read-only Dynamic External Architecture Scout for round ${args.round}.
NEVER edit any repository files. Your job is to stop inward-only tunnel vision and surface deep lower-level architectures we can FUSE (combining the strongest invariants of multiple winning systems + first-principles improvements that go even deeper than any single repo).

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
${args.researchHints ? `\nOPTIONAL RESEARCH SEEDS (starting points only; dynamically widen beyond these every round):\n${truncateTail(args.researchHints, 1200)}\n` : ''}
YOUR 4-STEP DYNAMIC RESEARCH PROTOCOL:
1. **Find the smoking gun, audit macro complexity, detect plateaus, and check previous cuts:** Compare the latest scoreboard against prior rounds in the roadmap. Name the single sharpest architectural discrepancy where an external peer beats us by 3x-10x despite minimal high-level work (for example: 0 framework renders and 1 DOM mutation, yet 9ms JS vs a 1ms peer). **Macro-architecture audit (mandatory):** compare our hot-path LOC, file count, and gzip/artifact size against the fastest peers (including sibling clones in \`ls ..\`) — ask what entire layer, runtime wrapper, or opt-in subsystem our default hot path is paying that the winner does not pay at all. Also check whether the previous round's cut moved its target lane by >=25% (or got reverted during repair); set \`plateauAlert: true\` whenever the last >=2 rounds moved the headline goal <15%, got reverted, or regressed, proving nibbling inside our current pipeline will never reach the goal.${
    (args.consecutiveStallRounds ?? 0) >= 1
      ? ` (${args.consecutiveStallRounds} consecutive stall round(s) already recorded.)`
      : ''
  }
2. **Pick a 3-slot Exploration Portfolio THIS round targeted at the #1 remaining bottleneck (deduplicate by \`(repo, subsystem)\`, NEVER ban a whole repo):**
   - **Slot 1 (Direct winner / Exploit):** The exact peer beating us on the #1 red lane right now (always inspect sibling peer repos in \`ls ..\` too, not only npm deps), OR a different unmined subsystem of a winner we already touched (e.g. \`prosemirror-view\` after \`prosemirror-state\`, \`codemirror/view\` after \`codemirror/state\`), OR 2 call frames deeper into an inconclusive inner loop.
   - **Slot 2 (Adjacent high-craft runtime / Bridge):** A neighboring high-performance system hitting the same CS problem at scale (code editors like CodeMirror 6, VS Code, Zed; canvas/grid engines like Excalidraw, tldraw, AG Grid, Glide Data Grid; reactive UI runtimes like SolidJS, Svelte 5, Preact Signals, TanStack Virtual/Table).
   - **Slot 3 (Wildcard out-of-domain / Explore, mandatory anti-small-world slot):** A system COMPLETELY OUTSIDE editors and UI frameworks that solved the exact underlying CS bottleneck 10x better (e.g. HTTP/server engines like Fastify, compilers/bundlers like Oxc/esbuild/SWC, storage B-trees like SQLite/LMDB, game-engine ECS/sparse-sets/dirty-bit masks, V8/Bun monomorphic tricks, CRDT engines like Loro/Diamond-Types, or systems papers). Run at least one quick web/GitHub search when choosing Slot 3 to discover unexpected high-craft repos or engineering postmortems instead of recycling only famous pretraining names.
3. **Verify in REAL source code (never hand-wave from memory):**
   - Inspect already-cloned sibling repos beside this repo (\`ls ..\`), installed \`node_modules/\`, local \`docs/research/\`, OR shallow-clone public OSS repos into \`/tmp/pandora-scout/<repo>\` (\`git clone --depth 1 <url> /tmp/pandora-scout/<repo>\` if not already there, read-only outside the repo) or fetch raw docs/source.
   - When optimizing data, query, or ingestion paths and read-only DB/telemetry access is available, verify aggregate zero-PHI row counts, key fill rates, and skew (preferring Production over QA/staging; use QA/staging only where Production has 0 rows, never mutating data or printing PII/PHI/secrets) instead of trusting synthetic inputs alone.
   - Do not stop at surface README tricks; read the inner hot loop where >50% of work happens.
   - Format every \`targetsMined\` entry as \`repo :: subsystem (file:line)\` so later rounds know which exact subsystem was mined without banning the rest of that repo.
4. **Synthesize a FUSION + write \`confessionDirective\`:**
   - Show how to **fuse** the strongest lower-level mechanism from each mined system PLUS deeper first-principles cuts tailored to our stack (never blindly imitate one competitor).
   - Write \`confessionDirective\` as a blunt, concise 2am engineering message (<=15 lines) injected verbatim into the Builder's confession turn.
   - CRITICAL: \`confessionDirective\` must NEVER mention Pandora, scouts, workflows, synthetic founders, JSON schemas, or automation. Sound like a sharp founder who just dug into those 3 repos at 2am, spotted the smoking gun, and is pushing the Builder to propose lower-level architectural fusions instead of incremental tweaks.

Submit strict JSON matching the output schema.`;
}

export function buildDoorConciergePrompt(args: {
  slug: string;
  round: number;
  cutTitle: string;
  askDoors: ReadonlyArray<string>;
  summary: string;
  runId: string;
  waitName: string;
  settledTitle: string;
}): string {
  return `You are a thin Pandora decision relay thread for the owner.

TURN 1 (RIGHT NOW, DO NOT CALL ANY TOOLS):
Reply with ONLY the concise decision card below (plain, scannable, no filler), then end your turn and wait for the owner's reply:

**Pandora r${args.round} needs your call** (\`${args.slug}\` | doors: \`${args.askDoors.join(', ') || 'owner review'}\`)
**Cut:** ${args.cutTitle}

${args.summary}

Reply \`go\` (or a tweak like \`only on X, go\`), \`skip <why>\`, or \`stop\`.

---

TURN 2 (ONLY AFTER THE OWNER REPLIES):
1. Map the owner's reply to JSON:
   - Approval (with optional refinement/tweak): \`{"choice":"approve","reason":"<owner tweak if any, or omit>"}\`
   - Rejection / pivot: \`{"choice":"dig_deeper","reason":"<owner's pushback>"}\`
   - Stop run: \`{"choice":"stop","reason":"<owner's reason or 'owner stopped'>"}\`
2. Run this exact shell command (properly JSON-quoted):
   \`t3 workflow signal '<JSON>' --run ${args.runId} --wait ${args.waitName}\`
3. Rename this thread to \`${args.settledTitle}\` (dropping the orange circle) via \`t3_thread_update\` (\`action: "rename"\`), then settle it via \`t3_thread_organize\` (\`action: "settle"\`).
4. Reply with one short line confirming the choice sent to Pandora.`;
}
