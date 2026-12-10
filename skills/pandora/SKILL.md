---
name: pandora
description: "Run a Pandora's Box loop via T3 Workflows (Builder -> Founder -> Reviewer -> Score) with visible Builder, Neon @xhigh Founder/Reviewer (Sol @xhigh + Fable panel), Cut Inbox, and door presets (`pre-launch`, `post-launch`, `yolo-internal`). Use for /pandora, 'open pandora's box', or looping bold cuts."
argument-hint: "[--preset pre-launch|post-launch|yolo-internal] [--allow|--ask|--deny <door>] [--context-file <md>] --goal '<target>'"
metadata:
  source: udecode/ustack
  source-path: skills/pandora
---

# Pandora

**Builder -> Founder -> Reviewer -> Score.** Long-running **Builder** (`BA/gemini-4-neon @high`, worktree, plain 2am text, no `outputSchema`), fresh **Founder** (`BA/gemini-4-neon @xhigh`, `verdict.schema.json`), single **Reviewer** (`👁️ pandora-reviewer r<N>`, `BA/gemini-4-neon @xhigh`, `audit.schema.json`, parallel `gpt-6.2-sol @xhigh` + `claude-fable-5-2 @high` seats), optional **Score** (`scoreCmd`). Reviewer blocks (max 1 repair) only on proven crashes, corruption, missing security checks, or hacks; non-crash debt logs in `roadmap.md`; revert only hacks/bloat.

## Modes

- **Visible Builder + T3 Workflow (default, 0 coordinator tokens):** Sync `workflows/pandora.ts` to `~/.t3/workflows/pandora.ts`, launch ONE visible Builder (`t3_thread_launch`, `title:'🔥 <slug>'`, worktree, `runtimeMode:'full-access'`, `BA/gemini-4-neon @high`, idle), then run `t3 workflow start pandora --key <slug> --input '{"goal":"...","project":"<repo>","builderThreadId":"<id>"}'`. Founder/Reviewer live under **Cmd+K > Open workflows**; `ask` doors open a visible `🟠 <slug>: <cut>` sidebar thread (Hydrogen `@low`, auto-signals workflow + settles on your reply, with **Workflows > Needs you** as fallback); 3-line `[1/5..5/5]` cards log to `docs/plans/artifacts/pandora-inbox.md`.
- **CLI fallback:** `node <skill>/scripts/pandora-loop.mjs --help`.

## Doors (`scripts/policy.mjs`, code-enforced)

`pre-launch` (`publicApiBreak`/`dependencySwap`/`dataOrSchemaMigration`=`allow`; `dropFeature`/`productTaste`=`ask`), `post-launch` (all `ask`), `yolo-internal` (`dependencySwap`=`allow`, others `deny`). `externalReleaseOrBilling` and anti-hack law (private runtime internals, weakened tests/benchmarks, security regressions, workaround bloat) are always `deny`. Internal/perf deletions are never `productTaste`.
