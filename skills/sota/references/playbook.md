# SOTA Reference Playbook

Disclosed reference for `sota`. Load when running a Greenfield SOTA design, full SOTA pivot, bridge audit, or breaking redesign.

**Model & effort policy:**
- **Lead (`gemini-4-neon @high`, `@xhigh` for panel/strongest judgment):** owns orchestration, **Lead Premise Cut** between R1 and R2, and the Third-Eye Watchdog.
- Inward scouts & Stage 0c raw inventory: `gemini-helium @medium` (read-only); outward literature/peer scouts & Wall-Hit Rescue: `gemini-helium @high` (fallback `gemini-4-hydrogen @high`/`@medium`).
- Opening 3-seat `/architect` panel: `claude-opus-5-6 @xhigh`, `gpt-6.3-astra @xhigh`, `gemini-4-neon @xhigh`.
- Deep engine, pilot, and stateful waves: `claude-opus-5-6 @xhigh` or `gpt-6.3-astra @xhigh` (never `@max` for coding).
- Mechanical consumer codemods: `gemini-4-neon @high` (once `.d.ts` contracts + preflight lock the shape).
- Wave blind review R1 (after shared `<10s` preflight exits `0`): opposite-model `@xhigh` (1 round; skip R2 LLM re-review whenever deterministic laws/probes prove R1 blockers closed; reserve `@high` R2 recheck strictly for new-mechanism rewrites).
- Final campaign closeout cert (one-shot only, after shared `<10s` preflight exits `0`): opposite-model `claude-opus-5-6 @max` or `gpt-6.3-astra @max` (`gemini-4-neon @xhigh` if Neon). Never chain `@max` across coding or intermediate waves.

## 0. Greenfield SOTA ceiling (zero worthness filter)

Never collapse "which architecture is strictly superior?" into "is a rewrite worth it right now?".

1. **Design from zero first:** Before reading migration cost or file counts, specify the architecture you would build from scratch today to strictly beat BOTH the current repo AND every direct peer. Name the structural flaws of the #1 direct peers too.
2. **Pull from outside the category:** Mine neighboring systems domains (code editors, B-trees/MVCC, CRDT/OT papers, incremental layout engines, compilers, active platform specs) when a single data structure collapses multiple subsystems.
3. **Separate boundary DX from kernel representation:** Put the superior representation in the kernel and expose ergonomic formats (JSON, React props) as lazy boundary projections.
4. **Peer-LOC Floor and Clean-Room Spec Rewrite:** Price every subsystem from zero against the leanest real-world peer BEFORE reading local code. Any subsystem `>3x` its peer LOC floor is presumed wrong architecture and defaults to a clean-room rewrite against its behavioral oracle + hard delete.
5. **No-STOP (Upgrade-or-Prove):** Rejecting a 50-90% LOC cut with "STOP / keep as-is / too risky" is forbidden. Propose a better SOTA mechanism clearing 100% of the behavioral oracle, or prove a hard lower bound with a runnable test.
6. **Physics floor, consumer elimination & no crutch workarounds:** On hot paths, architectures, builds, and CI gates, apply the consumer-elimination sequence before tuning anything: (1) trace what actually runs on the critical path, (2) list every real downstream consumer of each piece of work or data, (3) delete unconsumed work first (dead fields, unused parses, redundant passes, dead gates), (4) hoist once-only work out of loops and per-call paths, (5) defer work nothing awaits on the critical path, (6) only then optimize what survives. Never accept the first working result or stop just because you beat a slow peer: compute the bare-platform physics floor (raw DOM/JS ops, memory bandwidth, cycles, cores, or 16.6ms/8.3ms frame budget), fix root algorithms and data structures before adding any cache, and reject perf crutches (stale result caches, raised timeouts, throttling or arbitrary batch caps masking `O(N)`/`O(N^2)` work; preserve true safety/DoS/memory invariants and incremental data structures). Iterate until within ~1.5-2x of the physics floor, two iterations gain `<5%`, or a hard bundle/LOC cap binds; keep only measured gains, and leave cold bugfixes simple.
7. **Decouple superiority from execution path:** Present the winning technical verdict first, then hand execution sequencing to the owner as an explicit separate call.

