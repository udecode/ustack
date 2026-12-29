# SOTA Reference Playbook

Disclosed reference for `sota`. Load when running a Greenfield SOTA design, full SOTA pivot, bridge audit, or breaking redesign.

## 0. Greenfield SOTA ceiling (zero worthness filter)

Never collapse "which architecture is strictly superior?" into "is a rewrite worth it right now?". Anchoring on the current codebase or on existing direct peers quietly censors the boldest primitives before the owner ever sees them.

1. **Design from zero first:** Before reading migration cost or file counts, specify the architecture you would build from scratch today to strictly beat BOTH the current repo AND every direct peer. Name the structural flaws of the #1 direct peers too (not just where they beat us) so the design fuses primitives **beyond** every existing direct peer.
2. **Pull from outside the category:** Actively mine neighboring systems domains (code editors, storage B-trees, CRDT/OT papers, incremental layout engines, compilers, browser/platform specs) for primitives that collapse multiple subsystems into one data structure or algebra.
3. **Separate boundary DX from kernel representation:** If an external format (such as JSON, SQL, or React props) wins on developer/LLM ergonomics while losing on runtime indexing, diffing, or concurrency, put the superior representation in the kernel and expose the ergonomic format as a lazy boundary projection.
4. **Peer-LOC Floor and Clean-Room Spec Rewrite:** Price every subsystem from zero against the leanest real-world peer BEFORE reading local code. Treat any subsystem `>3x` its peer LOC floor as presumed wrong architecture (AI-generated sprawl, wrong-layer workarounds, or duplicated engines), never as "earned edge cases" by default. When a `>3x` subsystem is covered by a behavioral spec or oracle, default to a clean-room rewrite against the behavioral suite + hard delete rather than incremental line-by-line trimming. Separate real 70-90% cuts from delusional cuts with the spec/oracle, never with fear of deletion.
5. **No-STOP (Upgrade-or-Prove):** Rejecting a bold cut with "STOP / keep as-is / too risky" is forbidden. When a pilot misses a real fidelity or invariant bar, design an even better SOTA replacement that clears 100% of the behavioral oracle while keeping the 50-90% cut, or prove a hard lower bound with a runnable test.
6. **Decouple superiority from execution path:** First state which architecture is strictly superior and why (plus what still needs a clean-room pilot to prove real runtime physics like V8 heap, bundle size, or fuzz convergence). Only AFTER that verdict is on the table, separate the execution choices: adopt transferable Greenfield primitives directly into the current stack, run an isolated clean-room Greenfield pilot, or commit to a full substrate cut.

## 1. Evidence and peer census commands

Measure both inward bloat and outward peer reality before making any architectural claim:

```sh
# 1. Inclusive local LOC per subdir (count wrapper, adapter, and stage dirs; never exclude moved folders)
for d in packages/*/src/*; do
  [ -d "$d" ] || continue
  loc=$(find "$d" -type f \( -name '*.ts' -o -name '*.tsx' \) ! -name '*.test.*' ! -name '*.spec.*' -exec cat {} + 2>/dev/null | wc -l | tr -d ' ')
  cnt=$(find "$d" -type f \( -name '*.ts' -o -name '*.tsx' \) ! -name '*.test.*' ! -name '*.spec.*' | wc -l | tr -d ' ')
  printf "%-45s %4s files %8s LOC\n" "$d" "$cnt" "$loc"
done | sort -k4 -rn | head -n 40

# 2. Fresh peer clone LOC comparison (fast-forward local clones in ../ first!)
for r in <peer-repos>; do
  [ -d "../$r/.git" ] || continue
  git -C "../$r" pull --ff-only >/dev/null 2>&1 || true
  loc=$(find "../$r/src" -type f \( -name '*.ts' -o -name '*.tsx' \) ! -name '*.test.*' ! -name '*.spec.*' -exec cat {} + 2>/dev/null | wc -l | tr -d ' ')
  printf "%-30s %8s LOC  %s\n" "$r" "$loc" "$(git -C "../$r" log -1 --format='%h %ad' --date=short)"
done

# 3. External callsite census (separate 0-caller dead weight from real buyer/app usage)
for sym in <suspected_legacy_symbols>; do
  cnt=$(rg -l "\b${sym}\b" apps private-apps packages --glob '!<origin-pkg>/**' 2>/dev/null | wc -l | tr -d ' ')
  printf "%-32s %4s external files\n" "$sym" "$cnt"
done

# 4. Single-file monolith & intra-package ghost-bridge hunt (>3k LOC files + duplicate layer filenames)
find packages/*/src -type f \( -name '*.ts' -o -name '*.tsx' \) ! -name '*.test.*' ! -name '*.spec.*' -exec wc -l {} + | sort -rn | head -n 30
```

