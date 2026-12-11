<!-- # Shared block template. sync-pstack renders it into each project's AGENTS.md; the grammar is in the skill's SKILL.md. -->
## How work runs

- `poteto-mode` (`pstack@pstack-claude` `{{tag}}`) routes multi-file, design, and unexplained-bug work into playbooks; questions, 1-file changes, and known-line edits run directly and verify on the real artifact.
<!-- if projectPlaybooks -->
- Project playbooks (`.agents/playbooks/`, check via `check-playbooks.mjs`):
{{projectPlaybooks}}
<!-- end -->
- Missing `pstack:*` skills: ask user to install `pstack@pstack-claude` `{{tag}}`.
<!-- # relies ../hooks/session-start-context.md "User instructions (CLAUDE.md, AGENTS.md, direct requests) take precedence." -->
- Precedence: latest user correction > project rules > this block > pstack. Never hand-edit this block (rendered by `sync-pstack` from `udecode/ustack`).
<!-- # adds -->
- **Orchestration and effort.** T3 Antigravity leads on `gemini-4-neon @high` (`xhigh` only for `strongest judgment`); Claude on `opus` (`@.claude/pstack-models.md`); Codex on `gpt-6.3-astra`. Never call `define_subagent`; route `>= 5`-file exploration/logs to `gemini-4-hydrogen @medium` (`@low` small lookups). Read `.agents/pstack/rules/orchestration.md` before delegating.
<!-- if maxEffort -->
<!-- # adds -->
- **Effort cap.** Max `{{maxEffort}}` (`maxEffort` in `.agents/pstack.json`, enforced by `cross.mjs`).
<!-- end -->
<!-- if glossary -->
- Use the words in `{{glossary}}`.
<!-- end -->

## pstack overrides

<!-- # Each "overrides" note names pstack text an override replaces; sync-pstack refuses a bump that drops it. -->
<!-- # overrides poteto-mode/playbooks/feature.md "Run **Opening a PR**" -->
<!-- # overrides poteto-mode/playbooks/opening-a-pr.md "Work from a git worktree off trunk" -->
<!-- if delivery=push -->
- **Delivery.** Run writing passes then `{{lintFix}}`, commit and push `{{branch}}` (no PR/merge/force-push unless asked).
<!-- end -->
<!-- if delivery=pr -->
- **Delivery.** Run writing passes then `{{lintFix}}`, commit on a topic branch off `{{branch}}`, open a PR into `{{branch}}`, never push `{{branch}}`.
<!-- end -->
<!-- if delivery=trunk -->
- **Delivery.** Work in a worktree from `origin/{{branch}}`; land only via `node .agents/pstack/land.mjs` (`.agents/pstack/rules/land.md`).
<!-- end -->
<!-- if delivery=user -->
<!-- if !pushBranches -->
- **Delivery.** User owns commits; run writing passes then `{{lintFix}}`, leave uncommitted.
<!-- end -->
<!-- if pushBranches -->
- **Delivery.** User owns commits on `{{branch}}`; on other branches lead commits/pushes without asking.
<!-- end -->
<!-- end -->
<!-- if delivery!=trunk -->
  Run `{{lintFix}}` on touched code only when unrelated diffs exist.
<!-- end -->
  Update docs when changing promises; production deploys/releases need explicit approval.
<!-- if protected -->
  Never push `{{protected}}` unless asked.
<!-- end -->
<!-- if delivery=push -->
<!-- # adds -->
- **Shared checkout.** Read `.agents/pstack/rules/shared.md` before git mutations.
<!-- end -->
<!-- # adds -->
- **Git.** Check `git branch --show-current` before nontrivial edits.
<!-- if protected -->
  Never edit from `{{protected}}`.
<!-- end -->
  Read `.agents/pstack/rules/git.md` before branch/worktree edits.