## 1. Evidence and peer census commands

```sh
# 1. Inclusive local LOC per subdir (count wrappers, adapters, and stage dirs)
for d in packages/*/src/*; do
  [ -d "$d" ] || continue
  loc=$(find "$d" -type f \( -name '*.ts' -o -name '*.tsx' \) ! -name '*.test.*' ! -name '*.spec.*' -exec cat {} + 2>/dev/null | wc -l | tr -d ' ')
  cnt=$(find "$d" -type f \( -name '*.ts' -o -name '*.tsx' \) ! -name '*.test.*' ! -name '*.spec.*' | wc -l | tr -d ' ')
  printf "%-45s %4s files %8s LOC\n" "$d" "$cnt" "$loc"
done | sort -k4 -rn | head -n 40

# 2. Fresh peer clone LOC comparison
for r in <peer-repos>; do
  [ -d "../$r/.git" ] || continue
  git -C "../$r" pull --ff-only >/dev/null 2>&1 || true
  loc=$(find "../$r/src" -type f \( -name '*.ts' -o -name '*.tsx' \) ! -name '*.test.*' ! -name '*.spec.*' -exec cat {} + 2>/dev/null | wc -l | tr -d ' ')
  printf "%-30s %8s LOC  %s\n" "$r" "$loc" "$(git -C "../$r" log -1 --format='%h %ad' --date=short)"
done

# 3. External callsite census
for sym in <suspected_legacy_symbols>; do
  cnt=$(rg -l "\b${sym}\b" apps private-apps packages --glob '!<origin-pkg>/**' 2>/dev/null | wc -l | tr -d ' ')
  printf "%-32s %4s external files\n" "$sym" "$cnt"
done

# 4. Single-file monolith hunt (>1,200 LOC prod files)
find packages/*/src -type f \( -name '*.ts' -o -name '*.tsx' \) ! -name '*.test.*' ! -name '*.spec.*' -exec wc -l {} + | sort -rn | head -n 30
```

## 2. Stage 00 X-ray -> Stage 0a 20 scouts (4 inward + 16 outward) -> Stage 0b.5 sanity check

Write run artifacts into git-ignored `docs/plans/artifacts/<slug>/sota-research/`:

- **Stage 00 (`stage00-xray.md`, mandatory BEFORE scouting):**
  - Measure live `HEAD` directly: whole-stack `esbuild --metafile` (`splitting: false`) across real shipped consumer entrypoints showing exact `%` byte share across the target folder and surrounding layers.
  - Run a live hot-path micro-bench comparing raw engine vs public consumer entrypoint against both `#1 peer` and a bare-platform physics floor (raw DOM/JS/memory/frame-time lower bound), separating **JS CPU ms** from **style/layout** and **paint**.
  - Grep the contract boundary for untyped side-channels, `inline*` bypasses, white-box test imports, and perf crutches (result caches, timeouts, or throttling caps hiding linear/quadratic hot paths).
  - **Auto-widen scope:** If the target folder owns `<40%` of shipped consumer bytes or sits outside the measured bottleneck, widen scope to include the dominant layer first.
