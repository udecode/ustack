---
name: cleanup
description: "Audit disk usage and remove idle git worktrees, Next.js caches, test Postgres DBs, and unused Bun/npx/uv/Docker caches while preserving active checkouts. Use for /cleanup, /cleanup disk, or freeing worktree/build disk space."
argument-hint: '[scan|all|disk]'
---

# Cleanup

Extends pstack's Worktree and simulator cleanup playbook (this skill wins on differences). Always remove worktrees with `git worktree remove --force`, never `rm -rf`, `git worktree prune`, or `git stash`. `scripts/scan.mjs` classifies every worktree, Next.js cache, artifact run, and local Postgres DB deterministically.

## Modes & commands

- `/cleanup scan`: classify and report without deleting.
- `/cleanup`: remove the `SAFE` set in the current repo (`scan.mjs --delete`) plus `machine.mjs --delete`.
- `/cleanup all`: run across sibling checkouts (`scan.mjs --repos <parent dir> --delete`) plus `machine.mjs --delete`.
- `/cleanup disk`: read-only space audit via `node <skill>/scripts/disk.mjs` (background; >=10 GB up to 5 levels, flags `written` vs `quiet`). Never delete quiet rows automatically.
- `scan.mjs --landed <worktree>`: verify main holds all changes and `<plans>/artifacts/` ignored files of a landed worktree.
- `scan.mjs --remove <worktree>...`: stop processes, save unique state, and remove archived worktrees.
- `scan.mjs --drain [--interval-hours <n>]`: rate-limited background drain of clean, landed, inactive `SAFE` worktrees (triggered post-land by `land.mjs`).
- `scan.mjs --brief --auto`: optional daily `SessionStart` hook (`auto cleanup: off` in `~/.claude/pstack-models.md` disables).
- `machine.mjs [--delete]`: clears `SAFE` global caches (Bun transpiler, idle npx, `uv cache prune`, anonymous Docker volumes), lists `ASK` items (pnpm store, named compose volumes), and reports `KEEP` agent state sizes (`~/.claude`, `~/.codex`, `~/.t3` excluding worktrees).
- `daily.mjs install`: installs 05:30 daily cleanup (`dev.ustack.cleanup-daily`) + hourly drain (`dev.ustack.cleanup-drain`) across `~/git` (logs: `~/Library/Logs/cleanup-daily/`). Lock pinned worktrees with `git worktree lock`.

## Workflow (`/cleanup`, `/cleanup scan`, `/cleanup all`)

1. Record `df -h <checkout>` (macOS `df -h /` shows the read-only system volume).
2. If the runtime exposes a session-list tool, save all sessions (including archived) as a JSON array in the run directory.
3. Run `node <skill>/scripts/scan.mjs --repo . --sessions <file>` (or `--repos <dir>` for `all`) in the background. `--delete` saves unique worktree state under `<git-dir>/cleanup/<worktree>-<id>/` (`changes.patch`, `staged.patch`, `commits.bundle`, `ignored/`, `worktree`) before removal; restore within retention via `git fetch <save>/commits.bundle 'refs/cleanup/*:refs/restored/*'`, `git worktree add --detach`, `git apply`, and copying `ignored/`.
4. For `/cleanup scan`, report the table and stop. Otherwise refresh the session list and run `scan.mjs --delete` plus `machine.mjs --delete`.
5. List every `ASK` row with path, size, reason, and session title. Delete only rows the owner names (`git worktree remove --force <path>`) and lock kept ones (`git worktree lock --reason "<why>" <path>`).
6. Record `df -h <checkout>` again and report actual space freed (`du` overcounts APFS clones), removed items, and each kept/asked item.

**Next telemetry note:** If a `KEEP` row is held only by orphaned `next/dist/telemetry/detached-flush.js` (PPID 1), stop them, run `next telemetry disable`, and rescan.