<!-- if delivery!=trunk -->
<!-- # adds -->
- **Other sessions.** Ignore unrelated concurrent diffs; rebase only when blocked.
<!-- # overrides poteto-mode/playbooks/feature.md "Delegate code-writing to a subagent" -->
<!-- # overrides poteto-mode/playbooks/bug-fix.md "Delegate implementation to a subagent" -->
<!-- # overrides poteto-mode/playbooks/refactoring.md "Delegate the mechanical edits to a subagent" -->
<!-- # overrides poteto-mode/playbooks/perf-issue.md "Delegate implementation to a subagent" -->
<!-- # overrides poteto-mode/playbooks/hillclimb.md "Hand the change to a subagent" -->
<!-- # overrides no-comments/SKILL.md "Inspect its report and diff." -->
<!-- # relies ../agents/comment-sicko.md "Report only." -->
- **The lead writes the code.** Lead edits and verifies; subagents do research/review/fan-out (no per-delegate worktrees unless asked).
<!-- if proof -->
<!-- # relies poteto-mode/playbooks/multi-phase-plan.md "Each live box drives the real surface through the driver skill" -->
  `{{proof}}` is the driver skill; bugs repro/verify through it.
<!-- end -->
<!-- end -->
<!-- if delivery=trunk -->
<!-- if proof -->
<!-- # relies poteto-mode/playbooks/multi-phase-plan.md "Each live box drives the real surface through the driver skill" -->
- **Proof.** `{{proof}}` is pstack's driver skill; bugs repro and verify through it.
<!-- end -->
<!-- end -->
<!-- # adds -->
- **Calls.** Batch parallel tool calls; read `< 5` files directly, route `>= 5`-file lookups/logs to `gemini-4-hydrogen @medium`. Started sessions read `.agents/pstack/rules/linked.md`.
<!-- if delivery!=trunk -->
<!-- # adds -->
- **Codex workers.** Read `.agents/pstack/rules/codex.md` before Codex worker runs.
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
- **Panel review.** Run panels/arenas/`architect` for reviews below, contested designs, or user request (skip for prose-only edits). Read `.agents/pstack/rules/panel.md` first.
<!-- if reviewList -->
  Reviews:
{{reviewList}}
<!-- end -->
<!-- if !reviewList -->
  Reviews: none.
<!-- end -->
<!-- # overrides poteto-mode/SKILL.md "Reversible work and external actions" -->
- **Messages and shared resources.** "Can we X?" gets a proposal, not action. Read `.agents/pstack/rules/messages.md` before external messages or access grants.
<!-- # overrides poteto-mode/playbooks/babysit.md "dismiss noise with a concrete disproof" -->
<!-- section tests -->
<!-- # overrides poteto-mode/playbooks/bug-fix.md "Stage the commits so the failing repro lands before the fix in git history." -->
- **Tests.** Read `.agents/pstack/rules/tests.md` before writing, changing, or cutting tests.
<!-- end -->
<!-- section browser -->
<!-- # adds -->
- **Browser drives.** Read `.agents/pstack/rules/browser.md` before typing or checking frames/clipboard/undo.
<!-- end -->
<!-- section plans -->
<!-- # overrides show-me-your-work/SKILL.md "Use the helper `scripts/log.sh" -->
<!-- # overrides poteto-mode/playbooks/autopilot-full.md "write the full program objective into `notes.md` in the program's store under `~/.claude/orchestrate/<slug>/`" -->
<!-- # overrides poteto-mode/playbooks/autopilot-full.md "the objective in the store's `notes.md`" -->
<!-- # overrides poteto-mode/playbooks/autopilot-full.md "start a decision trail in the program's store under `~/.claude/orchestrate/<slug>/`" -->
<!-- # overrides poteto-mode/playbooks/multi-phase-plan.md "Hand back the plan path and stop." -->
<!-- # overrides poteto-mode/playbooks/multi-phase-plan.md "Write the plan file. Open with what changes" -->
<!-- # overrides poteto-mode/playbooks/pause-safely.md "Commit uncommitted edits as one clear `wip:` commit on the current branch so nothing is lost." -->
- **Plans, runs and hand-backs.** Plans and logs default to git-ignored `{{plans}}/artifacts/<slug>/` (dated plan only for `api-plan` or owner ask). Read `.agents/pstack/rules/pages.md`.
<!-- # overrides poteto-mode/playbooks/prototype.md "let the user pick directions before building" -->
<!-- # overrides poteto-mode/playbooks/worktree-cleanup.md "`wip`, `hidden`, `autostash`, `untracked`, `ignored`, `reflog`, locked, and in-use pause" -->
<!-- # overrides poteto-mode/SKILL.md "Fall back to the role's line or default, then the calling skill's fallback, then the closest valid slug of the same family, then omit `model`." -->
<!-- # overrides poteto-mode/playbooks/multi-phase-plan.md "A PR that changes an interaction waits for the operator's review before merge." -->
- **Autopilot.** Run to completion; stop only per `.agents/pstack/rules/autopilot.md` (prod deploy/release, push `main`, force-push, data delete, missing sign-in, blocked model, third plan).
<!-- if delivery!=trunk -->
<!-- # overrides poteto-mode/playbooks/babysit.md "Declare the mode in your first line, before any poll." -->
- **Babysit levels.** Verify linked plan log `lead`/`seats` match sheet before non-read-only Babysit; `redo` below-target units first.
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
- **Fast.** `"fast"` runs on the main lane with no subagents/seats (`.agents/pstack/rules/fast.md`).
<!-- end -->
<!-- section long-runs -->
<!-- end -->
<!-- # adds -->
- **Time budget.** Max 1h per command/proof; never wait on host load (`.agents/pstack/rules/time.md`).
<!-- # adds -->
<!-- # overrides show-me-your-work/SKILL.md "spawn a subagent on a model from another family" -->
<!-- # overrides show-me-your-work/SKILL.md "Every reply for a run that produced a trail ends with" -->
<!-- # overrides poteto-mode/SKILL.md "keep an uncommitted `todo.md` Markdown checklist in the work dir, next to the decision trail" -->
- **Todo list and close.** Reread all user messages before final reply; finish or skip every ask (no `.todo.md`).
<!-- if delivery!=trunk -->
  Read `.agents/pstack/rules/close.md` before closing planned work.
