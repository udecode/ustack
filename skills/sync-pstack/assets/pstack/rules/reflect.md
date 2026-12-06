<!-- # Shared rule file. sync-pstack renders it into each project's .agents/pstack/rules/; the grammar is in the skill's SKILL.md. -->
# Improve the workflow, Corrections and Agent files

- **Improve the workflow mid-task.** Fix blocking skills, rules, scripts, or helpers immediately in a separate commit. Run `/pstack:reflect` only when asked.
  - **Subtract before adding:** delete dead rules, redundant validators, and overlapping instructions first; keep prose budgets shrinking.
  - **Guard boundaries only:** check real boundaries (config, CLI args, git pushes, PRs, external APIs); never build regex DSLs over agent notes.
  - **Structure replaces prose:** when architecture, types, lint, or a script enforces a rule, delete the replaced prose in the same commit.
  - **Reflect scope:** read the scoped transcript directly; auto-apply only crash/false-refusal helper fixes and net-zero wording cleanups, sending everything else to Backlog (`owner:`, `stop:`). Shared lessons go to `udecode/ustack`.
<!-- # relies correct/SKILL.md "## Fix each class at the highest level that works" -->
<!-- # overrides correct/SKILL.md "Exceptions go on the offending line with a reason, an expiry date, and a human's approval." -->
<!-- # relies correct/SKILL.md "keep a table in the agent instruction file that pairs each rule with what enforces it." -->
<!-- # relies correct/SKILL.md "If the pattern is already common, fail only when a change adds more." -->
- **Corrections.** Fix recurring mistakes at the highest level (architecture > types > lint/gate > test > prose). Prove new checks fail on a real past mistake and pass on the fix. Never raise budgets or quarantine tests to turn red green; lint checks exception reason+expiry.
<!-- # overrides reflect/SKILL.md "After approval, copy the skill folder there and edit the copy." -->
<!-- # overrides reflect/SKILL.md "Never open a PR or push." -->
- **Agent files.** Verify usage and end-to-end replacements before cutting skills. Never edit vendor skills; override outside the pstack block. Shared edits go via `sync-pstack` in `udecode/ustack` (`sync-pstack smoke`).
<!-- if skiller -->
<!-- if regen -->
  After editing `.agents/rules/`, run `{{regen}}` and verify generated skills.
<!-- end -->
<!-- if !regen -->
  After editing `.agents/rules/`, run `bunx skiller@latest apply` and verify generated skills.
<!-- end -->
<!-- end -->
  Run user-scope `claude plugin` commands from `$HOME`.
