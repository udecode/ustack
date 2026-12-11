---
name: pandora
description: "Run Pandora's Box v7 via T3 Workflows (persistent-branch Scout -> Confess -> Founder -> Exec inner loop with no file-count cap, plus one milestone/exit 3-model Reviewer, Blind Challenger, and clean land)."
argument-hint: "[--mode auto|metric|converge] [--preset pre-launch|post-launch|yolo-internal] [--allow|--ask|--deny <door>] --goal '<target>'"
metadata:
  source: udecode/ustack
  source-path: skills/pandora
---

# Pandora

**Proposal Gate -> Persistent Branch (`Scout -> Confess -> Founder -> Exec`) -> Milestone/Exit (`Full Score + 3-Model Review + Blind Challenger + Land`).** Use for multi-round bets, not 1-shot fixes.

- **Auto mode (`scripts/policy.mjs infer-mode`):** `metric` (`scoreCmd`, optional `fastScoreCmd`, `maxRounds: 8`) or `converge` (Peer/Consumer/Macro-LOC Scout, 3-bucket Gap Ledger, `🟠` taste batch, Blind Challenger, `maxRounds: 6`).
- **Proposal first:** Read `VISION.md`, auto-pick mode, and send a Pick-first proposal (`goal`, `peers`/`consumers` or `scoreCmd`/`fastScoreCmd`, `outOfScope`, doors); wait for `go`. Sync `workflows/pandora.ts` to `~/.t3/workflows/pandora.ts` and start with `t3 workflow start pandora --key <slug> --input '{"goal":"...","project":"<repo>","mode":"auto","preApproved":true}'`.
- **Loop & doors (`scripts/policy.mjs`):** Keeps `Confess -> Founder` box-opening with no file/line caps, commits inner rounds locally on one persistent branch with fast checks and anti-revert rules (fix forward; 2-round stall triggers `🟠 pivot`), and audits/lands once per milestone/exit. Verify DB/payload shapes read-only (zero-PHI, Production first). `pre-launch` allows API/dep/migration breaks and asks `dropFeature`/`productTaste`; `post-launch` asks all; `yolo-internal` allows `dependencySwap`; `externalReleaseOrBilling` always denied. Inbox: `docs/plans/artifacts/pandora-inbox.md`.
