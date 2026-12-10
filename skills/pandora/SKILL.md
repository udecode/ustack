---
name: pandora
description: "Run Pandora's Box via T3 Workflows (Scout -> Builder -> Founder -> Reviewer -> Score) with dynamic cross-domain external research, Neon @xhigh Founder/Reviewer, Cut Inbox, and door presets. Use for /pandora, 'open pandora's box', or looping bold cuts."
argument-hint: "[--preset pre-launch|post-launch|yolo-internal] [--allow|--ask|--deny <door>] --goal '<target>'"
metadata:
  source: udecode/ustack
  source-path: skills/pandora
---

# Pandora

**Scout -> Builder -> Founder -> Reviewer -> Score.** Reserve for unresolved multi-round bets, not known 1-shot fixes. Each round, **Scout** (`neon @xhigh`, read-only) mines 2-3 new external repos (category leaders, code editors, cross-domain optimized apps/engines; tracked in `roadmap.md`) for smoking guns, plateaus, and mechanisms to fuse. Visible **Builder** (`neon @high`, worktree, plain 2am text), fresh **Founder** (`neon @xhigh`, forces paradigm shifts on plateaus), **Reviewer** (`neon @xhigh` + `sol @xhigh` & `fable @high`, 1 repair max on crashes/corruption/security/hacks), optional **Score** (`scoreCmd`).

## Run

Sync `workflows/pandora.ts` to `~/.t3/workflows/pandora.ts`, launch idle Builder (`t3_thread_launch`, `title:'🔥 <slug>'`, worktree, `full-access`, `BA/gemini-4-neon @high`), start `t3 workflow start pandora --key <slug> --input '{"goal":"...","project":"<repo>","builderThreadId":"<id>"}'`. `ask` doors open a visible `🟠 <slug>: <cut>` sidebar thread; cards log to `docs/plans/artifacts/pandora-inbox.md`.

## Doors (`scripts/policy.mjs`, code-enforced)

`pre-launch` (`publicApiBreak`/`dependencySwap`/`dataOrSchemaMigration`=`allow`; `dropFeature`/`productTaste`=`ask`), `post-launch` (all `ask`), `yolo-internal` (`dependencySwap`=`allow`, others `deny`). `externalReleaseOrBilling` and anti-hack law are always `deny`. Internal/perf deletions are never `productTaste`.
