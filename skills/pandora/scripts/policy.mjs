#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ACTIVE_THREAD_STATUSES = new Set([
  'preparing',
  'queued',
  'starting',
  'running',
  'waiting',
]);

export function isTerminalThreadStatus(status) {
  return Boolean(status) && !ACTIVE_THREAD_STATUSES.has(String(status));
}

async function waitForThreads(threadIds, { intervalSec = 15, timeoutSec = 10800 } = {}) {
  const deadline = Date.now() + timeoutSec * 1000;
  while (true) {
    const snapshots = threadIds.map((id) => {
      const raw = execFileSync(
        't3',
        ['thread', 'show', '--json', '--messages', '0', id],
        { encoding: 'utf-8', maxBuffer: 5 * 1024 * 1024 }
      );
      const t = JSON.parse(raw).thread ?? {};
      return {
        link: t.link ?? null,
        runId: t.latestRunId ?? null,
        status: t.status ?? 'unknown',
        threadId: id,
        updatedAt: t.updatedAt ?? null,
      };
    });
    if (snapshots.every((s) => isTerminalThreadStatus(s.status))) {
      return { timedOut: false, threads: snapshots };
    }
    if (Date.now() >= deadline) {
      return { timedOut: true, threads: snapshots };
    }
    await new Promise((r) => setTimeout(r, Math.max(1, intervalSec) * 1000));
  }
}

export const DEFAULT_MAX_NET_PROD_LOC = Object.freeze({
  converge: 1500,
  metric: 800,
});

export const DEFAULT_MAX_ROUNDS = Object.freeze({
  converge: 4,
  metric: 6,
});

const PARITY_INTENT_RE =
  /\b(parity|cover\s+all|handle\s+all|all\s+cases|adopt|adoption|end-to-end|best\s+architecture|best-in-class|converge|redesign|global\s+history|feature\s+completeness|match(?:ing)?\s+(?:or\s+beat(?:ing)?\s+)?(?:notion|google\s+docs|apple\s+pages|goodnotes|notability|figma|linear|obsidian|airtable)|gaps?)\b/i;

const PEER_PRODUCT_RE =
  /\b(notion|google\s+docs|apple\s+pages|goodnotes|notability|figma|obsidian|airtable)\b/i;

const METRIC_GOAL_RE =
  /(?:^|\s)#1\s+react\b|\b(benchmark|perf|performance|fastest|speed|speedup|faster(?:\s+than)?|latency|throughput|fps|gzip|bundle\s+size|preload\s+size|work[- ]?count|scoreboard|render\s+time|memory\s+(?:usage|footprint|leak|budget|ceiling)|heap|p95|p99|\d+\s*(?:ms|kb|mb|kib|mib)\b|\d+\s*%\s*(?:faster|smaller|reduction|improvement|cut)|improve\s+performance\s+by\s+\d+\s*%)\b/i;

const SECONDARY_METRIC_GUARD_RE =
  /\b(without\s+(?:growing|regressing|increasing)\s+(?:bundle|latency|size|memory)|secondary\s+metric|track\s+latency\s+as\s+a?\s*secondary|(?:keep|stay)\s+[\w\s-]{0,30}(?:latency|frame\s*time|bundle|size)\s+under\s+\d+\s*(?:ms|kb|mb)|under\s+\d+\s*ms)\b/gi;

const NON_PROD_PATH_RE = [
  /\.(test|spec)\.[cm]?[jt]sx?$/i,
  /(^|\/)(__tests__|__snapshots__|fixtures)(\/|$)/i,
  /^(?:packages\/[^/]+\/)?tests?\//i,
  /\.(md|mdx|snap)$/i,
  /^(?:docs|content|\.changeset)\//i,
  /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lock|package\.json)$/i,
  /-baseline\.json$/i,
  /^apps\/www\/src\/registry\/changelog\/.*\.json$/i,
];

function normalizeList(items) {
  if (!items) return [];
  const arr = Array.isArray(items) ? items : [items];
  return arr
    .flatMap((item) => String(item).split(','))
    .map((s) => s.trim())
    .filter(Boolean);
}

