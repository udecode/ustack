<!-- # Shared rule file. sync-pstack renders it into each project's .agents/pstack/rules/; the grammar is in the skill's SKILL.md. -->
# Plans, runs and hand-backs

<!-- # adds -->
- **Plans and artifacts.** Default plans and decision logs (`*.decisions.tsv`, seat answers, proof logs) live in the git-ignored run directory (`{{plans}}/artifacts/<slug>/`); never commit screenshots, run artifacts, or `.decisions.tsv` by default. Commit a dated plan (`{{plans}}/<YYYY-MM-DD>-<slug>.md`) only for `api-plan` reviews or an explicit owner ask. Revisited scopes keep one committed topic file (`{{plans}}/topics/<slug>.md`).
  - **Proof hygiene.** Run routine checks directly and inspect exit codes (`proof.mjs` is for `land.mjs`, Local CI, or long suites). Pair proofs with a control or must-fail case; verify runtime claims on the real path. Save background delegate outputs to the run directory so compaction cannot lose them.
  - **Defaults vs Open questions.** Pick the recommended default for calls outside `autopilot.md` stops, record in `## Defaults` (or reply), and proceed. `"go"` accepts all defaults except production deploys/releases.
  - **PR bodies.** `land.mjs` uses a changed dated plan's Markdown (stripping frontmatter), or the commit body (`## Why`, `## Verification`).
<!-- section long-runs -->
<!-- # adds -->
- **Multi-step runs.** Follow Autonomous run with a checkable exit condition. On `"pause"`, keep checkpoints local (no `wip:` commit); `"go"` finishes all remaining slices. After compaction, rebase, or mid-run sync, re-read changed rules/playbooks from disk and reload edited active skills.
<!-- if delivery=trunk -->
  - **Trunk parallel builds.** Build independent steps in isolated worktrees (`delegate_task` `isolation: "worktree"` in T3; `Agent` `isolation: "worktree"` in Claude), run `setup.mjs` first, and land each verified step via `land.mjs`.
<!-- end -->
<!-- # adds -->
  - **Second plan stop.** One pivot/iteration is autonomous; stop before a third plan on one topic under `## Open questions` with failing case, base behavior, prior art, cheapest option, and proposed plan.
<!-- end -->
<!-- # adds -->
- **Hand-back.** Reply directly in chat following `writing.md`'s Owner hand-back shape. Never publish HTML plan pages; use T3 `html_render` only when a chart, diagram, or side-by-side comparison genuinely benefits from HTML.