## 2. Stage 0a (20 entropy-seeded literature scouts) -> Stage 0b (`Neon @xhigh` synthesis)

Never rely on web-search summaries or narrow serial searches that only resurface the same five famous peers and post-2022 SEO slop. For every non-trivial pivot (or `loop` plateau pivot), separate high-entropy literature discovery from frontier synthesis before running any prototype, writing into an ignored run directory (`docs/plans/artifacts/<slug>/sota-research/`):

- **Pre-fanout Entropy Manifest (`sota-research/entropy-manifest.md`, kills mid-tail collapse):**
  - Before launching scouts, write one compact **Rosetta-Stone jargon table** translating the target problem into 4-5 alien fields' native terms (Cowen's Law: e.g. editor tree/undo/OT -> DB MVCC/LSM/differential dataflow, compiler incremental red-green trees/salsa, game-engine ECS/archetypes, OS page caches) so scouts search unfamiliar literature instead of echoing prompt keywords.
  - Assign every scout a **disjoint seed tuple**: `(stratum, alien jargon terms, era slice, primary index/endpoint)`. Split era slices explicitly between **pre-2022 classics** (`1980..2021` papers, theses, pre-LLM blogs) and **2024-2026 frontier** (recent commits, RFCs, browser trackers, new papers). Skip ungrounded random-token noise and never bypass paywalls.
- **Stage 0a (wide parallel scout fan-out, default `20` scouts, overridable via `--scouts <N>`):**
  - Launch `N` (default `20`, capped by platform batch limit) parallel read-only scouts via `delegate_task` (`mode: "async"`, `role: "research"`, **`gemini-helium @medium`**, fallback `gemini-4-hydrogen @medium`; omit `target.providerInstanceId` to stay on the active account; never use the offline `research` subagent). Never burn `Neon @xhigh` across 20 parallel web scouts.
  - Force **5 disjoint strata** (`4` narrow single-topic scouts per stratum at `N = 20`):
    1. **Direct peer internals:** fresh peer clones (`git pull --ff-only`), recent commits, open/closed issues, RFCs, and maintainer postmortems.
    2. **Adjacent systems engines:** non-JS / cross-category engines (Rust/C++/Swift editors, DB storage B-trees/MVCC, compilers, incremental layout engines, OS kernels) searched strictly under Rosetta-Stone alien jargon.
    3. **Academic & reverse-citation literature:** primary papers and PhD theses via `https://export.arxiv.org/api/query?search_query=...` and `https://api.openalex.org/works?search=...`; follow OpenAlex `cited_by_api_url` and `referenced_works` (reverse citations) to catch modern successors, replications, and refutations of classic mechanisms, plus `filetype:pdf` and `site:archive.org` for buried proceedings.
    4. **Small-web blogs, link-graph walks, trackers & specs:** query independent non-SEO indexes (`https://marginalia-search.com/search?query=...`, `https://clew.se/search?q=...`), browser-engine bug trackers (Blink/WebKit/Gecko), mailing lists, and active W3C/WHATWG/IETF specs. Assign **2-3 dedicated Link-Graph Walkers** to skip keyword search entirely: start from one respected domain engineer's essay or paper and walk **2 hops outward** along their outbound links, references, and blogroll.
    5. **War stories & teardowns:** production postmortems, independent benchmark teardowns, and top developer-pain threads via `https://hn.algolia.com/api/v1/search?query=...`, Lobsters, `discuss.*`, and GitHub issues, excluding SEO farms (`-site:medium.com -site:dev.to -site:geeksforgeeks.org`) on general web queries.
  - **Raw-source output contract:** Each scout fetches primary sources (`curl`, `gh`, shallow clone, paper HTML/PDF; web search only locates raw URLs) and saves one tight structured dossier under `sota-research/scouts/<id>.md` (`<=80` lines: durable canonical URLs/DOIs/SHAs with zero ephemeral `?token=` links, extracted mechanism/invariant, hard trade-offs, and one falsifiable claim; skip SEO summaries).
