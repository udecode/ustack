<!-- # Shared rule file. sync-pstack renders it into each project's .agents/pstack/rules/; the grammar is in the skill's SKILL.md. -->
# Shared checkout

- **Shared checkout.** Other sessions share this checkout. Stage nothing before commit; delete tracked files with `rm` and commit with explicit pathspecs (`git commit -- <paths>`); add+commit new files in one command. Track your own SHAs in the run log. Pull only after a rejected push via `git pull --rebase --autostash` (verify `git stash list` before/after); re-read changed agent instructions after rebase.
