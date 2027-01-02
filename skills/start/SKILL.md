---
name: start
description: "Launch standalone top-level T3 Code worktree threads (`t3_thread_launch` / `create_threads`). Use for /start, /start <task>, or spinning off independent work."
argument-hint: '[<task> | <task1; task2; ...>]'
---

# Start

## Forms
- `/start <task>`: launch one thread via `t3_thread_launch` (`acp-mcp-call` when lazy).
- `/start`: distill this chat's agreed plan/next step into a self-contained brief and launch one thread.
- `/start <a; b; c>`: batch independent tasks via `create_threads`.

## Worktree defaults
- Run `node .agents/pstack/head.mjs` first in trunk projects.
- Pass `workspaceStrategy: { type: "worktree", baseRef: "origin/<branch>", startFromOrigin: true, branch: "<type>/<slug>-<6hex>" }` (default `origin/main`, or `origin/<branch>` from `.agents/pstack.json`; local base + `startFromOrigin: false` for unpublished commits). Always append a random 6-hex suffix on `branch`; omit checkout/worktree setup from the prompt.
- Model: inherit on Antigravity leads unless asked otherwise. From non-Antigravity threads (e.g. Codex webhooks), run `aswap --active` and pass `modelSelection: { instanceId: "<active>", model: "gemini-4-neon", options: { thought_level: "high" } }` (`xhigh` for security/plans/verdicts); never inherit Codex or add extra prompt restrictions.
- Title: `🥔 <2-4 words>` for pstack runs/plans/audits; `<2-4 words>` else.

## Boundaries
- Standalone threads only; keep parent-owned subtasks on `invoke_subagent` or `delegate_task`.
- Reply with each verbatim `link` in one short list; do not repeat prompts.
