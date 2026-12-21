---
name: skill-audit
description: "Audit custom skills, playbooks, AGENTS.md rules, coding/vision docs, sync-pstack assets, and pstack overrides for drift, overlap, dead routes, size bloat, and routing bloated coding prose to pstack:no-prose."
metadata:
  source: udecode/ustack
  source-path: skills/skill-audit
---

# Skill audit

Keep skills, playbooks, rules, and pstack overrides tight and non-overlapping. Keep a skill or rule only when it holds domain knowledge pstack lacks or does a distinct job. Stay read-only until the owner approves cuts unless asked to apply them.

## Scanner

```sh
node <skill>/scripts/audit.mjs <target> [--json] [--min <score>]
node <skill>/scripts/ablation.mjs inventory <target> [--json]
```

`audit.mjs` scans pstack projects, plain repos, and `udecode/ustack` for inventories, typed/route counts, stale ustack copies, size/line budgets (`audit.mjs` owns caps, incl. 500-line script cap excluding `*.test.*`), retired refs, unmarked block rules, and overlaps. `ablation.mjs inventory` splits `protected-ops` from `ablatable-coding` and flags `>= 10 KB` context bombs.

## Surfaces & Verdicts

1. **Custom skills, rules, guides:** `.agents/rules/*.mdc`, `.agents/skills/*`, and guides linked from `AGENTS.md`.
2. **Playbooks & overrides:** `.agents/playbooks/*.md` vs upstream `poteto-mode/playbooks/*.md`; `AGENTS.md` `pstack:begin`/`end`, `.agents/pstack/rules/*.md`, unmarked `<!-- # overrides|relies|adds -->`, pin drift.
3. **`ustack` (`sync-pstack`):** `skills/*/SKILL.md`, `skills/*/scripts/`, `skills/sync-pstack/assets/`, `block-budget.mjs`, `budget-check.mjs`.
4. **Coding/vision/spec docs (`pstack:no-prose`):** run Steps 1-2 on 1-2 bloated `ablatable-coding` files (delete shipped specs, encode rules via `/pstack:correct`, delete replaced prose, `--lower` ratchets). Reserve Step 3 (blinded ablation) for major model bumps or `>= 10 KB` coding skills (never `protected-ops`).

Read each skill's source and closest pstack peer, recording read-in-full vs searched:
- **cut:** pstack/block/kept skill covers it or unused (check typed counts + routes first); record removed commands in `.agents/pstack.json` `dropped`.
- **fold:** keep domain facts, delete duplicated pstack/block process; escalate conflicting copies to owner first.
- **encode:** move recurring prose rule to a lint/hook/type/script and delete prose (for `/correct`, separate committed bugs from ones checks caught).
- **keep:** name its distinct job or domain knowledge.

## Safety & Apply

- Overlap lines are candidates; unmarked block/rule entries are findings. Never edit third-party skills (`keep` or `npx --yes skills remove`). Treat waivers naming retired tools as owner policy questions.
- Present policy cuts via `ask_question`/`AskUserQuestion` with typed counts, route counts, and rule/gate impact; apply with a disposition table (`old rule -> new home | dropped`), update `AGENTS.md`/guides, and verify with `sync-pstack verify <project>`, `scripts/validate-skills --all` on `ustack`, and project checks.
