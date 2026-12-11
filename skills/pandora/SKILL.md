---
name: pandora
description: "Run Pandora's Box v6 via T3 Workflows (auto-picked metric or converge mode, Vision-aligned proposal gate, Scout -> Builder -> Founder -> Reviewer -> Blind Challenger) for looping bold cuts until the goal converges."
argument-hint: "[--mode auto|metric|converge] [--preset pre-launch|post-launch|yolo-internal] [--allow|--ask|--deny <door>] --goal '<target>'"
metadata:
  source: udecode/ustack
  source-path: skills/pandora
---

# Pandora

**Proposal Gate -> Scout -> Builder -> Founder -> Reviewer -> Score / Blind Challenger.** Use for unresolved multi-round bets, not 1-shot fixes.

- **Auto mode (`scripts/policy.mjs infer-mode`):** `metric` (numeric `scoreCmd`, `maxRounds: 6`) or `converge` (default without `scoreCmd` or with `peers`/`consumers`: Peer/Consumer/Subtraction Scout, 3-bucket Gap Ledger, batched `🟠` taste card, fail-closed Blind Challenger stop gate, `maxRounds: 4`).
- **Proposal first (required):** Never start cold. Read `VISION.md`, auto-pick mode, and send a Pick-first **Launch Proposal** (mode + why, Vision-aligned first-principles goal with zero speculative core/substrate bloat, `peers`/`consumers` or `scoreCmd`, `outOfScope`, doors); wait for `go`. Sync `workflows/pandora.ts` to `~/.t3/workflows/pandora.ts` and run `t3 workflow start pandora --key <slug> --input '{"goal":"...","project":"<repo>","mode":"auto","peers":[...],"consumers":[...],"outOfScope":[...],"preApproved":true}'` (without `preApproved`, `v6` pauses at `🟠 proposal: <slug>` before r1).
- **Loop & doors (`scripts/policy.mjs`):** Fresh `🔥 <slug> r<N>` Builder/round, architectural anti-bloat (no arbitrary line caps), 3-model Reviewer, and read-only aggregate zero-PHI live data-shape verification when touching DBs/payloads/caps (prefer Production over QA/staging; use QA/staging only for collections empty in Production). `pre-launch` allows API/dep/migration breaks and asks `dropFeature`/`productTaste`; `post-launch` asks all; `yolo-internal` allows `dependencySwap`; `externalReleaseOrBilling` always denied. Inbox: `docs/plans/artifacts/pandora-inbox.md`.