export function inferPandoraMode({
  mode = 'auto',
  goal = '',
  scoreCmd = '',
  measureCmd = '',
  peers = [],
  consumers = [],
} = {}) {
  const normalizedMode = String(mode || 'auto').trim().toLowerCase();
  if (normalizedMode === 'metric' || normalizedMode === 'converge') {
    return { mode: normalizedMode, reason: 'explicit mode' };
  }
  if (normalizedMode !== 'auto') {
    throw new Error(
      `Unknown Pandora mode "${mode}". Expected one of: auto, metric, converge`
    );
  }

  const hasScore = Boolean(String(scoreCmd || measureCmd || '').trim());
  const peerList = normalizeList(peers);
  const consumerList = normalizeList(consumers);
  const text = String(goal || '');
  const cleanedForMetric = text.replace(SECONDARY_METRIC_GUARD_RE, ' ');
  const hasMetricSignal = METRIC_GOAL_RE.test(cleanedForMetric);
  const hasParityIntent =
    PARITY_INTENT_RE.test(text) || PEER_PRODUCT_RE.test(text);

  if (!hasScore) {
    return {
      mode: 'converge',
      reason: 'no scoreCmd configured; using peer/consumer convergence loop',
    };
  }
  if (
    (peerList.length > 0 || consumerList.length > 0) &&
    hasParityIntent &&
    !hasMetricSignal
  ) {
    return {
      mode: 'converge',
      reason:
        'peers/consumers and parity goal configured; keeping scoreCmd as secondary signal',
    };
  }
  if (hasParityIntent && !hasMetricSignal) {
    return {
      mode: 'converge',
      reason:
        'goal targets peer parity, architecture, or adoption; keeping scoreCmd as secondary signal',
    };
  }
  if (hasMetricSignal) {
    return {
      mode: 'metric',
      reason: 'scoreCmd and numeric performance/bundle target detected',
    };
  }
  if (peerList.length > 0 || consumerList.length > 0) {
    return {
      mode: 'converge',
      reason:
        'peers/consumers configured without a numeric perf/bundle target; keeping scoreCmd as secondary signal',
    };
  }
  return {
    mode: 'metric',
    reason: 'scoreCmd configured for numeric target optimization',
  };
}

export function isProductionCodePath(filePath) {
  const normalized = String(filePath || '')
    .replace(/\\/g, '/')
    .replace(/^"|"$/g, '')
    .trim();
  if (!normalized) return false;
  return !NON_PROD_PATH_RE.some((re) => re.test(normalized));
}

function countFileLines(filePath) {
  const raw = readFileSync(filePath, 'utf-8');
  if (!raw) return 0;
  const trimmedTrailingNewline = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
  return trimmedTrailingNewline ? trimmedTrailingNewline.split('\n').length : 0;
}

function parseNumstatEntries(numstatText) {
  const text = String(numstatText || '');
  const entries = [];

  if (text.includes('\0')) {
    const tokens = text.split('\0');
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (!token) continue;
      // Skip commit header newlines that may precede entries in `git show --numstat -z --format=`.
      const cleaned = token.replace(/^\n+/, '');
      if (!cleaned) continue;
      const parts = cleaned.split('\t');
      if (parts.length < 3) continue;
      const [rawAdd, rawDel, pathPart] = parts;
      if (pathPart === '') {
        // Rename/copy entry in -z format: "<add>\t<del>\t\0<oldPath>\0<newPath>\0".
        const oldPath = tokens[i + 1] ?? '';
        const newPath = tokens[i + 2] ?? '';
        i += 2;
        entries.push({ newPath, oldPath, rawAdd, rawDel });
      } else {
        entries.push({ newPath: pathPart, oldPath: pathPart, rawAdd, rawDel });
      }
    }
    return entries;
  }

  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const [rawAdd, rawDel, ...rest] = parts;
    const rawPath = rest.join('\t').trim();
    if (rawPath.includes(' => ')) {
      const braceMatch = rawPath.match(/^(.*)\{([^{}]*) => ([^{}]*)\}(.*)$/);
      if (braceMatch) {
        const oldPath = `${braceMatch[1]}${braceMatch[2]}${braceMatch[4]}`.replace(
          /\/+/g,
          '/'
        );
        const newPath = `${braceMatch[1]}${braceMatch[3]}${braceMatch[4]}`.replace(
          /\/+/g,
          '/'
        );
        entries.push({ newPath, oldPath, rawAdd, rawDel });
      } else {
        const [oldPath, newPath] = rawPath.split(' => ').map((s) => s.trim());
        entries.push({ newPath, oldPath, rawAdd, rawDel });
      }
    } else {
      entries.push({ newPath: rawPath, oldPath: rawPath, rawAdd, rawDel });
    }
  }
  return entries;
}

