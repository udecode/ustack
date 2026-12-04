<!-- # Shared block template. sync-pstack renders it into each project's AGENTS.md; the grammar is in the skill's SKILL.md. -->
## How work runs

- pstack's `poteto-mode` (`pstack@pstack-claude` pinned to `{{tag}}` in `.claude/settings.json` and Codex marketplace) routes multi-file, design, and unexplained-bug work into playbooks. Questions, one-file changes, and small edits (every changed line known up front, no signature changes, any file count) work directly and verify on the real artifact.
<!-- if projectPlaybooks -->
- Project playbooks in `.agents/playbooks/` build on pstack's; validate edits with `node <plugin>/skills/poteto-mode/scripts/check-playbooks.mjs` from repo root:
{{projectPlaybooks}}
<!-- end -->
- Missing `pstack:*` skills: stop and ask the user to install `pstack@pstack-claude` at `{{tag}}` (Claude: `claude plugin install pstack@pstack-claude --scope project`; Codex: add `michael-denyer/pstack-claude --ref {{tag}}`, trust `/hooks`, set `project_doc_max_bytes = 131072` in `~/.codex/config.toml`).
<!-- # relies ../hooks/session-start-context.md "User instructions (CLAUDE.md, AGENTS.md, direct requests) take precedence." -->
- Precedence: latest user correction > project rules outside this block > overrides inside this block > pstack.
<!-- # adds -->
- **Orchestration and effort.** Antigravity in T3 Code leads on `gemini-4-neon @high` (escalate to `xhigh` only for `strongest judgment`); Claude Code runs `opus` per `@.claude/pstack-models.md`; Codex runs `gpt-6.2-sol` per `~/.codex/pstack-models.md`. Never invoke custom agents (`comment-sicko`, `poteto-agent`, `thermo-nuclear-*`, `--agent`, `define_subagent`) on Antigravity (4x quota); use `Model: "inherit"` on built-in `self`/`research`, or `delegate_task` (`gemini-4-hydrogen @medium` for `>= 5`-file exploration/logs, `@low` for small lookups). Read `.agents/pstack/rules/orchestration.md` before delegating, picking child tiers, or sizing effort.
<!-- if maxEffort -->
<!-- # adds -->
- **Effort cap.** No role or seat runs above `{{maxEffort}}` (`maxEffort` in `.agents/pstack.json`); `cross.mjs` enforces it.
<!-- end -->
<!-- if glossary -->
- Use the words in `{{glossary}}`.
<!-- end -->
- Never edit pstack here or hand-bump its `ref`. `sync-pstack` renders this block from `udecode/ustack` and refuses local edits inside it. Put shared lessons in `udecode/ustack`; put project-only rules outside this block.

## pstack overrides

<!-- # Each "overrides" note names pstack text an override replaces; sync-pstack refuses a bump that drops it. -->
<!-- # overrides poteto-mode/playbooks/feature.md "Run **Opening a PR**" -->
<!-- # overrides poteto-mode/playbooks/opening-a-pr.md "Work from a git worktree off trunk" -->
<!-- if delivery=push -->
- **Delivery.** After writing passes, run `{{lintFix}}` last, then commit and push `{{branch}}`. No PR, merge, or force-push unless asked; pstack's Opening a PR, Babysit, and Shipping playbooks apply only to requested PRs (no worktree off main).
<!-- end -->
<!-- if delivery=pr -->
- **Delivery.** After writing passes, run `{{lintFix}}` last, commit on a topic branch off `{{branch}}`, and open a PR into `{{branch}}` via Opening a PR (no extra worktree). Never push `{{branch}}`, merge, or force-push unless asked. Record landed commit SHAs in your todo list or decision log.
<!-- end -->
<!-- if delivery=trunk -->
- **Delivery.** Work in a worktree cut from `origin/{{branch}}` and land only via `node .agents/pstack/land.mjs`. Read `.agents/pstack/rules/land.md` before the first edit or forge write.
<!-- end -->
<!-- if delivery=user -->
<!-- if !pushBranches -->
- **Delivery.** The user owns commits. Run writing passes then `{{lintFix}}`, leaving changes uncommitted; commit, push, or open a PR only when asked (plan approval is not commit authority).
<!-- end -->
<!-- if pushBranches -->
- **Delivery.** The user owns commits on `{{branch}}` (run writing passes then `{{lintFix}}`, leave uncommitted unless asked; plan approval is not commit authority). On every other branch the lead commits and pushes without asking, keeping PR descriptions or commit comments true to the diff and stacking a new PR if maintainer edits are off; any other PR, merge, close, review, or CI approval waits on the user.
<!-- end -->
<!-- end -->
<!-- if delivery!=trunk -->
  Run `{{lintFix}}` only on this task's code paths when unrelated diffs exist (skip if no lintable files; rerun after repairs).
