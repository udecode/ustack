---
name: retro
description: Run an out-of-the-loop third-eye factory, codebase, or shipped-product audit (dynamic fact/dogfooding miners, Neon xhigh + cross-model judges, retro self-audit, interactive dashboard, and post-fix convergence loop) to catch bloat, missing gates, live UX/install breaks, and bold 50%+ cuts auto-/ceo misses. Use manually for /retro, /retro product, /factory-audit, "how is the queue / progress going? hhf", or "are we over-engineering?".
argument-hint: "[product] [--days <n>] [<target-repo>]"
metadata:
  source: udecode/ustack
  source-path: skills/retro
---

# Retro (out-of-the-loop third-eye factory & codebase audit)

Automated loops (`/ceo`, CI fixers, hygiene) optimize inside existing rules; they rarely question premises or spot unmeasured rot. `/retro` is the manual meta-audit with dynamic lanes, strict fact-vs-judgment model separation, retro self-auditing, a visual health dashboard, and a post-fix convergence loop until findings drop below threshold.

Stay read-only until the owner picks cuts. Never schedule `/retro` in an automated loop.

## Model-tier law

- `gemini-4-hydrogen @medium`: read-only **fact mining only** (counts, git/log/disk extraction). Never use Hydrogen for any act (zero judgment, cuts, coding, or reviews).
- `gemini-4-neon @medium`: trivial acts (narrow config/doc/mechanical edits).
- `gemini-4-neon @high`: default for coding, worktree cuts, and reviews.
- `gemini-4-neon @xhigh` + cross-model skeptic (`claude-fable-5-2 @high` / `gpt-6.2-sol @xhigh`): all `/retro` lane selection, judging, adversarial checks, Third-Eye cuts, and retro self-audit.

## Stage 0: Telemetry + Dynamic Lanes (never static)

Run once (`--days 7` default; add `--product` for `/retro product`):

```sh
node <skill>/scripts/collect.mjs <target> [--product] [--days 7] [--json]
```

Gathers owner corrections, automated prompt churn, git yield, `codeHealth` (via `tooling/scripts/ceo/health-snapshot.mjs` when present, else git fallback), launchd glue, check timings, `impossible.tsv`, sibling scanners (`skill-audit`, `check-audit`, `pstack-doctor`), and `retro-history.jsonl` deltas.

In **`/retro product` mode** (`--product`), Stage 0 skips ops scanners and adds `product` signals: flagship app parity ledgers, UI-sync state, native `<select>` hits, published package README export drift, and Playwright mobile coverage. Target the GA production surface (do not flag pre-GA beta URL/channel splits as P0/P1), reuse existing triage/claims instead of opening a second bug backlog, and pick **3 to 4 product lanes**:
- **2 Live Dogfooding Lanes (`Neon @high`, read-only repo, `/tmp` cleaned up):** (a) cold stranger install + docs/README truth check; (b) live flagship app browser driving across desktop and mobile.
- **2 Fact-Mining Lanes (`Hydrogen @medium`):** (c) public API/export/registry dependency ergonomics; (d) external GitHub issue clusters and cross-browser/mobile E2E gaps.

In default factory mode, inspect telemetry, 14d `git log --stat` heat, owner corrections, and past lanes (`retro-history.jsonl`), then choose **3 to 4 dynamic lanes**:
- **2 to 3 Hot-Zone Miners** on active drift/churn areas (core/bridges/knip/dist, registry/templates/demos, relapse/CI/tests/plans, or tooling/skills/overrides).
- **1 to 2 Fresh "Unmeasured Lane" Miners** on domains with zero recent coverage (buyer install funnel, mobile/device UX, build/Vercel cost, security/supply-chain, docs/AI-skill accuracy, prompt/token waste, or pstack overrides).

## Stage 1: Parallel Read-Only Fact Miners

Launch chosen lanes via `delegate_task` (`gemini-4-hydrogen @medium`, `role: "research"`). Brief: **"Return raw counts, file paths, and the exact command that produced each fact ONLY. Never judge or propose cuts."**

## Stage 2: Cross-Model Judgment, Skepticism & Retro Self-Audit

Lead (`Neon @xhigh`) + cross-model skeptic (`claude-fable-5-2 @high` or `gpt-6.2-sol @xhigh`) run five checks before showing the owner anything:

1. **Kill false positives:** Test every claim against `VISION.md`, intentional copy-ownership (shadcn/Pro/Business), and live files; drop or sharpen weak claims.
2. **Third-Eye cuts:** With zero sunk-cost bias, pick 2 to 3 bold 50%+ deletions, collapses, or pivots auto-`/ceo` is too timid to propose.
3. **Lane-blindness probe:** Name one domain that still got zero coverage, run 1 live disk/git probe on it, and propose a 0-token `health-snapshot.mjs` sensor if recurring.
4. **Retro self-audit:** Audit `/retro` itself (`SKILL.md`, `collect.mjs`, `health-snapshot.mjs`, lane picks, convergence bar). Emit concrete Retro/Sensor Self-Upgrades in Bucket A whenever `/retro` missed a defect until Stage 2 or spawned noisy lanes.
5. **Compounding (`history`):** Promote regressed `executed` cuts to `P0`; suppress `dropped` cuts unless metrics regressed sharply; keep `deferred` as a 1-line footnote.

## Stage 3: Dashboard + 2-Bucket Owner Menu

1. When `tooling/scripts/ceo/health-snapshot.mjs` exists, refresh `docs/team/factory-health.html`, verify a compact theme-native view (`height <= 2000`) via `html_preview`, and show it inline via `html_render` (never restate the page in prose).
2. Lead with a 1-sentence blunt verdict + key deltas, then **at most 6 items** in two buckets:
   - **Bucket A: Missing Mechanical Gates, Auto-`/ceo` & `/retro` Self-Upgrades**
   - **Bucket B: Bold "Third-Eye" Cuts & Bets**
   Each item gives only: **Evidence** (verified count/file), **Premise killed / invariant**, and **Route** (`fix now`, `/pstack:correct`, `/refactoring`, `worktree thread`, or `defer`). End with one pick line (`go all`, `go A`, `go 1,3`, or `drop`) and wait.

## Stage 4: Execute, Record, and Loop Until Convergence

1. Execute picked cuts (`Neon @medium` trivial, `Neon @high` default/worktrees), always removing readers/producers before deleting data, then land.
2. Record snapshot and cut statuses (`executed|deferred|dropped`) to `<git-common-dir>/retro-history.jsonl`:

```sh
node <skill>/scripts/collect.mjs <target> --days <n> --no-scanners --record --lanes '<lane1,lane2,...>' --cuts '[{"id":"<slug>","title":"<short title>","status":"executed|deferred|dropped","commit":"<sha>","reason":"<why>"}]'
```

3. **Post-fix convergence loop:** Once approved cuts land, re-run Stages 0 to 2 automatically with fresh unmeasured lanes until ANY stop holds:
   - **Threshold reached:** `0` `P0`/`P1` findings survive Stage 2 and no cut meets the leverage bar (`>= 20%` subtraction/simplification, new mechanical gate, or owner-level unlock).
   - **Owner vision call:** Surviving high-leverage items are irreversible Bucket B bets awaiting owner reply.
   - **Round cap:** `3` consecutive autonomous rounds without a fresh owner check-in.
