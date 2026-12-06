<!-- # Shared rule file. sync-pstack renders it into each project's .agents/pstack/rules/; the grammar is in the skill's SKILL.md. -->
# Todo list and close, and Decision-trail review

- **Todo list and close.** Close every todo with its proving artifact (log, path, commit, or `skip: <reason>`). Close in order: cheap proofs, writing passes, panel review and fixes, lint fix, final proof, decision-trail review (if triggered), immutable logs, then `/pstack:reflect` (if asked).
<!-- if delivery=push|pr|trunk -->
  Walk the run's commit ledger so every commit has its proof and log row.
<!-- end -->
  - **Subagents & counts.** Tell subagents to re-read edited instruction files; wait reactively without sleep/poll loops; save replies to run dir. Reports over 10 items state done/partial/skipped/blocked/open counts.
<!-- # overrides show-me-your-work/SKILL.md "spawn a subagent on a model from another family" -->
- **Decision-trail review.** Run a cross-family review only for unattended/multi-session runs, dismissed/open criticals, or shared script edits; check log against transcript line ranges and verbatim asks, and include Attention in `## Close`.
