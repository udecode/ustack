<!-- # Shared rule file. sync-pstack renders it into each project's .agents/pstack/rules/; the grammar is in the skill's SKILL.md. -->
# Worktrees and landing

<!-- # overrides poteto-mode/playbooks/opening-a-pr.md "Work from a git worktree off trunk" -->
<!-- # relies poteto-mode/playbooks/feature.md "**Give every file-writing delegate its own worktree**" -->
- **Worktrees.** Work in a worktree cut from `origin/{{branch}}` when edits/runs begin, not at intake. Never edit/commit in the main checkout while on `{{branch}}`
<!-- if protected -->
  or `{{protected}}`
<!-- end -->
  (except git-ignored `{{plans}}/artifacts/`). Remove temporary checkouts when done. After landing, merge run artifacts into main and run `scan.mjs --landed <worktree>`. `setup.mjs --hook` on SessionStart copies `.env*`, installs deps in new worktrees, and fast-forwards main when safe.
<!-- # overrides poteto-mode/playbooks/feature.md "Run **Opening a PR**" -->
<!-- # overrides poteto-mode/playbooks/opening-a-pr.md "Invoked at the end of every other playbook." -->
<!-- # relies poteto-mode/playbooks/opening-a-pr.md "dropping empty ones: `## Why`" -->
<!-- # relies poteto-mode/playbooks/opening-a-pr.md "`## Blast Radius`, `## Verification`." -->
<!-- # overrides poteto-mode/playbooks/opening-a-pr.md "Rebase into small, landable commits." -->
<!-- # overrides poteto-mode/playbooks/opening-a-pr.md "Body: a one-minute briefing under 40 lines" -->
<!-- # overrides poteto-mode/playbooks/opening-a-pr.md "Open PRs ready, through the run's PR tool with `draft: false`." -->
- **Landing.** Run `node .agents/pstack/land.mjs --message <file> [--check <command>]... --dry` first, then run the real land in background (60m timeout, ending with `land.mjs`).
  - **Commit message.** Conventional Commit (`type(scope): subject`, imperative, no trailing period) + short final-behavior `Why` body. Never use closing keywords (`close`/`fix`/`resolve`) before `#<N>` or issue URLs; cite `<repo>#<N>`.
  - **Execution.** `land.mjs` squashes, rebases onto `origin/{{branch}}` (rebuilding `generated` entries as configured), runs `{{lintFix}}`, `landChecks`, and `--check`, then pushes `{{branch}}` (in `push` mode; exit 75 retries up to 3x without `--message`) or opens a ready PR with auto-merge (using a changed dated plan or `## Why`/`## Verification`). Close dated plans before the final land; ask once if GPG signing is locked.
<!-- if protected -->
  - **Guard.** `guard.mjs` blocks force-push/delete on `{{branch}}`/`{{protected}}`, direct push to `{{branch}}` (unless `--dry-run` or `PSTACK_RELEASE=1`), `gh pr create` into `{{branch}}`, workflow approvals, main-checkout edits outside `{{plans}}/artifacts/`, and review loops past cap.
<!-- end -->
<!-- if !protected -->
  - **Guard.** `guard.mjs` blocks force-push/delete on `{{branch}}`, direct push to `{{branch}}` (unless `--dry-run` or `PSTACK_RELEASE=1`), `gh pr create` into `{{branch}}`, workflow approvals, main-checkout edits outside `{{plans}}/artifacts/`, and review loops past cap.
<!-- end -->
<!-- # adds -->
- **Companion repository.** When `companion` is configured, `companion.dir` tracks `companion.list` (`git --git-dir=<companion.dir> --work-tree=.`). `land.mjs` lands both halves with `Lands-With: <sha>`; stage companion deletions with `rm --cached`. `guard.mjs` blocks `git clean -x/-X` and unsafe checkout moves.
<!-- # adds -->
- **Other people's PRs.** Fix in a detached worktree at PR head and push `HEAD:<head branch>` if remote matches (or fold with `Co-authored-by:` if maintainer edits are off).
<!-- # adds -->
- **Review.** `land.mjs` appends `Session:`, `Plan:`, and `Lead:` trailers. Link every landed commit in the reply.