- **Stage 0b (single-pass frontier synthesis BEFORE experiments/prototypes):**
  - Feed all scout dossiers at once into **one `gemini-4-neon @xhigh` synthesis pass** (reserve `claude-opus-5-6 @xhigh` + `gpt-6.3-astra @xhigh` for optional blind challenge so Gemini quota stays intact; avoid `gemini-4-carbon`, which lacks `@xhigh` and full account coverage).
  - Deduplicate, fuse cross-domain mechanisms nobody in the category combines, and populate revisable decision memory (never 100% trust prior judgements):
    - `research-state.json`: tracks scout count, strata covered (`status: "exhausted"` + verified saved raw files on disk), `newTierSOrACount`, and `openLeadsRemaining`.
    - `insights-ledger.tsv`: `id\tround\tcorpus\tsource\tmechanism\tlocal_file_line\timpact_tier\tverdict\tconfidence\treopen_trigger\tcitation_or_proof`.
    - `rejected-or-traps.md`: every rejected mechanism records the evidence, its hidden `assumptions`, and the exact `reopen_trigger` (what browser ship, benchmark delta, or premise change would flip the verdict). Stored verdicts preserve legwork so agents do not start blind, while remaining **100% open to pushback** on any later round or run.
    - `sota-architecture-master-synthesis.md`: maps every winning `adopt_w1`/`adopt_w2`/`adopt_next` insight directly onto wave interfaces, names the exact contested mechanisms to test in throwaway pilots next, and flags any low-confidence or assumption-sensitive calls explicitly.
- **Stop condition (saturation + front-loaded 3-model `/architect` panel before pilots):** After Stage 0a + Stage 0b, run targeted follow-up scouts only for concrete unresolved Tier-S/A leads (`newTierSOrACount === 0`, `openLeadsRemaining === 0`), then **immediately front-load the 3-model `/architect` panel** (`claude-opus-5-6 @max`, `gpt-6.3-astra @max`, `gemini-4-neon @xhigh`) with live read-only empirical probes (whole-stack metafiles, code traces, micro-benches) to expose major semantic or whole-stack misses, stress-test prior rejections, and duel Shape G vs Shape E **before** writing any throwaway pilot code.

## 2b. Front-loaded 3-model `/architect` duel, parallel throwaway pilots, and calibrated formal checks

Avoid waterfall paper-architecture loops AND avoid building pilots on unchallenged paper premises. Front-load cross-model `/architect` verification first, then run parallel bounded pilots to prove real physics:

1. **Front-loaded 3-model Architect duel (Shape G vs Shape E, BEFORE pilots) + hard freeze:** Right after Stage 0b synthesis (and before building any pilot or blueprint), launch `claude-opus-5-6 @max`, `gpt-6.3-astra @max`, and `gemini-4-neon @xhigh` in parallel from one shared neutral brief (absolute paths, zero cyber-trigger wording, read-only on tracked files, separate output paths). Require each seat to run live read-only empirical probes (whole-stack bundle metafiles separating kernel from adapter layers, code traces against frozen contracts, micro-benches, or browser ablations), expose major misses in Stage 0b proposals on the first shot, separate pre-GA must-break public contracts from post-GA non-breaking internals, and duel **Shape G (Greenfield SOTA from zero, zero worthness filter)** vs **Shape E (Hard-Cut Evolution of the current substrate)**, naming the exact permanent ceiling left behind if Shape E is chosen. Synthesize 3/3 convergence, empirically disproved premises, and genuine disagreements into the technical verdict FIRST, then hand the pilot/execution path to the owner. Skip a redundant post-pilot `/architect` panel unless pilot measurements overturn a panel premise or open an unverified cut. Freeze the chosen layer and re-open architecture only when a **measured trigger** fires: a failing bundle/speed/formal gate, a reproduced bug or counterexample, a decisive clean-room pilot win, or a post-deletion X-ray after a full legacy layer is gone.
2. **Parallel throwaway control-arm pilots on panel-vetted bets (never merge the prototype directly):** For any contested Greenfield SOTA, rendering, storage, or state-machine mechanism that survives the front-loaded `/architect` panel, run a bounded isolated pilot so implementation commits to measured physics instead of speculation. **Overlap pilots in parallel with active cutovers** inside git-ignored artifacts whenever a frozen contract boundary already exists (never wait serially for v1 to land before piloting v2):
   - **Plain baseline + current substrate control arms (mandatory):** Every empirical shootout compares the proposed Greenfield mechanism against BOTH the untouched plain baseline AND the current substrate on the same workload across target engines with **matched CSS, DOM geometry, and input routes** (measuring real runtime heap, tail latency, bundle size, `1k/10k/100k` work counters, and correctness so V8 allocation overhead, unequal benchmark styling, or platform cliffs like CSS `content-visibility: auto` or deep-nesting `O(N)` scans are caught immediately).
   - **Calibrated formal state check:** Model critical residency, pin, concurrency, or persistence invariants in a fast native state-space explorer (e.g. a compact Bun/Node BFS script for pure safety invariants, reserving `TLA-ts`/TLC for temporal liveness). Require isolated failing mutants proving every invariant is non-vacuous and catches its exact failure mode.
   - **Isolated framework conformance on the shipped runtime:** When a formal conformance suite (e.g. `@0no-co/react-tla`) pins a different peer version than the workspace, isolate it in its own manifest and lockfile outside the workspace and replay captured library traces on BOTH the upstream pin AND the exact runtime version users ship.
   - **Mandatory blind cross-model pilot challenge with a hard 2-round cap (never self-graded `GO`, never endless pilot loops):** Pilots exist to prove architecture and physics, not chase 0.000% synthetic fuzz perfection inside an ignored artifact folder. Cap every pilot at **2 rounds** (Round 1 `@xhigh` build + blind `@max` audit on Opus/Astra or `@xhigh` on Neon, Round 2 close real blockers). Promote straight into the trunk cutover worktree as soon as core spec/oracle parity, zero silent data loss or divergence, linear `1k/10k/100k` work scaling, and a peer/incumbent speed win hold. During blind cross-model review (`@max` on Opus/Astra or `@xhigh` on Neon from a different model family, read-only, unseen seeds, scaling cliffs, real corpora, matched editor-free controls), classify every finding into two explicit buckets:
     - **Promote-Blocker (blocks integration):** silent data loss, convergence/ordering failure, `O(N^2)` scaling cliff, broken public/trust boundary, or missing required capability.
     - **Post-Land Gauntlet Queue (does NOT block integration):** rare 1-in-100,000 synthetic fuzz corners, extra third-eye sweeps, or self-invented test-oracle/mutant calibration tweaks; record these as regression targets for the permanent trunk Gauntlet / parallel `/ceo` lane.
   - **Three anti-stall pilot mechanics:**
     - **No patching toy substrates past Round 1:** when blind review exposes defects rooted in a throwaway mock substrate rather than the target mechanism, stop patching the mock and fuse the mechanism directly onto the real winning kernel pilot.
     - **Overlap interface work with Pilot Round 2:** run cutover blueprints, frozen `.d.ts` contracts + DAG boundary predicates (`Cut 0-1`), canonical wire vectors, and orthogonal dep/bug cuts in parallel disjoint worktrees while Pilot Round 2 closes its Promote-Blockers.
     - **Hash-pinned test reruns & measure-only bytes:** when runtime source SHA-256 is unchanged and only a test helper or judge changed, rerun only the touched test file and its mutant check instead of restarting full multi-runtime suites. Keep bytes and LOC **measure-only** during pilots and integration (enforcing correctness, linear work counts, speed, and zero unwanted browser npm inputs); never drop correctness fixes or burn rounds byte-golfing against a prototype KB ceiling.