- **Stage 0a (20 parallel read-only scouts by default, `--scouts <N=20>`: 4 Inward + 16 High-Entropy Outward):**
  - Launch all `20` scouts in parallel via `delegate_task` (`mode: "async"`, `role: "research"`, `gemini-helium @medium` for the 4 inward scouts and `gemini-helium @high` for the 16 outward scouts, fallback `gemini-4-hydrogen`; omit `target.providerInstanceId`):
    - **4 Inward Live-Stack Forensic Scouts:** trace (a) public entrypoint/adapter hot path, (b) server/wire/offline persistence & history scaling, (c) view/UI/portal/dirty-key lifecycle, and (d) contract backdoors and white-box test pins.
    - **16 Entropy-Seeded Outward Literature Scouts:** write `entropy-manifest.md` (Rosetta-Stone alien-jargon table across 4-5 adjacent systems domains) and fan out across direct peer internals, adjacent engines, `export.arxiv.org` / `api.openalex.org`, `marginalia-search.com` / `clew.se`, and `hn.algolia.com` (`-site:medium.com -site:dev.to`) so first-principles outward representations can eliminate whole classes of inward plumbing.
  - Each scout writes `<=80` lines with exact `file:line` traces or primary-source citations.
- **Stage 0b.5 Reality Check (mandatory BEFORE the `/architect` panel):**
  1. **Contract-op 1-to-1 fit table:** Map every proposed structure against every real contract operation and invariant.
  2. **20-line toy JS counterexample probe:** Test every proposed tree monoid, merge rule, or encoding on small distinct shapes and duplicate ops.
  3. **Measured-component byte sum:** Ground every gzip/LOC target in Stage 00 measured floors.

## 2b. Front-loaded 3-model `@xhigh` `/architect` panel, Pit-of-Success API gate, & bounded control-arm pilot

1. **Front-loaded 3-model `/architect` duel (BEFORE pilots) + Pit-of-Success API gate:** Launch `claude-opus-5-6 @xhigh`, `gpt-6.3-astra @xhigh`, and `gemini-4-neon @xhigh` in parallel from one neutral brief with Stage 00/0b.5 outputs. Each seat runs live read-only probes (metafiles, code traces, micro-benches), duels **Shape G (Greenfield)** vs **Shape E (Hard-Cut Evolution)** with honest gzip/heap/LOC math, and applies the **Pit-of-Success API gate**:
   - **Pit-of-Success API gate:** Never leave fragile `O(N)` default APIs, whole-document serialization getters, or mutable option bags in the public contract and rely on caller discipline; cut, narrow, or invert those APIs at the boundary so the obvious call path is fast, typed, and leak-free by default.
   - Skip a post-pilot `/architect` panel unless pilot measurements overturn a panel premise. Freeze the chosen layer and reopen only on a measured failure or post-deletion X-ray.
2. **One production-candidate pilot (graduate 1 copy, not 2; paired CPU + layout + gzip before migration):** Run an isolated pilot only for panel-vetted runtime/state-machine bets, built directly against real public entrypoints so the winning candidate graduates into Wave 1 without a second overlay-to-production rewrite (cap throwaway overlays at `<= 3,000` changed LOC):
   - **Paired control arms (mandatory):** Compare baseline, candidate, and #1 peer on matched CSS/routes across public full-kit typing, `200x20` tables, pagination with splits, `300`-editor startup, and `10k` mount. Measure and report **JS CPU ms**, **style/layout ms**, **settled paint ms**, real heap, **baseline vs candidate gzip**, and `1k/10k/100k` work counters separately. Require calibrated CPU ceilings and reject missing gzip or empty/incomplete artifacts. LOC is measure-only during pilots.
   - **Calibrated formal state check:** Model safety invariants in fast native BFS (`Bun`/Node) or `TLA-ts` with failing mutants proving every invariant catches its defect. Isolate framework conformance suites whose peer versions differ from workspace pins.
   - **1-round default + Lead Premise Cut + hard promotion gate (R2 + Wall-Hit Rescue for kernel/sync only):** Run Round 1 `@xhigh` build + opposite-model `@xhigh` blind challenge -> turn every minimal R1 falsifying witness into an executable gauntlet law -> run **Lead Premise Cut** (separate isolated bugs from a broken design premise and replace flawed mechanisms cleanly instead of stacking patches). Classify findings into **Promote-Blockers** (data loss, divergence, `O(N^2)` cliff, broken trust boundary) vs **Post-Land Gauntlet Queue** (rare synthetic fuzz corners routed to async `/ceo` Gauntlet). Keep **Round 2 isolated pilots + 1-shot Wall-Hit Rescue** strictly for kernel and sync state machines (if 2 rounds stall on the same real algorithmic or invariant wall, cast `6-10` targeted `gemini-helium @high` outward scouts on the exact failing witness + a 20-line probe; unlock 1 final proof round only if a new mechanism beats the witness in code, else hard-stop and record the lower bound in `docs/research/sota-ledger.md`). For all other domains, graduate the production candidate directly into Wave 1 after R1 + Lead Premise Cut. **Hard promotion gate:** never migrate an unclosed `REJECT` mechanism or missing-gzip pilot into Wave 1 without closing its witness or logging a replacement; independent components in a partial pilot may proceed.
   - **Anti-stall rules:** Never keep a throwaway mock/overlay past Round 1 (if R2 grows `>1.5x` R1 LOC, force a Lead Premise Cut or graduate onto a trunk-branch Wave 1); overlap `Cut 0-1` frozen `.d.ts` contracts with Pilot R1/R2; when runtime SHA-256 is unchanged, rerun only touched tests/mutants.
