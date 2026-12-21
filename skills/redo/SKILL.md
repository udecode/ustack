---
name: redo
description: "Redo a prior pstack run at a higher effort or stronger model, treating its plan as a draft and rerunning only units below target. Use for \"redo <plan, page or PR>\" or a Babysit levels failure."
argument-hint: '<plan path, page link or PR>'
---

# Redo

Treats a lower-effort or weaker-model run as a draft, redoing units below current level and reusing everything else. Load `pstack:poteto-mode` first.

1. **Find draft:** Plan path (or plan linked in PR body/comment), topic file, decision log, and `<plans>/artifacts/` run dir.
2. **Audit levels:** Check `lead` and `seats` rows in decision logs against current level and `.claude/pstack-models.md` (capped by `maxEffort`). Mark each stretch/round `at` or `below` (missing `lead`/level = `below`).
3. **Write ledger:** Open a new iteration plan (`.agents/pstack/rules/pages.md`) with a `## Redo` table marking every draft unit:
   - `redo`: below-level judgment (plan/Defaults, design picks, subagent/seat lanes, panel dispositions, `built:` code, Close) or weak rows (`partial`, `gap`, `open`, `inconclusive`, `missing` seat, same-family round, dismissed critical).
   - `reuse`: deterministic evidence on unchanged bytes or lanes already at/above level (cite, do not rerun).
   - `recheck`: reused evidence whose inputs may change (rerun after redo).
   If 0 `redo` units: note on page (PRs jump to step 6; else stop).
4. **Redo plan/design first:** Work from owner asks and draft inputs before reading draft conclusions, then log picks kept/changed/dropped (take draft design as one more candidate in `architect`/arena). Unbuilt draft -> `superseded`; built draft stays.
5. **Rerun lanes:** Rerun `redo` lanes from run-dir briefs at configured model/level; re-judge reused seat answers and log changed `panel` dispositions.
6. **Clean up & recheck:** Run Babysit over draft diff without its level check, land via Delivery (or push PR branch), rerun `recheck` proofs, and close listing redone/changed/reused/unknown units.
