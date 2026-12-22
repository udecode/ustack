# Blind Arena Protocol Reference

Disclosed reference for `blind-arena`. Load when authoring `spec.json`, setting up clean-room judges, or unblinding results.

## 1. Clean-room isolation rules

1. **Zero repo leakage:** Local `delegate_task` inherits the parent thread's project and rejects `target.projectId` without a remote `target.environmentId`. For strict clean-room isolation (zero `AGENTS.md` / `CLAUDE.md` leakage), start the arena from a neutral `No project` thread (`repositoryIdentity === null` via `t3_project_list`) or target a remote environment's neutral project. When running inside a product repo thread, omit `target.projectId` and require judges to disclose loaded repo instructions with `"cleanRoom": false` so `unblind` prints `NON-CLEAN-ROOM WARNING`.
2. **Zero tool leakage:** Instruct every judge to read zero files, run zero shell commands, and run zero web searches. All evidence lives inside `prompt.md` and anonymized attachments.
3. **Visual / screenshot anonymization:** For UI or landing-page arenas, crop or mask logos, domains, and window titles, copy every screenshot into `<run-dir>/round-<n>/assets/` named `option-a.png`, `option-b.png`, ..., matching the shuffled order in `key.json` after `prepare` (or pass anonymized filenames listed in `attachments` with zero brand strings).
4. **Symmetric detail and caveat parity:** Use the exact same section headers and factual granularity for every candidate, including an explicit **Constraints / caveats** bullet on every candidate (never list flaws for rivals while omitting your subject's trade-offs). Keep adjectives out unless backed by a number or verifiable behavior. `arena.mjs prepare` enforces `maxWords / minWords <= 1.35` by default.

## 2. `spec.json` schema

```json
{
  "topic": "Rich-text SDK public API ergonomics for AI-assisted teams",
  "persona": "Staff frontend engineer and coding-agent harness evaluating SDKs for a 2026 greenfield web app",
  "context": "Equal engineering quality assumed. Ignore legacy brand awareness. Evaluate strictly from the provided code snippets and specs.",
  "question": "Which option would a developer and coding agent pick first, and what top 3 flaws block #1?",
  "artifactDelta": "Required on round > 1: concrete change made to the actual code/API/doc/pricing artifact since prior round.",
  "criteria": [
    { "name": "Time to first working feature", "weight": 25 },
    { "name": "Coding-agent predictability", "weight": 25 },
    { "name": "Type safety and composability", "weight": 20 },
    { "name": "Escape hatches and lock-in risk", "weight": 15 },
    { "name": "Bundle and maintenance cost", "weight": 15 }
  ],
  "candidates": [
    {
      "id": "subject",
      "name": "YourProduct",
      "subject": true,
      "leakTerms": ["yourproduct.dev", "@yourorg/pkg"],
      "sources": ["local commit abc1234", "https://example.invalid/docs"],
      "attachments": [],
      "profile": "Identical-structure factual dossier with zero brand names or leakTerms..."
    },
    {
      "id": "peer-1",
      "name": "CompetitorOne",
      "leakTerms": ["competitorone.com", "@comp1/core"],
      "sources": ["https://competitorone.com/docs (fetched 2026-12-22)"],
      "profile": "Identical-structure factual dossier with zero brand names or leakTerms..."
    }
  ]
}
```

## 3. `votes.json` schema for `unblind`

```json
{
  "judges": [
    {
      "judge": "Claude Opus 5.6 xhigh",
      "cleanRoom": true,
      "rankings": [
        { "option": "Option C", "rank": 1, "score": 8.4 },
        { "option": "Option A", "rank": 2, "score": 7.9 }
      ],
      "winnerFlaws": [
        "Connection-hour overage leaks margin at scale",
        "Free tier lacks per-identity abuse cap"
      ]
    }
  ]
}
```

## 4. High-leverage evaluation surfaces

| Surface | Buyer / Evaluator Persona | Real Artifacts to Feed (Equal Length) | Anti-Goodhart Rule |
| --- | --- | --- | --- |
| **Pricing & Packaging** | SaaS founder, CTO, enterprise procurement, coding agent | Exact tier table, meters, overages, license, compliance gates, verified competitor pricing | Never invent unshipped moats; fix real tier math or meter design |
| **Public API & DX** | Senior engineer + coding agent solving 3 canonical tasks | Anonymized working code snippets solving the exact same 3 tasks + install/config footprint | Only re-run after changing real exported APIs and verifying types/tests |
| **Coding-Agent Quickstart & Docs** | Cold coding agent with zero prior repo knowledge | Anonymized README + getting-started + `llms.txt` excerpt + CLI install output | Measure actual first-shot install/build friction, not marketing claims |
| **Perf, Scale & Bundle** | Perf-sensitive app team building a large document/data app | Same-hardware harness table: typing p95/p99, large-doc load, total-closure gzip, memory, methodology notes | Never hide lazy chunks or omit methodology; fix real hot paths |
| **Landing & Conversion Copy** | First-time technical buyer deciding in 60 seconds | Anonymized hero, value props, proof blocks, CTA flow, and objection answers | Ground every claim in shipped proof; cut fluff instead of inflating copy |
| **Live UI & Flagship UX** | End user comparing daily-driver feel | Unlabeled desktop + mobile screenshots / frame strips of the exact same task flow | Strip all logos/domains; fix real layout, hierarchy, or interaction defects |
| **Enterprise Security & Trust** | CISO / legal / compliance reviewer | License terms, hosting/PII boundary, audit/redaction capabilities, verification proof | Never claim certifications or controls not backed by real enforcement |

## 5. Anti-Goodhart stop rules

1. **Hard 3-round ceiling:** If your subject still loses after 3 rounds, stop looping and escalate the root architectural gap instead of squeezing another prompt pass.
2. **Real-delta gate:** Round `n+1` requires a real change to the product, API, docs, benchmark, UI, or pricing blueprint logged in `artifactDelta`. Rewording the subject's dossier with adjectives to lift a score is invalid.
3. **Never average away a fatal flaw:** Even on a `3/3` `#1` win, every flaw flagged by `>= 2` judges (or any COGS/security/legal/correctness hole caught by `1` judge) must become an explicit fix item before closing.