3. **Committed Run Ledger (`docs/research/sota-ledger.md`):** Record `date`, `scope`, `base_commit`, `builder_model`, `challenger_model`, `architecture`, `verdict`, measured metrics, and every killed mechanism's `falsifying_witness` and `reopen_trigger`. Read it before proposing designs.
4. **Graduate Frozen Contract + Permanent Gauntlet:** On landing, commit the narrow DAG-enforced `.d.ts` contract and standalone Gauntlet (`tooling/gauntlet/`). Wire behavioral laws to product CI with dependency-derived reach and keep self-mutation (`--faults`/`mutants.mjs`) calibration triggered only when the gauntlet changes or on scheduled sweeps. Run the final bundle/LOC diet pass last on the clean architecture.

## 2c. Stage 0c Pre-Cut Kill-List Gate (Wave 0)

Before Wave 1 edits production code, run two parallel read-only `gemini-helium @medium` inventories (callsites + white-box test audit) and let the lead classify `api-kill-list.md` (`NATIVE`/`REDESIGN`/`CUT`) and `test-kill-list.md` (`KEEP-LAW`/`MIGRATE-TO-GAUNTLET`/`DELETE-WHITEBOX`) in `docs/plans/artifacts/<slug>/`. Land **Wave 0** first to delete white-box old-physics tests and unblock pre-GA land gates (keeping DAG, `sideEffects: false`, zero-leak closures, TS declaration emit, and security guards strict).

## 3. Bridge, monolith, and anti-cowardice taxonomy

Hunt and delete:
1. **Dual-engine hydration / dual-renderer bridges** (`attachLegacy*`, `installFull*`, `renderLeaf` fallbacks).
2. **Cross-package mirror & intra-package ghost bridges** (duplicate schema/compiler/adapter layers inside one package).
3. **Method-bag coupling & Pit-of-Failure defaults** (giant un-tree-shakeable method bags, `O(N)` default scans, mutable option bags).
4. **Inherited wrong mechanisms** (JS emulation of browser typing/IME/shaping instead of clean engine vs browser split).
5. **Bundle-shifting & folder-relocation shell games** (shrinking minimal caps by pushing weight into plugins, excluded folders, or dynamic `import()`).
6. **Feature monoliths (`>1,200` LOC) & split domain trees** (`X/` + `features/X/` + `subpaths/X/`). Enforce one domain = one folder.
7. **Codemod avoidance & bloat anchoring** (rejecting a cleaner shape to avoid mechanical codemods or white-box test rewrites).

## 4. Shift-Left preflight, wave tiering, and Third-Eye Watchdog

