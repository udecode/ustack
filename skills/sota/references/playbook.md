# SOTA Reference Playbook

Disclosed reference for `sota`. Load when running a full SOTA pivot, bridge audit, or breaking redesign.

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
```

## 2. Raw-source saturation research contract

Never stop at the first peer finding or rely on web-search summaries. For non-trivial pivots, run a read-only multi-round loop (e.g. via `$loop` with an `@xhigh` blind challenger) writing to an ignored run directory (`docs/plans/artifacts/<slug>/sota-research/`):

- **Raw primary sources only:** Pull fresh peer repos (`git pull --ff-only`), curl raw author essays/specs/changelogs, query live issue trackers (`gh` / Forgejo API) plus top-upvoted developer-pain threads and forums (`discuss.*`, RFCs), and inspect actual source lines.
- **Cover all 5 angles:** (1) #1 direct peer and its latest commits/issues/essays/forum pain points, (2) systems-engine peers in neighboring languages/domains, (3) state/sync/data-model papers, (4) active platform/browser/runtime specs and interop blockers, (5) top perf/DOM/runtime peers and their top user complaints (perf, bundle, IME, DX).
- **Revisable decision memory (never 100% trust prior judgements):**
  - `research-state.json`: tracks rounds, corpora (`status: "exhausted"` + verified saved raw files on disk), `newTierSOrACount`, and `openLeadsRemaining`.
  - `insights-ledger.tsv`: `id\tround\tcorpus\tsource\tmechanism\tlocal_file_line\timpact_tier\tverdict\tconfidence\treopen_trigger\tcitation_or_proof`.
  - `rejected-or-traps.md`: every rejected mechanism records the evidence, its hidden `assumptions`, and the exact `reopen_trigger` (what browser ship, benchmark delta, or premise change would flip the verdict). Stored verdicts preserve legwork so agents do not start blind, while remaining **100% open to pushback** on any later round or run.
  - `sota-architecture-master-synthesis.md`: maps every winning `adopt_w1`/`adopt_w2`/`adopt_next` insight directly onto wave interfaces and flags any low-confidence or assumption-sensitive calls explicitly.
- **Stop condition (true saturation + pushback):** Minimum `4` rounds (deep corpus rounds plus at least one explicit `saturation_hunt` round that both hunts for missed sources AND stress-tests prior rejections/assumptions, confirming `newTierSOrACount === 0`, `reopenedVerdicts === 0`, and `openLeadsRemaining === 0`), verified by a deterministic script plus an independent blind `@xhigh` challenger trying to break both completeness and prior verdicts.

## 3. Bridge and bloat taxonomy (what to hunt)

1. **Dual-engine hydration bridge:** A lean kernel wired to a legacy monolith via global registries (`attachLegacy*`, `installFull*`, `isLean*` dispatch).
2. **Dual runtime / dual renderer:** A fast native controller coexisting with a legacy reconciliation tree behind prop-triggered fallbacks (`renderLeaf`, legacy slots, compat modes).
3. **Cross-package mirror bridge:** Package B wraps Package A via private internal channels, duplicates compilers, and re-exports mirror subpaths. Cure: one package with unidirectional internal layers enforced by import-DAG lint.
4. **Heavy-by-default coupling:** Niche enterprise/multi-user machinery (collab rebase, wire envelopes, migration layers) loaded on every minimal local boot instead of opt-in subpaths.
5. **Inherited wrong mechanism:** Emulating platform/browser physics in JS instead of splitting native vs engine ownership cleanly (e.g. intercept-everything input handlers growing thousands of browser guards).
6. **Folder-relocation shell game:** Hitting a LOC cap by moving files into excluded directories (`framework/`, `view-stages/`) or hiding bundle weight behind dynamic `import()` chunks or benchmark-only entrypoints.
7. **Defensive test lock-in:** Unit tests asserting old internal bridge shapes or old-physics DOM quirks that block deletion.

## 4. Shift-Left pre-land gates and anti-stagnation waves

Encode all four gates into the wave verifier **before** Wave 1 edits code:

1. **Honest total-closure and inclusive LOC gate:** Single-file `splitting: false` gzip caps on every real consumer entrypoint (not only minimal harnesses), `0` lazy chunks, `0` runtime dynamic `import()` cheats, and inclusive LOC counting every moved/wrapper directory.
2. **Fast cross-browser / platform failure-cluster canary:** Run the targeted specs covering top real platform failure clusters (e.g. WebKit + Firefox + mobile) pre-land on every wave instead of waiting for closeout.
3. **Fast 1-round runtime perf canary:** Run a quick 1-round perf smoke on key workloads pre-land on every wave so speed regressions fail immediately, keeping the heavy multi-round idle-CPU benchmark once at publish.
4. **Full async-CI failure slice pre-land:** Every suite that can revert trunk post-land runs blocking before landing.
5. **Direct-to-trunk waves with hard 2-round stop:** Land every wave straight onto trunk (`land.mjs` / PR). Never park a multi-week mega-branch. If a wave misses a budget after 2 fix rounds, land only green slices, lock ratchets at real achieved numbers, and report exact remaining arithmetic.

## 5. Commercial and product guardrail

Hard cuts delete bridges, duplicate compilers, wrong-mechanism emulation layers, migration shims, and 0-caller abstractions. Before deleting any product domain (billing, sync, encryption, codecs, workspaces, paid kits), verify internal app callers and external buyer jobs so shipped product value ports cleanly onto the unified engine.

## 6. Required output shape

1. **Verdict first (HHF):** Name each active bridge and wrong mechanism with measured local vs peer LOC/gzip/perf tax.
2. **SOTA Target Architecture:** Winning shape from multi-model `/architect` + saturated raw-source research, with concrete TypeScript/module boundaries, explicit hard-cut APIs, and honest total-closure gzip + inclusive LOC budgets.
3. **Current vs SOTA vs Peer Table:** Side-by-side comparison across packages, bridges, inclusive LOC, real consumer gzip, runtime perf, and cross-platform health.
4. **Test Triage + Shift-Left Gates:** Fast Golden Behavioral Suite + the four pre-land Shift-Left gates vs Coupled Old-Physics Tests rewritten or deleted with approval.
5. **Direct-to-Trunk Phased Plan (`W1 -> W2 -> W3`):** Ordered waves, hard 2-round stops, blast radius, and reusable vs throwaway in-flight runs.
6. **Candid Tradeoffs + `Your decision`:** Wait for explicit owner sign-off before changing governance docs, cancelling active runs, or executing breaking cuts.
