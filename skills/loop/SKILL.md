---
name: loop
description: Run a lightweight persistent goal loop via T3 Workflows (worker -> deterministic goalCmd -> finish-line "Nothing forgot / Is that best?" challenge, delegating code reviews and landing to pstack). Use for /loop, persistent mode, "go all phases without pause", or multi-turn goals with a clear check command.
argument-hint: "--goal '<target>' [--goal-cmd '<cmd>'] [--base-ref '<ref>'] [--max-iterations 100]"
metadata:
  source: udecode/ustack
  source-path: skills/loop
---

# Persistent Goal Loop

Lightweight Codex-persistent-mode workflow (`workflows/loop.ts`). One persistent worker thread iterates toward `goal` using `pstack` normally; no per-round founder, confession, or door-policy ceremony.

1. **Sync workflow:** Copy `workflows/loop.ts` to `~/.t3/workflows/loop.ts` if missing or newer.
2. **Start run:**
   ```sh
   t3 workflow start loop --key <slug> --input '{"goal":"...","project":"<repo>","baseRef":"origin/next","goalCmd":"<verify cmd>","maxIterations":100}'
   ```
   Optional fields: `branch`, `worktreePath`, `workerThreadId`, `runDir`, `maxChallenges` (default `2`, `0` to skip), `peers` (external repos for the finish-line challenge), `model`, `challengeModel`.
3. **Runtime behavior:** Each turn runs the persistent worker, waits for any active `land.mjs` or check PID in its worktree, then runs `goalCmd`. Non-zero feeds the failure tail back immediately. Once `goalCmd` exits 0, a fresh-eye finish-line challenge checks whether anything was forgotten or if a cleaner/stronger solution exists (max `maxChallenges` passes); real findings loop back into the worker, else the run exits `goal_met`.
4. **Live controls (`<runDir>`):** Write an integer to `max-iterations` to raise the cap live, or create `stop-now` for a clean stop after the current turn.