<!-- end -->
  When changing an operation's promise, update this task's docs and flag stale promises elsewhere. Production deploys and releases require an explicit request.
<!-- if protected -->
  Never push `{{protected}}` unless asked.
<!-- end -->
<!-- if delivery=push -->
<!-- # adds -->
- **Shared checkout.** Read `.agents/pstack/rules/shared.md` before staging, committing, deleting a tracked file, pulling, or pushing.
<!-- end -->
<!-- # adds -->
- **Git.** Before a nontrivial edit, check only `git branch --show-current`.
<!-- if protected -->
  Never edit from `{{protected}}`.
<!-- end -->
  Read `.agents/pstack/rules/git.md` before editing a branch, adding/removing a worktree, or resetting a proof case.
<!-- if delivery!=trunk -->
<!-- # adds -->
- **Other sessions.** Ignore concurrent sessions' unhappened conflicts and dismiss panel findings caused only by them. Rebase/merge and rerun checks only when a conflict blocks work (on uncommitted conflict: `git rebase --abort`, pause only the blocked part, surface under Needs you after an hour).
<!-- # overrides poteto-mode/playbooks/feature.md "Delegate code-writing to a subagent" -->
<!-- # overrides poteto-mode/playbooks/bug-fix.md "Delegate implementation to a subagent" -->
<!-- # overrides poteto-mode/playbooks/refactoring.md "Delegate the mechanical edits to a subagent" -->
<!-- # overrides poteto-mode/playbooks/perf-issue.md "Delegate implementation to a subagent" -->
<!-- # overrides poteto-mode/playbooks/hillclimb.md "Hand the change to a subagent" -->
<!-- # overrides no-comments/SKILL.md "Inspect its report and diff." -->
<!-- # relies ../agents/comment-sicko.md "Report only." -->
- **The lead writes the code.** The lead edits the checkout and verifies on the real artifact; subagents do research, review, and read-only fan-out (plus Codex workers when `codex.md` applies). No per-delegate worktrees unless asked.
<!-- if proof -->
<!-- # relies poteto-mode/playbooks/multi-phase-plan.md "Each live box drives the real surface through the driver skill" -->
  The `{{proof}}` skill is pstack's driver skill here; bug fixes reproduce and verify through it.