3. **Committed Run Ledger & Dead-End Registry (prevents looping across model launches):** Git-ignored `docs/plans/artifacts/` vanish or go unread between frontier model launches. Commit a compact, repo-tracked ledger (e.g. `docs/research/sota-ledger.md` or `tooling/gauntlet/ledger.jsonl`) recording every `$sota` pilot and bake-off:
   - **Run metadata:** `date`, `scope`, `base_commit`, `builder_model` (exact model + effort), `challenger_model`, `architecture`, `verdict` (`won` / `killed` / `superseded`), and measured `LOC`, `gzip`, perf, and test totals.
   - **Killed mechanisms & falsifying witnesses:** Every rejected architecture records its exact minimal reproducing counterexample or benchmark loss (`mechanism`, `falsifying_witness`, `why_killed`, `what_won_instead`, `reopen_trigger`).
   - **Anti-loop rule:** Every new `$sota` run reads the committed ledger BEFORE proposing designs and may re-propose a killed mechanism ONLY by explicitly citing its prior falsifying witness and passing THAT witness first.
4. **Graduate Frozen Contract + Permanent Gauntlet for parallel hardening and future model drops:** When a clean-room engine lands on trunk, promote two artifacts permanently into the repo (never keep a drifting long-lived fork branch):
   - A **narrow, DAG-enforced Layer 0-1 `.d.ts` contract** so upper layers (`features/`, UI, `labs/`, apps) never import kernel or scanner internals.
   - The **standalone adversarial Gauntlet** (fuzz, schema/spec parity, scaling work counters, 3-browser/platform suites, matched peer benchmarks) in `tooling/gauntlet/` (or equivalent), so long-tail fuzzing, mutant expansion, and regular third-eye cross-model sweeps run asynchronously in parallel (e.g. `/ceo` reliability lane, landing 1-commit fixes onto trunk) instead of stalling cutovers, and every future frontier model launch runs a fast clean-room bake-off directly against trunk and swaps only the 3k-6k LOC engine folder in one PR when it beats the incumbent and clears blind review.
5. **Architecture + #1 runtime first, final bundle diet last:** Keep bytes and LOC measure-only during pilots and cutover waves (while keeping correctness, linear work counts, speed, zero unwanted browser npm inputs, `0` lazy chunks, and `0` dynamic imports hard-enforced) so workers never burn rounds golfing throwaway prototype or coexistence bytes. Fuse codemod + hard-delete waves whenever deleting legacy types lets the typechecker prove zero residue in one pass. Run one dedicated app-metafile bundle diet pass last on the clean finished architecture.
6. **Public contract freeze before large consumer codemods:** Before migrating 100+ consumer files, verify public props and feature options carry zero engine-leaking parameter names (e.g. naming an engine file you plan to delete), zero duplicate boolean/enum spellings, and that opt-in features own their engine so unused callers pay `0 B`.

## 2c. Stage 0c Pre-Cut Kill-List Gate (Wave 0 before Wave 1)

Demanding a 50%+ zero-bridge cut while keeping 100% of pre-GA exports and white-box tests is mathematically contradictory: builders wrap every new engine in 30k-line compat bridges just to keep old exports and white-box tests green. Eliminate that contradiction BEFORE Wave 1 writes code:

1. **Launch two parallel read-only Kill-List Audits (`gemini-4-neon @high`)** writing executable manifests to `docs/plans/artifacts/<slug>/`:
   - **API & Wrapper Kill List (`api-kill-list.md`):** Inventory every public entrypoint and symbol against live external/app callers (`apps`, `private-apps`, `packages`). Tag each symbol `NATIVE` (minimal zero-bridge API on the new engine), `REDESIGN` (exact native replacement signature + codemod), or `CUT` (0-caller or pre-GA compat wrapper, duplicate AST, or internal leak).
   - **Test & Gate Kill List (`test-kill-list.md`):** Classify every test suite as `KEEP-LAW` (black-box user/editor behavior, 3-browser gauntlets, round-trip corpora, real app E2E), `MIGRATE-TO-GAUNTLET` (real user law trapped in heavy legacy test harnesses), or `DELETE-WHITEBOX` (pins removed internals, path steps, object identity, internal DOM markup, or redundant wrappers). Enumerate every land gate that blocks intentional pre-GA deletions (hardcoded entrypoint counts, temporary gzip/LOC ratchets, internal-doc export greps, slow sync `landChecks`).
2. **Land Wave 0 first:** Unblock the flagged pre-GA land gates (keeping DAG, `sideEffects: false`, zero-leak closures, TS declaration emit, and security/prod guards strict) and execute immediate `DELETE-WHITEBOX` deletions BEFORE Wave 1 starts cutting production code.

