# pstack model configuration

This project's sheet. In this repository it replaces the user's pstack-models.md; ignore that sheet's lines. In a trunk project, a person's own `.claude/pstack-models.local.md` changes these lines for that person, as AGENTS.md says.

sync-pstack renders this file into every pstack project as `.claude/pstack-models.md`, so every teammate's Claude Code session runs the same models. In a trunk project, a teammate whose account lacks one of these models puts the replacement line in that local file. A change for every teammate goes in the shared copy in the ustack checkout, not this file, because the next sync overwrites it. A Codex lead still reads `~/.codex/pstack-models.md`.

Owner choice (2026-12-01): Antigravity (`gemini-4-neon @high`) in T3 Code (`agy acp`) is the default lead across all projects, with Codex and Claude Opus seats for multi-family diversity and Gemini 4 Hydrogen (`thought_level: low|medium|high|xhigh`) for simpler and mechanical lanes. **Antigravity runtime boundary:** all three leads (T3 Code, Claude Code, Codex) may delegate to unmodified Antigravity (delegate_task / invoke_subagent in T3 Code, or headless `agy --print=` via `cross.mjs`; never token bridges, raw model proxies, or multi-user pooling). Native Antigravity `invoke_subagent` calls always use `Model: "inherit"` (never `pro`, `flash`, or `flash_lite`) and inherit the parent's `high` effort, so do not spawn subagents for `< 5` files (use parallel `git grep` + `read_file` in the lead) and prefer `delegate_task` on `gemini-4-hydrogen` in T3 Code for simpler/mechanical lanes. On Antigravity 1.5.17+, custom agents (`--agent`, `define_subagent`, `TypeName: "comment-sicko"`, `"poteto-agent"`, `"thermo-nuclear-*"`) bill at 4x quota; never invoke them on Antigravity, and route `no-comments` and `thermos` through the default agent (`delegate_task`) or built-in `TypeName: "research"` / `"self"` (1x rate) with the rubric path in the prompt. When leading in Claude Code, roles run on Opus at the session's effort unless a lower-effort lane applies.

Model and effort tiers:
- `gemini-4-hydrogen @low`: simple doc/changelog/registry/sync updates and small read-only lookup delegates.
- `gemini-4-hydrogen @medium`: larger read-only evidence/research delegates (`delegate_task` in T3 Code), `no-comments reviewer` (explicit `/no-comments` only; routine coding checks comments inline during `deslop`), `clip`, and pure mechanical triage classification/linking. `operator` itself runs on `gemini-4-hydrogen @medium` (manual rotation; never Neon below `@high`), and `video transcripts` reads extracted frames directly in Neon (or `opus @medium` / headless `agy --print=` from CLI runtimes).
- `gemini-4-neon @high`: core coding (`feature`, `refactoring`, `bug-fix`, `perf-issue`, `hillclimb`), all Local CI fixers (never Hydrogen), plans, verdicts, `triage` coding/understanding/fix, UI/visual lead and still-judge (delegating UI builds to `opus @high` via `delegate_task`, never launching standalone UI threads directly on Opus), `arena runners` (Opus and Neon), `arena cross-judge pool`, and `interrogate reviewers` (Opus and Neon).
- `xhigh`: Sol (`codex:gpt-6.2-sol @xhigh`, always) and `strongest judgment` (`agy:gemini-4-neon @xhigh` in Antigravity, `opus @xhigh` in Claude Code; only when named or after two `high` attempts fail). Never use `gemini-4-neon @xhigh` for any other role (swap to `@high`).

Swarm workers inherit parent at `high`. Panels seat three distinct families: `opus @high`, `codex:gpt-6.2-sol @xhigh`, and `agy:gemini-4-neon @high` (both `interrogate` and `arena` runners; via `delegate_task` in T3 Code, or `cross.mjs` in Claude Code / Codex CLI, optionally falling back `agy:gemini-4-neon@high|claude:opus@high`). Sol always runs at `@xhigh` with no `or opus` fallback: when Codex is unavailable, out of quota, or refuses the prompt, skip the Sol seat and continue with the answering seats (owner's word, 2026-11-27). `codex:<model> @<effort>` runs read-only via `node .agents/pstack/cross.mjs`. The arena cross-judge pool is Opus at `high` and Gemini 4 Neon at `high`. There is no `architect runners` or `how explorer` line: `architect` is pstack's own sketch, with an arena for a large or contested design. Never dispatch fable, sonnet, haiku, pro, flash or flash_lite.

feature, refactoring: inherit-parent
bug-fix: inherit-parent
perf-issue: inherit-parent
hillclimb: inherit-parent
triage coding, triage fix: inherit-parent @high
judgment and prose: inherit-parent
strongest judgment: agy:gemini-4-neon @xhigh
ui, visual: opus @high
arena runners: opus @high, codex:gpt-6.2-sol @xhigh, agy:gemini-4-neon @high
arena cross-judge pool: opus @high, agy:gemini-4-neon @high
swarm workers: inherit-parent @high
interrogate reviewers: opus @high, codex:gpt-6.2-sol @xhigh, agy:gemini-4-neon @high
no-comments reviewer: agy:gemini-4-hydrogen @medium
operator: agy:gemini-4-hydrogen @medium
local ci fixers: agy:gemini-4-neon @high
docs, registry, sync: agy:gemini-4-hydrogen @low
small lookup: agy:gemini-4-hydrogen @low
evidence, research: agy:gemini-4-hydrogen @medium
triage classify: agy:gemini-4-hydrogen @medium
video transcripts: opus @medium
clip: agy:gemini-4-hydrogen @medium
default effort: high
session hook: on
