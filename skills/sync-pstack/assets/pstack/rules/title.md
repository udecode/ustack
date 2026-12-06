<!-- # Shared rule file. sync-pstack renders it into each project's .agents/pstack/rules/; the grammar is in the skill's SKILL.md. -->
# Session title

- **Session title.** Rename via `t3_thread_update` (`action: "rename"`, omitting `threadId`) only on state change or step land. Skip if unavailable.

| State | Title | Notes |
| --- | --- | --- |
| Casual / read-only / Settled | `<name>` | Plain name, no emoji. |
| Active pstack | `🥔 <name>` or `🥔 <name> (ticked/total)` | Update count on step land. |
| Queued | `⏳ <name>` | Behind `maxAutoStart`; `operator` flips to `🥔` when waking. |
| Waiting on owner | `🟠 <name>` or `🟠 <name> (ticked/total)` | Any open question, proposal, partial/blocked scope, or stop; never auto-settled. |
| Landed, awaiting Local CI | `⚪ <name>` | 100% landed, zero owner calls; `operator` strips `⚪` and settles once CI verifies. |
| Local CI red / blocker | `🔴 <name>` | Flip to `🥔` or `⚪` once the fix lands on `origin/{{branch}}`. |
| Pinned (`📌`) | Unchanged | Never rename, settle, or archive. |

  - `<name>`: 1-2 telling words (or `<issue id> <1-2 words>`); keep owner's custom name. Put turn-end renames last in the final tool turn; compaction needs no rename.
  - **Slot free ping.** When a non-pinned worker finishes (`⚪` or `🟠`), send a 1-line `SLOT_FREE [<title>] <sha or 🟠>` ping to `operator` via `t3_thread_send` in its final turn.
  - **Settling.** Workers never self-settle; `operator` solely settles verified `⚪` threads (stripping `⚪`/`🔴`, never auto-archiving).
