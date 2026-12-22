---
name: blind-arena
description: Run a clean-room, anonymized multi-model blind shootout comparing your product against real competitors from a buyer, developer, or coding-agent perspective. Use for /blind-arena, blind competitor benchmarks, pricing/API/docs/perf/UI evaluations, or simulating external choice without repo bias.
argument-hint: "[<surface>] [--rounds <1-3>]"
metadata:
  source: udecode/ustack
  source-path: skills/blind-arena
---

# Blind Arena

Simulate external buyers, developers, or coding agents evaluating your product against real competitors without repo bias. Load [`references/protocol.md`](references/protocol.md) for the `spec.json` and `votes.json` schemas, surface templates, and clean-room rules.

1. **Collect real peer artifacts first:** Gather verifiable external facts for your subject and `3` to `6` real competitors on one surface (pricing, public API/DX, docs/agent quickstart, perf/bundle benchmarks, landing copy, or live UI). Cite primary sources (live URLs, package versions, measurements, or captured screenshots) for every candidate and write `spec.json` in a scratch run directory.
2. **Prepare the sealed blind round mechanically:** Run:

```sh
node <skill>/scripts/arena.mjs prepare --input <run-dir>/spec.json --out <run-dir> --round <n>
```

   The script blocks brand leaks (scans all profiles, context, and attachment names for every candidate's `name` and `leakTerms`), blocks word-count asymmetry (`max / min <= 1.35`), requires verified `sources`, requires a concrete `artifactDelta` on rounds `> 1`, enforces a `3`-round cap, and shuffles fresh `Option A..Z` labels (never repeating the subject's prior-round label). Fix every reported defect in the inputs before launching judges.
3. **Launch 3 judges in parallel:** Call `orchestrator_capabilities` once. For strict clean-room isolation (zero repo `AGENTS.md` leakage), launch from a neutral `No project` T3 thread (or pass a remote `target.environmentId` + neutral `target.projectId`); local `delegate_task` inside a product repo inherits the current project and must omit `target.projectId`, so judges will self-report `"cleanRoom": false` and `unblind` will mark the run `NON-CLEAN-ROOM`. Dispatch 3 distinct model families in parallel via `delegate_task` (`mode: "async"`, `role: "review"`): `claude-opus-5-6 @xhigh`, `gpt-6.3-astra @high`, and `gemini-4-neon @high` (or the host's 3 strongest distinct families; report any unavailable model rather than faking independence). Pass `<run-dir>/round-<n>/prompt.md` verbatim plus anonymized image paths if any; forbid workspace reads and web searches.
4. **Unblind and synthesize:** Wait for all judges, write their rankings to `<run-dir>/round-<n>/votes.json`, and run:

```sh
node <skill>/scripts/arena.mjs unblind --key <run-dir>/round-<n>/key.json --votes <run-dir>/round-<n>/votes.json
```

   Keep `key.json` hidden until all judges finish. Summarize the unblinded standings, unanimous vs split status, margin between `#1` and `#2`, and the top flaws cited against your subject and `#1`.
5. **Iterate only on real artifact deltas (max 3 rounds):** Stop once your subject wins `#1` unanimously (`3/3`) with zero structural flaws, or after Round `3`. Before starting Round `n+1`, update the actual product artifact (code, API, docs, perf, UI, or pricing spec) and record that exact change in `artifactDelta`; rewrite zero pitch padding. End with the unblinded scoreboard, ranked defects to fix, and concrete next steps.
