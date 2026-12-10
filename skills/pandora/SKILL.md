---
name: pandora
description: "Run Pandora's Box via T3 Workflows (Scout -> Builder -> Founder -> Reviewer -> Score) with dynamic cross-domain external research, Neon @xhigh Founder/Reviewer, Cut Inbox, and door presets. Use for /pandora, 'open pandora's box', or looping bold cuts."
argument-hint: "[--preset pre-launch|post-launch|yolo-internal] [--allow|--ask|--deny <door>] --goal '<target>'"
metadata:
  source: udecode/ustack
  source-path: skills/pandora
---

# Pandora

**Scout -> Builder -> Founder -> Reviewer -> Score.** Reserve for unresolved multi-round bets, not 1-shot fixes. Each round: **Scout** (`neon @xhigh`, read-only) mines 2-3 external repos (`roadmap.md`); fresh **Builder** (`neon @high`, visible `🔥 <slug> r<N>` worktree, settles `⚪` + prunes worktree on rollover, pre-land core checks); **Founder** (`neon @xhigh`, forces paradigm shifts on plateaus); **Reviewer** (`neon @xhigh` + `sol @xhigh` & `fable @high`, 1 repair max); optional **Score** (`scoreCmd`).

## Run

Sync `workflows/pandora.ts` to `~/.t3/workflows/pandora.ts` and run `t3 workflow start pandora --key <slug> --input '{"goal":"...","project":"<repo>"}'` (v5 spawns a fresh `🔥 <slug> r<N>` Builder per round; pass `builderThreadId` only to attach an existing thread). `ask` doors open `🟠 <slug>: <cut>`; cards log to `docs/plans/artifacts/pandora-inbox.md`.

## Doors (`scripts/policy.mjs`, code-enforced)

`pre-launch` (`publicApiBreak`/`dependencySwap`/`dataOrSchemaMigration`=`allow`; `dropFeature`/`productTaste`=`ask`), `post-launch` (all `ask`), `yolo-internal` (`dependencySwap`=`allow`, others `deny`). `externalReleaseOrBilling` and anti-hack law are always `deny`. Internal/perf deletions are never `productTaste`.
