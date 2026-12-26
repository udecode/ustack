---
name: retro
description: Run an out-of-the-loop third-eye factory, codebase, or shipped-product audit (dynamic fact/dogfooding miners, Neon xhigh + cross-model judges, retro self-audit, interactive dashboard, and post-fix convergence loop) to catch bloat, missing gates, live UX/install breaks, and bold 50%+ cuts auto-/ceo misses. Use manually for /retro, /retro product, /factory-audit, "how is the queue / progress going? hhf", or "are we over-engineering?".
argument-hint: "[product] [--days <n>] [<target-repo>]"
metadata:
  source: udecode/ustack
  source-path: skills/retro
---

# Retro (third-eye factory & codebase audit)

Out-of-the-loop audit that catches premise rot auto-loops miss. Stay read-only until the owner picks cuts. Never run `/retro` on a blind cron; trigger only on 0-token tripwires (auto-land Astra-gated Bucket A + graduated `bold-bet` categories from `--graduate` or `>= 3` straight approvals, max 2 convergence rounds; route Bucket B to Owner Inbox as `bold-bet` with `--scope`/`--category`, or `--supersedes` if strictly better).

## Stage 0: Telemetry & Dynamic Lanes

Run once (no cooldown; back-to-back runs allowed; `--days 7` default; `--product` for `/retro product`):

```sh
node <skill>/scripts/collect.mjs <target> [--product] [--days 7] [--json]
```

- **Factory mode:** Inspect the 3 horizons (`sinceLastRetro`, `--days`, `30d` + all-time `retro-history.jsonl`), `ownerPrompts.repeatThemes`, and past lanes; pick **3-4 dynamic lanes** (2-3 hot zones + 1-2 unmeasured domains; audit top repeated steering for a shrink-only gate/loop fix over prose).
- **`/retro product` (`--product`):** Target GA production (skip pre-GA beta URL/channel splits as P0/P1), reuse triage/claims (no second backlog), and pick **3-4 product lanes**: 2 live dogfooding (`Neon @high`, read-only repo, clean `/tmp`: cold install + README check; live flagship desktop + mobile drive) + 2 fact-mining (`Hydrogen @medium`: public API/export/registry ergonomics; GitHub issue clusters + cross-browser/mobile E2E gaps).

## Stage 1: Parallel Read-Only Fact Miners

Launch fact-mining lanes via `delegate_task` (`gemini-4-hydrogen @medium`, `role: "research"`). Brief: **"Return raw counts, paths, and the exact command per fact ONLY. Never judge or propose cuts."**

## Stage 2: Cross-Model Judgment, Skepticism & Self-Audit

Run 3 independent `@xhigh` judges in parallel (`gemini-4-neon @xhigh`, `claude-opus-5-6 @xhigh`, `gpt-6.3-astra @xhigh`, read-only live probes/metafiles allowed; mark unavailable seats skipped) across 5 checks:

1. **Kill false positives:** Test every claim against `VISION.md`, intentional copy-ownership (shadcn/Pro/Business), and live files.
2. **Third-Eye cuts:** Zero sunk-cost bias; pick 2-3 bold 50%+ deletions, collapses, or pivots auto-`/ceo` is too timid to propose.
3. **Lane-blindness probe:** Name one uncovered domain, run 1 live disk/git probe, and propose a 0-token `health-snapshot.mjs` sensor only for a real recurring defect.
4. **Relapse & retro self-audit:** Inspect `history.relapseClusters`, `git.longWindow30d.topChurnFiles`, and `queue.localCiEvents.longWindow30d.topRedSteps`. On relapsing domains, ban band-aids/caches/extra guards: only propose cuts that delete or replace the broken producer (`principle-attack-the-premise`). Edit `/retro` scripts only for proven measurement defects, never speculative sensors when `retro-self` is relapsing. Respect async-`next` CI policy (audit green-ref soundness, not `next` red %).
5. **Compounding:** Judge open issues from `sinceLastRetro` before 7d totals; promote regressed `executed` cuts to `P0`; suppress `dropped` cuts unless metrics regressed sharply; keep `deferred` as a 1-line footnote.

## Stage 3: Dashboard + 2-Bucket Owner Menu

1. If `health-snapshot.mjs` exists, refresh `docs/team/factory-health.html`, verify `height <= 2000` via `html_preview`, and render via `html_render` (no prose restatement).
2. **Print the full 2-bucket owner menu inline in chat** (never bury Bucket A/B behind a `report.md` link or label-only reference). Lead with a 1-sentence verdict + key deltas, then **<= 6 items** across:
   - **Bucket A:** Missing Mechanical Gates, Graduated `bold-bet` Categories, Auto-`/ceo` & `/retro` Self-Upgrades
   - **Bucket B:** Bold "Third-Eye" Cuts & Bets
   Each item: **Evidence** (count/file), **Premise killed / invariant**, **Route** (`fix now`, `/pstack:correct`, `/refactoring`, `worktree thread`, `defer`). End with 1 pick line (`go all`, `go A`, `go 1,3`, `drop`) and wait.

## Stage 4: Execute, Record & Convergence Loop

1. Execute picked cuts (`Neon @medium` trivial, `Neon @high` coding/worktrees), removing readers/producers before deleting data, then land.
2. Record snapshot + cut statuses (`executed|deferred|dropped`) to `<git-common-dir>/retro-history.jsonl`:

```sh
node <skill>/scripts/collect.mjs <target> --days <n> --no-scanners --record --lanes '<lane1,lane2,...>' --cuts '[{"id":"<slug>","title":"<short title>","status":"executed|deferred|dropped","commit":"<sha>","reason":"<why>","resolvesThemes":["<theme>"]}]'
```

3. **Post-fix convergence loop (mandatory):** After landing, rerun Stage 0-2 on unmeasured lanes (plus adversarial Pass 2 on high-stakes security/perf/UX cuts) until: (a) `0` `P0`/`P1`, `0` `>= 20%` cuts, and `0` live `convergenceOverrides` survive Stage 2, (b) only owner Bucket B calls remain, or (c) `3` auto rounds hit cap.
