import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { formatReport, parseJsonc, scanBillSecurity } from './scan-bill-security.mjs';

const write = (root, rel, content) => {
  const full = path.join(root, rel);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
};

const withTempRepo = (fn) => {
  const root = mkdtempSync(path.join(tmpdir(), 'bill-guard-'));
  try {
    fn(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

const rulesOf = (report) => report.findings.map((f) => f.rule);

test('parseJsonc strips comments and trailing commas while preserving URLs in strings', () => {
  const parsed = parseJsonc(`{
    // comment
    "url": "https://api.example.com/v1",
    /* block comment */
    "limits": { "cpu_ms": 500, },
  }`);
  assert.equal(parsed.url, 'https://api.example.com/v1');
  assert.equal(parsed.limits.cpu_ms, 500);
});

test('rules 1-4: Cloudflare wrangler guards (workers_dev, observability sampling, cpu_ms, namespace collision)', () => {
  withTempRepo((root) => {
    write(
      root,
      'private-apps/paper/wrangler.jsonc',
      `{
        "name": "paper",
        "account_id": "acct-1",
        "observability": { "enabled": true },
        "limits": { "cpu_ms": 5000 },
        "ratelimits": [{ "name": "AI_RL", "namespace_id": "3001" }],
      }`
    );
    write(
      root,
      'private-apps/space/wrangler.jsonc',
      `{
        "name": "space",
        "account_id": "acct-1",
        "workers_dev": false,
        "observability": { "enabled": true, "head_sampling_rate": 0.5 },
        "limits": { "cpu_ms": 500 },
        "ratelimits": [{ "name": "AI_RL", "namespace_id": "3001" }],
      }`
    );

    const bad = scanBillSecurity(root);
    assert.deepEqual(new Set(rulesOf(bad)), new Set([
      'cf-workers-dev',
      'cf-observability-sampling',
      'cf-cpu-limit',
      'cf-namespace-collision',
    ]));

    // Fix all 4 issues
    write(
      root,
      'private-apps/paper/wrangler.jsonc',
      `{
        "name": "paper",
        "account_id": "acct-1",
        "workers_dev": false,
        "observability": { "enabled": true, "head_sampling_rate": 0.05 },
        "limits": { "cpu_ms": 500 },
        "ratelimits": [{ "name": "AI_RL", "namespace_id": "3001" }],
      }`
    );
    write(
      root,
      'private-apps/space/wrangler.jsonc',
      `{
        "name": "space",
        "account_id": "acct-1",
        "workers_dev": false,
        "observability": { "enabled": true, "head_sampling_rate": 0.05 },
        "limits": { "cpu_ms": 500 },
        "ratelimits": [{ "name": "AI_RL", "namespace_id": "2001" }],
      }`
    );

    const fixed = scanBillSecurity(root);
    assert.deepEqual(fixed.findings, []);
  });
});

test('rules 5-6: Better Auth cross-subdomain cookie collision and open email signup', () => {
  withTempRepo((root) => {
    write(
      root,
      'api/src/auth.ts',
      `export const auth = betterAuth({
        advanced: {
          crossSubDomainCookies: { domain: '.example.org', enabled: true },
        },
      });`
    );
    write(
      root,
      'private-apps/agent/src/server/auth.ts',
      `export const auth = betterAuth({
        emailAndPassword: { enabled: true },
      });`
    );

    const bad = scanBillSecurity(root);
    assert.deepEqual(new Set(rulesOf(bad)), new Set([
      'auth-cookie-collision',
      'auth-signup-disabled',
    ]));

    write(
      root,
      'api/src/auth.ts',
      `export const auth = betterAuth({
        advanced: {
          cookiePrefix: 'app-api',
          crossSubDomainCookies: { domain: '.example.org', enabled: true },
        },
      });`
    );
    write(
      root,
      'private-apps/agent/src/server/auth.ts',
      `export const auth = betterAuth({
        advanced: { cookiePrefix: 'app-agent' },
        emailAndPassword: { disableSignUp: true, enabled: true },
      });`
    );

    const fixed = scanBillSecurity(root);
    assert.deepEqual(fixed.findings, []);
  });
});

test('rules 7-9: Vercel image optimization, maxDuration, and double main deploy', () => {
  withTempRepo((root) => {
    write(
      root,
      'apps/www/next.config.ts',
      `export default {
        images: {
          remotePatterns: [{ protocol: 'https', hostname: '**' }],
        },
      };`
    );
    write(
      root,
      'apps/www/vercel.json',
      JSON.stringify({
        git: { deploymentEnabled: { main: true } },
      })
    );
    write(
      root,
      '.github/workflows/deploy.yml',
      `name: Deploy
on:
  push:
    branches: [main]
jobs:
  deploy:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - run: vercel deploy --prebuilt
`
    );

    const bad = scanBillSecurity(root);
    assert.deepEqual(new Set(rulesOf(bad)), new Set([
      'vercel-image-opt',
      'vercel-max-duration',
      'vercel-double-main-deploy',
    ]));

    write(
      root,
      'apps/www/next.config.ts',
      `export default { images: { unoptimized: true } };`
    );
    write(
      root,
      'apps/www/vercel.json',
      JSON.stringify({
        functions: { 'src/app/**/*': { maxDuration: 10 } },
        git: { deploymentEnabled: { main: false } },
      })
    );

    const fixed = scanBillSecurity(root);
    assert.deepEqual(fixed.findings, []);
  });
});

test('rules 10-11: GitHub Actions timeout-minutes and claude-code-action prompt injection', () => {
  withTempRepo((root) => {
    write(
      root,
      '.github/workflows/release.yml',
      `name: Release
on: workflow_dispatch
jobs:
  release:
    runs-on: ubuntu-latest
    steps:
      - name: AI notes
        uses: anthropics/claude-code-action/base-action@abc123
        env:
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
        with:
          claude_args: --allowedTools "Read,Write,Bash"
`
    );

    const bad = scanBillSecurity(root);
    assert.deepEqual(new Set(rulesOf(bad)), new Set([
      'gha-timeout',
      'gha-ai-prompt-injection',
    ]));

    write(
      root,
      '.github/workflows/release.yml',
      `name: Release
on: workflow_dispatch
jobs:
  release:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - name: AI notes
        uses: anthropics/claude-code-action/base-action@abc123
        env:
          GH_TOKEN: ''
        with:
          claude_args: --allowedTools "Read"
`
    );

    const fixed = scanBillSecurity(root);
    assert.deepEqual(fixed.findings, []);
  });
});

test('rules 12-13: Upstash ratelimit hardening and IPv6 /64 masking', () => {
  withTempRepo((root) => {
    write(
      root,
      'private-apps/paper/src/server/ratelimit.ts',
      `import { Ratelimit } from '@upstash/ratelimit';
      export const ip = (h: Headers) => h.get('cf-connecting-ip');
      export const rl = new Ratelimit({ analytics: true, prefix: '@plate/ratelimit' });`
    );
    write(
      root,
      'private-apps/space/src/server/ratelimit.ts',
      `import { Ratelimit } from '@upstash/ratelimit';
      export const rl = new Ratelimit({ analytics: false, prefix: '@plate/ratelimit' });
      export const ok = (res: { reason?: string }) => res.reason === 'timeout';`
    );

    const bad = scanBillSecurity(root);
    assert.deepEqual(new Set(rulesOf(bad)), new Set([
      'upstash-hardening',
      'ipv6-masking',
    ]));
    assert.equal(
      bad.findings.filter((f) => f.rule === 'upstash-hardening').length >= 3,
      true
    );

    write(
      root,
      'private-apps/paper/src/server/ratelimit.ts',
      `import { Ratelimit } from '@upstash/ratelimit';
      const normalizeClientIp = (v: string | null) => v ? v + '::/64' : null;
      export const ip = (h: Headers) => normalizeClientIp(h.get('cf-connecting-ip'));
      export const rl = new Ratelimit({ analytics: false, prefix: '@paper/ratelimit' });
      export const ok = (res: { reason?: string }) => res.reason === 'timeout';`
    );
    write(
      root,
      'private-apps/space/src/server/ratelimit.ts',
      `import { Ratelimit } from '@upstash/ratelimit';
      export const rl = new Ratelimit({ analytics: false, prefix: '@space/ratelimit' });
      export const ok = (res: { reason?: string }) => res.reason === 'timeout';`
    );

    const fixed = scanBillSecurity(root);
    assert.deepEqual(fixed.findings, []);
  });
});

test('rule 14: Puppeteer interception, cookie allowlist filtering, and PDF timeout', () => {
  withTempRepo((root) => {
    write(
      root,
      'private-apps/paper/src/server/export-pdf.ts',
      `export async function run(req: Request, browserEnv: any) {
        const browser = await puppeteer.launch(browserEnv);
        const page = await browser.newPage();
        await page.setCookie(...rawCookies);
        return await page.pdf();
      }`
    );

    const bad = scanBillSecurity(root);
    assert.equal(bad.findings.filter((f) => f.rule === 'puppeteer-guards').length, 3);

    write(
      root,
      'private-apps/paper/src/server/export-pdf.ts',
      `const ALLOWED_PDF_COOKIE_NAMES = new Set(['session']);
      export async function run(req: Request, browserEnv: any) {
        const browser = await puppeteer.launch(browserEnv);
        const page = await browser.newPage();
        await page.setRequestInterception(true);
        const cookies = rawCookies.filter((c) => ALLOWED_PDF_COOKIE_NAMES.has(c.name));
        await page.setCookie(...cookies);
        return await Promise.race([page.pdf(), timeout]);
      }`
    );

    const fixed = scanBillSecurity(root);
    assert.deepEqual(fixed.findings, []);
  });
});

test('rules 15-18: AI kill switch, OG/RD/dev guards, Stripe webhook dedup, and DO token verify', () => {
  withTempRepo((root) => {
    write(root, 'apps/www/src/lib/ai-route-guard.ts', 'export const isAiDisabled = () => false;\n');
    write(root, 'apps/www/src/app/(app)/og/route.tsx', 'export async function GET() { return new Response("ok"); }\n');
    write(root, 'apps/www/src/app/rd/[style]/[name]/route.ts', 'export const hdr = "no-store";\n');
    write(root, 'apps/www/src/proxy.ts', 'export function proxy() { return null; }\n');
    write(root, 'api/src/db/schema.ts', 'export const users = sqliteTable("users", {});\n');
    write(root, 'api/src/domain/rate-limit.ts', 'export const ok = true;\n');
    write(
      root,
      'api/wrangler.jsonc',
      `{ "workers_dev": false, "limits": { "cpu_ms": 500 }, "ratelimits": [] }`
    );
    write(
      root,
      'private-apps/agent/src/server/sync/room-router.ts',
      `export async function route(env: any, roomId: string) {
        const id = env.DOCUMENT_ROOM.idFromName(roomId);
        return env.DOCUMENT_ROOM.get(id);
      }`
    );

    const bad = scanBillSecurity(root);
    assert.deepEqual(new Set(rulesOf(bad)), new Set([
      'ai-kill-switch',
      'og-and-rd-cache',
      'stripe-webhook-dedup',
      'do-token-verify',
    ]));

    write(root, 'apps/www/src/lib/ai-route-guard.ts', 'export const isAiDisabled = () => process.env.AI_DISABLED === "1";\n');
    write(
      root,
      'apps/www/src/app/(app)/og/route.tsx',
      'export async function GET(req: Request) { const sp = new URL(req.url).searchParams; if (sp.getAll("title").length > 1) return new Response(null, { status: 308 }); verifyOgSignature(); return new Response("ok", { headers: { "Cache-Control": "public" } }); }\n'
    );
    write(
      root,
      'apps/www/src/app/rd/[style]/[name]/route.ts',
      'export const hdr = "public, max-age=300";\n'
    );
    write(
      root,
      'apps/www/src/proxy.ts',
      'export function proxy(p: string) { if (p.startsWith("/dev/") && process.env.NODE_ENV === "production") return new Response(null, { status: 404 }); }\n'
    );
    write(root, 'api/src/db/schema.ts', 'export const stripeWebhookEvent = sqliteTable("stripe_webhook_event", {});\n');
    write(root, 'api/src/domain/rate-limit.ts', 'export function shouldFailClosedRateLimit() { return true; }\n');
    write(
      root,
      'api/wrangler.jsonc',
      `{ "workers_dev": false, "limits": { "cpu_ms": 500 }, "ratelimits": [{ "name": "WEBHOOK_RATE_LIMITER", "namespace_id": "1007" }] }`
    );
    write(
      root,
      'private-apps/agent/src/server/sync/room-router.ts',
      `export async function route(env: any, roomId: string, token: string) {
        await verifyRoomTokenClaims(token, { documentId: roomId });
        const id = env.DOCUMENT_ROOM.idFromName(roomId);
        return env.DOCUMENT_ROOM.get(id);
      }`
    );

    const fixed = scanBillSecurity(root);
    assert.deepEqual(fixed.findings, []);
  });
});

test('.bill-guard.json suppresses active allowlisted findings and fails on expired allowlists', () => {
  withTempRepo((root) => {
    write(
      root,
      'private-apps/space/wrangler.jsonc',
      `{ "name": "space", "limits": { "cpu_ms": 500 } }`
    );
    write(
      root,
      '.bill-guard.json',
      JSON.stringify({
        allow: [
          {
            expires: '2026-12-31',
            file: 'private-apps/space/wrangler.jsonc',
            reason: 'Pending custom domain migration',
            rule: 'cf-workers-dev',
          },
        ],
      })
    );

    const active = scanBillSecurity(root, { now: '2026-12-08T12:00:00Z' });
    assert.deepEqual(active.findings, []);
    assert.equal(active.allowed.length, 1);
    assert.equal(active.allowed[0].rule, 'cf-workers-dev');
    assert.match(formatReport(active), /0 finding\(s\), 1 allowlisted/);

    const expired = scanBillSecurity(root, { now: '2027-01-05T12:00:00Z' });
    assert.deepEqual(new Set(rulesOf(expired)), new Set([
      'allowlist-expired',
      'cf-workers-dev',
    ]));
    assert.equal(expired.allowed.length, 0);
  });
});

test('rules 19-24: AI error redaction, model picker parity, files/download limiter, timingSafeEqual bytes, publish concurrency, and Stripe billing guards', () => {
  withTempRepo((root) => {
    write(
      root,
      'private-apps/space/src/server/ai.ts',
      `export async function x() { return Response.json({ error: error instanceof Error ? error.message : 'fail' }, { status: 500 }); }\n`
    );
    write(
      root,
      'private-apps/space/src/server/ai-models.ts',
      `export const isAiDisabled = () => process.env.AI_DISABLED === '1';\nexport const ALLOWED_FREE_AI_MODELS = new Set(['google/gemini-4-hydrogen']);\n`
    );
    write(
      root,
      'private-apps/space/src/registry/components/editor/ai-config.ts',
      `export const AI_MODEL_CATALOG = [{ gatewayModelId: 'anthropic/claude-opus-5.5', id: 'anthropic/claude-opus-5.5', label: 'Opus' }];\n`
    );
    write(
      root,
      'private-apps/space/src/server/files.ts',
      `export async function h(req: Request) { if (req.method === 'GET') { await checkRatelimit(req, null, 'public'); } }\n`
    );
    write(
      root,
      'apps/www/src/lib/og-signature.ts',
      `export function v(a: string, b: string) { return timingSafeEqual(Buffer.from(a), Buffer.from(b)); }\n`
    );
    write(
      root,
      '.github/workflows/sync-templates.yml',
      `name: Sync\npermissions:\n  contents: write\njobs:\n  pub:\n    runs-on: ubuntu-latest\n    timeout-minutes: 10\n    steps: []\n`
    );
    write(
      root,
      'api/src/index.ts',
      `app.get('/checkout', () => {}); app.post('/webhooks/stripe', () => {}); inviteGitHubMember(env, 'u');\n`
    );

    const bad = scanBillSecurity(root);
    assert.deepEqual(
      new Set(rulesOf(bad)),
      new Set([
        'ai-error-redaction',
        'ai-model-picker-parity',
        'files-download-limiter',
        'timing-safe-byte-length',
        'gha-publish-concurrency',
        'stripe-billing-guards',
      ])
    );

    write(
      root,
      'private-apps/space/src/server/ai.ts',
      `export async function x() { return Response.json({ error: 'AI copilot failed' }, { status: 500 }); }\n`
    );
    write(
      root,
      'private-apps/space/src/registry/components/editor/ai-config.ts',
      `export const AI_MODEL_CATALOG = [{ adminOnly: true, gatewayModelId: 'anthropic/claude-opus-5.5', id: 'anthropic/claude-opus-5.5', label: 'Opus' }];\n`
    );
    write(
      root,
      'private-apps/space/src/server/files.ts',
      `export async function h(req: Request) { if (req.method === 'GET') { await checkRatelimit(req, null, 'files/download'); } }\n`
    );
    write(
      root,
      'apps/www/src/lib/og-signature.ts',
      `export function v(a: string, b: string) { const ab = Buffer.from(a, 'utf8'); const bb = Buffer.from(b, 'utf8'); return ab.length === bb.length && timingSafeEqual(ab, bb); }\n`
    );
    write(
      root,
      '.github/workflows/sync-templates.yml',
      `name: Sync\npermissions:\n  contents: write\nconcurrency:\n  group: sync\n  cancel-in-progress: false\njobs:\n  pub:\n    runs-on: ubuntu-latest\n    timeout-minutes: 10\n    steps: []\n`
    );
    write(
      root,
      'api/src/index.ts',
      `app.get('/checkout', () => resolveOrCreateCheckoutSession()); app.post('/webhooks/stripe', () => { claimStripeWebhookEvent(); reconcileStripeChargeRevocation(); completeStripeWebhookEvent(); }); reserveOrgLicenseSeat(); inviteGitHubMember(env, 'u');\n`
    );

    const fixed = scanBillSecurity(root);
    assert.deepEqual(fixed.findings, []);
  });
});

test('rule 25: betterAuth must keep trustedProviders empty so emailVerified is never bypassed', () => {
  withTempRepo((root) => {
    write(
      root,
      'private-apps/space/src/server/auth/auth.ts',
      `export const auth = betterAuth({ account: { accountLinking: { enabled: true, trustedProviders: ['google', 'github'] } } });\n`
    );

    const bad = scanBillSecurity(root);
    assert.deepEqual(rulesOf(bad), ['better-auth-trusted-providers']);

    write(
      root,
      'private-apps/space/src/server/auth/auth.ts',
      `const TRUSTED = ['google']; export const auth = betterAuth({ account: { accountLinking: { enabled: true, trustedProviders: TRUSTED } } });\n`
    );

    const badVar = scanBillSecurity(root);
    assert.deepEqual(rulesOf(badVar), ['better-auth-trusted-providers']);

    write(
      root,
      'private-apps/space/src/server/auth/auth.ts',
      `export const auth = betterAuth({ account: { accountLinking: { enabled: true, trustedProviders: [] } } });\n`
    );

    const fixed = scanBillSecurity(root);
    assert.deepEqual(fixed.findings, []);
  });
});

test('rules 26-27 & og dup params: fumadocs advanced .GET, dev studio preview gate, and OG duplicate params', () => {
  withTempRepo((root) => {
    write(
      root,
      'apps/www/src/app/api/search/route.ts',
      `const api = createSearchAPI('advanced', { search: { limit: 20 } }); export async function GET(req: Request) { return api.GET(req); }\n`
    );
    write(
      root,
      'apps/www/src/app/api/dev/tour-map/shared.ts',
      `export function isDevStudioEnabled() { if (process.env.VERCEL_ENV === 'production') return false; return process.env.PLATE_WWW_DEV_SOURCE === '1'; }\n`
    );
    write(
      root,
      'apps/www/src/app/(app)/og/route.tsx',
      `export async function GET(req: Request) { verifyOgSignature('', '', null); return new Response('', { headers: { 'Cache-Control': 'public' } }); }\n`
    );

    const bad = scanBillSecurity(root);
    assert.deepEqual(
      new Set(rulesOf(bad)),
      new Set([
        'dev-gate-preview-leak',
        'fumadocs-unbounded-search',
        'og-and-rd-cache',
      ])
    );

    write(
      root,
      'apps/www/src/app/api/search/route.ts',
      `export const { GET } = createSearchAPI('advanced', { search: { limit: 20 } });\n`
    );
    assert.ok(rulesOf(scanBillSecurity(root)).includes('fumadocs-unbounded-search'));

    write(
      root,
      'apps/www/src/app/api/search/route.ts',
      `const api = createSearchAPI('advanced', { search: { limit: 60 } }); export async function GET(req: Request) { return Response.json(await api.search('q', { limit: 60 })); }\n`
    );
    write(
      root,
      'apps/www/src/app/api/dev/tour-map/shared.ts',
      `export function isDevStudioEnabled() { if (process.env.VERCEL || process.env.VERCEL_ENV || process.env.NODE_ENV === 'production') return false; return process.env.NODE_ENV === 'development'; }\n`
    );
    write(
      root,
      'apps/www/src/app/(app)/og/route.tsx',
      `export async function GET(req: Request) { const sp = new URL(req.url).searchParams; if (sp.getAll('title').length > 1) return new Response(null, { status: 308 }); verifyOgSignature('', '', null); return new Response('', { headers: { 'Cache-Control': 'public' } }); }\n`
    );

    const fixed = scanBillSecurity(root);
    assert.deepEqual(fixed.findings, []);
  });
});

test('rules 28-29: SQLite CTE Document full-scan and Space search/AI access guards', () => {
  withTempRepo((root) => {
    write(
      root,
      'private-apps/space/src/server/functions/document.server.ts',
      `const q = sql\`with recursive chain(id, depth) as (select id, 1 from "Document") select distinct d.id from chain as c join "Document" as d on d.id = c.id\`;\n`
    );
    write(
      root,
      'private-apps/space/src/server/doc-share.ts',
      `const mirrorMemberToCollaboratorTable = async (docId: string) => { await db.delete(documentCollaborator).where(x).catch(() => {}); await syncWorkspaceQueryDocs([docId]); };\n`
    );
    write(
      root,
      'private-apps/space/src/server/workspace-query.ts',
      `const ingest = sql\`where not d."isArchived" and exists (select 1 from "DocumentCollaborator")\`; export const searchWorkspaceDocuments = async () => ({ hits: [] });\n`
    );
    write(
      root,
      'private-apps/space/src/server/workspace-ai.ts',
      `tools.search_workspace = { execute: async () => hits.map((hit) => hit.ancestors.map((a) => a.title).join('/')) };\n`
    );

    const bad = scanBillSecurity(root);
    assert.deepEqual(
      new Set(rulesOf(bad)),
      new Set([
        'space-search-access-guards',
        'sqlite-distinct-cte-join-scan',
      ])
    );
    assert.equal(
      bad.findings.filter((f) => f.rule === 'space-search-access-guards').length,
      3
    );

    write(
      root,
      'private-apps/space/src/server/functions/document.server.ts',
      `const q = sql\`with recursive chain(id, depth) as (select d.id, 1 from "Document" as d join chain as c on d.id = c.id) select d.id from (select distinct id from chain) as c join "Document" as d on d.id = c.id\`;\n`
    );
    assert.ok(
      rulesOf(scanBillSecurity(root)).includes('sqlite-distinct-cte-join-scan')
    );

    write(
      root,
      'private-apps/space/src/server/functions/document.server.ts',
      `const q = sql\`with recursive chain(id, depth) as (select id, 1 from "Document") select d.id from (select distinct id from chain) as c cross join "Document" as d on d.id = c.id\`;\n`
    );
    write(
      root,
      'private-apps/space/src/server/doc-share.ts',
      `const mirrorMemberToCollaboratorTable = async (docId: string) => { await db.delete(documentCollaborator).where(x); await syncWorkspaceQueryDocs([docId]); };\n`
    );
    write(
      root,
      'private-apps/space/src/server/workspace-query.ts',
      `const loadLiveSearchHydration = async (userId: string) => sql\`where not d."isArchived" and exists (select 1 from "DocumentCollaborator" as c where c."documentId" = d.id and c."userId" = \${userId} and not exists (select 1 from plate_doc_members as m where m.revoked_at_ms is not null))\`; export const searchWorkspaceDocuments = async () => loadLiveSearchHydration('u');\n`
    );
    write(
      root,
      'private-apps/space/src/server/workspace-ai.ts',
      `tools.search_workspace = { execute: async () => { await store.listOwnedLivePageFlags(); await store.listSettingsForPages(); await store.listGrantsForPages(); return hits.map((hit) => hit.ancestors); } };\n`
    );

    const fixed = scanBillSecurity(root);
    assert.deepEqual(fixed.findings, []);
  });
});

test('rule 30: doc-share pdr1 room-token live revocation and Space D1 projection guest principal guard', () => {
  withTempRepo((root) => {
    write(
      root,
      'private-apps/space/src/server/sync/sync-routes.ts',
      `export async function handleSyncUpgradeRequest(token: string) { if (token.startsWith('pdr1.')) { await verifyDocShareRoomToken(token, s, { isRevoked: async (_jti, shareLinkId) => { if (!shareLinkId || !docShareStore) return false; return false; } }); } }\n`
    );
    write(
      root,
      'private-apps/space/src/server/sync/document-room.ts',
      `export const auth = async (token: string) => token.startsWith('pdr1.') ? verifyDocShareRoomToken(token, s, { isRevoked: async (_jti, shareLinkId) => { if (!shareLinkId) return false; return false; } }) : null;\n`
    );
    write(
      root,
      'private-apps/paper/src/server/sync/sync-routes.ts',
      `export async function handleSyncUpgradeRequest(token: string) { if (token.startsWith('pdr1.')) { await verifyDocShareRoomToken(token, s, { isRevoked: async (_jti, shareLinkId) => { if (!shareLinkId) return false; return false; } }); } }\n`
    );
    write(
      root,
      'private-apps/space/src/server/sync/d1-projection.ts',
      `const resolveProjectionActorUserId = async (id?: string) => (id && !parseGuestActorId(id) ? id : 'owner'); export const projectDocumentToD1 = async (options?: { actorUserId?: string }) => recordAutoVersion({ userId: options?.actorUserId ?? 'owner' });\n`
    );
    write(
      root,
      'private-apps/space/src/server/functions/collaborator.server.ts',
      `export const upsertCollaborator = async () => db.run(sql\`delete from plate_doc_members where revoked_at_ms is not null\`);\n`
    );

    const bad = scanBillSecurity(root);
    assert.equal(
      bad.findings.filter((f) => f.rule === 'doc-share-room-token-live-access')
        .length,
      5
    );

    write(
      root,
      'private-apps/space/src/server/doc-share.ts',
      `export const verifySpaceDocShareRoomTokenGrant = async (store: unknown) => { if (!store) return null; return resolveEffectiveDocAccess({} as never); };\n`
    );
    write(
      root,
      'private-apps/space/src/server/sync/sync-routes.ts',
      `export async function handleSyncUpgradeRequest(token: string) { if (token.startsWith('pdr1.')) { return verifySpaceDocShareRoomTokenGrant({ token }); } }\n`
    );
    write(
      root,
      'private-apps/space/src/server/sync/document-room.ts',
      `export const auth = async (token: string) => token.startsWith('pdr1.') ? verifySpaceDocShareRoomTokenGrant({ token }) : null;\n`
    );
    write(
      root,
      'private-apps/paper/src/server/doc-share.ts',
      `export const verifyPaperDocShareRoomTokenGrant = async (store: unknown) => { if (!store) return null; return resolveEffectiveDocAccess({} as never); };\n`
    );
    write(
      root,
      'private-apps/paper/src/server/sync/sync-routes.ts',
      `export async function handleSyncUpgradeRequest(token: string) { if (token.startsWith('pdr1.')) { return verifyPaperDocShareRoomTokenGrant({ token }); } }\n`
    );
    write(
      root,
      'private-apps/space/src/server/sync/d1-projection.ts',
      `const resolveProjectionActorUserId = async (actorUserId?: string) => (actorUserId && !parseGuestActorId(actorUserId) ? actorUserId : 'owner'); export const projectDocumentToD1 = async (actorUserId?: string) => { const effectiveActorUserId = await resolveProjectionActorUserId(actorUserId); return recordAutoVersion({ userId: effectiveActorUserId }); };\n`
    );
    write(
      root,
      'private-apps/space/src/server/functions/collaborator.server.ts',
      `export const upsertCollaborator = async () => db.run(sql\`update plate_doc_members set role = \${docShareRole}, revoked_at_ms = null, revoked_by = null\`);\n`
    );

    const fixed = scanBillSecurity(root);
    assert.deepEqual(fixed.findings, []);
  });
});

test('rule 31: shared edge-guard global storage breakers, Turnstile/sybil auth gate, and materialized skip', () => {
  withTempRepo((root) => {
    write(
      root,
      'private-apps/shared/edge-guard/storage-quota.ts',
      'export const FREE_USER_STORAGE_QUOTA_BYTES = 50;\n'
    );
    write(
      root,
      'private-apps/shared/edge-guard/auth-policy.ts',
      'export const isTeamOnlyAuth = () => true;\n'
    );
    write(
      root,
      'private-apps/space/src/server/edge-guard/ratelimit.ts',
      'new Ratelimit({ analytics: true });\n'
    );

    const bad = scanBillSecurity(root);
    assert.equal(
      bad.findings.filter((f) => f.rule === 'edge-guard-global-storage-and-sybil')
        .length,
      2
    );
    assert.equal(
      bad.findings.filter((f) => f.file.includes('src/server/edge-guard/')).length,
      0
    );

    write(
      root,
      'private-apps/shared/edge-guard/storage-quota.ts',
      'export const DEFAULT_GLOBAL_R2_STORAGE_CAP_BYTES = 1; export const DEFAULT_GLOBAL_D1_STORAGE_CAP_BYTES = 1; const tbl = "GlobalStorageUsage"; export const checkGlobalD1StorageHeadroom = (meta: { size_after?: number }) => meta.size_after;\n'
    );
    write(
      root,
      'private-apps/shared/edge-guard/auth-policy.ts',
      'export const verifyTurnstileToken = async () => ({ ok: true }); export const guardAuthRequest = async () => new Response("ok"); export const purgeExpiredFreeTierWorkspaces = async () => ({ purgedUserIds: [] });\n'
    );

    const fixed = scanBillSecurity(root);
    assert.deepEqual(fixed.findings, []);
  });
});
