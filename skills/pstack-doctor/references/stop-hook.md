# Stop hook

Wire `node <skill>/scripts/doctor.mjs due --hook` as a Stop hook in Claude Code, Antigravity, and Codex. It scans the transcript for `.decisions.tsv` appends (`Appended <N> rows to <log>.tsv.`), matching only rows stamped during this session's calls (including yielded Codex processes), plus `delegate_task` review rounds since the last owner message or landing.

Plans folders resolve from the transcript's starting cwd first (before `CLAUDE_PROJECT_DIR` and stop payload `cwd`), merging worktree and main copies (including `artifacts/`) in the fuller copy's order. A stop blocks when this session logged:

- **Stalled review round:** critical count >= previous round of the same kind and scope (previous >= 1).
  - Kind: explicit `plan round`/`diff round`, else `diff` if `reviewed step:`, `.patch`, or after a `built:` row, else `plan`.
  - Scope: `plan` uses prior build count; `diff` uses `reviewed step:`, else step in decision/why, else last `built:` step, else build count.
  - Count: logged `critical [...]` rows if present, else the single critical count in `result` (multiple counts skip comparison).
- **Unlogged / over-cap `delegate_task` reviews:** >= 3 `role: review` calls since the last real owner message or landing (ignoring `Delegated task` wakeups).
- **Fabricated `second plan:` owner quote:** first quote must appear in what the owner said before that row; later quotes may match owner speech or a question card. Ignores case, curly quotes, edge punctuation, CJK word edges, tag blocks, Codex `AGENTS.md`/context, and unanswered-card placeholders.

The block names each finding and topic plans, instructs a step-3 self-verdict + premise test (or asks the owner for an unanswered second-plan stop), and fires once per finding via `due/` markers. Silent on `stop_hook_active` / Antigravity continuation / `PSTACK_READ_ONLY`; exits 1 on error so stops never jam. `due --transcript <path> [--cwd <checkout>]` prints findings read-only.
