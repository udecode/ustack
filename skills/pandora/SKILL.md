---
name: pandora
description: "Run Pandora's Box v10 via T3 Workflows (Greenfield SOTA ambition with zero effort filter, clean-room pilot before rejecting bold bets, verifyCmd gate, durable land checks, stop-after-round, 5-round plateau pause, 3-model review + Blind Challenger)."
argument-hint: "[--mode auto|metric|converge] [--preset pre-launch|post-launch|yolo-internal] [--scouts <N=20>] [--allow|--ask|--deny <door>] --goal '<target>'"
metadata:
  source: udecode/ustack
  source-path: skills/pandora
---

# Pandora

**Proposal Gate -> Persistent Branch (`Scout -> Confess -> Founder -> Exec`) -> Milestone/Exit (`Full Score + 3-Model Review + Blind Challenger + Land`).** For multi-round bets, not 1-shot fixes.

- **Auto mode (`scripts/policy.mjs infer-mode`):** `metric` (`scoreCmd`, `fastScoreCmd`, `maxRounds: 8`) or `converge` (Peer/Consumer/Macro-LOC Scout, 3-bucket Gap Ledger, `🟠` taste batch, Blind Challenger, `maxRounds: 6`).
- **Proposal first:** Read `VISION.md`, auto-pick mode, send Pick-first proposal (`goal`, `peers`/`consumers` or `scoreCmd`/`fastScoreCmd`, `outOfScope`, doors); wait for `go`. Sync `workflows/pandora{.ts,/}` to `~/.t3/workflows/` and run `t3 workflow start pandora --key <slug> --input '{"goal":"...","project":"<repo>","mode":"auto","preApproved":true}'`.
- **Loop & doors (`scripts/policy.mjs`):** Greenfield SOTA `Confess -> Founder` with zero effort/codemod filter, **Peer-LOC Floor** (`>3x` lean peer LOC defaults to clean-room spec rewrite + hard delete, never incremental trimming), **No-STOP (Upgrade-or-Prove)** (never reject a 50-90% cut with "keep as-is"; propose a superior SOTA mechanism or prove a hard lower bound with a runnable test; run a clean-room control-arm pilot before rejecting contested bold bets; `pstack:arena` for competing shapes), and **one domain = one folder** anti-sprawl discipline; auto-runs `verifyCmd` pre-score; scouts r1 or flat rounds (on r1 and `>=2` stall pivots, casts `20` parallel `gemini-helium @medium` literature scouts across 5 disjoint strata, overridable via `scouts` / `--scouts <N>`, synthesized on `Neon @xhigh` before the 3-model `@xhigh` Shape G vs Shape E Architect duel across Opus 5.6 + Astra + Neon with live read-only probes); stretches beyond `#1` while wins >=15%; autonomous stall pivots (asks `stall-pivot` at >=5 plateau rounds); 3-model review + Blind Challenger + durable land verification (waits on `land.mjs`, rejects dirty/mid-rebase trees, retries then asks `land-blocked`). Write `<round>` or `now` to `<runDir>/stop-after-round` to stop cleanly. Read-only DB checks (zero-PHI, Prod first). `pre-launch` allows API/dep/migration breaks and asks `dropFeature`/`productTaste`; `post-launch` asks all; `yolo-internal` allows `dependencySwap`; `externalReleaseOrBilling` denied. Inbox: `docs/plans/artifacts/pandora-inbox.md`.
