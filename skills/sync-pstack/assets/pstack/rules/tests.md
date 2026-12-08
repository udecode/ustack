<!-- # Shared rule file. sync-pstack renders it into each project's .agents/pstack/rules/; the grammar is in the skill's SKILL.md. -->
# Tests

- **Tests.** Never write post-hoc unit tests after coding. Every test must fail for a named user defect and pass only when fixed; add nothing if existing tests, types, lint, or runtime proof already catch it. Stop at the first rung that works:
  1. Architecture, stronger types, or lint (`pstack:correct`) eliminating the bug class.
  2. E2E (`verify`), public boundary, or golden round-trip test.
  3. Zero-baseline property/differential invariant (no production logic in reference model; include a calibration that fails on corrupted data and a reach check; run `oracle-gaps.mjs` on core/relapsing scopes).
  4. Failing-first unit test (`pstack:tdd`) only when boundary repro is impractical, landing together with the fix.
  Skip expensive/unclear unit tests and prove at runtime; refactors pin only uncovered behavior.
<!-- # adds -->
- **Landing speed.** Keep sync `land: true` checks and `landChecks` fast (`<= 5s` static, lint, config, or AST scans). Put builds, full test suites, browser/E2E runs, and benchmarks in async Local CI (`land: false`) or on-demand `--audit`; never turn `no-prose` or `correct` rules into multi-minute landing blockers.
<!-- # adds -->
- **Separate grader.** Never weaken or delete an E2E, boundary, or invariant assertion unless the user-facing contract explicitly changed with cited evidence.
<!-- # adds -->
- **Shape.** Drive through real production entry points, never test-only exports. One test per failure mode (`principle-test-behavior-not-implementation`); cut duplicates. Never test source text, copy, unpromised constants, fixtures, mocks, internal call order, or library internals; no snapshots, exhaustive matrices, or wall-clock bounds outside benchmarks.
<!-- if delivery!=trunk -->
  Codex-written tests meet the same bar; rewrite or cut weak ones before landing.
<!-- end -->
<!-- if delivery=trunk -->
  Delegate-written tests meet the same bar; rewrite or cut weak ones before landing.
<!-- end -->
<!-- # adds -->
- **Running.** No `.only`/`.skip`. Run the narrowest affected check while iterating and `{{check}}` once settled. Call a failure pre-existing (`base-red: <check>`) only if it reproduces at `HEAD` in a detached worktree.
