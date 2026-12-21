---
name: check-audit
description: "Audit tests, landing speed, Local CI reliability, check tiers, verification hooks, and tooling scripts to cut bloat, flakes, and dead gates while keeping E2E, public boundary, and invariant coverage intact."
metadata:
  source: udecode/ustack
  source-path: skills/check-audit
---

# Check audit

Test-pruning core adapted from openclaw's `test-audit` skill (MIT, OpenClaw Foundation; see [LICENSE](LICENSE)).

Read `AGENTS.md` and `.agents/pstack/rules/tests.md` first. Stay read-only when asked only for candidates or gaps; skip vendor code. `skill-audit` owns agent prose; `check-audit` owns executable tests, gates, hooks, and scripts.

## Run the scanner

```sh
node <skill>/scripts/audit.mjs <target> [--json] [--events <path>]
```

Reports `landChecks`, `always: true` generators, `check.mjs` `land` step counts and `heavyLandSteps`, large baselines, hook parity and missing scripts (`.agents/hooks.json`, `.claude/settings.json`, `.codex/hooks.json`), oversized/orphan scripts, and recent Local CI `events.jsonl` red/flake counts.

## Default bar

Internal, helper, and post-hoc unit tests, slow land checks, and micro-scripts must justify themselves against a real user defect missed by E2E, boundary, type, lint, or zero-baseline invariants. Keep a test only when breaking public behavior fails it and internal refactors keep it green (`principle-test-behavior-not-implementation`).

## Hard safety net

- Never cut E2E, deterministic concurrency/sync, or public golden tests without an explicit replacement.
- Never silently delete an unwired security, access, auth, PHI, consent, or customer-send guard whose only caller is a test; flag it as a finding so production wires or retires it intentionally.
- Never delete a test failing on the current tree or raise a timeout/limit to make CI green; reproduce and fix the bug or fixture first.

## Pass 1: Tests

Cut coherent package or owner batches without per-test scratch mutation courtrooms:

1. **Internal and test-only entries:** `*.internal.*` files and tests importing non-public or test-only exports. Delete dead test-only exports and helpers with them (`knip --production` or `git grep`).
2. **Low-signal shapes:** mock-verifying, constant-pinning (unless user-promised with the promise named), source-text/grep, assertion-free, self-comparing, snapshot, and exhaustive-matrix tests.
3. **Timing bounds:** wall-clock assertions outside dedicated benchmarks.
4. **Duplicate coverage:** unit tests whose user behavior is already exercised by a kept E2E, golden, or public boundary test.
5. **Flaky and slow tests:** fix deterministic flakes in one pass or cut and replace; cut slow tests that duplicate boundary coverage and shrink inputs on unique slow tests.

Reserve targeted scratch mutant or refactor checks only for genuinely uncertain edge cases, never as mandatory paperwork on clear cuts.

## Pass 2: Landing speed

Audit `landChecks`, `land: true` steps (`heavyLandSteps`), and `always: true` generators:

- Keep sync land checks `<= 5s`; demote builds, test suites, browser/E2E runs, and broad checks to Local CI (`land: false`) or `--audit`.
- Remove `always: true` on outputs tied to specific source files.

## Pass 3: Local CI and baselines

Audit `check.mjs`, CI workflows, and baselines against `events.jsonl` or CI logs:

- Rank steps by red count, flake rate, and runtime; fix chronic flakes or cut noisy checks.
- Demote huge known-bad baseline sweeps out of blocking CI to `--audit`.
- Fold static invariants into types/lint and delete redundant micro-scripts.

## Pass 4: Scripts and gate hooks

Audit `tooling/scripts/`, `scripts/`, and runtime hook configs:

- Delete zero-caller orphans, retired-runtime helpers, and post-land Stop hooks.
- Move land-time invariants into `landChecks` over `git diff <base>..HEAD` instead of parsing JSONL transcripts in Stop hooks.
- Close hook parity gaps across runtimes and simplify oversized scripts (`>= 600` lines).

## Pass 5: Oracle calibrations and mutation gaps

Audit property, differential, and formal invariant checkers with `node <skill>/scripts/oracle-gaps.mjs --files <owned-src-csv> --cmd "<check-cmd>" [--strict]`:

- Require non-vacuous `assertCalibration` (must invoke the real oracle/SUT on a corrupted observation; never throw on hardcoded local constants) and `assertReached` (real boundary witness, never hardcoded `true`) on core invariants.
- For security/ACL boundaries, verify denied vs real-absent observational equivalence, cumulative revocation across epochs, and policy-merge monotonicity (merged policies never weaken a stricter layer).
- Investigate every surviving mutant (missed history, unobserved driver, weak model/checker, or proven equivalent behavior); never silently waive a gap.

## Pass 6: Pareto speed loop

Continuously cut wall time on unit tests, E2E suites, lint, typecheck, and builds without weakening coverage:

- **System-wide multipliers first:** Before single-step tuning, audit cross-step serialization (exclusive folder locks held by read-only consumers), host-wide temp or cache taxes (bloated `$TMPDIR`, disabled persistent build caches in worktrees), and dev-vs-prod E2E server boot.
- **Model split (`xhigh` plan -> `high` execute):** Diagnose and plan each check with `gemini-4-neon @xhigh`, then execute, verify, and land the concrete plan with `gemini-4-neon @high`. For multi-round saturation across Passes 1 to 6, run `/loop` with `planEachRound: true` (`planModel` defaults to `xhigh`, worker stays `high`). In standalone runs on `high`, delegate per-check diagnosis to an `xhigh` subagent.
- **Post-win Pareto ranking:** Rank checks by daily compute cost (`p50 * dailyRuns`, e.g. via the repo's Pareto speed ledger or `events.jsonl`), ignoring pre-win samples after a step lands a verified speedup so stale multi-day averages never re-select freshly sped-up checks.
- **Ground-truth gates:** Gate every speedup on exact test-count parity (`executed >= baseline`, `skipped <= baseline`), `3/3` mutant recall (`oracle-gaps.mjs`), zero missed historical reds, and quiet-CPU alternating A/B timing with bootstrap 95% CI lower bound `>= 15%`.
- **Saturation stops:** Put a step on 14-day cooldown after `2` plateau rounds and stop the campaign after `3` consecutive loop plateaus until new compute pressure or a runtime/tooling upgrade reopens it.

## Full mode and validation

In `/check-audit full`, run the scanner, write an area ledger in the run directory (files, line counts, timings, failure counts, state), and process one area per batch, highest leverage first. Ask the owner before changing hooks, `landChecks`, or blocking CI policy unless explicitly authorized.

Validate every deleted or changed batch:
1. Run remaining tests, boundary/E2E suites, typecheck, lint, and hook/contract tests.
2. When removing files, scripts, or exports, run the project's full check (`pnpm check` or equivalent) to catch stale contract lists, hook paths, or manifests.
3. Report removed categories, landing/CI speed delta, production or script deletions unlocked, kept edge cases, commands run, and separate production, test, and tooling line counts.
