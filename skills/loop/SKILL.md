---
name: loop
description: Run a lightweight persistent goal loop or metric hillclimb via T3 Workflows (worker -> deterministic goalCmd/scoreCmd -> plateau SOTA pivot -> finish-line "Nothing forgot / Is that best?" challenge, delegating code reviews and landing to pstack). Use for /loop, persistent mode, metric hillclimbs, "go all phases without pause", or multi-turn goals with a clear check or score command.
argument-hint: "--goal '<target>' [--goal-cmd '<cmd>'] [--score-cmd '<cmd>'] [--base-ref '<ref>'] [--max-iterations 100]"
metadata:
  source: udecode/ustack
  source-path: skills/loop
---

# Persistent Goal Loop

Lightweight Codex-persistent-mode workflow (`workflows/loop.ts`). One persistent worker thread iterates toward `goal` using `pstack` normally; no per-round founder, confession, or door-policy ceremony.

1. **Sync workflow:** Copy `workflows/loop.ts` to `~/.t3/workflows/loop.ts` if missing or newer.
2. **Start run:**
   ```sh
   t3 workflow start loop --key <slug> --input '{"goal":"...","project":"<repo>","baseRef":"origin/main","goalCmd":"<verify cmd>","maxIterations":100}'
   ```
   Optional fields: `baseRef` (defaults to `origin/<branch>` from `.agents/pstack.json` or `origin/main`), `branch`, `worktreePath`, `workerThreadId`, `runDir`, `maxChallenges` (default `2`, `0` to skip), `peers` (external repos for the finish-line challenge), `model` (default `gemini-4-neon @high`), `planEachRound` (`true` runs a fresh `xhigh` planner before each `high` worker turn until the planner returns `done: true`), `planModel` (defaults to `challengeModel` or `gemini-4-neon @xhigh`), `challengeModel` (default `gemini-4-neon @xhigh`), `scoreCmd` (numeric hillclimb command logged to `score-history.jsonl`), `scoreDirection` (`"lower"` default or `"higher"`), `scoreTarget` (numeric goal threshold), `minImprovementPct` (default `0`), `plateauRounds` (default `2`, triggers a fresh `$sota` Stage 0a/0b scout pivot after N flat rounds; `0` disables), and `pruneWorktreeOnExit` (`true` removes the worktree and branch after `goal_met` only if clean and merged into `baseRef`).
3. **Runtime behavior:** Each turn runs the persistent worker (preceded by a fresh `xhigh` diagnosis and plan turn when `planEachRound: true`), waits for any active `land.mjs` or check PID in its worktree, then runs `goalCmd` and optional `scoreCmd`. Non-zero exits feed the failure tail back immediately; after `plateauRounds` (default `2`) consecutive `goalCmd` failures on the same wall (max 1 rescue per failure streak) or `plateauRounds` consecutive flat/regressed `scoreCmd` rounds, Loop injects a bounded `$sota` Wall-Hit Rescue Scout directive (`6-10` entropy-seeded scouts + Stage 0b.5 counterexample check targeting the exact failing witness) before writing another fix. Once done, `goalCmd` exits 0, and `scoreTarget` (if set) is met, a fresh-eye `xhigh` finish-line challenge checks whether anything was forgotten or if a cleaner/stronger solution exists (max `maxChallenges` passes); real findings loop back into the next turn, else the run exits `goal_met` (pruning a clean merged worktree when `pruneWorktreeOnExit: true`).
4. **Live controls (`<runDir>`):** Write an integer to `max-iterations` to raise the cap live, or create `stop-now` for a clean stop after the current turn.
