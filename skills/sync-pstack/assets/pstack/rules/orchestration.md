<!-- # Shared rule file. sync-pstack renders it into each project's .agents/pstack/rules/; the grammar is in the skill's SKILL.md. -->
# Orchestration and effort

This file says how lead runtimes map tools, pick child tiers, size helper effort, and split extraction work. The pstack block in `AGENTS.md` points here. Edit its shared source in `udecode/ustack`.

<!-- # overrides poteto-mode/references/agy-tools.md "tell it in `Prompt` to read `poteto-mode/references/agents/comment-sicko.md` in full" -->
<!-- # overrides poteto-mode/references/agy-tools.md "keep the panel on the parent model (omit `Model`) and report that model diversity was not established." -->
- **Orchestration and effort.** Three lead runtimes run pstack: Antigravity in T3 Code (`gemini-4-neon @high`, default across projects), Claude Code (`opus` per `@.claude/pstack-models.md`, replacing `~/.claude/pstack-models.md`, never `sonnet`/`haiku`), and Codex (`gpt-6.2-sol` per `~/.codex/pstack-models.md`).
  - **Antigravity / T3 Code mappings:** Neon leads at `high` (escalating to `xhigh` only for `strongest judgment`). `Agent` maps to `delegate_task`/`invoke_subagent`, `TodoWrite` to `update_steps`, `AskUserQuestion` to `ask_question`, and any >1 KB T3 MCP tool omitted from native declarations (`delegate_task`, `preview_open`, `preview_act`, `preview_navigate`, `html_render`, `schedule_task`, `t3_thread_launch`, `create_threads`, `request_secret`, `watch_pull_request`) runs via `acp-mcp-call`.
  - **Unmodified delegation and sheets:** All three leads may delegate to unmodified Antigravity (`delegate_task` in T3 Code, or headless `agy --print=` via `cross.mjs`/`seats.mjs`; never token bridges, raw model proxies, or multi-user pooling). Panel seats and arena runners run on their named models for model diversity.
<!-- if delivery!=trunk -->
  - In Claude Code, a Codex worker started by the Codex workers rule is another exception.
<!-- end -->
<!-- if delivery=trunk -->
  - Role lines in a person's git-ignored `.claude/pstack-models.local.md` in the main checkout override or add roles in `.claude/pstack-models.md` for that person; the session-start hook and sheet helpers read them too.
<!-- end -->
  - **T3 child tiers:**
    - `invoke_subagent` (`Model: "inherit"`, never `pro`, `flash`, or `flash_lite`): inherits parent `high` effort; use only built-in `TypeName: "self"` or `"research"` (1x quota) for substantial same-model child work (package audits, parallel plan steps, `verdict`, complex `operator` fixes). Never spawn subagents for `< 5` files (use parallel `git grep` + `read_file` in the lead). Never invoke custom agents (`TypeName: "comment-sicko"`, `"poteto-agent"`, `"thermo-nuclear-*"`, `--agent`, `define_subagent`) on Antigravity (4x quota on 1.5.17+); route explicit `/no-comments` and `thermos` via default-agent `delegate_task` (`gemini-4-hydrogen @medium` for `/no-comments`) or built-in `"research"`/`"self"` with the rubric path in the prompt.
    - `delegate_task` (`mode: "async"`): primary in T3 Code for panel seats (`claude-opus-5-5 @high`, `gpt-6.2-sol @xhigh`, `gemini-4-neon @high`), `gemini-4-hydrogen @low`/`@medium` delegates, cross-provider (`claude-opus-5-5` UI builder), `strongest judgment` (`gemini-4-neon @xhigh`), or `isolation: "worktree"`.
    - `t3_thread_launch`: only standalone top-level worktree threads outliving the parent (`workspaceStrategy`: queued task, spun-off feature, pinned `📌 operator`). Never for subtasks, `verdict`, routine `operator` fixes, or panels.
<!-- # overrides poteto-mode/SKILL.md "The role's `@level`, or the sheet's `default effort` line, sets its starting level" -->
<!-- # overrides poteto-mode/SKILL.md "lower it one step for judgment, and two or more steps for routine work" -->
<!-- # overrides poteto-mode/references/codex-tools.md "Apply poteto-mode's task adjustment to that starting level" -->
<!-- # overrides poteto-mode/references/codex-tools.md "ask for an explicit role or `default effort` level before dispatching" -->
<!-- # relies poteto-mode/references/codex-tools.md "scripts/codex-session-effort.mjs" -->
- **Helper effort.** Helpers start at the lead's effort, capped by `maxEffort` (Antigravity defaults to `high`; Claude reads `node .agents/pstack/lead.mjs`; Codex reads `codex-session-effort.mjs` then `lead.mjs`; fallback `maxEffort` or `high`, never ask). Pass effort explicitly on Claude `Agent` (`effort`), Codex `spawn_agent` (`reasoning_effort`), and T3 `delegate_task`.
  - Route `gemini-4-hydrogen @low` (simple docs/changelog/registry/sync, small lookups) and `@medium` (large research/evidence, `no-comments reviewer`, `clip`, mechanical triage classify/link; `operator` uses `gemini-4-hydrogen @medium`, manual rotation; `video transcripts` uses `opus @medium`).
  - Keep `gemini-4-neon @high` for core coding, all Local CI fixers (never Hydrogen), plans, verdicts, triage coding/understanding/fix, and Opus/Neon panel/arena seats (UI/visual: Neon `@high` leads/judges stills, `opus @high` builds).
  - Reserve `xhigh` for Sol (`codex:gpt-6.2-sol`) and `strongest judgment` only (never Neon `@xhigh` elsewhere). Swarm workers, panel seats, code delegates, and arena runners use their models-sheet level.
<!-- # overrides arena/SKILL.md "The judge is never from the parent's family" -->
<!-- # overrides setup-pstack/SKILL.md "An `inherit-parent` or `auto` value never judges." -->
<!-- # relies how/SKILL.md "that explores and explains in one pass" -->
- **Calls and extraction.** Every lead turn re-reads the full context, so call count and payload size set cost. Batch parallel reads, searches, and edits in one message; never spend a turn on bookkeeping alone (batch retitles, todos, and decision-log appends with working calls, or end-of-turn renames per `title.md`).
  - The lead's model keeps every judgment: plans, design calls, code, synthesis, `how` explainers, judges (except arena cross-judges), second readers, and reflect decisions.
  - Read `< 5` files directly in the lead; route `>= 5`-file exploration, raw logs, and bulky evidence lookups to `gemini-4-hydrogen @medium` delegates (`delegate_task` in T3 Code, `@low` for small lookups; `Agent` on `opus` in Claude Code).
  - Signed-in site drives use OpenCode `browse` (`~/.local/bin/browse`), T3 `preview_*`, or Claude in Chrome. Verify requested source coverage (rerun once on gaps, report any remaining gap), confirm call sites with `git grep`, and read modified functions and breakable callers in full.