## 3. Bridge, monolith, and anti-cowardice taxonomy (what to hunt)

1. **Dual-engine hydration bridge:** A lean kernel wired to a legacy monolith via global registries (`attachLegacy*`, `installFull*`, `isLean*` dispatch).
2. **Dual runtime / dual renderer:** A fast native controller coexisting with a legacy reconciliation tree behind prop-triggered fallbacks (`renderLeaf`, legacy slots, compat modes).
3. **Cross-package mirror bridge and intra-package ghost bridge:** Package B wraps Package A via private internal channels, duplicates compilers, and re-exports mirror subpaths, OR a prior package merge left duplicate internal layers inside one package (e.g. `framework/` duplicating `core/schema.ts`, `core/input-rules.ts`, `core/editor-api.ts`, or `view-stages/registry-*` translating old component props). Cure: one canonical layer per concern enforced by import-DAG lint.
4. **Heavy-by-default coupling and method-bag tax:** Niche machinery or giant runtime method bags (`editor.read.*`, `tx.*`, `editor.api.*`) attached to one object so every consumer pays for unused methods across every plugin. Prefer pure tree-shakeable functions plus one uniform command/facet override registry when optimizing for AI-agent ergonomics, override capability, and small all-usage bundles.
5. **Inherited wrong mechanism:** Emulating platform/browser physics in JS instead of splitting native vs engine ownership cleanly (e.g. intercept-everything input handlers growing thousands of browser guards).
6. **Bundle-shifting and folder-relocation shell games (strictly banned):** Hitting a minimal bundle cap by pushing or duplicating abstraction weight into plugins or consumer entries so real multi-plugin apps get heavier, moving files into excluded directories (`framework/`, `view-stages/`), or hiding bundle weight behind dynamic `import()` chunks or benchmark-only entrypoints.
7. **Feature monoliths (`>1,200 LOC` single files) and split domain trees (`X/` + `features/X/` + `subpaths/X/`):** Giant single-file feature barrels (`authored/commit-filter.ts`, `table/index.ts`, `pagination/index.ts`) and duplicated multi-tree feature layouts inflate real multi-plugin bundles, hide duplicate engines behind minimal gzip caps, and exhaust agent context windows. Enforce **one domain = one folder** and per-subsystem inclusive LOC ratchets in CI.
8. **Codemod avoidance and defensive test lock-in:** Rejecting a cleaner, more tree-shakeable, more agent-ergonomic shape just because it requires a multi-thousand-site mechanical codemod or rewrites coupled old-physics tests. Mechanical codemods are cheap for agents; wrong abstractions and duplicate layers compound forever.
9. **Premature worthness self-censorship and bloat anchoring:** Silently discarding a superior Greenfield SOTA substrate or an 80-90% LOC cut as "too big" or "delusional" based on existing file count before pricing it against the Peer-LOC Floor and testing a clean-room rewrite against the behavioral oracle. Technical superiority comes first; worthness and sequencing belong to an explicit owner decision.

## 4. Shift-Left anti-cheat gates and one-concern waves

Encode these mechanical gates into the wave verifier **before** Wave 1 edits code (never rely on prose bans alone):

1. **Non-gameable all-usage total-closure, metafile X-ray, and complement LOC gate:** Single-file `splitting: false` gzip caps on BOTH minimal AND real multi-plugin consumer entrypoints, `0` lazy chunks, `0` runtime dynamic `import()` cheats, mandatory top-15 module metafile byte dump on every wave, and whole-tree/complement substrate LOC (counting ALL of `packages/<pkg>/src/**` minus an explicit frozen list of unrelated feature domains so moving files into new `subpaths/*` dirs can never shrink substrate LOC).
2. **Mechanical anti-shell-game gates:**
   - Ban mutable Layer 0/1 service-locator singletons (`service-registry`, `register*Factory`, `ensureFull*`) that silently bypass tree-shaking and break direct core/root callers at runtime.
   - Require `callers > 0` in live production code AND same-wave deletion of the replaced layer for every new replacement primitive (zero 0-caller stubs).
   - Run a **2-symbol marginal-cost probe** (`import { a, b } from './verbs'` `<= X KiB`) so merging granular modules into giant monoliths fails immediately.
   - Gate monolith splits on sub-unit marginal bundle bytes and max function closure size, never fake whole-repo LOC drop targets during file splits.