export function computeProdLocDelta(
  numstatText,
  { cwd = null, ceiling = 900 } = {}
) {
  let added = 0;
  let deleted = 0;
  const perFile = new Map();

  const recordFile = (path, add, del) => {
    const prev = perFile.get(path) ?? { added: 0, deleted: 0 };
    prev.added += add;
    prev.deleted += del;
    perFile.set(path, prev);
  };

  for (const entry of parseNumstatEntries(numstatText)) {
    if (entry.rawAdd === '-' || entry.rawDel === '-') continue;
    const addNum = Number.parseInt(entry.rawAdd, 10);
    const delNum = Number.parseInt(entry.rawDel, 10);
    if (!Number.isFinite(addNum) || !Number.isFinite(delNum)) continue;

    const oldProd = isProductionCodePath(entry.oldPath);
    const newProd = isProductionCodePath(entry.newPath);

    if (entry.oldPath === entry.newPath) {
      if (!newProd) continue;
      added += addNum;
      deleted += delNum;
      recordFile(entry.newPath, addNum, delNum);
    } else if (oldProd && newProd) {
      added += addNum;
      deleted += delNum;
      recordFile(entry.oldPath, 0, delNum);
      recordFile(entry.newPath, addNum, 0);
    } else if (!oldProd && newProd) {
      // Moved from non-prod into prod: count full new file size if available, else addNum.
      let importedLines = addNum;
      if (cwd) {
        const absNew = resolve(cwd, entry.newPath);
        if (existsSync(absNew)) {
          try {
            importedLines = Math.max(addNum, countFileLines(absNew));
          } catch {
            // Keep addNum fallback.
          }
        }
      }
      added += importedLines;
      recordFile(entry.newPath, importedLines, 0);
    } else if (oldProd && !newProd) {
      // Moved out of prod into non-prod: treat as deletion from prod.
      deleted += Math.max(delNum, addNum);
      recordFile(entry.oldPath, 0, Math.max(delNum, addNum));
    }
  }

  const touchedProdPaths = [...perFile.keys()].sort();
  const fileDeltas = [];
  const filesNearCeiling = [];

  for (const rel of touchedProdPaths) {
    const stats = perFile.get(rel);
    const net = stats.added - stats.deleted;
    let lines = 0;
    let exists = false;
    if (cwd) {
      const abs = resolve(cwd, rel);
      if (existsSync(abs)) {
        try {
          lines = countFileLines(abs);
          exists = true;
        } catch {
          exists = false;
        }
      }
    }
    fileDeltas.push({
      added: stats.added,
      deleted: stats.deleted,
      exists,
      lines,
      net,
      path: rel,
    });
    if (exists && lines >= ceiling && net > 0) {
      filesNearCeiling.push({ lines, path: rel });
    }
  }

  return {
    added,
    deleted,
    fileDeltas,
    filesNearCeiling,
    net: added - deleted,
    prodFiles: touchedProdPaths.length,
    touchedProdPaths,
  };
}

export function checkAntiBloatGate({
  cumulativeNetProdLoc = 0,
  maxNetProdLoc = DEFAULT_MAX_NET_PROD_LOC.converge,
  filesNearCeiling = [],
} = {}) {
  const reasons = [];
  if (cumulativeNetProdLoc > maxNetProdLoc) {
    reasons.push(
      `cumulative net prod LOC +${cumulativeNetProdLoc} exceeds budget +${maxNetProdLoc}`
    );
  }
  if (filesNearCeiling.length >= 3) {
    const names = filesNearCeiling
      .slice(0, 5)
      .map((f) => `${f.path} (${f.lines}L)`)
      .join(', ');
    reasons.push(
      `${filesNearCeiling.length} grown prod files crowd the file-size ceiling (${names})`
    );
  }
  return {
    reason: reasons.join('; '),
    triggered: reasons.length > 0,
  };
}

