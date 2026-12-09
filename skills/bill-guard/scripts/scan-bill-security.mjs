#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKIP_DIRS = new Set([
  '.agents',
  '.cache',
  '.changeset',
  '.git',
  '.git-private',
  '.next',
  '.open-next',
  '.source',
  '.turbo',
  '.vercel',
  '.wrangler',
  '__registry__',
  '__tests__',
  'assets',
  'benchmarks',
  'build',
  'components',
  'content',
  'coverage',
  'dist',
  'docs',
  'drizzle',
  'drizzle-workspace',
  'e2e',
  'fixtures',
  'migrations',
  'node_modules',
  'out',
  'packages',
  'plate-verify',
  'playwright-report',
  'public',
  'registry',
  'scripts',
  'static',
  'templates',
  'test',
  'test-results',
  'tests',
  'tooling',
]);

const CODE_FILE_RE = /\.(?:[cm]?[jt]sx?)$/u;
const TEST_OR_DTS_RE = /(?:\.(?:test|spec)\.[^.]+|\.d\.[cm]?ts)$/u;
const NEXT_CONFIG_RE = /^next\.config\.(?:ts|mjs|js)$/u;
const NON_RUNTIME_CONFIG_RE =
  /^(?:oxfmt|oxlint|postcss|playwright(?:\.[^.]+)?|source)\.config\.[cm]?[jt]s$/u;
// Gitignored copies materialized on demand by private-apps/*/tooling/sync-plate.mjs.
const MATERIALIZED_PRIVATE_APP_RE =
  /^private-apps\/[^/]+\/src\/(?:server\/(?:plate-security\/security-kernel|edge-guard)(?:\/|$)|lib\/doc-share\/(?:doc-share-store\.ts|doc-share-worker\.ts|README\.md)$)/u;
const AI_GUARD_NAMES = new Set([
  'ai-models.ts',
  'ai-route-guard.ts',
  'bill-protection.ts',
]);

function toPosix(rel) {
  return rel.split(path.sep).join('/');
}

function getAppScope(rel) {
  const parts = rel.split('/');
  if (parts[0] === 'api') return 'api';
  if ((parts[0] === 'private-apps' || parts[0] === 'apps') && parts[1]) {
    return `${parts[0]}/${parts[1]}`;
  }
  return '<root>';
}

export function parseJsonc(text) {
  let out = '';
  let i = 0;
  let inString = false;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (ch === '\\' && i + 1 < text.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      const nl = text.indexOf('\n', i + 2);
      i = nl === -1 ? text.length : nl;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 2;
      continue;
    }
    out += ch;
    i += 1;
  }

  // Strip trailing commas outside strings.
  let cleaned = '';
  inString = false;
  for (let j = 0; j < out.length; j += 1) {
    const ch = out[j];
    if (inString) {
      cleaned += ch;
      if (ch === '\\' && j + 1 < out.length) {
        cleaned += out[j + 1];
        j += 1;
        continue;
      }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      cleaned += ch;
      continue;
    }
    if (ch === ',') {
      let k = j + 1;
      while (k < out.length && /\s/u.test(out[k])) k += 1;
      if (out[k] === '}' || out[k] === ']') continue;
    }
    cleaned += ch;
  }

  return JSON.parse(cleaned);
}

