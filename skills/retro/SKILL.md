---
name: retro
description: Run an out-of-the-loop third-eye factory, codebase, or shipped-product audit (dynamic fact/dogfooding miners, Neon xhigh + cross-model judges, retro self-audit, interactive dashboard, and post-fix convergence loop) to catch bloat, missing gates, live UX/install breaks, and bold 50%+ cuts auto-/ceo misses. Use manually for /retro, /retro product, /factory-audit, "how is the queue / progress going? hhf", or "are we over-engineering?".
argument-hint: "[product] [--days <n>] [<target-repo>]"
metadata:
  source: udecode/ustack
  source-path: skills/retro
---

# Retro (third-eye factory & codebase audit)

Auto loops (`/ceo`, CI fixers, hygiene) optimize inside existing rules and miss premise rot. `/retro` runs dynamic lanes, fact-vs-judgment separation, self-audit, a dashboard, and a post-fix convergence loop until findings drop below threshold.

Stay read-only until owner picks cuts. Never run `/retro` on a blind cron; trigger only on 0-token tripwires (auto-land Astra-gated Bucket A plus graduated `bold-bet` categories from `--graduate` or `>= 3` straight approvals, max 2 convergence rounds; route Bucket B to Owner Inbox as `bold-bet` with `--scope`/`--category`, or `--supersedes` if strictly better). Keep manual `/retro` and `/retro product` out-of-the-loop.

## Model-tier law

- `gemini-4-hydrogen @medium`: read-only **fact mining only** (counts, git/log/disk); never judgment, cuts, coding, or reviews.
- `gemini-4-neon @medium`: trivial acts (narrow config/doc/mechanical edits).
- `gemini-4-neon @high`: coding, worktree cuts, reviews.
- `gemini-4-neon @xhigh` + cross-model skeptic (`claude-fable-5-2 @high` / `gpt-6.3-astra @xhigh`): lane selection, judging, adversarial checks, Third-Eye cuts, self-audit.

## Stage 0: Telemetry + Dynamic Lanes (never static)

Run once (no cadence/cooldown limit; back-to-back runs always allowed; `--days 7` default; `--product` for `/retro product`):

```sh
node <skill>/scripts/collect.mjs <target> [--product] [--days 7] [--json]
```

Gathers 3 horizons (never just 7d): (1) `sinceLastRetro` (post-cut Local CI, git, step timings), (2) `--days`, and (3) `30d` file churn + red steps + all-time `retro-history.jsonl` (`history.relapseClusters`). Also gathers owner corrections, automated churn, `agentUsage`, `codeHealth` (`health-snapshot.mjs` with degraded warnings), `convergenceOverrides`, launchd glue, `impossible.tsv`, and scanners.

In **`/retro product`** (`--product`), Stage 0 skips ops scanners and adds `product` signals: flagship parity ledgers, UI-sync state, native `<select>` hits, published README export drift, Playwright mobile coverage. Target GA production (skip pre-GA beta URL/channel splits as P0/P1), reuse triage/claims (no second backlog), and pick **3-4 product lanes**:
- **2 Live Dogfooding (`Neon @high`, read-only repo, clean `/tmp`):** (a) cold install + docs/README check; (b) live flagship browser drive (desktop + mobile).
- **2 Fact-Mining (`Hydrogen @medium`):** (c) public API/export/registry dep ergonomics; (d) GitHub issue clusters + cross-browser/mobile E2E gaps.

In factory mode, inspect telemetry, 14d heat, `ownerPrompts.repeatThemes`, past lanes; pick **3-4 dynamic lanes** (2-3 hot zones + 1-2 unmeasured domains; audit top repeated owner steering for a shrink-only gate/loop fix over prose).

## Stage 1: Parallel Read-Only Fact Miners

Launch lanes via `delegate_task` (`gemini-4-hydrogen @medium`, `role: "research"`). Brief: **"Return raw counts, paths, and the exact command per fact ONLY. Never judge or propose cuts."**

## Stage 2: Cross-Model Judgment, Skepticism & Retro Self-Audit

