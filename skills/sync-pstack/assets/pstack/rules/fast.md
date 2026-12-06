<!-- # Shared rule file. sync-pstack renders it into each project's .agents/pstack/rules/; the grammar is in the skill's SKILL.md. -->
# Fast

<!-- # adds -->
- **Fast.** `"fast"` runs the request on the main lane in this thread with zero subagents or seats (no panel, `architect`, arena, trail review, or reflect; `/no-comments` closes `skip: fast`, keeping inline `git diff` comment checks). All other rules (plans, proofs, tests, delivery) still apply. End each commit body with `Shipped fast, no review.`; `"full"` later reviews those commits. Lasts until the request ends or `"full"`.
