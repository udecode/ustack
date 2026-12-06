<!-- # Shared rule file. sync-pstack renders it into each project's .agents/pstack/rules/; the grammar is in the skill's SKILL.md. -->
# Linked sessions

<!-- # overrides poteto-mode/worker.md "The bar in your kickoff is the whole bar. Add no check, gate, sign-off or review round above it." -->
- **Briefs.** Started sessions follow `AGENTS.md` in full; a kickoff brief never lifts project proof, writing, panel, or landing gates.
<!-- # adds -->
- **Cross-session messaging.** Top-level `t3_thread_launch` threads do not auto-wake their parent. Message the starting session (via `t3_thread_search` + `t3_thread_send`) only when its brief says it waits on your result, once on land or stop.
