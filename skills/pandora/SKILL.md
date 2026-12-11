---
name: pandora
description: "Run Pandora's Box v8 via T3 Workflows (persistent-branch Confess -> Founder -> Exec inner loop with autonomous stall pivots, dirty-turn recovery, unscored-HEAD guard, and milestone/exit 3-model review, Blind Challenger, and clean land)."
argument-hint: "[--mode auto|metric|converge] [--preset pre-launch|post-launch|yolo-internal] [--allow|--ask|--deny <door>] --goal '<target>'"
metadata:
  source: udecode/ustack
  source-path: skills/pandora
---

# Pandora

**Proposal Gate -> Persistent Branch (`Scout -> Confess -> Founder -> Exec`) -> Milestone/Exit (`Full Score + 3-Model Review + Blind Challenger + Land`).** Use for multi-round bets, not 1-shot fixes.

- **Auto mode (`scripts/policy.mjs infer-mode`):** `metric` (`scoreCmd`, optional `fastScoreCmd`, `maxRounds: 8`) or `converge` (Peer/Consumer/Macro-LOC Scout, 3-bucket Gap Ledger, `🟠` taste batch, Blind Challenger, `maxRounds: 6`).
- **Proposal first:** Read `VISION.md`, auto-pick mode, and send a Pick-first proposal (`goal`, `peers`/`consumers` or `scoreCmd`/`fastScoreCmd`, `outOfScope`, doors); wait for `go`. Sync `workflows/pandora.ts` to `~/.t3/workflows/pandora.ts` and start with `t3 workflow start pandora --key <slug> --input '{"goal":"...","project":"<repo>","mode":"auto","preApproved":true}'`.
- **Loop & doors (`scripts/policy.mjs`):** `Confess -> Founder` box-opening with no file/LOC caps; scouts round 1 or flat rounds; auto-scores unscored `HEAD`s and nudges dirty turns; pivots autonomously on stalls (wakes owner only on `ask` doors); audits/lands at milestone/exit. Verify DB/payload shapes read-only (zero-PHI, Production first). `pre-launch` allows API/dep/migration breaks and asks `dropFeature`/`productTaste`; `post-launch` asks all; `yolo-internal` allows `dependencySwap`; `externalReleaseOrBilling` always denied. Inbox: `docs/plans/artifacts/pandora-inbox.md`.
