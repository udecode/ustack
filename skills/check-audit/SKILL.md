---
name: check-audit
description: "Audit tests, landing speed, Local CI reliability, check tiers, verification hooks, and tooling scripts to cut bloat, flakes, and dead gates while keeping E2E, public boundary, and invariant coverage intact."
metadata:
  source: udecode/ustack
  source-path: skills/check-audit
---

# Check audit

Test-pruning core from openclaw `test-audit` (MIT; [LICENSE](LICENSE)). Read `AGENTS.md` and `.agents/pstack/rules/tests.md` first; stay read-only when asked only for candidates/gaps; skip vendor code. `skill-audit` owns prose; `check-audit` owns tests, gates, hooks, scripts.

## Scanner

```sh
node <skill>/scripts/audit.mjs <target> [--json] [--events <path>]
```

Reports `landChecks`, `always: true` generators, `heavyLandSteps`, large baselines, hook parity (`.agents/hooks.json`, `.claude/settings.json`, `.codex/hooks.json`), orphan scripts, and `events.jsonl` reds/flakes.

## Bar & Safety Net

Internal tests, slow land checks, and micro-scripts must catch real user defects missed by E2E, boundary, type, lint, or zero-baseline invariants (`principle-test-behavior-not-implementation`). Never cut E2E, concurrency/sync, or public golden tests without replacement; never drop unwired security/auth/PHI/consent/send guards (flag to wire/retire); never delete failing tests or raise timeouts to turn CI green.

## Six Passes

1. **Tests:** Cut coherent batches: (a) `*.internal.*`/non-public tests (+ dead exports via `knip --production`), (b) mock-verifying, constant-pinning, source-grep, assertion-free, self-comparing, snapshot, exhaustive-matrix tests, (c) non-benchmark timing assertions, (d) unit duplicates of E2E/golden/boundary tests, (e) chronic flakes or oversized inputs.
2. **Landing speed:** Keep sync `landChecks` <= 5s; demote builds/tests/E2E to Local CI (`land: false`) or `--audit`; drop `always: true` on file-scoped generators.
3. **Local CI & baselines:** Rank steps by reds, flakes, runtime; fix flakes; demote large known-bad baselines to `--audit`; fold static invariants into types/lint.
4. **Scripts & hooks:** Delete orphans, retired helpers, post-land Stop hooks; move land invariants to `landChecks` over `git diff <base>..HEAD`; close hook parity; simplify scripts >= 600 LOC.
5. **Oracle & mutants:** Run `node <skill>/scripts/oracle-gaps.mjs --files <owned-src-csv> --cmd "<check-cmd>" [--strict]`. Require `assertCalibration`/`assertReached`, denied-vs-absent equivalence, revocation, policy-merge monotonicity; investigate every surviving mutant.
6. **Pareto speed loop:** Audit system-wide multipliers first (read-only folder locks, bloated `$TMPDIR`, disabled worktree build caches, dev-vs-prod E2E boot). Plan per check with `gemini-4-neon @xhigh`, execute/land with `@high` (`/loop` `planEachRound: true` for multi-round saturation, or delegate diagnosis to `xhigh`). Rank post-win `p50 * dailyRuns` (`node tooling/scripts/speed-pareto.mjs`, ignoring pre-win samples); gate on test-count parity, `3/3` mutant recall, 0 missed reds, quiet-CPU A/B `ci95Low >= 15%`, and `--record` (14d cooldown after 2 plateaus, stop after 3).

## Full Mode & Validation

In `/check-audit full`, keep a run-dir area ledger and batch highest leverage first. Ask before changing hooks, `landChecks`, or blocking CI unless authorized. Validate each batch with remaining tests/E2E/typecheck/lint/contracts (full `pnpm check` on deletions) and report removed categories, speed delta, unlocked deletions, kept edges, commands, and prod/test/tooling LOC.