3. **Fast cross-browser / platform failure-cluster canary:** Run the targeted specs covering top real platform failure clusters (e.g. WebKit + Firefox + mobile) pre-land on every wave instead of waiting for closeout.
4. **Runtime perf canary + mid-pivot peer speed check + hillclimb:** Run a 1-round perf smoke pre-land on every wave, a targeted 5-to-10-min solo peer runtime check after major structural cuts, and a dedicated runtime-perf hillclimb pass before locking final ratchets whenever any lane is `>1.25x` behind the #1 peer (saving the full multi-suite `--docs` run for final publish).
5. **Full async-CI failure slice pre-land:** Every suite that can revert trunk post-land runs blocking before landing.
6. **One-concern waves + challenge-before-land:** Keep each wave to one primary architectural concern: never combine a multi-thousand-callsite AST codemod with aggressive bundle/LOC diet caps in one loop. Workers commit to their wave branch only (never run `land.mjs` before challenge); only after local gates AND blind `@max` cross-model challenge (`done: true`) + live metafile X-ray pass does the branch land directly onto trunk (`land.mjs` / PR), with a hard 2-round stop per wave and automatic supervisor wake on `challenge.done === false`.

## 4b. Cutover model tiering, zero-sidecar AST gates, and mid-flight third-eye audit

1. **Model and effort tiering (throughput without shortcuts):**
   - **Deep engine rewrites, pilot builds, and zero-shortcut hard cuts (kernel, codecs, sync, DOM/React):** Run on `claude-opus-5-6 @xhigh` or `gpt-6.3-astra @xhigh` (parallelize disjoint hard cuts across the two providers). Avoid `@max` on long coding waves where repeated self-fuzzing stalls wall-clock throughput, and avoid fast `@high` lanes on open-ended multi-subsystem engine replacements where shadow sidecars sneak past green tests.
   - **Critical read-only panels, blind pilot challenges, and pre-land diff reviews:** Run at `@max` on `claude-opus-5-6` and `gpt-6.3-astra` (`gemini-4-neon` stays at `@xhigh`), opposite provider from the builder for blind reviews. Bounded read-only analysis pays off fast at `@max` and catches architectural misses and release blockers before code is written or landed.
   - **Bounded consumer waves once frozen contracts and AST guards live on trunk:** Fan out in parallel on `gemini-4-neon @xhigh` for stateful/complex domains (review ledgers, rich bidirectional codecs) and `gemini-4-neon @high` for mechanical caller, template, and migration waves, still gated by cross-model blind review before landing.
2. **Zero-legacy-leftover law and AST zero-sidecar gate:**
   - Delete every displaced legacy engine in the cut; never leave old engines behind "for safety" and never raise existing size ratchets to hide un-deleted code.
   - Ship an AST binding verifier (`bindings.mjs` or equivalent) that enforces live factory wiring at declared host sites and fails on: detached or hidden mirror hosts (`mirrorHost` or off-DOM `createElement('div')` mounts), `try/catch` fallbacks around the new engine, discarded handles, or empty no-op `Program`/hook stubs (`admit: () => null`, `before: () => {}`, `after: () => {}`).
   - Tree-shake optional distributed, review, and grid modules out of minimal local entrypoints (`openSession <= 20 KiB` class) before wiring `core` so single-user builds stay well below unchanged size caps and only pay for collaboration, review, or grid when imported.
3. **Un-fakeable slice ordering for multi-engine swaps:**
   - Never throw five interdependent engine replacements (`core` + `history` + `sync` + `dom` + `react`) into a single worker prompt. Sequence cuts so each slice unblocks clean deletion of the next without keeping legacy shims alive:
     1. Decouple minimal session bundle + wire and delete legacy `core`/`history` storage and stacks.
     2. Wire `sync` (`openAuthority`, `connectReplica`) + review ledger (`openLedger`) and delete legacy OT/rebase engines (`core/ot/`, replay/rebase loops).
     3. Collapse now-unpinned duplicate `core` validator, session, pipeline, and step-mapping wrappers under unchanged bundle and substrate LOC ratchets.
     4. Cut `view`/`dom`/`react` onto the mounted view kernel and delete the legacy DOM engine.
