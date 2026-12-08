---
name: skill-audit
description: "Audit custom skills, playbooks, AGENTS.md rules, coding/vision docs, sync-pstack assets, and pstack overrides for drift, overlap, dead routes, size bloat, and routing bloated coding prose to pstack:no-prose."
metadata:
  source: udecode/ustack
  source-path: skills/skill-audit
---

# Skill audit

Keep skills, playbooks, rules, and pstack overrides tight and non-overlapping. Keep a skill or rule only when it holds domain knowledge pstack cannot have or does a job pstack does not do. Stay read-only until the owner approves cuts unless asked to apply them.

## Scanner and inventory

```sh
node <skill>/scripts/audit.mjs <target> [--json] [--min <score>]
node <skill>/scripts/ablation.mjs inventory <target> [--json]
```

`audit.mjs` works on pstack projects, plain repos, and `udecode/ustack`: reports skill inventories, typed/route counts, stale ustack copies, size/line budgets (`audit.mjs` owns exact caps), retired refs, unmarked block rules, and overlap candidates. `ablation.mjs inventory` measures coding/vision/spec docs, splits `protected-ops` from `ablatable-coding`, and flags `>= 10 KB` context bombs.

## Surfaces

1. **Custom skills, rules, and guides:** `.agents/rules/*.mdc` (+ `<name>/`), `.agents/skills/*` (+ `scripts/`), and workflow guides named in `AGENTS.md` (judge each guide as a potential restatement of the block).
2. **Playbooks & pstack overrides:** `.agents/playbooks/*.md` vs upstream `poteto-mode/playbooks/*.md`; `AGENTS.md` `pstack:begin`/`pstack:end`, `.agents/pstack/rules/*.md`, unmarked entries missing `<!-- # overrides|relies|adds -->`, and pin drift.
3. **`ustack` (`sync-pstack`):** `skills/*/SKILL.md`, `skills/*/scripts/`, `skills/sync-pstack/assets/`, `block-budget.mjs`, `budget-check.mjs`, and cross-skill overlap.
4. **Workflow scripts & retired refs:** enforce the 500-line script cap (excluding `*.test.*`) and retired-infrastructure flags reported by `audit.mjs`.
5. **Coding, vision, and spec docs (`pstack:no-prose`):** delete shipped specs already enforced by code/types directly. Never auto-run blinded ablation on routine `skill-audit` passes; encode recurring bugs and perf/memory invariants bottom-up into lints, types, tests, or ratchets (`/pstack:correct`) and delete replaced prose in the same commit. Only when `ablation.mjs inventory` flags bloated `ablatable-coding` files (`>= 10 KB` or a repo that has not run a prose diet), propose running upstream `pstack:no-prose` scoped strictly to `ablatable-coding` paths (never `protected-ops`).

## Verdicts

Read each skill's source (`.agents/rules/<name>.mdc` when present, else `.agents/skills/<name>/SKILL.md`, plus references) and the closest pstack skill/playbook:

- **cut:** pstack, the block, or another kept skill already does it, or nothing uses it. Name the replacement, affected typed commands/routes (add dropped commands to `.agents/pstack.json` `dropped`), and where kept rules land.
- **fold:** domain knowledge stays, duplicated pstack/block process text goes. Quote each copy beside its owner; escalate conflicting copies to the owner before offering the fold.
- **encode:** recurring prose rule belongs in a lint, hook, type, or script; encode it and delete the prose.
- **keep:** holds domain knowledge pstack cannot have or a distinct job; name it.

## Rules and safety

- Record per verdict which files were read in full vs searched.
- Treat overlap lines as candidates (intentional project overrides may repeat pstack). Every unmarked block/rule entry is a finding (`overrides` vs `adds`).
- Check typed counts and playbook routes before calling a skill unused.
- Never propose editing third-party skills; judge `keep` or `uninstall` (`npx --yes skills remove`).
- Treat waivers/gates naming retired tools as owner policy questions, not renames.
- When proposing `/correct`, list mistakes that reached a commit apart from those existing checks caught.

## Apply and verify

1. Present policy candidates via `ask_question` / `AskUserQuestion` (numbered options in Codex) with typed counts, route counts, and rule/gate impact.
2. Execute approved cuts with a disposition table (old rule -> new home or `dropped`), record removed typed commands in `.agents/pstack.json` `dropped`, update `AGENTS.md` and guides, and uninstall dropped external skills.
3. Verify with `sync-pstack verify <project>`, `scripts/validate-skills --all` on `ustack`, and the project's skill regeneration and check commands.