export const CORE_VISION_LAWS = [
  '- Redesign from first principles, then KISS: test a 10x/50%+ cut or unified primitive before bolting on glue or edge-case guards.',
  '- Hard cuts over compatibility: never stack aliases, shims, or parallel fallback engines; migrate callers and delete the old path.',
  '- Zero speculative core/substrate bloat (e.g. plitejs): never add low-level core APIs or hooks unless consumers prove the gap cannot live cleanly in framework/app wiring; equally, fix genuine repeated substrate bugs in the substrate instead of hiding them in app glue.',
  '- No launch-deadline freeze: never defer a foundational architecture cut out of schedule or rewrite fear.',
  '- Verify on the real surface: prove UI/editing behavior in the real browser and consumer apps, never from model-only claims.',
].join('\n');

export function extractVisionDigest(projectRoot, explicitVisionFile = null) {
  const buildDigest = (filePath) => {
    const raw = readFileSync(filePath, 'utf-8').trim();
    const header = `${CORE_VISION_LAWS}\n\nRepo Vision (${filePath}):\n`;
    const trailer = `\n[...see full ${filePath}...]`;
    const budget = Math.max(400, 1950 - header.length - trailer.length);
    const excerpt =
      raw.length <= budget ? raw : `${raw.slice(0, budget).trimEnd()}${trailer}`;
    return {
      digest: `${header}${excerpt}`,
      source: filePath,
    };
  };

  if (explicitVisionFile) {
    const explicitPath = resolve(projectRoot, explicitVisionFile);
    if (!existsSync(explicitPath)) {
      throw new Error(`Explicit visionFile not found: ${explicitPath}`);
    }
    return buildDigest(explicitPath);
  }

  const candidate = resolve(projectRoot, 'VISION.md');
  if (!existsSync(candidate)) {
    return {
      digest: CORE_VISION_LAWS,
      source: null,
    };
  }
  return buildDigest(candidate);
}

export function formatLaunchProposal({
  slug,
  goal,
  resolvedMode,
  modeReason,
  preset = 'pre-launch',
  policyTable = '',
  peers = [],
  consumers = [],
  scoreCmd = '',
  outOfScope = [],
  maxRounds = DEFAULT_MAX_ROUNDS[resolvedMode] ?? 4,
  maxNetProdLoc = DEFAULT_MAX_NET_PROD_LOC[resolvedMode] ?? 1500,
  visionSource = null,
}) {
  const peerList = normalizeList(peers);
  const consumerList = normalizeList(consumers);
  const outList = normalizeList(outOfScope);
  const lines = [
    `**Pandora v6 Launch Proposal** (\`${slug}\`)`,
    '',
    `- **Auto-picked mode:** \`${resolvedMode}\` (${modeReason})`,
    `- **Vision-aligned goal:** ${goal}`,
    `- **Vision guardrails:** ${visionSource ? `\`${visionSource}\` + ` : ''}first-principles redesign (KISS, hard cuts over glue), zero speculative substrate/core bloat, net prod LOC budget \`+${maxNetProdLoc}\` (exceeding forces a subtraction round).`,
  ];
  if (resolvedMode === 'converge') {
    lines.push(
      `- **Peers:** ${peerList.length > 0 ? peerList.join(', ') : '(Scout discovers top live + OSS peers in r1)'}`,
      `- **Consumers:** ${consumerList.length > 0 ? consumerList.join(', ') : '(Scout audits downstream apps/packages)'}`,
      `- **Stop gate:** Independent cross-model Blind Challenger finds 0 proven P0/P1 gaps (or 2 zero-progress rounds / max ${maxRounds} rounds).`
    );
    if (scoreCmd) {
      lines.push(`- **Secondary metric check:** \`${scoreCmd}\``);
    }
  } else {
    lines.push(
      `- **Scoreboard:** \`${scoreCmd || '(none)'}\``,
      `- **Stop gate:** Scoreboard meets target or max ${maxRounds} rounds.`
    );
  }
  if (outList.length > 0) {
    lines.push(`- **Out of scope / blocked (do not loop):** ${outList.join('; ')}`);
  }
  lines.push(
    `- **Doors (\`${preset}\`):**`,
    policyTable || '- (default preset)'
  );
  return lines.join('\n');
}

