---
name: zero-bridge
description: Audit and cut dirty bridges, dual engines, compat shims, and coupled test lock-in via a zero-legacy redesign. Use for /zero-bridge, bridge audits, package merges, breaking redesigns, or defensive optimization.
argument-hint: "[<scope>]"
metadata:
  source: udecode/ustack
  source-path: skills/zero-bridge
---

# Zero-Bridge

Expose defensive bridges and design the 10x/100x zero-legacy target. Stay read-only until owner sign-off. Load [`references/playbook.md`](references/playbook.md) for census commands, bridge taxonomy, and output templates.

1. **Evidence census:** Measure LOC/file counts per package/subdir, every bridge (dual engines, lazy hydration hooks, global registries, mirror exports, private channels), external callsites of legacy APIs, and test counts. Every claim cites tree measurements.
2. **Premise demolition:** Assume breaking changes are free (zero vN-1 shims or compat fallbacks). Keep a package, layer, or default feature only for an active user or buyer job; name any Vision/doc rule that now manufactures bridges.
3. **One-path target:** Define one owner and path per layer with zero fallback cliffs. Merge duplicate packages behind unidirectional subpath layers enforced by import-DAG lint. Preserve shipped product/paid capabilities while cutting bridges and dead abstractions. Add a Current-vs-Zero-Bridge table (LOC, bundle, perf).
4. **Test triage:** Separate a fast **Golden Behavioral Suite** (user/DOM/E2E/benchmarks) from **Coupled Lock-In Tests** deleted in the same cut.
5. **Stop-the-bleeding plan:** Separate reusable seeds from throwaway bridge runs, order zero-bridge hard-cut phases, state blast radius, and end with a Pick-first `Your decision`.