4. **Autonomous Third-Eye Anti-Footgun Watchdog (wave-boundary + heartbeat) and Zero-Bridge Blind-Review Law:**
   - Never trust `"tests pass"` progress messages and never wait for the owner to spot shyness or bridge smuggling. Run a fresh read-only third-eye check automatically on **every wave handback (before blind review/landing)** AND on **active-run heartbeats** (inspecting real per-owner `wc -l`, `git diff --shortstat`, and actual factory wiring sites) against **five hard kill triggers**:
     1. **Shyness trigger:** Net LOC cut misses `>50%` of the wave's target (e.g. promising `-59%` and delivering `-1.7%` by leaving old wrapper layers around a new engine). **Block landing** and route straight to a zero-bridge wrapper deletion pass.
     2. **Bridge / dual-engine trigger:** Any surviving translation bridge (`bridge.ts`, per-commit `toJSON()`, intermediate legacy ASTs like `mdast`/`remark`, `inlineReview` bypasses, duplicate parsers/renderers, detached mirror hosts, `try/catch` fallbacks, empty dummy hooks, or untyped contract side-channels). **Cancel or block immediately**, salvage clean files, and cut the bridge directly.
     3. **Fake-compat trigger:** Keeping 0-caller pre-GA exports or adding compat glue just to pass white-box tests instead of deleting the dead export and its white-box test per `api-kill-list.md` / `test-kill-list.md`.
     4. **Double-migration trigger:** Landing a temporary adapter bridge onto trunk when an active sibling pilot is already replacing that layer cleanly. Park the temporary bridge, harvest only its clean layer fixes as a donor, and land one unified zero-bridge cut instead of migrating callers twice.
     5. **Golf-thrash trigger:** A worker spending heavy turn counts micro-golfing temporary bundle-KB ratchets or legacy test quirks instead of cutting the root layer. Steer immediately to wrap up cleanly or shift the cut to the true bottleneck layer.
   - **Zero-Bridge Blind-Review Law (mandatory in every blind-review prompt on pre-GA branches):** Gate strictly on real user/editor/multiplayer/review/security/a11y correctness, black-box behavioral laws (`tooling/gauntlet/`), real app needs, work-count/speed targets, and **zero-bridge cleanliness** (block any reintroduced bridge, dual model, or side-channel). **Never block** on removing legacy pre-GA exports or deleting white-box tests that pin removed internals; if an old test pins a deleted dual engine, delete the test rather than wrapping the new engine to satisfy it.

## 5. Commercial and product guardrail

Hard cuts delete bridges, duplicate compilers, wrong-mechanism emulation layers, migration shims, and 0-caller abstractions. Before deleting any product domain (billing, sync, encryption, codecs, workspaces, paid kits), verify internal app callers and external buyer jobs so shipped product value ports cleanly onto the unified engine.

## 6. Required output shape

1. **Verdict + Greenfield SOTA Ceiling (HHF, zero worthness filter):** Name the strictly superior from-zero architecture beyond every direct peer (and where direct peers still lose), alongside each active local bridge and wrong mechanism with measured LOC/gzip/perf tax.
2. **Shape G vs Shape E Duel & Chosen Target:** Winning technical synthesis from the 3-model `/architect` duel + saturated raw-source research (and clean-room pilot proof where run), explicit ceiling left behind if Shape E is picked over Shape G, concrete TypeScript/module boundaries, hard-cut APIs, and honest total-closure gzip + inclusive LOC budgets.
3. **Current vs SOTA vs Peer Table:** Side-by-side comparison across packages, bridges, inclusive LOC, real consumer gzip, runtime perf, and cross-platform health.
4. **Test Triage + Shift-Left Gates:** Fast Golden Behavioral Suite + the four pre-land Shift-Left gates vs Coupled Old-Physics Tests rewritten or deleted with approval.
5. **Direct-to-Trunk Phased Plan (`W1 -> W2 -> W3`):** Ordered waves, hard 2-round stops, blast radius, and reusable vs throwaway in-flight runs.
6. **Candid Tradeoffs + `Your decision`:** Wait for explicit owner sign-off before changing governance docs, cancelling active runs, or executing breaking cuts.