export const DOOR_NAMES = Object.freeze([
  'publicApiBreak',
  'dropFeature',
  'productTaste',
  'dependencySwap',
  'dataOrSchemaMigration',
  'externalReleaseOrBilling',
]);

export const DOOR_MODES = Object.freeze(['allow', 'ask', 'deny']);

export const POLICY_PRESETS = Object.freeze({
  'pre-launch': Object.freeze({
    publicApiBreak: 'allow',
    dependencySwap: 'allow',
    dataOrSchemaMigration: 'allow',
    dropFeature: 'ask',
    productTaste: 'ask',
    externalReleaseOrBilling: 'deny',
  }),
  'post-launch': Object.freeze({
    publicApiBreak: 'ask',
    dependencySwap: 'ask',
    dropFeature: 'ask',
    productTaste: 'ask',
    dataOrSchemaMigration: 'ask',
    externalReleaseOrBilling: 'deny',
  }),
  'yolo-internal': Object.freeze({
    publicApiBreak: 'deny',
    dependencySwap: 'allow',
    dropFeature: 'deny',
    productTaste: 'deny',
    dataOrSchemaMigration: 'deny',
    externalReleaseOrBilling: 'deny',
  }),
});

export function resolveDoorPolicy({
  preset = 'pre-launch',
  policyFile = null,
  allow = [],
  ask = [],
  deny = [],
  approvedOnce = [],
} = {}) {
  const base = POLICY_PRESETS[preset];
  if (!base) {
    throw new Error(
      `Unknown policy preset "${preset}". Expected one of: ${Object.keys(POLICY_PRESETS).join(', ')}`
    );
  }

  const doors = { ...base };

  if (policyFile) {
    const raw = JSON.parse(readFileSync(policyFile, 'utf-8'));
    const overrideMap = raw.doors ?? raw;
    for (const [key, mode] of Object.entries(overrideMap)) {
      if (!DOOR_NAMES.includes(key)) {
        throw new Error(`Unknown door "${key}" in ${policyFile}.`);
      }
      if (!DOOR_MODES.includes(mode)) {
        throw new Error(
          `Invalid mode "${mode}" for door "${key}" in ${policyFile}.`
        );
      }
      doors[key] = mode;
    }
  }

  const applyList = (list, mode) => {
    for (const rawItem of list) {
      for (const door of String(rawItem)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)) {
        if (!DOOR_NAMES.includes(door)) {
          throw new Error(
            `Unknown door "${door}". Valid doors: ${DOOR_NAMES.join(', ')}`
          );
        }
        doors[door] = mode;
      }
    }
  };

  applyList(allow, 'allow');
  applyList(ask, 'ask');
  applyList(deny, 'deny');
  // One-shot approvals can only lift an `ask` door, never override an explicit `deny`.
  for (const rawItem of approvedOnce) {
    for (const door of String(rawItem)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)) {
      if (!DOOR_NAMES.includes(door)) {
        throw new Error(
          `Unknown door "${door}". Valid doors: ${DOOR_NAMES.join(', ')}`
        );
      }
      if (doors[door] === 'ask') {
        doors[door] = 'allow';
      }
    }
  }

  // Autonomous loops never authorize external releases, billing/Stripe flips,
  // or production deploys regardless of flags.
  doors.externalReleaseOrBilling = 'deny';

  return Object.freeze(doors);
}

/**
 * Code-level door enforcement so the Founder LLM can never bypass configured
 * one-way-door boundaries. Returns `{ allowed, blockedByDeny, needsHumanAsk }`.
 */
export function enforceDoorPolicy(doors, crossedDoors = []) {
  const normalized = [...new Set(crossedDoors)].filter(
    (d) => d && d !== 'internalOnly'
  );
  const blockedByDeny = [];
  const needsHumanAsk = [];

  for (const door of normalized) {
    const mode = doors[door] ?? 'ask';
    if (mode === 'deny') blockedByDeny.push(door);
    else if (mode === 'ask') needsHumanAsk.push(door);
  }

  return {
    allowed: blockedByDeny.length === 0 && needsHumanAsk.length === 0,
    blockedByDeny,
    needsHumanAsk,
    crossedExternalDoors: normalized,
  };
}

