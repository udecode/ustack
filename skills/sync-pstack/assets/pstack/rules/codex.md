<!-- # Shared rule file. sync-pstack renders it into each project's .agents/pstack/rules/; the grammar is in the skill's SKILL.md. -->
# Codex workers

- **Codex workers.** In Claude Code, hand Codex a slice on the owner's word ("have Codex do it"), or automatically for:
  - **Mechanical slices** (in long runs): cross-package renames/codemods, benchmark runs fitting `time.md` (over-hour protocols go to `## Open work`), or typecheck/lint fix loops. No test, doc, or changeset edits; lead writes those.
  - **Planned coding:** once cause/design is settled and the change exceeds a few lines or needs its own test loop (write directly if the brief beats the diff). Codex writes regression tests too; docs and changesets stay the lead's.
  - **Scope boundaries:** UI design, layout, styling, and screenshot/pixel judgments stay in Claude (component logic may go to Codex). Owner's word may also grant judgment (such as a research verdict).
  - **Launch:** fill `.agents/pstack/codex-build.md` (task, cause/design, planned change, files, checks), save in git-ignored `codex/<task id>/` under plans artifacts, and run `node .agents/pstack/cross.mjs --to codex --bypass --prompt-file <file> --effort xhigh` in the background (output to `codex.log`, no `--timeout`; `cross.mjs` stops on idle per `time.md`). `--bypass` runs `codex exec` with the owner's Codex config, hooks, connectors, and web search, bounded by project rules; the brief says lead delivers, so Codex commits and pushes nothing.
  - **Review:** after exit (or idle stop), read the full diff and callers of changed symbols, verify each new test fails before and passes after, and prune weak tests per `tests.md`. Send a failing diff back once with findings, then finish in the lead; run writing passes, proof, and landing as usual.