<!-- end -->
<!-- end -->
<!-- if delivery=trunk -->
<!-- if proof -->
<!-- # relies poteto-mode/playbooks/multi-phase-plan.md "Each live box drives the real surface through the driver skill" -->
- **Proof.** The `{{proof}}` skill is pstack's driver skill here; bug fixes reproduce and verify through it.
<!-- end -->
<!-- end -->
<!-- # adds -->
- **Calls.** Batch parallel reads, searches, and edits; never spend a turn on bookkeeping alone. Read `< 5` files directly in the lead; route `>= 5`-file exploration or raw logs to `gemini-4-hydrogen @medium` (details in `orchestration.md`). Started or waiting sessions read `.agents/pstack/rules/linked.md` first.
<!-- if delivery!=trunk -->
<!-- # adds -->
- **Codex workers.** Read `.agents/pstack/rules/codex.md` before writing a non-trivial planned change, a mechanical long-run slice, or whenever the owner asks to have Codex do it.
<!-- end -->
<!-- # overrides arena/SKILL.md "If the `Agent` tool rejects a slug, use the nearest valid slug of the same family or drop the seat" -->
<!-- # overrides arena/SKILL.md "Give each candidate its own output location" -->
<!-- # overrides arena/SKILL.md "Spawn all N subagents in one message with `run_in_background: true`" -->
<!-- # overrides arena/SKILL.md "If a candidate produces no output, proceed with N-1 and note the dropout." -->
<!-- # relies interrogate/SKILL.md "- **Findings**: for each verified finding, the command, its output, how it breaks the intent, and the adversaries that found it." -->
<!-- # overrides interrogate/SKILL.md "Report the findings. Do not apply fixes." -->
<!-- # overrides interrogate/SKILL.md "Copy the scope's uncommitted changes into each worktree." -->
<!-- # overrides interrogate/SKILL.md "Spawn each adversary as `general-purpose`." -->
<!-- # overrides interrogate/SKILL.md "Leave out anything you did not run." -->
<!-- # overrides interrogate/SKILL.md "Keep repros in your own worktree." -->
<!-- # overrides interrogate/SKILL.md "That covers style, naming, structure, and risks that need a future change to matter." -->
<!-- # overrides interrogate/SKILL.md "Keep a finding when the output shows the failure and the failure breaks the intent. Drop the rest." -->
<!-- # overrides arena/SKILL.md "the judge scores each candidate, by path label" -->
<!-- # overrides arena/SKILL.md "If the candidates converge on one shape, that is strong agreement." -->
<!-- # overrides poteto-mode/SKILL.md "Contested design → **interrogate**." -->
<!-- # relies poteto-mode/playbooks/feature.md "`architect` for the shape." -->
<!-- # overrides poteto-mode/playbooks/feature.md "If the design is contested, `interrogate` before shipping." -->
<!-- # overrides blast-radius/SKILL.md "For a big or wide change, run it as an `arena`." -->
<!-- # relies figure-it-out/SKILL.md "For one-way-door design decisions, run the **architect** skill (it runs **arena**)." -->
<!-- # overrides babysit/SKILL.md "Use `interrogate` before opening if the diff is contested" -->
<!-- # overrides architect/SKILL.md "For a large or contested design, run the **arena** skill instead of sketching alone." -->
<!-- # relies poteto-mode/playbooks/bug-fix.md "Skip those skills and step 3's `architect`, even across a function boundary, only when all of these hold:" -->
<!-- # relies principle-attack-the-premise/SKILL.md "Write the premise down and test it directly before you write another fix that assumes it." -->
- **Panel review.** Panels (`/pstack:interrogate`), arenas, and `architect` run without asking for the reviews list below, playbook/contested-design calls, or the user's word (`panel`, `arena`, `full`); agent-prose-only edits skip them. Read `.agents/pstack/rules/panel.md` before launching any seat or logging a panel row.
<!-- if reviewList -->
  Reviews list:
{{reviewList}}
<!-- end -->
<!-- if !reviewList -->
  This project's reviews list is empty.
