---
name: pandora
description: "Run Pandora's Box v9 via T3 Workflows (Redesign-from-First-Principles loop with verifyCmd build/UX gate, beyond-#1 stretch, autonomous stall pivots, and milestone 3-model review + Blind Challenger)."
argument-hint: "[--mode auto|metric|converge] [--preset pre-launch|post-launch|yolo-internal] [--allow|--ask|--deny <door>] --goal '<target>'"
metadata:
  source: udecode/ustack
  source-path: skills/pandora
---

# Pandora

**Proposal Gate -> Persistent Branch (`Scout -> Confess -> Founder -> Exec`) -> Milestone/Exit (`Full Score + 3-Model Review + Blind Challenger + Land`).** Use for multi-round bets, not 1-shot fixes.

- **Auto mode (`scripts/policy.mjs infer-mode`):** `metric` (`scoreCmd`, optional `fastScoreCmd`, `maxRounds: 8`) or `converge` (Peer/Consumer/Macro-LOC Scout, 3-bucket Gap Ledger, `🟠` taste batch, Blind Challenger, `maxRounds: 6`).
- **Proposal first:** Read `VISION.md`, auto-pick mode, and send a Pick-first proposal (`goal`, `peers`/`consumers` or `scoreCmd`/`fastScoreCmd`, `outOfScope`, doors); wait for `go`. Sync `workflows/pandora.ts` to `~/.t3/workflows/pandora.ts` and start with `t3 workflow start pandora --key <slug> --input '{"goal":"...","project":"<repo>","mode":"auto","preApproved":true}'`.
- **Loop & doors (`scripts/policy.mjs`):** First-principles `Confess -> Founder` (`pstack:arena` for competing shapes), no file/LOC caps; auto-runs `verifyCmd` fix loop pre-score; scouts r1 or flat rounds; pushes beyond `#1` while wins >=15%; autonomous stall pivots; milestone 3-model review + Blind Challenger (both modes). Read-only DB/payload checks (zero-PHI, Prod first). `pre-launch` allows API/dep/migration breaks (keeping real UX/proofs) and asks `dropFeature`/`productTaste`; `post-launch` asks all; `yolo-internal` allows `dependencySwap`; `externalReleaseOrBilling` denied. Inbox: `docs/plans/artifacts/pandora-inbox.md`.