/**
 * Apply code-level door policy to a Founder verdict object, returning the
 * enforced verdict plus policy metadata. Shared by both the CLI loop and T3
 * Coordinator threads.
 */
export function applyDoorGateToVerdict(doors, verdict) {
  if (!verdict) {
    return {
      allowed: true,
      blockedByDeny: [],
      needsHumanAsk: [],
      verdict,
    };
  }

  const check = enforceDoorPolicy(doors, verdict.crossedDoors ?? []);
  if (
    check.blockedByDeny.length > 0 &&
    (verdict.action === 'execute' ||
      verdict.action === 'escalate_human' ||
      verdict.action === 'revert_and_rethink')
  ) {
    return {
      ...check,
      verdict: {
        ...verdict,
        action: 'reject_dig_deeper',
        founderMessage: `Drop that cut, it crosses something off-limits (${check.blockedByDeny.join(', ')}). Give me the single boldest architectural deletion we can do inside our current boundaries.`,
      },
    };
  }

  if (verdict.action !== 'execute') {
    return {
      allowed: true,
      blockedByDeny: [],
      needsHumanAsk:
        verdict.action === 'escalate_human' ? check.needsHumanAsk : [],
      verdict,
    };
  }

  if (check.needsHumanAsk.length > 0) {
    return {
      ...check,
      verdict: {
        ...verdict,
        action: 'escalate_human',
        crossedDoors: check.needsHumanAsk,
        humanDecisionSummary:
          verdict.humanDecisionSummary ||
          `Cut "${verdict.chosenCutTitle ?? 'unnamed'}" crosses: ${check.needsHumanAsk.join(', ')}.\n\nReasoning: ${verdict.reasoning ?? ''}`,
      },
    };
  }

  return { ...check, verdict };
}

export function formatDoorPolicyTable(doors) {
  return DOOR_NAMES.map((door) => `- ${door}: ${doors[door]}`).join('\n');
}

export function inferImpactLevel(doors = []) {
  const set = new Set(doors);
  if (set.has('dropFeature') || set.has('productTaste')) return 5;
  if (set.has('dataOrSchemaMigration')) return 4;
  if (set.has('publicApiBreak')) return 3;
  if (set.has('dependencySwap')) return 2;
  return 1;
}

export function summarizeScoreImpact(raw, maxChars = 200) {
  const text = String(raw ?? '').trim();
  if (
    !text ||
    text.startsWith('(no ') ||
    text.startsWith('(attaching ') ||
    text === '__DEFERRED_BASELINE_SCORE__'
  ) {
    return '';
  }

  const clip = (value) => {
    const clean = String(value).replace(/\s+/g, ' ').trim();
    return clean.length > maxChars
      ? `${clean.slice(0, maxChars - 3)}...`
      : clean;
  };

  if (text.startsWith('{') && text.endsWith('}')) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const scalars = Object.entries(parsed)
          .filter(
            ([, v]) =>
              v === null || ['string', 'number', 'boolean'].includes(typeof v)
          )
          .map(([k, v]) => `${k}=${v}`);
        if (scalars.length > 0) return clip(scalars.join(', '));
      }
    } catch {
      // Fall through to plain-text parsing when output is not strict JSON.
    }
  }

  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const headline = lines.find((line) =>
    /^(Totals|Summary|Score|Result|Impact):/i.test(line)
  );
  if (headline) return clip(headline);

  const meaningful = [...lines]
    .reverse()
    .find(
      (line) =>
        !/^={3,}/.test(line) &&
        !/^-{3,}/.test(line) &&
        !/^Artifacts:/i.test(line) &&
        !/^\[\.\.\.truncated/i.test(line)
    );
  return meaningful ? clip(meaningful) : '';
}