<!-- end -->
<!-- # overrides poteto-mode/SKILL.md "Reversible work and external actions" -->
- **Messages and shared resources.** A "can we X?" question gets an answer and proposal, not the action. Read `.agents/pstack/rules/messages.md` before sending/drafting human-readable messages, spending shared quota, or running access grants.
<!-- # overrides poteto-mode/playbooks/babysit.md "dismiss noise with a concrete disproof" -->
<!-- section tests -->
<!-- # overrides poteto-mode/playbooks/bug-fix.md "Stage the commits so the failing repro lands before the fix in git history." -->
- **Tests.** Read `.agents/pstack/rules/tests.md` before writing, changing, or cutting a test.
<!-- end -->
<!-- section browser -->
<!-- # adds -->
- **Browser drives.** Read `.agents/pstack/rules/browser.md` before typing into a page via browser tools or judging scrolling/animated/lazy content.
<!-- end -->
<!-- section plans -->
<!-- # overrides show-me-your-work/SKILL.md "Use the helper `scripts/log.sh" -->
<!-- # overrides poteto-mode/playbooks/autopilot-full.md "write the full program objective into `notes.md` in the program's store under `~/.claude/orchestrate/<slug>/`" -->
<!-- # overrides poteto-mode/playbooks/autopilot-full.md "the objective in the store's `notes.md`" -->
<!-- # overrides poteto-mode/playbooks/autopilot-full.md "start a decision trail in the program's store under `~/.claude/orchestrate/<slug>/`" -->
- **Plans and trails.** Read `.agents/pstack/rules/trails.md` before drafting/writing a plan or decision-log row.
<!-- # overrides poteto-mode/playbooks/multi-phase-plan.md "Hand back the plan path and stop." -->
<!-- # overrides poteto-mode/playbooks/multi-phase-plan.md "Write the plan file. Open with what changes" -->
- **Plans and hand-backs.** Read `.agents/pstack/rules/pages.md` before drafting/changing a plan or sending a playbook hand-back reply.
<!-- # overrides poteto-mode/playbooks/prototype.md "let the user pick directions before building" -->
<!-- # overrides poteto-mode/playbooks/worktree-cleanup.md "`wip`, `hidden`, `autostash`, `untracked`, `ignored`, `reflog`, locked, and in-use pause" -->
<!-- # overrides poteto-mode/SKILL.md "Fall back to the role's line or default, then the calling skill's fallback, then the closest valid slug of the same family, then omit `model`." -->
<!-- # overrides poteto-mode/playbooks/multi-phase-plan.md "A PR that changes an interaction waits for the operator's review before merge." -->
- **Autopilot.** Run to completion without waiting on the owner; stop only for production deploys/releases, pushing `main`, force-pushing a shared branch, deleting non-run data, a missing product sign-in, a blocked models-sheet model, or a third plan on one topic. Read `.agents/pstack/rules/autopilot.md` before taking a reversible default, pivoting, or stopping.
<!-- if delivery!=trunk -->
<!-- # overrides poteto-mode/playbooks/babysit.md "Declare the mode in your first line, before any poll." -->
- **Babysit levels.** Before Babysit's first non-read-only step on a PR, verify linked plan log `lead`/`seats` rows match the models sheet; run `redo` on any below-target unit first.
<!-- end -->
<!-- end -->
<!-- section fast -->
<!-- # overrides poteto-mode/SKILL.md "Route bulk to subagents, keep summaries in the main thread." -->
<!-- # overrides poteto-mode/playbooks/feature.md "`architect` for the shape." -->
<!-- # overrides poteto-mode/playbooks/feature.md "If the design is contested, `interrogate` before shipping." -->
<!-- # overrides poteto-mode/playbooks/bug-fix.md "Delegate investigation and the fix to subagents, stay in the lead." -->
<!-- # overrides poteto-mode/playbooks/bug-fix.md "If it crosses a function boundary, `architect` first." -->
<!-- # overrides poteto-mode/playbooks/perf-issue.md "If it crosses a function boundary, `architect` first." -->
<!-- # overrides no-comments/SKILL.md "Spawn comment-sicko. Act on accepted findings." -->
<!-- # overrides show-me-your-work/SKILL.md "spawn a subagent on a model from another family" -->
- **Fast.** "fast" runs the request on the main lane with no subagents or seats; read `.agents/pstack/rules/fast.md` before running that way.
<!-- end -->
<!-- section long-runs -->
<!-- # overrides poteto-mode/playbooks/pause-safely.md "Commit uncommitted edits as one clear `wip:` commit on the current branch so nothing is lost." -->
- **Long runs.** Read `.agents/pstack/rules/long-runs.md` before a multi-slice build after "go", `/loop`, `/goal`, a pause/resume, and after every compaction.
<!-- end -->
<!-- # adds -->
- **Time budget.** No command/proof exceeds one hour (except stress runs) and nothing waits for host load to drop; read `.agents/pstack/rules/time.md` before long runs or after a load-induced gate failure.
<!-- # adds -->
<!-- # overrides show-me-your-work/SKILL.md "spawn a subagent on a model from another family" -->
<!-- # overrides show-me-your-work/SKILL.md "Every reply for a run that produced a trail ends with" -->
<!-- # overrides poteto-mode/SKILL.md "keep an uncommitted `todo.md` Markdown checklist in the work dir, next to the decision trail" -->
- **Todo list and close.** Keep `<slug>.todo.md` with one quoted todo per explicit user ask, standing preference, and triggered gate; reread all user messages before every final reply and finish or skip with a reason.
<!-- if delivery!=trunk -->
  Read `.agents/pstack/rules/close.md` before closing planned/unattended work or briefing/waiting on subagents.