function stripCodeComments(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < text.length) {
        const c = text[i];
        out += c;
        if (c === '\\' && i + 1 < text.length) {
          out += text[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        if (c === quote) break;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      const nl = text.indexOf('\n', i + 2);
      i = nl === -1 ? text.length : nl;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function extractBalancedObject(text, openBraceIdx) {
  if (openBraceIdx < 0 || text[openBraceIdx] !== '{') return null;
  let depth = 0;
  let i = openBraceIdx;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < text.length) {
        if (text[i] === '\\') {
          i += 2;
          continue;
        }
        if (text[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(openBraceIdx, i + 1);
    }
    i += 1;
  }
  return null;
}

function collectFiles(root) {
  const wranglerFiles = [];
  const vercelFiles = [];
  const nextConfigFiles = [];
  const workflowFiles = [];
  const codeFiles = [];
  const aiGuardFiles = [];

  const workflowsDir = path.join(root, '.github/workflows');
  if (existsSync(workflowsDir)) {
    for (const entry of readdirSync(workflowsDir, { withFileTypes: true })) {
      if (entry.isFile() && /\.ya?ml$/u.test(entry.name)) {
        workflowFiles.push(toPosix(path.join('.github/workflows', entry.name)));
      }
    }
  }

  function walk(dir) {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const name = entry.name;
      const full = path.join(dir, name);
      const rel = toPosix(path.relative(root, full));
      if (MATERIALIZED_PRIVATE_APP_RE.test(rel)) continue;
      if (entry.isDirectory()) {
        if (
          SKIP_DIRS.has(name) ||
          name.startsWith('.next-') ||
          name.startsWith('.source-')
        ) {
          continue;
        }
        if (name === '.github') continue;
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (name === 'wrangler.jsonc' || name === 'wrangler.json') {
        wranglerFiles.push(rel);
      } else if (name === 'vercel.json') {
        vercelFiles.push(rel);
      } else if (NEXT_CONFIG_RE.test(name)) {
        nextConfigFiles.push(rel);
      } else if (
        CODE_FILE_RE.test(name) &&
        !TEST_OR_DTS_RE.test(name) &&
        !NON_RUNTIME_CONFIG_RE.test(name)
      ) {
        codeFiles.push(rel);
        if (AI_GUARD_NAMES.has(name)) aiGuardFiles.push(rel);
      }
    }
  }

  walk(root);

  // Shallow scan of packages/* for infra configs in non-Plate monorepos.
  const packagesDir = path.join(root, 'packages');
  if (existsSync(packagesDir)) {
    for (const pkg of readdirSync(packagesDir, { withFileTypes: true })) {
      if (!pkg.isDirectory()) continue;
      const pkgDir = path.join(packagesDir, pkg.name);
      for (const candidate of ['wrangler.jsonc', 'wrangler.json']) {
        if (existsSync(path.join(pkgDir, candidate))) {
          wranglerFiles.push(toPosix(path.join('packages', pkg.name, candidate)));
        }
      }
    }
  }

  return {
    aiGuardFiles: aiGuardFiles.sort(),
    codeFiles: codeFiles.sort(),
    nextConfigFiles: nextConfigFiles.sort(),
    vercelFiles: vercelFiles.sort(),
    workflowFiles: workflowFiles.sort(),
    wranglerFiles: wranglerFiles.sort(),
  };
}

function loadAllowlist(root, extraAllow, nowDate) {
  const todayIso = nowDate.toISOString().slice(0, 10);
  const rawEntries = [];
  const configPath = path.join(root, '.bill-guard.json');
  const allowFindings = [];

  if (existsSync(configPath)) {
    try {
      const parsed = JSON.parse(readFileSync(configPath, 'utf-8'));
      if (Array.isArray(parsed?.allow)) {
        for (const item of parsed.allow) {
          rawEntries.push({ ...item, _source: '.bill-guard.json' });
        }
      }
    } catch (error) {
      allowFindings.push({
        file: '.bill-guard.json',
        message: `Invalid JSON in .bill-guard.json: ${error.message}`,
        rule: 'allowlist-expired',
      });
    }
  }

  if (Array.isArray(extraAllow)) {
    for (const item of extraAllow) {
      rawEntries.push({ ...item, _source: 'options.allow' });
    }
  }

  const active = [];
  for (const entry of rawEntries) {
    const expires = typeof entry?.expires === 'string' ? entry.expires.trim() : '';
    const validDate = /^\d{4}-\d{2}-\d{2}$/u.test(expires) && !Number.isNaN(Date.parse(`${expires}T00:00:00Z`));
    if (!validDate || expires < todayIso) {
      allowFindings.push({
        file: entry._source,
        message: `Allowlist entry for ${entry?.rule ?? '(missing rule)'} (${entry?.file ?? '*'}) is ${validDate ? `expired (${expires} < ${todayIso})` : 'missing a valid YYYY-MM-DD expires date'}`,
        rule: 'allowlist-expired',
      });
      continue;
    }
    active.push({
      expires,
      file: entry.file ? toPosix(entry.file) : null,
      reason: entry.reason ?? '',
      rule: entry.rule,
    });
  }

  return { active, allowFindings };
}

function checkWranglerFiles(root, wranglerFiles, addFinding) {
  const namespaces = [];

  for (const rel of wranglerFiles) {
    let parsed;
    try {
      parsed = parseJsonc(readFileSync(path.join(root, rel), 'utf-8'));
    } catch (error) {
      addFinding('cf-workers-dev', rel, `Failed to parse ${rel}: ${error.message}`);
      continue;
    }

    // 1. cf-workers-dev
    if (parsed.workers_dev !== false) {
      addFinding('cf-workers-dev', rel, 'wrangler config must set "workers_dev": false');
    }

    // 2. cf-observability-sampling
    const obs = parsed.observability;
    const obsEnabled = obs === true || (obs && typeof obs === 'object' && obs.enabled === true);
    if (obsEnabled) {
      const rate = typeof obs === 'object' ? obs.head_sampling_rate : undefined;
      if (typeof rate !== 'number' || Number.isNaN(rate) || rate < 0 || rate > 0.1) {
        addFinding(
          'cf-observability-sampling',
          rel,
          `observability enabled requires head_sampling_rate <= 0.1 (found ${rate ?? 'unset'})`
        );
      }
    }

    // 3. cf-cpu-limit
    const cpuMs = parsed.limits?.cpu_ms;
    if (typeof cpuMs !== 'number' || Number.isNaN(cpuMs) || cpuMs <= 0 || cpuMs > 1000) {
      addFinding(
        'cf-cpu-limit',
        rel,
        `limits.cpu_ms must be set and <= 1000 (found ${cpuMs ?? 'unset'})`
      );
    }

    // Collect ratelimit namespace_ids for rule 4
    const accountId = typeof parsed.account_id === 'string' && parsed.account_id.trim()
      ? parsed.account_id.trim()
      : null;
    if (Array.isArray(parsed.ratelimits)) {
      for (const rl of parsed.ratelimits) {
        if (rl?.namespace_id !== undefined && rl?.namespace_id !== null) {
          namespaces.push({
            accountId,
            file: rel,
            name: rl.name ?? '(unnamed)',
            namespaceId: String(rl.namespace_id),
          });
        }
      }
    }
  }

  // 4. cf-namespace-collision
  const reported = new Set();
  for (let i = 0; i < namespaces.length; i += 1) {
    for (let j = i + 1; j < namespaces.length; j += 1) {
      const a = namespaces[i];
      const b = namespaces[j];
      if (a.namespaceId !== b.namespaceId) continue;
      if (a.accountId && b.accountId && a.accountId !== b.accountId) continue;
      const key = `${a.namespaceId}:${b.file}:${b.name}`;
      if (reported.has(key)) continue;
      reported.add(key);
      addFinding(
        'cf-namespace-collision',
        b.file,
        `Duplicate ratelimit namespace_id "${b.namespaceId}" (${b.name}) collides with ${a.file} (${a.name})`
      );
    }
  }
}

function checkNextAndVercel(root, nextConfigFiles, vercelFiles, addFinding) {
  // 7. vercel-image-opt
  for (const rel of nextConfigFiles) {
    const stripped = stripCodeComments(readFileSync(path.join(root, rel), 'utf-8'));
    if (/\boutput\s*:\s*['"]export['"]/u.test(stripped)) continue;
    if (!/\bunoptimized\s*:\s*true\b/u.test(stripped)) {
      addFinding('vercel-image-opt', rel, 'Deployed next.config must set images.unoptimized: true');
    }
    const remoteMatch = stripped.match(/\bremotePatterns\s*:\s*\[([^\]]*)\]/su);
    if (remoteMatch && remoteMatch[1].trim().length > 0) {
      addFinding('vercel-image-opt', rel, 'Deployed next.config must not declare external images.remotePatterns');
    }
  }

  // 9. Detect deploy.yml running vercel deploy on main
  const deployYmlPath = path.join(root, '.github/workflows/deploy.yml');
  let hasMainVercelDeploy = false;
  if (existsSync(deployYmlPath)) {
    const deployText = readFileSync(deployYmlPath, 'utf-8');
    hasMainVercelDeploy =
      /\bvercel\s+deploy\b/u.test(deployText) &&
      /(?:branches\s*:[\s\S]{0,200}\bmain\b|refs\/heads\/main)/u.test(deployText);
  }

  for (const rel of vercelFiles) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(path.join(root, rel), 'utf-8'));
    } catch (error) {
      addFinding('vercel-max-duration', rel, `Invalid JSON in ${rel}: ${error.message}`);
      continue;
    }

    // 8. vercel-max-duration (apps/*/vercel.json)
    if (/^apps\/[^/]+\/vercel\.json$/u.test(rel)) {
      const funcs = parsed.functions;
      const entries = funcs && typeof funcs === 'object' ? Object.entries(funcs) : [];
      if (entries.length === 0) {
        addFinding('vercel-max-duration', rel, 'apps/*/vercel.json must declare "functions" with "maxDuration"');
      } else {
        for (const [pattern, cfg] of entries) {
          if (typeof cfg?.maxDuration !== 'number' || cfg.maxDuration <= 0) {
            addFinding(
              'vercel-max-duration',
              rel,
              `vercel.json function "${pattern}" must set a positive numeric maxDuration`
            );
          }
        }
      }
    }

    // 9. vercel-double-main-deploy
    if (hasMainVercelDeploy && parsed?.git?.deploymentEnabled?.main === true) {
      addFinding(
        'vercel-double-main-deploy',
        rel,
        'git.deploymentEnabled.main must not be true when .github/workflows/deploy.yml deploys main via vercel deploy'
      );
    }
  }
}

function checkWorkflows(root, workflowFiles, addFinding) {
  for (const rel of workflowFiles) {
    const text = readFileSync(path.join(root, rel), 'utf-8');
    const lines = text.split('\n');

    // 23. gha-publish-concurrency: workflows with contents: write must declare concurrency
    if (
      /^\s*contents\s*:\s*write\b/mu.test(text) &&
      !/^concurrency\s*:/mu.test(text)
    ) {
      addFinding(
        'gha-publish-concurrency',
        rel,
        'Workflow with contents: write must declare a top-level concurrency group'
      );
    }

    // Top-level env GH_TOKEN check
    const workflowGhToken = extractEnvToken(text.split(/^jobs:/mu)[0] ?? '');

    // 10. gha-timeout: inspect every job under top-level `jobs:`
    let inJobs = false;
    let currentJob = null;
    let currentJobLines = [];

    const flushJob = () => {
      if (!currentJob) return;
      const body = currentJobLines.join('\n');
      const isReusableCaller = /^\s{4}uses\s*:/mu.test(body) && !/^\s{4}runs-on\s*:/mu.test(body);
      if (!isReusableCaller && !/^\s{4}timeout-minutes\s*:/mu.test(body)) {
        addFinding(
          'gha-timeout',
          rel,
          `Workflow job "${currentJob}" must declare timeout-minutes`
        );
      }

      // 11. gha-ai-prompt-injection within this job's steps
      if (body.includes('claude-code-action')) {
        const jobHeader = body.split(/^\s{4}steps\s*:/mu)[0] ?? '';
        const jobGhToken = extractEnvToken(jobHeader) ?? workflowGhToken;
        const stepsSection = body.split(/^\s{4}steps\s*:/mu)[1] ?? '';
        const steps = stepsSection.split(/^(?=\s{6}-\s+)/mu);
        for (const step of steps) {
          if (!step.includes('claude-code-action')) continue;
          const allowedMatch = step.match(/--allowedTools(?:\s+|=)(?:"([^"]+)"|'([^']+)'|(\S+))/u);
          const allowedRaw = allowedMatch ? (allowedMatch[1] ?? allowedMatch[2] ?? allowedMatch[3] ?? '') : '';
          const hasDangerousTool = /\b(?:Write|Bash)\b/u.test(allowedRaw);
          if (!hasDangerousTool) continue;
          const stepGhToken = extractEnvToken(step);
          const effectiveToken = stepGhToken !== undefined ? stepGhToken : jobGhToken;
          if (effectiveToken && effectiveToken.length > 0) {
            addFinding(
              'gha-ai-prompt-injection',
              rel,
              `Job "${currentJob}" runs claude-code-action with Write/Bash in --allowedTools while passing a non-empty GH_TOKEN`
            );
          }
        }
      }
    };

    for (const line of lines) {
      if (/^jobs\s*:/u.test(line)) {
        inJobs = true;
        continue;
      }
      if (inJobs && /^[A-Za-z0-9_-]+\s*:/u.test(line)) {
        flushJob();
        currentJob = null;
        currentJobLines = [];
        inJobs = false;
        continue;
      }
      if (!inJobs) continue;
      const jobMatch = line.match(/^  ([A-Za-z0-9_-]+)\s*:\s*(?:#.*)?$/u);
      if (jobMatch) {
        flushJob();
        currentJob = jobMatch[1];
        currentJobLines = [];
        continue;
      }
      if (currentJob) currentJobLines.push(line);
    }
    flushJob();
  }
}

function extractEnvToken(block) {
  const match = block.match(/^\s*GH_TOKEN\s*:\s*(.*)$/mu);
  if (!match) return undefined;
  let val = match[1].trim();
  const commentIdx = val.indexOf(' #');
  if (commentIdx !== -1) val = val.slice(0, commentIdx).trim();
  if (
    (val.startsWith("'") && val.endsWith("'")) ||
    (val.startsWith('"') && val.endsWith('"'))
  ) {
    val = val.slice(1, -1).trim();
  }
  return val;
}

function checkCodeFiles(root, codeFiles, aiGuardFiles, addFinding) {
  const authEntries = [];
  const upstashPrefixApps = new Map();

  for (const rel of codeFiles) {
    const raw = readFileSync(path.join(root, rel), 'utf-8');
    const hasBetterAuth = raw.includes('betterAuth(');
    const hasRatelimit = raw.includes('new Ratelimit(');
    const hasCfIp = /cf-connecting-ip/iu.test(raw);
    const hasPuppeteer = raw.includes('puppeteer.launch(');
    const hasTimingSafe = raw.includes('timingSafeEqual(');
    const hasRecursiveCte = /\bwith\s+recursive\b/iu.test(raw);
    const isServerAiFile = /(?:^|\/)server\/ai\.ts$/u.test(rel);
    const isServerFilesFile = /(?:^|\/)server\/files\.ts$/u.test(rel);
    if (
      !hasBetterAuth &&
      !hasRatelimit &&
      !hasCfIp &&
      !hasPuppeteer &&
      !hasTimingSafe &&
      !hasRecursiveCte &&
      !isServerAiFile &&
      !isServerFilesFile
    ) {
      continue;
    }

    const stripped = stripCodeComments(raw);
    const app = getAppScope(rel);

    // 19. ai-error-redaction
    if (
      isServerAiFile &&
      /Response\.json\s*\(\s*\{\s*error\s*:\s*error\s+instanceof\s+Error\s*\?\s*error\.message\b/su.test(
        stripped
      )
    ) {
      addFinding(
        'ai-error-redaction',
        rel,
        'server/ai.ts must not return raw error.message in Response.json; log and return a generic error string'
      );
    }

    // 21. files-download-limiter
    if (
      isServerFilesFile &&
      /req\.method\s*===\s*['"]GET['"]/u.test(stripped) &&
      /\bcheckRatelimit\s*\(/u.test(stripped) &&
      !/['"]files\/download['"]/u.test(stripped)
    ) {
      addFinding(
        'files-download-limiter',
        rel,
        'server/files.ts GET handler must route op=download through dedicated files/download limiter instead of free/public'
      );
    }

    // 22. timing-safe-byte-length
    if (
      hasTimingSafe &&
      /\btimingSafeEqual\s*\(\s*Buffer\.from\s*\(\s*[A-Za-z_$][\w$]*\s*\)\s*,\s*Buffer\.from\s*\(\s*[A-Za-z_$][\w$]*\s*\)\s*\)/u.test(
        stripped
      )
    ) {
      addFinding(
        'timing-safe-byte-length',
        rel,
        'timingSafeEqual(Buffer.from(a), Buffer.from(b)) must validate fixed hex/byte lengths on Buffers before comparing'
      );
    }

    // 5 & 6. Better Auth checks
    if (hasBetterAuth && /\bbetterAuth\s*\(/u.test(stripped)) {
      const hasCrossSubDomain =
        /\bcrossSubDomainCookies\s*:/u.test(stripped) &&
        !/\bcrossSubDomainCookies\s*:\s*\{[^}]*\benabled\s*:\s*false\b/su.test(stripped);
      const prefixMatch = stripped.match(/\bcookiePrefix\s*:\s*(['"`])([^'"`]*)\1/u);
      authEntries.push({
        app,
        cookiePrefix: prefixMatch ? prefixMatch[2] : null,
        file: rel,
        hasCrossSubDomain,
      });

      // 25. better-auth-trusted-providers
      if (/\btrustedProviders\b(?!\s*:\s*\[\s*\])/u.test(stripped)) {
        addFinding(
          'better-auth-trusted-providers',
          rel,
          'betterAuth() must keep accountLinking.trustedProviders empty ([]) so OAuth linking never skips emailVerified checks'
        );
      }

      // 6. auth-signup-disabled
      const emailIdx = stripped.search(/\bemailAndPassword\s*:\s*\{/u);
      if (emailIdx !== -1) {
        const braceIdx = stripped.indexOf('{', emailIdx);
        const block = extractBalancedObject(stripped, braceIdx) ?? '';
        if (/\benabled\s*:\s*true\b/u.test(block)) {
          const hasDisable =
            /\bdisableSignUp\s*:/u.test(block) &&
            !/\bdisableSignUp\s*:\s*false\b/u.test(block);
          if (!hasDisable) {
            addFinding(
              'auth-signup-disabled',
              rel,
              'betterAuth() with emailAndPassword.enabled: true must set disableSignUp'
            );
          }
        }
      }
    }

    // 12. upstash-hardening
    if (hasRatelimit && /\bnew\s+Ratelimit\s*\(/u.test(stripped)) {
      if (
        /\banalytics\s*:\s*true\b/u.test(stripped) ||
        !/\banalytics\s*(?::\s*false\b|=\s*false\b)/u.test(stripped)
      ) {
        addFinding(
          'upstash-hardening',
          rel,
          'Upstash Ratelimit must disable analytics (analytics: false or analytics = false)'
        );
      }
      if (
        !/\breason\s*===\s*['"]timeout['"]/u.test(stripped) &&
        !/\bcreateEdgeRatelimiter\s*(?:<[^>]+>\s*)?\(/u.test(stripped)
      ) {
        addFinding(
          'upstash-hardening',
          rel,
          'Upstash Ratelimit must explicitly handle reason === "timeout" (never fail open)'
        );
      }
      if (
        /['"`]@plate\/ratelimit/u.test(stripped) ||
        /\bDEFAULT_(?:RATELIMIT_)?ORG(?:_NAME)?\s*=\s*['"]plate['"]/u.test(stripped)
      ) {
        const files = upstashPrefixApps.get('@plate/ratelimit') ?? [];
        files.push({ app, file: rel });
        upstashPrefixApps.set('@plate/ratelimit', files);
      }
    }

    // 13. ipv6-masking
    if (
      hasCfIp &&
      /(?:\.get\s*\(\s*['"]cf-connecting-ip['"]|headers\s*\[\s*['"]cf-connecting-ip['"]|getHeader\s*\([^)]*['"]cf-connecting-ip['"])/iu.test(
        stripped
      )
    ) {
      if (!/(?:\/64\b|\bnormalizeClientIp\b|\bnormalizeIpCandidate\b)/u.test(stripped)) {
        addFinding(
          'ipv6-masking',
          rel,
          'File reading cf-connecting-ip must normalize IPv6 (/64, normalizeClientIp, or normalizeIpCandidate)'
        );
      }
    }

    // 14. puppeteer-guards
    if (hasPuppeteer && /\bpuppeteer\.launch\s*\(/u.test(stripped)) {
      if (!/\bsetRequestInterception\s*\(\s*true\s*\)/u.test(stripped)) {
        addFinding(
          'puppeteer-guards',
          rel,
          'File calling puppeteer.launch() must enable page.setRequestInterception(true)'
        );
      }
      if (/\bpage\.setCookie\s*\(/u.test(stripped)) {
        const filtersCookies =
          /(?:ALLOWED_[A-Z0-9_]*COOKIE|isAllowed[A-Za-z0-9_]*Cookie|filter[A-Za-z0-9_]*Cookie|cookieNames?\.has\s*\(|\.filter\s*\([^)]*cookie)/iu.test(
            stripped
          );
        if (!filtersCookies) {
          addFinding(
            'puppeteer-guards',
            rel,
            'File calling page.setCookie() must filter/allowlist cookies before forwarding'
          );
        }
      }
      if (/\bpage\.pdf\s*\(/u.test(stripped)) {
        if (!/(?:\bPromise\.race\b|\brenderPdfWithTimeout\b|\bTIMEOUT\b)/u.test(stripped)) {
          addFinding(
            'puppeteer-guards',
            rel,
            'File calling page.pdf() must bound rendering with a timeout (Promise.race / renderPdfWithTimeout / TIMEOUT)'
          );
        }
      }
    }

    // 28. sqlite-distinct-cte-join-scan
    if (hasRecursiveCte) {
      const sqlBlocks = stripped.match(/sql`[\s\S]*?`/gu) ?? [stripped];
      for (const block of sqlBlocks) {
        if (!/\bwith\s+recursive\b/iu.test(block)) continue;
        const hasUnsafeCteJoin =
          /\bfrom\s+(?:chain|\(\s*select\s+distinct\b[^)]*\bfrom\s+chain\b[^)]*\))(?:\s+as\s+[a-z_][a-z0-9_]*)?\s+(?:(?:inner|left(?:\s+outer)?)\s+)?join\s+"Document"/iu.test(
            block
          ) ||
          /\bfrom\s+"Document"(?:\s+as\s+[a-z_][a-z0-9_]*)?\s+(?:(?:inner|left(?:\s+outer)?)\s+)?join\s+chain\b/iu.test(
            block
          );
        if (hasUnsafeCteJoin) {
          addFinding(
            'sqlite-distinct-cte-join-scan',
            rel,
            'SQLite recursive CTE joining "Document" without CROSS JOIN lets the planner flip "Document" to the outer loop and full-scan all tenants; drive from the CTE/deduped subquery with CROSS JOIN "Document"'
          );
          break;
        }
      }
    }
  }

  // 5. auth-cookie-collision across sibling apps
  const crossApps = authEntries.filter((entry) => entry.hasCrossSubDomain);
  if (crossApps.length > 0) {
    for (const cross of crossApps) {
      const crossPrefix = cross.cookiePrefix ?? 'better-auth';
      if (cross.cookiePrefix === null) {
        addFinding(
          'auth-cookie-collision',
          cross.file,
          'betterAuth() with crossSubDomainCookies must set an explicit non-default cookiePrefix'
        );
      }
      for (const other of authEntries) {
        if (other.file === cross.file || other.app === cross.app) continue;
        const otherPrefix = other.cookiePrefix ?? 'better-auth';
        if (otherPrefix === crossPrefix) {
          addFinding(
            'auth-cookie-collision',
            other.file,
            `betterAuth() cookiePrefix "${otherPrefix}" collides with cross-subdomain auth in ${cross.file}`
          );
        }
      }
    }
  }

  // 12 (cont): shared @plate/ratelimit across multiple sibling apps
  for (const [prefix, entries] of upstashPrefixApps.entries()) {
    const distinctApps = new Set(entries.map((e) => e.app));
    if (distinctApps.size > 1) {
      for (const entry of entries) {
        addFinding(
          'upstash-hardening',
          entry.file,
          `Hardcoded shared Upstash prefix "${prefix}" is reused across multiple apps (${[...distinctApps].join(', ')})`
        );
      }
    }
  }

  // 15. ai-kill-switch
  for (const rel of aiGuardFiles) {
    const stripped = stripCodeComments(readFileSync(path.join(root, rel), 'utf-8'));
    if (!/\bAI_DISABLED\b/u.test(stripped)) {
      addFinding('ai-kill-switch', rel, 'AI server guard must enforce AI_DISABLED kill switch');
    }
  }
}

function checkRepoSpecificGuards(root, addFinding) {
  // 16. og-and-rd-cache
  const ogRel = 'apps/www/src/app/(app)/og/route.tsx';
  const ogFull = path.join(root, ogRel);
  if (existsSync(ogFull)) {
    const text = stripCodeComments(readFileSync(ogFull, 'utf-8'));
    if (
      !/\bverifyOgSignature\b/u.test(text) ||
      !/Cache-Control/u.test(text) ||
      !/\.getAll\s*\(/u.test(text)
    ) {
      addFinding(
        'og-and-rd-cache',
        ogRel,
        'OG route must check verifyOgSignature, reject duplicate query params (getAll), and set Cache-Control'
      );
    }
  }

  // 26. fumadocs-unbounded-search
  const searchRel = 'apps/www/src/app/api/search/route.ts';
  const searchFull = path.join(root, searchRel);
  if (existsSync(searchFull)) {
    const text = stripCodeComments(readFileSync(searchFull, 'utf-8'));
    if (
      /\bcreateSearchAPI\s*\(\s*['"]advanced['"]/u.test(text) &&
      /(?:\.\s*GET\b|\{\s*[^}]*\bGET\b[^}]*\}\s*=\s*createSearchAPI\s*\(\s*['"]advanced['"])/u.test(
        text
      )
    ) {
      addFinding(
        'fumadocs-unbounded-search',
        searchRel,
        "createSearchAPI('advanced') .GET() overwrites options.search.limit with undefined/user input; call .search(query, { limit }) directly with a clamped cap"
      );
    }
  }

  // 27. dev-gate-preview-leak
  const tourSharedRel = 'apps/www/src/app/api/dev/tour-map/shared.ts';
  const tourSharedFull = path.join(root, tourSharedRel);
  if (existsSync(tourSharedFull)) {
    const text = stripCodeComments(readFileSync(tourSharedFull, 'utf-8'));
    const blocksVercelAndProd =
      /process\.env\.VERCEL\b/u.test(text) &&
      /process\.env\.NODE_ENV\s*===\s*['"]production['"]/u.test(text);
    if (!blocksVercelAndProd) {
      addFinding(
        'dev-gate-preview-leak',
        tourSharedRel,
        'Dev studio route gate must fail closed on process.env.VERCEL / VERCEL_ENV (including previews) and NODE_ENV === "production"'
      );
    }
  }

  const rdRel = 'apps/www/src/app/rd/[style]/[name]/route.ts';
  const rdFull = path.join(root, rdRel);
  if (existsSync(rdFull)) {
    const text = stripCodeComments(readFileSync(rdFull, 'utf-8'));
    if (/\bno-store\b/iu.test(text)) {
      addFinding('og-and-rd-cache', rdRel, 'Registry /rd route must not send Cache-Control: no-store');
    }
  }

  const proxyRel = 'apps/www/src/proxy.ts';
  const proxyFull = path.join(root, proxyRel);
  if (existsSync(proxyFull)) {
    const text = stripCodeComments(readFileSync(proxyFull, 'utf-8'));
    const guardsDev =
      /['"]\/dev\/?['"]/u.test(text) &&
      /NODE_ENV\s*===\s*['"]production['"]/u.test(text) &&
      /\b404\b/u.test(text);
    if (!guardsDev) {
      addFinding(
        'og-and-rd-cache',
        proxyRel,
        'apps/www/src/proxy.ts must return 404 for /dev/* in production'
      );
    }
  }

  // 17. stripe-webhook-dedup
  const schemaRel = 'api/src/db/schema.ts';
  const schemaFull = path.join(root, schemaRel);
  if (existsSync(schemaFull)) {
    const text = stripCodeComments(readFileSync(schemaFull, 'utf-8'));
    if (!/['"]stripe_webhook_event['"]/u.test(text)) {
      addFinding(
        'stripe-webhook-dedup',
        schemaRel,
        'api/src/db/schema.ts must define stripe_webhook_event table for webhook deduplication'
      );
    }
  }

  const apiRlRel = 'api/src/domain/rate-limit.ts';
  const apiRlFull = path.join(root, apiRlRel);
  if (existsSync(apiRlFull)) {
    const text = stripCodeComments(readFileSync(apiRlFull, 'utf-8'));
    if (!/\bshouldFailClosedRateLimit\b/u.test(text)) {
      addFinding(
        'stripe-webhook-dedup',
        apiRlRel,
        'api/src/domain/rate-limit.ts must enforce fail-closed rate limiting (shouldFailClosedRateLimit)'
      );
    }
  }

  const apiWranglerRel = 'api/wrangler.jsonc';
  const apiWranglerFull = path.join(root, apiWranglerRel);
  if (existsSync(apiWranglerFull)) {
    try {
      const parsed = parseJsonc(readFileSync(apiWranglerFull, 'utf-8'));
      const hasWebhookRl =
        Array.isArray(parsed.ratelimits) &&
        parsed.ratelimits.some((rl) => rl?.name === 'WEBHOOK_RATE_LIMITER');
      if (!hasWebhookRl) {
        addFinding(
          'stripe-webhook-dedup',
          apiWranglerRel,
          'api/wrangler.jsonc must bind WEBHOOK_RATE_LIMITER'
        );
      }
    } catch {
      // parse failure already reported by checkWranglerFiles
    }
  }

  // 18. do-token-verify
  const roomRouterRel = 'private-apps/agent/src/server/sync/room-router.ts';
  const roomRouterFull = path.join(root, roomRouterRel);
  if (existsSync(roomRouterFull)) {
    const text = stripCodeComments(readFileSync(roomRouterFull, 'utf-8'));
    const verifyIdx = text.search(/\bverifyRoomTokenClaims\s*\(/u);
    const idFromNameIdx = text.search(/\bidFromName\s*\(/u);
    if (verifyIdx === -1 || idFromNameIdx === -1 || verifyIdx > idFromNameIdx) {
      addFinding(
        'do-token-verify',
        roomRouterRel,
        'room-router.ts must verify HMAC tokens (verifyRoomTokenClaims) before idFromName'
      );
    }
  }

  // 20. ai-model-picker-parity (app client catalog vs server free allowlist)
  for (const appsDir of ['private-apps', 'apps']) {
    const appsAbs = path.join(root, appsDir);
    if (!existsSync(appsAbs)) continue;
    for (const entry of readdirSync(appsAbs, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const appAiConfigRel = `${appsDir}/${entry.name}/src/registry/components/editor/ai-config.ts`;
      const appAiModelsRel = `${appsDir}/${entry.name}/src/server/ai-models.ts`;
      if (
        !existsSync(path.join(root, appAiConfigRel)) ||
        !existsSync(path.join(root, appAiModelsRel))
      ) {
        continue;
      }
      const configText = stripCodeComments(
        readFileSync(path.join(root, appAiConfigRel), 'utf-8')
      );
      const modelsText = stripCodeComments(
        readFileSync(path.join(root, appAiModelsRel), 'utf-8')
      );
      const freeSetMatch = modelsText.match(
        /ALLOWED_FREE_AI_MODELS[^=]*=\s*new\s+Set\s*\(\s*\[([\s\S]*?)\]\s*\)/u
      );
      if (!freeSetMatch) continue;
      const freeModels = new Set(
        [...freeSetMatch[1].matchAll(/['"]([^'"]+)['"]/gu)].map((m) => m[1])
      );
      const catalogMatch = configText.match(
        /AI_MODEL_CATALOG[^=]*=\s*\[([\s\S]*?)\];/u
      );
      if (!catalogMatch) continue;
      const entries = catalogMatch[1].match(/\{[^{}]*\}/gu) ?? [];
      for (const item of entries) {
        const gwMatch = item.match(/gatewayModelId\s*:\s*['"]([^'"]+)['"]/u);
        if (!gwMatch) continue;
        const modelId = gwMatch[1];
        const isAdminOnly = /\badminOnly\s*:\s*true\b/u.test(item);
        if (!freeModels.has(modelId) && !isAdminOnly) {
          addFinding(
            'ai-model-picker-parity',
            appAiConfigRel,
            `Model "${modelId}" is not in ALLOWED_FREE_AI_MODELS and must set adminOnly: true`
          );
        }
      }
    }
  }

  // 24. stripe-billing-guards (durable inbox, scoped revocations, checkout intent, atomic seat reservation)
  const apiIndexRel = 'api/src/index.ts';
  const apiIndexFull = path.join(root, apiIndexRel);
  if (existsSync(apiIndexFull)) {
    const text = stripCodeComments(readFileSync(apiIndexFull, 'utf-8'));
    if (text.includes("'/webhooks/stripe'")) {
      if (
        !/\bclaimStripeWebhookEvent\b/u.test(text) ||
        !/\bcompleteStripeWebhookEvent\b/u.test(text)
      ) {
        addFinding(
          'stripe-billing-guards',
          apiIndexRel,
          '/webhooks/stripe must use claimStripeWebhookEvent and completeStripeWebhookEvent durable inbox helpers'
        );
      }
      if (!/\breconcileStripeChargeRevocation\b/u.test(text)) {
        addFinding(
          'stripe-billing-guards',
          apiIndexRel,
          'charge.dispute.created and charge.refunded must use subscription-scoped reconcileStripeChargeRevocation'
        );
      }
    }
    if (
      text.includes("'/checkout'") &&
      !/\bresolveOrCreateCheckoutSession\b/u.test(text)
    ) {
      addFinding(
        'stripe-billing-guards',
        apiIndexRel,
        '/checkout must create/reuse sessions through resolveOrCreateCheckoutSession'
      );
    }
    if (
      text.includes('inviteGitHubMember(') &&
      !/\breserveOrgLicenseSeat\b/u.test(text)
    ) {
      addFinding(
        'stripe-billing-guards',
        apiIndexRel,
        'Org seat invitations must reserve seats atomically via reserveOrgLicenseSeat before calling inviteGitHubMember'
      );
    }
  }

  // 29. space-search-access-guards (doc-share search sync, live collaborator check, AI ancestor gate)
  const spaceDocShareRel = 'private-apps/space/src/server/doc-share.ts';
  const spaceDocShareFull = path.join(root, spaceDocShareRel);
  if (existsSync(spaceDocShareFull)) {
    const text = stripCodeComments(readFileSync(spaceDocShareFull, 'utf-8'));
    const mirrorIdx = text.indexOf('const mirrorMemberToCollaboratorTable');
    if (mirrorIdx !== -1) {
      const mirrorSlice = text.slice(mirrorIdx, mirrorIdx + 1800);
      const deletesWithSwallow =
        /\.delete\s*\(\s*documentCollaborator\s*\)[\s\S]{0,300}?\.catch\s*\(/u.test(
          mirrorSlice
        );
      if (!/\bsyncWorkspaceQueryDocs\s*\(/u.test(mirrorSlice) || deletesWithSwallow) {
        addFinding(
          'space-search-access-guards',
          spaceDocShareRel,
          'mirrorMemberToCollaboratorTable must call syncWorkspaceQueryDocs([docId]) and must not swallow delete(documentCollaborator) failures'
        );
      }
    }
  }

  const spaceQueryRel = 'private-apps/space/src/server/workspace-query.ts';
  const spaceQueryFull = path.join(root, spaceQueryRel);
  if (existsSync(spaceQueryFull)) {
    const text = stripCodeComments(readFileSync(spaceQueryFull, 'utf-8'));
    if (/\bsearchWorkspaceDocuments\b/u.test(text)) {
      const hydrationIdx = text.indexOf('const loadLiveSearchHydration');
      const hydrationSlice =
        hydrationIdx === -1 ? '' : text.slice(hydrationIdx, hydrationIdx + 3600);
      const hasCorrelatedLiveCheck =
        /\bnot\s+d\."isArchived"/iu.test(hydrationSlice) &&
        /c\."documentId"\s*=\s*d\.id/iu.test(hydrationSlice) &&
        /c\."userId"\s*=/iu.test(hydrationSlice) &&
        /\bplate_doc_members\b/iu.test(hydrationSlice) &&
        /\bm\.revoked_at_ms\s+is\s+not\s+null/iu.test(hydrationSlice);
      if (!hasCorrelatedLiveCheck) {
        addFinding(
          'space-search-access-guards',
          spaceQueryRel,
          'workspace-query.ts loadLiveSearchHydration must live-verify non-archived owner/correlated DocumentCollaborator access and plate_doc_members revocations before returning hits or covers'
        );
      }
    }
  }

  const spaceAiRel = 'private-apps/space/src/server/workspace-ai.ts';
  const spaceAiFull = path.join(root, spaceAiRel);
  if (existsSync(spaceAiFull)) {
    const text = stripCodeComments(readFileSync(spaceAiFull, 'utf-8'));
    const searchIdx = text.indexOf('tools.search_workspace');
    if (searchIdx !== -1) {
      const nextToolIdx = text.indexOf("if (decisionFor('", searchIdx + 22);
      const slice =
        nextToolIdx === -1
          ? text.slice(searchIdx)
          : text.slice(searchIdx, nextToolIdx);
      if (
        /\bhit\.ancestors\b/u.test(slice) &&
        (!/\blistOwnedLivePageFlags\b/u.test(slice) ||
          !/\blistSettingsForPages\b/u.test(slice) ||
          !/\blistGrantsForPages\b/u.test(slice))
      ) {
        addFinding(
          'space-search-access-guards',
          spaceAiRel,
          'search_workspace must batch-verify live non-archived ownership, settings, and grants for all hit.ancestors before formatting paths for the model'
        );
      }
    }
  }

  // 30. doc-share-room-token-live-access (live member/policy revocation + non-User projection guard)
  for (const template of [
    { app: 'space', verifier: 'verifySpaceDocShareRoomTokenGrant' },
    { app: 'paper', verifier: 'verifyPaperDocShareRoomTokenGrant' },
  ]) {
    for (const file of ['sync-routes.ts', 'document-room.ts']) {
      const rel = `private-apps/${template.app}/src/server/sync/${file}`;
      const full = path.join(root, rel);
      if (!existsSync(full)) continue;
      const text = stripCodeComments(readFileSync(full, 'utf-8'));
      if (!text.includes('pdr1.')) continue;
      const hasFailOpenLinkOnly =
        /isRevoked\s*:[\s\S]{0,220}!\s*shareLinkId[\s\S]{0,60}return\s+false\b/u.test(
          text
        ) || !new RegExp(`\\b${template.verifier}\\s*\\(`, 'u').test(text);
      if (hasFailOpenLinkOnly) {
        addFinding(
          'doc-share-room-token-live-access',
          rel,
          `pdr1. room tokens must verify live member/guest access via ${template.verifier}() (never link-only or fail-open isRevoked)`
        );
      }
    }

    const docShareRel = `private-apps/${template.app}/src/server/doc-share.ts`;
    const docShareFull = path.join(root, docShareRel);
    if (existsSync(docShareFull)) {
      const text = stripCodeComments(readFileSync(docShareFull, 'utf-8'));
      const verifierIdx = text.indexOf(`export const ${template.verifier}`);
      if (verifierIdx !== -1) {
        const slice = text.slice(verifierIdx, verifierIdx + 4200);
        const failsClosedAndResolves =
          /if\s*\(\s*!store\s*\)\s*return\s+null\b/u.test(slice) &&
          /\bresolveEffectiveDocAccess\s*\(/u.test(slice);
        if (!failsClosedAndResolves) {
          addFinding(
            'doc-share-room-token-live-access',
            docShareRel,
            `${template.verifier} must fail closed when D1 docShareStore is unavailable and revalidate via resolveEffectiveDocAccess()`
          );
        }
      }
    }
  }

  const spaceProjectionRel =
    'private-apps/space/src/server/sync/d1-projection.ts';
  const spaceProjectionFull = path.join(root, spaceProjectionRel);
  if (existsSync(spaceProjectionFull)) {
    const text = stripCodeComments(readFileSync(spaceProjectionFull, 'utf-8'));
    if (/\brecordAutoVersion\s*\(/u.test(text)) {
      const recordIdx = text.indexOf('recordAutoVersion(');
      const recordSlice = text.slice(recordIdx, recordIdx + 600);
      const usesRawActor = /userId\s*:\s*options\?\.actorUserId\b/u.test(
        recordSlice
      );
      if (
        usesRawActor ||
        !/\bparseGuestActorId\s*\(/u.test(text) ||
        !/\bresolveProjectionActorUserId\s*\(/u.test(text)
      ) {
        addFinding(
          'doc-share-room-token-live-access',
          spaceProjectionRel,
          'd1-projection.ts must validate actorUserId against real User rows (excluding guest/non-User principals) before calling recordAutoVersion/notifyNewPageLinks'
        );
      }
    }
  }

  const spaceCollaboratorRel =
    'private-apps/space/src/server/functions/collaborator.server.ts';
  const spaceCollaboratorFull = path.join(root, spaceCollaboratorRel);
  if (existsSync(spaceCollaboratorFull)) {
    const text = stripCodeComments(readFileSync(spaceCollaboratorFull, 'utf-8'));
    if (
      /\bplate_doc_members\b/u.test(text) &&
      !/\bupdate\s+plate_doc_members\s+set\s+role\s*=/iu.test(text)
    ) {
      addFinding(
        'doc-share-room-token-live-access',
        spaceCollaboratorRel,
        'collaborator.server.ts upsertCollaborator must update active plate_doc_members.role (and clear revoked_at_ms) so legacy role downgrades take effect for pdr1 and session access'
      );
    }
  }

  // 31. edge-guard-global-storage-and-sybil: shared edge-guard runtime must
  // keep global R2/D1 storage circuit breakers, Turnstile verification, and
  // free-tier workspace purge wired intact.
  const edgeStorageRel = 'private-apps/shared/edge-guard/storage-quota.ts';
  const edgeStorageFull = path.join(root, edgeStorageRel);
  if (existsSync(edgeStorageFull)) {
    const text = stripCodeComments(readFileSync(edgeStorageFull, 'utf-8'));
    if (
      !/\bDEFAULT_GLOBAL_R2_STORAGE_CAP_BYTES\b/u.test(text) ||
      !/\bDEFAULT_GLOBAL_D1_STORAGE_CAP_BYTES\b/u.test(text) ||
      !/\bGlobalStorageUsage\b/u.test(text) ||
      !/\bsize_after\b/u.test(text) ||
      !/\bcheckGlobalD1StorageHeadroom\b/u.test(text)
    ) {
      addFinding(
        'edge-guard-global-storage-and-sybil',
        edgeStorageRel,
        'shared edge-guard storage-quota.ts must enforce O(1) GlobalStorageUsage R2 cap and real D1 meta.size_after headroom check'
      );
    }
  }

  const edgeRatelimitRel = 'private-apps/shared/edge-guard/ratelimit.ts';
  const edgeRatelimitFull = path.join(root, edgeRatelimitRel);
  if (existsSync(edgeRatelimitFull)) {
    const text = stripCodeComments(readFileSync(edgeRatelimitFull, 'utf-8'));
    if (
      !/\breason\s*===\s*['"]timeout['"]/u.test(text) ||
      !/\banalytics\s*:\s*false\b/u.test(text) ||
      !/\/64\b/u.test(text)
    ) {
      addFinding(
        'edge-guard-global-storage-and-sybil',
        edgeRatelimitRel,
        'shared edge-guard ratelimit.ts must enforce reason === "timeout" fail-closed, analytics: false, and IPv6 /64 masking'
      );
    }
  }

  const edgeAuthRel = 'private-apps/shared/edge-guard/auth-policy.ts';
  const edgeAuthFull = path.join(root, edgeAuthRel);
  if (existsSync(edgeAuthFull)) {
    const text = stripCodeComments(readFileSync(edgeAuthFull, 'utf-8'));
    if (
      !/\bverifyTurnstileToken\b/u.test(text) ||
      !/\bguardAuthRequest\b/u.test(text) ||
      !/\bpurgeExpiredFreeTierWorkspaces\b/u.test(text)
    ) {
      addFinding(
        'edge-guard-global-storage-and-sybil',
        edgeAuthRel,
        'shared edge-guard auth-policy.ts must keep Turnstile verification, guardAuthRequest sybil gate, and purgeExpiredFreeTierWorkspaces'
      );
    }
  }
}

export function scanBillSecurity(root = '.', options = {}) {
  const start = performance.now();
  const absRoot = path.resolve(root);
  const nowDate = options.now ? new Date(options.now) : new Date();

  const { active: allowlist, allowFindings } = loadAllowlist(
    absRoot,
    options.allow,
    nowDate
  );

  const rawFindings = [...allowFindings];
  const addFinding = (rule, file, message) => {
    rawFindings.push({ file: toPosix(file), message, rule });
  };

  const inventory = collectFiles(absRoot);
  checkWranglerFiles(absRoot, inventory.wranglerFiles, addFinding);
  checkNextAndVercel(absRoot, inventory.nextConfigFiles, inventory.vercelFiles, addFinding);
  checkWorkflows(absRoot, inventory.workflowFiles, addFinding);
  checkCodeFiles(absRoot, inventory.codeFiles, inventory.aiGuardFiles, addFinding);
  checkRepoSpecificGuards(absRoot, addFinding);

  const findings = [];
  const allowed = [];
  for (const finding of rawFindings) {
    if (finding.rule === 'allowlist-expired') {
      findings.push(finding);
      continue;
    }
    const match = allowlist.find(
      (entry) =>
        entry.rule === finding.rule &&
        (!entry.file || entry.file === finding.file)
    );
    if (match) {
      allowed.push({ ...finding, expires: match.expires, reason: match.reason });
    } else {
      findings.push(finding);
    }
  }

  const durationMs = Math.round(performance.now() - start);
  const scannedFiles =
    inventory.wranglerFiles.length +
    inventory.vercelFiles.length +
    inventory.nextConfigFiles.length +
    inventory.workflowFiles.length +
    inventory.codeFiles.length;

  return {
    allowed,
    durationMs,
    findings,
    root: absRoot,
    scannedFiles,
  };
}

export function formatReport(report) {
  const lines = [
    `bill-guard: ${report.root} (${report.scannedFiles} files, ${report.durationMs}ms) — ${report.findings.length} finding(s), ${report.allowed.length} allowlisted`,
  ];
  for (const f of report.findings) {
    lines.push(`  [${f.rule}] ${f.file}: ${f.message}`);
  }
  return lines.join('\n');
}

function main(argv) {
  let target = '.';
  let json = false;
  for (const arg of argv) {
    if (arg === '--json') json = true;
    else if (!arg.startsWith('-')) target = arg;
  }
  const report = scanBillSecurity(target);
  console.log(json ? JSON.stringify(report, null, 2) : formatReport(report));
  process.exitCode = report.findings.length > 0 ? 1 : 0;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main(process.argv.slice(2));
}
