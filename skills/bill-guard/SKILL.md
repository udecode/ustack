---
name: bill-guard
description: Audit billing, rate-limit, auth, and abuse-protection guardrails across Cloudflare, Vercel, GitHub Actions, Upstash, Puppeteer, and AI routes.
---

# bill-guard

## 1. Static scan (run first)

```sh
node <skill>/scripts/scan-bill-security.mjs .
```

Fix every finding first. Allowlist intentional exceptions only in `.bill-guard.json` (`rule`, `file`, `reason`, `expires`); expired entries fail.

## 2. Cross-model convergence loop (max 3 rounds)

Audit what static scans miss: base64/JSON body caps, quota/retry races, token claim scope, Stripe webhook/dispute math, and UI-to-server allowlist/error parity.

After fixes pass `scan-bill-security.mjs`, spawn fresh cross-model reviewers (`Sol @xhigh` + Claude `@high`) for a defensive billing/quota/contract review assuming the prior pass missed 5 P0/P1 defects (`file:line` + concrete repro). Fix proven P0/P1s, encode static catches as `<300ms` rules + failing tests in `scan-bill-security.mjs`, and loop until a fresh round returns **0 proven P0/P1**.

## 3. Owner dashboard caps

- **Vercel:** Spend auto-pause, Deployment Protection, Firewall.
- **Cloudflare:** Workers/D1/R2/Browser caps + WAF limits.
- **Prepaid APIs (LLM / Search / Upstash):** monthly caps, auto-recharge **OFF**.
- **Stripe:** Radar + coupon product/redemption caps.