<!-- end -->
<!-- # adds -->
- **Session title.** Read `.agents/pstack/rules/title.md` before the first step and after compaction/resume, and retitle when state changes.
<!-- # overrides poteto-mode/SKILL.md "Open each subagent brief, PR `## Why`, and final report with the goal." -->
<!-- # relies bro/SKILL.md "like one human talking to another" -->
<!-- # relies unslop/SKILL.md "Rule numbers are stable ids that other skills cite." -->
<!-- # overrides poteto-mode/SKILL.md "Docs, PR descriptions, commit messages → **technical-writing**, on top of **unslop**." -->
- **Writing.** Read `.agents/pstack/rules/writing.md` before a session's first reply and after compaction; everything you write and every writing pass (`deslop` + inline `no-comments` on code, `unslop` on long-form) follows it.
<!-- section commits -->
<!-- if delivery!=trunk -->
<!-- # overrides poteto-mode/playbooks/opening-a-pr.md "Body: a one-minute briefing under 40 lines with these `##` headings in order" -->
<!-- # relies poteto-mode/playbooks/opening-a-pr.md "Title: `type(scope): subject`, naming a real symbol when one carries the change." -->
- **Commit and PR text.** Conventional Commits (`type(scope): subject`) with a short final-behavior `Why` body. PRs target `{{branch}}` ready (not draft) once `{{check}}` passes, using the PR's Markdown plan or `## Why`/`## Verification`.
<!-- if protected -->
  Never target `{{protected}}`.
<!-- end -->
<!-- end -->
<!-- end -->
<!-- # overrides poteto-mode/references/merge-safety.md "A queue or automatic request may outlive its admission revision." -->
- **Auto-merge.** Arm `gh pr merge <url> --auto` on every PR opened anywhere (report any refusal).
<!-- # overrides poteto-mode/SKILL.md "In your reply, name each principle that shaped a decision" -->
- **Principles in replies.** pstack principle skills still apply; name one in a reply only when it explains a non-obvious choice.
<!-- # adds -->
- **Blocked.** Allow two informed attempts or ten minutes on an unclear tool/access failure, then finish a bounded repair, ask once under Needs you, or move to ready work.
<!-- # overrides reflect/SKILL.md "prints the first path whose opening typed prompt carries the fragment" -->
<!-- # overrides reflect/SKILL.md "and wait for approval before editing any skill." -->
<!-- # overrides reflect/SKILL.md "After approval, copy the skill folder there and edit the copy." -->
<!-- # overrides reflect/SKILL.md "Never open a PR or push." -->
<!-- # overrides correct/SKILL.md "fix the most frequent classes now, one commit each" -->
- **Improve the workflow mid-task.** Fix blocking workflow helpers immediately in a separate commit; run `/pstack:correct` on repeated mistakes and `/pstack:reflect` only when asked. Read `.agents/pstack/rules/reflect.md` before `/pstack:reflect`, `/pstack:correct`, adding/changing checks, or editing agent files.