1. **Mandatory `<10s` shared preflight BEFORE every blind review:** Workers MUST run the repo's shared preflight (`pnpm check --preflight` or repo equivalent covering contracts, import DAG, strict bundle caps, `perf-work-counts`, and `knip`; never orphan per-campaign scripts) and pass exit `0` before spawning any blind reviewer. Never spend blind-review turns finding unused exports, forbidden imports, or blown caps.
2. **Paired perf proof before consumer migration:** On the first compiling wave (before large consumer codemods), run deterministic `bare vs full-plugin`, `200x20` table, pagination, `300`-editor startup, and `10k` mount probes with separate JS CPU vs layout/paint numbers against the #1 peer. Run a dedicated perf hillclimb before locking final ratchets whenever any lane trails `>1.25x`.
3. **One-concern waves & model tiering:** Keep each wave to one concern (never mix a multi-thousand-site codemod with bundle golfing). Run deep engine, pilot, and stateful hard cuts on `claude-opus-5-6 @xhigh` or `gpt-6.3-astra @xhigh`; run mechanical consumer codemods on `gemini-4-neon @high`. Cap every wave at **1 opposite-model `@xhigh` blind semantic review**; skip R2 LLM re-review whenever deterministic gauntlet laws/probes prove R1 blockers closed (`fail on R1, pass on fix`), reserving targeted `@high` R2 rechecks strictly for new-mechanism rewrites (hard 2-round stop). Reserve `@max` (`claude-opus-5-6 @max` or `gpt-6.3-astra @max`; `gemini-4-neon @xhigh` if Neon) strictly for the **one-shot final campaign closeout cert** after shared preflight exits `0`.
4. **Zero-legacy-leftover law & AST binding gate:** Delete displaced engines in the same cut; reject detached mirror hosts, `try/catch` fallbacks, discarded handles, or empty no-op hooks.
5. **Third-Eye Anti-Footgun Watchdog & Lead Premise Cut (every wave handback):** Inspect real `wc -l`, `git diff --shortstat`, and wiring sites against 7 kill triggers: (1) shyness (`>50%` LOC cut miss), (2) surviving bridges/side-channels, (3) fake pre-GA compat glue for white-box tests, (4) double-migrating a temporary bridge already replaced by a sibling pilot, (5) golf-thrash on temporary prototype caps, (6) patch-stacking on a broken R1 premise (run **Lead Premise Cut** and replace the mechanism before briefing R2), (7) perf crutches (stale result caches, raised timeouts, or arbitrary caps masking slow hot loops instead of fixing root algorithmic/data-structure cost; keep safety/DoS/memory bounds intact and leave cold bugfixes simple).
6. **Zero-Bridge Blind-Review Law:** Gate strictly on real user/editor/security/a11y regressions, behavioral Gauntlet laws, work-count/CPU/layout targets, and zero-bridge cleanliness; never block on deleted pre-GA exports or white-box tests pinning removed internals.

## 5. Commercial guardrail & required output shape

Before deleting any product domain (billing, sync, encryption, codecs, workspaces, paid kits), verify external buyer jobs and port value cleanly onto the unified engine.

Required `/sota` verdict shape:
1. **Verdict + Greenfield SOTA Ceiling (HHF, zero worthness filter)** with measured local bridge LOC/gzip/perf tax.
2. **Shape G vs Shape E Duel & Chosen Target** (3-seat `@xhigh` convergence, Pit-of-Success API cuts, explicit Shape E ceiling, honest gzip/LOC budgets).
3. **Current vs SOTA vs Peer vs Physics Floor Table** (packages, bridges, inclusive LOC, consumer gzip, JS CPU vs layout/paint vs bare-platform lower bound).
4. **Test Triage + Shift-Left Gates** (`KEEP-LAW` vs `DELETE-WHITEBOX`, `<10s` preflight).
5. **Direct-to-Trunk Phased Plan (`W0 -> W1 -> W2`)** with hard 2-round stops and blast radius.
6. **Candid Tradeoffs + `Your decision`** (wait for owner sign-off before governance edits or breaking cuts).