Lead (`Neon @xhigh`) + skeptic (`claude-fable-5-2 @high` or `gpt-6.3-astra @xhigh`) run 5 checks before showing the owner:

1. **Kill false positives:** Test every claim against `VISION.md`, intentional copy-ownership (shadcn/Pro/Business), and live files; drop or sharpen weak claims.
2. **Third-Eye cuts:** Zero sunk-cost bias: pick 2-3 bold 50%+ deletions, collapses, or pivots auto-`/ceo` is too timid to propose.
3. **Lane-blindness probe:** Name one domain that still got zero coverage, run 1 live disk/git probe on it, and propose a 0-token `health-snapshot.mjs` sensor only if a real defect is recurring.
4. **Relapse & retro self-audit (all-time):** Inspect `history.relapseClusters` (`>= 3` executed cuts across `>= 2` runs), `git.longWindow30d.topChurnFiles`, and `queue.localCiEvents.longWindow30d.topRedSteps`. On relapsing domains, **ban band-aids, caches, and extra guards**: only propose cuts that delete or replace the broken producer/mechanism (`principle-attack-the-premise`), else drop. Edit `/retro` scripts only for proven measurement defects (silent drop, false green, broken parser), never speculative sensors when `retro-self` is relapsing. Respect repo CI policy (if async reds on `next` are intentional and releases ship on green, never flag `next` red % or propose pre-merge green waits; audit green-ref soundness instead).
5. **Compounding (`history`):** On back-to-back runs, judge open issues from `sinceLastRetro` before citing 7d totals; promote regressed `executed` cuts to `P0`; suppress `dropped` cuts unless metrics regressed sharply; keep `deferred` as a 1-line footnote.

## Stage 3: Dashboard + 2-Bucket Owner Menu

1. If `health-snapshot.mjs` exists, refresh `docs/team/factory-health.html`, check `height <= 2000` via `html_preview`, render via `html_render` (no prose restatement).
2. **Print the full 2-bucket owner menu inline in the chat reply** (overrides generic short `/bro` hand-backs; never bury Bucket A/B behind a `report.md` link or cite `Bucket A`/`B1..B3` labels without listing every item inline, even on hybrid `bold-bet` cards). Lead with a 1-sentence blunt verdict + key deltas, then **at most 6 items** in two buckets:
   - **Bucket A: Missing Mechanical Gates, Graduated `bold-bet` Categories, Auto-`/ceo` & `/retro` Self-Upgrades**
   - **Bucket B: Bold "Third-Eye" Cuts & Bets**
   Each item: **Evidence** (count/file), **Premise killed / invariant**, **Route** (`fix now`, `/pstack:correct`, `/refactoring`, `worktree thread`, `defer`). End with 1 pick line (`go all`, `go A`, `go 1,3`, `drop`) and wait.

## Stage 4: Execute, Record, and Loop Until Convergence

1. Execute picked cuts (`Neon @medium` trivial, `Neon @high` default/worktrees), removing readers/producers before deleting data, then land.
2. Record snapshot + cut statuses (`executed|deferred|dropped`) to `<git-common-dir>/retro-history.jsonl`:

```sh
node <skill>/scripts/collect.mjs <target> --days <n> --no-scanners --record --lanes '<lane1,lane2,...>' --cuts '[{"id":"<slug>","title":"<short title>","status":"executed|deferred|dropped","commit":"<sha>","reason":"<why>","resolvesThemes":["<theme>"]}]'
```

3. **Post-fix convergence loop (mandatory; never stop on Stage 0):** After landing approved cuts, rerun Stage 0-2 on unmeasured lanes (plus adversarial Pass 2 on high-stakes security/perf/UX cuts) until: (a) `0` `P0`/`P1`, `0` `>= 20%` cuts, and `0` live `convergenceOverrides` (degraded sensors, stale-SHA bundle metrics, live bundle growth, or `>= 24h` stalled release green ref) survive Stage 2, (b) only owner Bucket B calls remain, or (c) `3` auto rounds hit cap.
