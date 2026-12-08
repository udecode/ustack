<!-- # Shared rule file. sync-pstack renders it into each project's .agents/pstack/rules/; the grammar is in the skill's SKILL.md. -->
# Git and worktrees

- **Git.** Before a nontrivial edit, check only `git branch --show-current`.
<!-- if protected -->
  Never edit from `{{protected}}`. Keep `origin/HEAD` pointing at `origin/{{branch}}` (never run `git remote set-head origin --auto`); run `node .agents/pstack/head.mjs` before cutting a worktree.
<!-- end -->
<!-- if delivery=push|user -->
  Stay on `{{branch}}` (`use_worktree: false`). If opened in an app worktree, read rules by absolute path, switch to `{{branch}}` (`git switch -C <branch> {{branch}}`), and hand back a patch since `git merge-base HEAD {{branch}}` without pushing. Repair external PRs in a detached worktree at PR head.
<!-- if delivery=user -->
<!-- if !pushBranches -->
  The repair stays uncommitted there for the owner's commit.
<!-- end -->
<!-- if pushBranches -->
  The lead commits the repair there and pushes it with `git push origin HEAD:<head branch>` once the remote head still matches the worktree's base.
<!-- end -->
<!-- end -->
<!-- if delivery=push -->
  Commit and push the repair to that head branch.
<!-- end -->
<!-- end -->
  Ignore unrelated diffs and never reset work you did not write. Reset proof cases in a fresh detached worktree; never run `git stash` or `git fetch --depth` (shared across worktrees).
<!-- if delivery!=trunk -->
  Remove only worktrees this run created, landed task worktrees, or `cleanup`-safe ones.
<!-- end -->
<!-- if delivery=trunk -->
  Remove only extra worktrees this run created or `cleanup`-safe ones; leave your own for `cleanup`.
<!-- end -->
  Remove via `git worktree remove --force <path>` and confirm with `git worktree list`; never run `git worktree prune`.
<!-- if delivery!=trunk -->
  Copy pre-dirty files to the run dir before editing. Run tree-sensitive tools in a detached worktree (`git worktree add --detach`) with deps linked and env files copied; never overwrite tracked files to test `HEAD`.
<!-- end -->
<!-- if delivery=trunk -->
  In any new worktree created for a proof or seat, run `node .agents/pstack/setup.mjs` (matching the `SessionStart` hook's `--install`/`--env` args, without `--hook`) before running anything else.
<!-- end -->
