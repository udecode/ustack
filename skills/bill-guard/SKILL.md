---
name: bill-guard
description: Audit billing, rate-limit, auth, and abuse-protection guardrails across Cloudflare, Vercel, GitHub Actions, Upstash, Puppeteer, and AI routes.
---

# bill-guard

## 1. Static scan (run first)

```sh
node <skill>/scripts/scan-bill-security.mjs .
```

Fix every finding first. Allowlist intentional exceptions only in `.bill-guard.json` (`{ "allow": [{ "rule", "file", "reason", "expires": "YYYY-MM-DD" }] }`); expired entries fail.

## 2. Targeted runtime + contract pass

Audit only what static scanning cannot prove:
- **Body caps vs encoding:** base64/JSON/multipart expansion vs server body limits.
- **Quota accounting:** retries, stream aborts, or races bypassing/double-charging limits.
- **Token claim parity:** resource/room/user scope, expiry, and constant-time verify.
- **Stripe math:** webhook idempotency, chargeback revocation, coupon product/redemption caps.
- **AI allowlist parity:** UI model pickers vs server allowlists and `AI_DISABLED`.

## 3. Owner dashboard spend-cap checklist

- **Vercel:** Spend Management auto-pause, Deployment Protection, Firewall / Attack Challenge.
- **Cloudflare:** Workers/D1/R2/Browser usage caps + WAF rate limits.
- **Prepaid APIs (LLM / Search / Upstash Redis):** monthly caps with auto-recharge **OFF**.
- **Stripe:** Radar rules + coupon product and max-redemption scoping.