export function formatCutInboxEntry({
  round,
  title,
  commitSha,
  doors = [],
  level = null,
  summary,
  impact,
  auditVerdict = 'clean',
  runName = '',
}) {
  const shortSha = commitSha ? commitSha.slice(0, 10) : 'uncommitted';
  const rawLevel = level == null ? inferImpactLevel(doors) : Number(level);
  const clampedLevel = Math.min(5, Math.max(1, Math.round(rawLevel || 1)));
  const runPrefix = runName ? `[${runName}] ` : '';
  const externalDoors = doors.filter((d) => d && d !== 'internalOnly');
  const doorPart =
    externalDoors.length > 0
      ? `, ${externalDoors.map((d) => `\`${d}\``).join(', ')}`
      : '';
  const cleanSummary = String(summary || '(see commit diff)')
    .replace(/\s+/g, ' ')
    .trim();
  const lines = [
    `- **[${clampedLevel}/5] ${runPrefix}Round ${round}: ${title || 'Untitled cut'}** (\`${shortSha}\`${doorPart})`,
    `  - ${cleanSummary}`,
    `  - **Impact:** ${impact || '(pending measurement)'} | **Audit:** \`${auditVerdict}\``,
  ];
  return `${lines.join('\n')}\n\n`;
}

export function appendCutInbox(inboxPath, entry) {
  mkdirSync(dirname(inboxPath), { recursive: true });
  if (!existsSync(inboxPath)) {
    writeFileSync(
      inboxPath,
      '# Pandora Cut Inbox\n\nPost-hoc feed of every landed Pandora cut.\n\n'
    );
  }
  appendFileSync(inboxPath, formatCutInboxEntry(entry));
}

