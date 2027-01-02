---
name: check-audit
description: "Audit tests, landing speed, Local CI reliability, check tiers, verification hooks, and tooling scripts to cut bloat, flakes, and dead gates while keeping E2E, public boundary, and invariant coverage intact."
metadata:
  source: udecode/ustack
  source-path: skills/check-audit
---

# Check audit

Openclaw `test-audit` core (MIT; [LICENSE](LICENSE)). Read `AGENTS.md` and `.agents/pstack/rules/tests.md` first; stay read-only for candidates/gaps; skip vendor code. Owns tests, gates, hooks, scripts.

## Scanner

```sh
node <skill>/scripts/audit.mjs <target> [--json] [--events <path>]
```

Reports `landChecks`, `always: true` generators, `heavyLandSteps`, baselines, hook parity, orphan scripts, and `events.jsonl` reds/flakes.

## Bar & Safety Net

Internal tests, slow land checks, and micro-scripts must catch user defects missed by E2E, boundary, type, lint, or zero-baseline invariants (`principle-test-behavior-not-implementation`). Keep E2E, concurrency/sync, and public golden tests unless replaced; flag unwired security/auth/access/PHI/consent/send guards instead of deleting silently; never delete failing tests or raise timeouts to turn CI green.

## Six Passes

1. **Tests:** Cut coherent batches: (a) `*.internal.*`/non-public tests (+ dead test exports via `knip --production`), (b) mock-verifying, constant-pinning, source-grep, assertion-free, self-comparing, snapshot, exhaustive-matrix tests, (c) non-benchmark timing assertions, (d) unit duplicates of E2E/golden/boundary tests, (e) chronic flakes or oversized inputs.
2. **Landing speed:** Keep sync `landChecks` <= 5s; move builds/tests/E2E to Local CI (`land: false`) or `--audit`; drop `always: true` on file-scoped generators.
3. **Local CI & baselines:** Rank by red count, flake rate, runtime; fix flakes/noise; demote large known-bad baselines to `--audit`; fold static invariants into types/lint.
4. **Scripts & hooks:** Delete zero-caller orphans, retired helpers, post-land Stop hooks; move land invariants to `landChecks` over `git diff <base>..HEAD`; close hook parity; simplify scripts >= 600 LOC.
5. **Oracle & mutants:** Run `node <skill>/scripts/oracle-gaps.mjs --files <owned-src-csv> --cmd "<check-cmd>" [--strict]`. Require real `assertCalibration`, `assertReached`, denied-vs-absent equivalence, revocation, and policy-merge monotonicity. Investigate every surviving mutant.
6. **Pareto speed loop:** Consumer-eliminate before optimizing (find what runs, list real consumers, delete unconsumed work, hoist once-only setup, defer unwaited checks, then optimize survivors). Cut system multipliers first (cross-step locks, bloated `$TMPDIR`/caches, dev-vs-prod E2E servers), then rank by post-win `p50 * dailyRuns` (`node tooling/scripts/speed-pareto.mjs`). Plan each check at `gemini-4-neon @xhigh`; execute, verify, and land at `@high` (`/loop` with `planEachRound: true` runs Passes 1-6 to saturation). Gate on count parity, `3/3` mutant recall, 0 missed reds, quiet A/B `ci95Low >= 15%`, and `--record` (14d cooldown after 2 plateaus, 3-plateau stop).

## Full Mode & Validation

In `/check-audit full`, keep a run-dir area ledger, batch highest leverage first, and ask before changing hooks, `landChecks`, or blocking CI unless authorized. Validate with remaining tests/E2E/typecheck/lint/contracts (full `pnpm check` on deletions) and report removed categories, speed delta, unlocked deletions, kept edges, commands, and prod/test/tooling LOC.
