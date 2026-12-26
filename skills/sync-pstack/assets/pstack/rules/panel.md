<!-- # Shared rule file. sync-pstack renders it into each project's .agents/pstack/rules/; the grammar is in the skill's SKILL.md. -->
# Panel review and Review

- **Panel review.** Empirical-and-formal-first: routine builds run 1 design/plan round (when triggered) and 0 diff panels; intermediate steps verify with tests and formal checks. Run a panel only for (a) `api-plan`, contested designs, breaking hard cuts, `>300 LOC` perf/architecture pivots, or strategic HHF, (b) external PRs, or (c) final close of major public-API/core-invariant builds (or when `reviews`/user asks; max 1 diff round + 1 re-review if >=3 criticals applied, or `maxRounds`). Agent-prose-only edits skip panels, `architect`, and arenas. Write one neutral brief to the run dir (absolute paths) and do not edit reviewed files until all seats finish.
  - **Prompt and severities.** Frame neutrally as architecture or code correctness review (avoid cyber-trigger words like `attack`, `adversarial`, `bypass`, `exploit`). Quote asks verbatim, list invariants (`[ask]`, law, lead premise), require code trace or failing repro, reject style/doc nitpicks, and tag `critical` / `warning` / `nit`. Review-only panels reply directly without a plan/log.
  - **Logging and dispositions.** Log under phase `panel`: open with a `seats` row (models, efforts, `skipped`/`missing`, reviewed sha), then each critical (`applied`, `dismissed` with trace/law, `recorded` if unreachable, or `open` only if already failing on base and breaking no ask) and grouped warnings/nits. On a second fix failing the same mechanism, test the shared premise (`pstack:principle-attack-the-premise`) before patching again.
  - **Running seats and fallbacks.** In T3 Code, launch all seats together via `delegate_task` (`mode: "async"`) using active T3 providers; never `t3_thread_launch`:
    - **Architect panel (front-loaded before drafting):** `claudeAgent` `claude-opus-5-6 @xhigh`, `codex` `gpt-6.3-astra @xhigh`, and inherited Antigravity (`target.providerInstanceId` omitted) `gemini-4-neon @xhigh`. Each seat runs read-only empirical probes (metafiles, micro-benches, ablations, repros) and sketches two competing shapes independently so no seat anchors on one lead's premise; skip a redundant post-draft plan panel unless synthesis adds an unverified cut.
    - **Review panels (PRs, diff close):** `claudeAgent` `@high` per `.claude/pstack-models.md`, `codex` `gpt-6.3-astra @high`, and inherited Antigravity `gemini-4-neon @high`.
    Outside T3, use `cross.mjs` (1,200s idle cap, `maxEffort` cap). Never silently swap models: follow sheet `or` fallbacks; Astra has no fallback (mark `skipped` on outage/refusal and continue); on a `claudeAgent` usage/weekly limit, run `node ~/.agents/skills/cswap/scripts/swap.mjs next` (serialized + idempotent) once and retry the seat; rerun any other failed seat once on the same account, else stop under Needs you.
  - **Arena and `architect`.** Routine `architect` sketches two shapes and picks one; `api-plan`, breaking cuts, `>300 LOC` perf/architecture pivots, and strategic HHF run the 3-model `@xhigh` Architect panel above (or anonymized `arena` when competing implementations race). Playbooks invoking them cite `(reviews: <id>)`.
<!-- section review -->
<!-- # overrides interrogate/SKILL.md "Report the findings. Do not apply fixes." -->
- **Review.** Judge by what code gates, not only touched lines.
<!-- if delivery=pr -->
  Review the PR diff against base, including uncommitted work.
<!-- end -->
<!-- if delivery=user -->
  Review only this task's diff since intake base.
<!-- end -->
<!-- if delivery=trunk -->
  Review the worktree diff against `origin/{{branch}}` (including uncommitted work) before `land.mjs`.
<!-- end -->
<!-- if delivery!=pr -->
  Review a PR's branch diff against its base.
<!-- end -->
  Include breakable callers, verify each critical finding on real code before logging, and prove each fix fails before and passes after.
<!-- end -->
