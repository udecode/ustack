<!-- # Shared rule file. sync-pstack renders it into each project's .agents/pstack/rules/; the grammar is in the skill's SKILL.md. -->
# Plans, runs and hand-backs

This file says where plans and run artifacts live, how multi-slice runs execute, and how hand-back replies read. The pstack block in `AGENTS.md` points here. Edit its shared source in `udecode/ustack`.

<!-- # adds -->
- **Plans, topics and run artifacts.** Default plans and decision logs (`*.decisions.tsv`, seat answers, proof logs, worker rosters) live in the git-ignored run directory (`{{plans}}/artifacts/<slug>/`); never commit screenshots, run artifacts, or `.decisions.tsv` files by default. Commit a dated plan (`{{plans}}/<YYYY-MM-DD>-<slug>.md`) only for an `api-plan` review or an explicit owner ask. Revisited scopes keep one committed topic file (`{{plans}}/topics/<slug>.md`) holding current state and law.
  - **Proof hygiene and honest claims.** Run routine checks directly and verify output and exit codes (reserve `proof.mjs` for `land.mjs`, Local CI, or long suites needing core-pool coordination). Pair proofs with a control or must-fail case. Every count, absence, or runtime claim names the check that could falsify it; verify runtime claims by running the real path. Save background subagent reports to the run directory when they arrive so compaction cannot lose them.
  - **Defaults vs Open questions.** For noticeable calls outside the Autopilot stop list, pick the recommended option, record it in `## Defaults` (or the reply if planless), and keep going. Only Autopilot stops and held external drafts go under `## Open questions`. `"go"` accepts recommended options except production deploys or releases.
  - **PR bodies.** When opening a PR, `land.mjs` uses a changed dated plan's Markdown (stripping YAML frontmatter) if one changed, or the commit body (`## Why` and `## Verification`) otherwise.
<!-- section long-runs -->
<!-- # adds -->
- **Long runs and multi-step builds.** Multi-slice runs follow pstack's Autonomous run playbook with a checkable exit condition. On `"pause"`, keep checkpoints local without a `wip:` commit; `"go"` runs all remaining slices without pausing. After a compaction, rebase, or mid-run sync, re-read changed instruction files (`AGENTS.md`, models sheet, `.agents/pstack/rules/`, `.agents/playbooks/`) from disk and reload edited active skills.
<!-- if delivery=trunk -->
  - **Trunk multi-step builds.** Build independent steps in parallel isolated worktrees (`delegate_task` with `isolation: "worktree"` in T3 Code; `Agent` with `isolation: "worktree"` in Claude Code), having each delegate run `node .agents/pstack/setup.mjs` first, and land each verified step via `land.mjs`.
<!-- end -->
<!-- # adds -->
  - **Second plan stop.** The lead may make a topic's first pivot or plan iteration on its own. Before starting a third plan on one topic, stop and ask the owner under `## Open questions` with the failing case, base behavior, prior art, cheapest option, and proposed plan.
<!-- end -->
<!-- # adds -->
- **Hand-back reply.** Hand back directly in chat (never render or publish an HTML plan page; use T3's `html_render` only when a chart, diagram, or side-by-side comparison genuinely benefits from HTML). Keep hand-backs short, scannable, and mobile-friendly (under ~25-30 lines when possible; never dump long `Details.` essays of internal file lines or test counts into chat) (owner's word, 2026-11-28). Follow this exact order:
  - **1. Plain opening summary.** Lead with the verdict/change and payoff first (`After`, `instead of Before`, `so Why`), never opening with `Before, ...`. Write a 1-sentence TL;DR followed by 2 to 3 short 1-line bold-tagged bullets (`**Topic:** ...`, no multi-line paragraphs, zero low-level function names, file paths, commit hashes, or test counts).
  - **2. Public API (`diff` block).** Only real public packages, hooks, options, or UI components added, renamed, or deleted, shown in a fenced `diff` code block (`-` before / `+` after), never a Markdown table. Omit completely when no public API changes.
  - **3. Media and compact links.** Embed any demo clip or before-and-after image recorded during the run directly (`![caption](/abs/path/to/clip.mp4)` or `.png`), plus compact links (topics/plans, commits, and proof limits).
  - **4. Your decisions (always at the very end, right above the reply box).** Only genuine owner calls (`answer` / `look`); omit minor `safe` picks. Format each call as a tight 3-line Pick-first block, ending with `Reply "go" to accept all defaults.` (omit completely when nothing waits on the owner):

```markdown
1. **<Short decision title>** - <Recommended pick (default), folding in `instead of <before>` when contrast helps>.
   - **Why:** <Payoff + exact reason it needs owner sign-off>.
   - **Alt (`<word>`):** <Alternative and trade-off>.
```