async function runCli(argv) {
  const sub = argv[0];
  const opts = {
    allow: [],
    approvedOnce: [],
    ask: [],
    auditVerdict: 'clean',
    ceiling: 900,
    commitSha: '',
    consumers: [],
    cwd: null,
    deny: [],
    doorsList: [],
    globalInbox: null,
    goal: '',
    impact: '',
    inbox: null,
    inputFile: null,
    interval: 15,
    level: null,
    mode: 'auto',
    modeSpecified: false,
    numstatFile: null,
    peers: [],
    policyFile: null,
    preset: 'pre-launch',
    project: null,
    round: '1',
    runName: '',
    scoreCmd: '',
    scoreFile: null,
    summary: '',
    threads: [],
    timeout: 10800,
    title: '',
    verdictFile: null,
    visionFile: null,
  };

  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      i += 1;
      return argv[i];
    };
    if (arg === '--preset') opts.preset = next();
    else if (arg === '--policy') opts.policyFile = next();
    else if (arg === '--allow') opts.allow.push(next());
    else if (arg === '--ask') opts.ask.push(next());
    else if (arg === '--deny') opts.deny.push(next());
    else if (arg === '--approve-door') opts.approvedOnce.push(next());
    else if (arg === '--verdict-file') opts.verdictFile = next();
    else if (arg === '--inbox') opts.inbox = next();
    else if (arg === '--global-inbox') opts.globalInbox = next();
    else if (arg === '--round') opts.round = next();
    else if (arg === '--title') opts.title = next();
    else if (arg === '--commit') opts.commitSha = next();
    else if (arg === '--doors') opts.doorsList.push(next());
    else if (arg === '--summary') opts.summary = next();
    else if (arg === '--impact') opts.impact = next();
    else if (arg === '--score-file') opts.scoreFile = next();
    else if (arg === '--level') opts.level = next();
    else if (arg === '--audit') opts.auditVerdict = next();
    else if (arg === '--repo') next();
    else if (arg === '--run-name') opts.runName = next();
    else if (arg === '--threads') opts.threads.push(next());
    else if (arg === '--interval') opts.interval = Number(next());
    else if (arg === '--timeout') opts.timeout = Number(next());
    else if (arg === '--mode') {
      opts.mode = next();
      opts.modeSpecified = true;
    }
    else if (arg === '--goal') opts.goal = next();
    else if (arg === '--score-cmd') opts.scoreCmd = next();
    else if (arg === '--peers') opts.peers.push(next());
    else if (arg === '--consumers') opts.consumers.push(next());
    else if (arg === '--input-file') opts.inputFile = next();
    else if (arg === '--numstat-file') opts.numstatFile = next();
    else if (arg === '--cwd') opts.cwd = next();
    else if (arg === '--ceiling') opts.ceiling = Number(next());
    else if (arg === '--project') opts.project = next();
    else if (arg === '--vision-file') opts.visionFile = next();
    else throw new Error(`Unknown option: ${arg}`);
  }

  if (sub === 'infer-mode') {
    const fileInput = opts.inputFile
      ? JSON.parse(readFileSync(opts.inputFile, 'utf-8'))
      : {};
    const res = inferPandoraMode({
      consumers:
        opts.consumers.length > 0 ? opts.consumers : fileInput.consumers,
      goal: opts.goal || fileInput.goal,
      measureCmd: fileInput.measureCmd,
      mode: opts.modeSpecified ? opts.mode : (fileInput.mode ?? opts.mode),
      peers: opts.peers.length > 0 ? opts.peers : fileInput.peers,
      scoreCmd: opts.scoreCmd || fileInput.scoreCmd,
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (sub === 'loc-delta') {
    const rawNumstat = opts.numstatFile
      ? readFileSync(opts.numstatFile, 'utf-8')
      : readFileSync(0, 'utf-8');
    const res = computeProdLocDelta(rawNumstat, {
      ceiling: opts.ceiling,
      cwd: opts.cwd,
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (sub === 'vision-digest') {
    if (!opts.project) {
      throw new Error('vision-digest requires --project <dir>');
    }
    const res = extractVisionDigest(opts.project, opts.visionFile);
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (sub === 'format-proposal') {
    if (!opts.inputFile) {
      throw new Error('format-proposal requires --input-file <json>');
    }
    const data = JSON.parse(readFileSync(opts.inputFile, 'utf-8'));
    console.log(JSON.stringify({ proposal: formatLaunchProposal(data) }, null, 2));
    return;
  }

  if (sub === 'wait-thread') {
    const ids = opts.threads
      .flatMap((s) => s.split(','))
      .map((s) => s.trim())
      .filter(Boolean);
    if (ids.length === 0) {
      throw new Error('wait-thread requires --threads <id1[,id2]>');
    }
    const result = await waitForThreads(ids, {
      intervalSec: opts.interval,
      timeoutSec: opts.timeout,
    });
    console.log(JSON.stringify(result, null, 2));
    if (result.timedOut) process.exit(124);
    return;
  }

  if (sub === 'log-cut') {
    if (!opts.inbox) throw new Error('log-cut requires --inbox <path>');
    const derivedImpact =
      !opts.impact && opts.scoreFile && existsSync(opts.scoreFile)
        ? summarizeScoreImpact(readFileSync(opts.scoreFile, 'utf-8'))
        : '';
    const entry = {
      auditVerdict: opts.auditVerdict,
      commitSha: opts.commitSha,
      doors: opts.doorsList
        .flatMap((s) => s.split(','))
        .map((s) => s.trim())
        .filter(Boolean),
      impact: opts.impact || derivedImpact,
      level: opts.level,
      round: opts.round,
      runName: opts.runName,
      summary: opts.summary,
      title: opts.title,
    };
    const card = formatCutInboxEntry(entry).trim();
    appendCutInbox(opts.inbox, entry);
    if (opts.globalInbox && resolve(opts.globalInbox) !== resolve(opts.inbox)) {
      appendCutInbox(opts.globalInbox, entry);
    }
    console.log(JSON.stringify({ card, logged: opts.inbox }, null, 2));
    return;
  }

  const doors = resolveDoorPolicy(opts);
  if (sub === 'resolve') {
    console.log(JSON.stringify({ doors }, null, 2));
    return;
  }

  if (sub === 'enforce') {
    if (!opts.verdictFile) {
      throw new Error('enforce requires --verdict-file <path>');
    }
    const raw = JSON.parse(readFileSync(opts.verdictFile, 'utf-8'));
    const verdict = raw.verdict ?? raw.output ?? raw;
    const gated = applyDoorGateToVerdict(doors, verdict);
    console.log(JSON.stringify(gated, null, 2));
    if (gated.verdict?.action === 'escalate_human') process.exit(2);
    return;
  }

  throw new Error(
    'Usage: node policy.mjs <resolve|enforce|log-cut|wait-thread|infer-mode|loc-delta|vision-digest|format-proposal> [options]'
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  runCli(process.argv.slice(2)).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
