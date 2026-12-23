<!-- # Shared rule file. sync-pstack renders it into each project's .agents/pstack/rules/; the grammar is in the skill's SKILL.md. -->
# Session title

- **Session title.** Rename via `t3_thread_update` (`action: "rename"`, omitting `threadId`) only on state change or step land. Skip if unavailable.

| State | Title | Notes |
| --- | --- | --- |
| Casual / Settled | `<name>` | Plain name, no emoji. |
| Active pstack | `🥔 <name>` or `🥔 <name> (done/total)` | Update on step land. |
| Active Pandora | `🔥 <name>` | Keep `🔥` across rounds; never flip to `🥔`/`⚪`, never auto-settle. |
| Queued | `⏳ <name>` | Behind `maxAutoStart`; dispatch flips to `🥔` on wake. |
| Waiting on owner | `🟠 <name>` or `🟠 <name> (done/total)` | Open ask, proposal, blocked scope, or stop; never auto-settled. |
| Awaiting Local CI | `⚪ <name>` | Landed, zero owner calls; automated dispatch/Local CI strips `⚪` and settles when green. |
| Local CI red | `🔴 <name>` | Flip to `🥔` or `⚪` once fixed on `origin/{{branch}}`. |
| Pinned (`📌`) | Unchanged | Never rename, settle, or archive. |

  - `<name>`: 1-2 words (or `<issue id> <1-2 words>`); keep custom names. Put renames in the final tool turn; skip on compaction.
  - **Settling.** Regular workers leave `⚪` for automated dispatch/Local CI to settle when green (stripping `⚪`/`🔴`, never auto-archiving); ephemeral ops workers self-settle when instructed. Never ping a retired `operator` thread or send `SLOT_FREE`.
