# Zero-Bridge Reference Playbook

Disclosed reference for `zero-bridge`. Load when running a full audit or drafting a hard-cut plan.

## 1. Evidence census commands

Run targeted measurements before writing a single architectural claim:

```sh
# 1. LOC and file count per package/subdir (spot a small fast engine beside a 10x-50x monolith)
for d in packages/*/src/*; do
  [ -d "$d" ] || continue
  loc=$(find "$d" \( -name '*.ts' -o -name '*.tsx' \) -exec cat {} + 2>/dev/null | wc -l | tr -d ' ')
  cnt=$(find "$d" \( -name '*.ts' -o -name '*.tsx' \) | wc -l | tr -d ' ')
  printf "%-45s %4s files %8s LOC\n" "$d" "$cnt" "$loc"
done | sort -k4 -rn | head -n 40

# 2. External callsite census (separate 0-caller dead weight from real app/buyer usage)
for sym in <suspected_legacy_symbols>; do
  cnt=$(rg -l "\b${sym}\b" apps private-apps packages --glob '!<origin-pkg>/**' 2>/dev/null | wc -l | tr -d ' ')
  printf "%-32s %4s external files\n" "$sym" "$cnt"
done

# 3. Test and invariant surface census
find packages -name '*.test.*' -o -name '*.spec.*' | wc -l
```

## 2. Bridge taxonomy (what to hunt)

Every one of these patterns compounds maintenance cost and causes fallback cliffs:

1. **Dual-engine hydration bridge:** A lean kernel or fast path wired to a legacy monolith via global hook registries (`attachLegacy*`, `installFull*`, `isLean*` dispatch).
2. **Dual runtime / dual renderer:** A fast native/DOM controller coexisting with a legacy framework reconciliation tree behind prop-triggered fallbacks (`renderLeaf`, legacy slots, compat modes).
3. **Cross-package mirror bridge:** Package B wraps Package A via a private `A/internal` channel, duplicates A's plugin/state/UI compiler, and re-exports 10+ mirror subpaths (`B/history`, `B/sync`, `B/dom`). Cure: merge into one package with strict unidirectional internal subpaths (`core -> dom -> framework -> features`) enforced by import-DAG lint.
4. **Heavy-by-default coupling:** Niche multi-user/enterprise machinery (OT/CRDT rebase, wire envelopes, migration layers) loaded on every local single-user boot instead of an opt-in subpath.
5. **Defensive test lock-in:** Unit tests asserting internal bridge shapes, deleted props, or per-instance closure tricks (like destructurable methods) that force agents to keep dead adapters alive.

## 3. Commercial and product guardrail

Hard cuts delete bridges, duplicate compilers, migration shims, and 0-caller abstractions. Before proposing deletion of any feature domain (such as billing, sync, E2E encryption, document codecs, workspaces, or pro/business packs), verify both internal app callers and external paid/commercial buyer jobs so real product capabilities port cleanly onto the unified engine instead of vanishing.

## 4. Required output shape

1. **Verdict first (HHF):** Name each active bridge with measured LOC/bundle/time tax.
2. **Zero-Bridge Target Architecture:** Ordered layers (`core`, `dom/runtime`, `framework adapter`, `modular opt-in features`) with exact LOC, bundle, and perf budgets, plus explicit list of hard-cut APIs and deleted dead weight.
3. **Current vs Zero-Bridge Table:** Side-by-side comparison across packages, bridges, LOC, bundle sizes, fallback cliffs, and iteration loop time.
4. **Test Triage:** Exact Golden Behavioral Suite scope (target `<30s` fast loop + real E2E + peer benchmarks) vs coupled unit test categories deleted alongside each cut.
5. **Phased Hard-Cut Plan:**
   - **Phase 0 (Governance + API Lock):** Amend blocking Vision/boundary docs, run `architect` + cross-model panel on the exact public API and Golden Behavioral Suite.
   - **Phase 1 (Unified Core + Perf Lock):** Build the clean one-path core from proven fast seeds; lock `#1` perf and Golden Behavioral Suite green with zero bridges.
   - **Phase 2 (Feature & Consumer Port):** Port real features, UI kits, apps, and docs directly onto the unified API.
   - **Phase 3 (Hard Deletion):** Remove legacy packages, private bridges, migration folders, and coupled legacy tests.
6. **Candid Tradeoffs + `Your decision`:** State blast radius and whether to pause/cancel in-flight bridge work now, bank a nearly-done seed first, or defer. Wait for explicit owner approval before modifying governance docs, cancelling active runs, or executing breaking cuts.