<!-- end -->
<!-- # adds -->
- **Session title.** Read `.agents/pstack/rules/title.md`; retitle only on state change.
<!-- # overrides poteto-mode/SKILL.md "Open each subagent brief, PR `## Why`, and final report with the goal." -->
<!-- # relies bro/SKILL.md "like one human talking to another" -->
<!-- # relies unslop/SKILL.md "Rule numbers are stable ids that other skills cite." -->
<!-- # overrides poteto-mode/SKILL.md "Docs, PR descriptions, commit messages → **technical-writing**, on top of **unslop**." -->
- **Writing.** Read `.agents/pstack/rules/writing.md` before first reply and after compaction (`deslop` + inline `no-comments` on code, `unslop` on long-form).
<!-- section commits -->
<!-- if delivery!=trunk -->
<!-- # overrides poteto-mode/playbooks/opening-a-pr.md "Body: a one-minute briefing under 40 lines with these `##` headings in order" -->
<!-- # relies poteto-mode/playbooks/opening-a-pr.md "Title: `type(scope): subject`, naming a real symbol when one carries the change." -->
- **Commit and PR text.** Conventional Commits with short final-behavior `Why`; ready PRs into `{{branch}}` once `{{check}}` passes.
<!-- if protected -->
  Never target `{{protected}}`.
<!-- end -->
<!-- end -->
<!-- end -->
<!-- # overrides poteto-mode/references/merge-safety.md "A queue or automatic request may outlive its admission revision." -->
- **Auto-merge.** Arm `gh pr merge <url> --auto` on every PR opened anywhere.
<!-- # overrides poteto-mode/SKILL.md "In your reply, name each principle that shaped a decision" -->
- **Principles.** Name a pstack principle in replies only when it explains a non-obvious choice.
<!-- # adds -->
- **Blocked.** Max 2 informed attempts or 10m on unclear tool/access failures, then repair, ask once under Needs you, or continue.
<!-- # overrides reflect/SKILL.md "prints the first path whose opening typed prompt carries the fragment" -->
<!-- # overrides reflect/SKILL.md "and wait for approval before editing any skill." -->
<!-- # overrides reflect/SKILL.md "After approval, copy the skill folder there and edit the copy." -->
<!-- # overrides reflect/SKILL.md "Never open a PR or push." -->
<!-- # overrides correct/SKILL.md "fix the most frequent classes now, one commit each" -->
- **Improve the workflow mid-task.** Fix blocking helpers immediately in a separate commit; `/pstack:reflect` only when asked (`.agents/pstack/rules/reflect.md`).
