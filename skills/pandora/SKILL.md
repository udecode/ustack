---
name: pandora
description: "Run a Pandora's Box loop via T3 Workflows (Builder -> Founder -> Reviewer -> Score) with visible Builder, Neon @xhigh Founder/Reviewer (Sol @xhigh + Fable panel), Cut Inbox, and door presets (`pre-launch`, `post-launch`, `yolo-internal`). Use for /pandora, 'open pandora's box', or looping bold cuts."
argument-hint: "[--preset pre-launch|post-launch|yolo-internal] [--allow|--ask|--deny <door>] [--context-file <md>] --goal '<target>'"
metadata:
  source: udecode/ustack
  source-path: skills/pandora
---

# Pandora

**Builder -> Founder -> Reviewer -> Score.** Visible **Builder** (`BA/gemini-4-neon @high`, worktree, plain 2am text), fresh **Founder** (`BA/gemini-4-neon @xhigh`), single **Reviewer** (`BA/gemini-4-neon @xhigh` + parallel `gpt-6.2-sol @xhigh` & `claude-fable-5-2 @high`), optional **Score** (`scoreCmd`). Reviewer blocks (1 repair max) only on proven crashes, corruption, security breaks, or hacks; other debt logs to `roadmap.md`.

## Modes

- **T3 Workflow (default, 0 coordinator tokens):** Sync `workflows/pandora.ts` to `~/.t3/workflows/pandora.ts`, launch visible Builder (`t3_thread_launch`, `title:'🔥 <slug>'`, worktree, `full-access`, `BA/gemini-4-neon @high`, idle), run `t3 workflow start pandora --key <slug> --input '{"goal":"...","project":"<repo>","builderThreadId":"<id>"}'`. `ask` doors open a visible `🟠 <slug>: <cut>` sidebar thread (Hydrogen `@low`, signals + settles on reply; **Workflows > Needs you** fallback). Cards log to `docs/plans/artifacts/pandora-inbox.md`.
- **When to use:** Reserve Pandora for unresolved multi-round bets, not known 1-shot fixes.

## Doors (`scripts/policy.mjs`, code-enforced)

`pre-launch` (`publicApiBreak`/`dependencySwap`/`dataOrSchemaMigration`=`allow`; `dropFeature`/`productTaste`=`ask`), `post-launch` (all `ask`), `yolo-internal` (`dependencySwap`=`allow`, others `deny`). `externalReleaseOrBilling` and anti-hack law (private runtime internals, weakened tests/benchmarks, security regressions, workaround bloat) are always `deny`. Internal/perf deletions are never `productTaste`.
