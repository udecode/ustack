#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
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

export function loadInlineSchema(name) {
  const file = resolve(HERE, 'schemas', `${name}.schema.json`);
  const parsed = JSON.parse(readFileSync(file, 'utf-8'));
  delete parsed.$schema;
  return parsed;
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
  applyList(approvedOnce, 'allow');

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
  if (!verdict || verdict.action !== 'execute') {
    return {
      allowed: true,
      blockedByDeny: [],
      needsHumanAsk: [],
      verdict,
    };
  }

  const check = enforceDoorPolicy(doors, verdict.crossedDoors ?? []);
  if (check.blockedByDeny.length > 0) {
    return {
      ...check,
      verdict: {
        ...verdict,
        action: 'reject_dig_deeper',
        founderMessage: `Drop that cut, it crosses something off-limits (${check.blockedByDeny.join(', ')}). Give me the single boldest architectural deletion we can do inside our current boundaries.`,
      },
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

export function extractStructuredJson(cliOutput) {
  const trimmed = String(cliOutput ?? '').trim();
  if (!trimmed) {
    throw new Error('Empty output from t3 CLI.');
  }

  const parsed = JSON.parse(trimmed);
  const candidate =
    parsed.output ?? parsed.structuredOutput ?? parsed.result ?? parsed.data;

  if (candidate && typeof candidate === 'object') {
    return { meta: parsed, output: candidate };
  }
  if (typeof candidate === 'string') {
    return { meta: parsed, output: JSON.parse(candidate) };
  }

  const text =
    parsed.reply ??
    parsed.text ??
    parsed.message ??
    parsed.messages?.at?.(-1)?.text;
  if (typeof text === 'string') {
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const jsonText = (fenced ? fenced[1] : text).trim();
    return { meta: parsed, output: JSON.parse(jsonText) };
  }

  throw new Error(
    `Could not locate structured output in t3 JSON response keys: ${Object.keys(parsed).join(', ')}`
  );
}

export function extractPlainReply(cliOutput) {
  const trimmed = String(cliOutput ?? '').trim();
  if (!trimmed) return '';
  try {
    const parsed = JSON.parse(trimmed);
    const text =
      parsed.reply ??
      parsed.text ??
      parsed.message ??
      parsed.messages?.at?.(-1)?.text ??
      '';
    return String(text).trim();
  } catch {
    return trimmed;
  }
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

const AUDIT_VERDICT_RANK = Object.freeze({
  clean: 0,
  fix_required: 1,
  revert_required: 2,
});

export function mergeAuditReports(reports = []) {
  let verdict = 'clean';
  const hackFlags = new Set();
  const findings = [];
  const repairParts = [];
  const summaries = [];

  for (const raw of reports) {
    if (!raw) continue;
    const seat = raw.seat || raw.label || '';
    const audit = raw.audit ?? raw;
    if (
      (AUDIT_VERDICT_RANK[audit.verdict] ?? 0) >
      (AUDIT_VERDICT_RANK[verdict] ?? 0)
    ) {
      verdict = audit.verdict;
    }
    for (const flag of audit.hackFlags ?? []) hackFlags.add(flag);
    for (const f of audit.findings ?? []) {
      findings.push(seat ? { ...f, seat } : f);
    }
    if (audit.summary) {
      summaries.push(seat ? `[${seat}] ${audit.summary}` : audit.summary);
    }
    if (audit.verdict !== 'clean' && audit.repairMessage?.trim()) {
      repairParts.push(audit.repairMessage.trim());
    }
  }

  return {
    findings,
    hackFlags: [...hackFlags],
    repairMessage:
      verdict === 'clean'
        ? ''
        : repairParts.join('\n\n') ||
          'Fix the critical audit issues on the last commit and land the repair cleanly.',
    summary: summaries.join(' | '),
    verdict,
  };
}

async function runCli(argv) {
  const sub = argv[0];
  const opts = {
    allow: [],
    approvedOnce: [],
    ask: [],
    auditVerdict: 'clean',
    commitSha: '',
    deny: [],
    doorsList: [],
    files: [],
    globalInbox: null,
    impact: '',
    inbox: null,
    interval: 15,
    level: null,
    policyFile: null,
    preset: 'pre-launch',
    round: '1',
    runName: '',
    scoreFile: null,
    summary: '',
    threads: [],
    timeout: 10800,
    title: '',
    verdictFile: null,
  };

  if (sub === 'schema') {
    const name = argv[1];
    if (name !== 'verdict' && name !== 'audit') {
      throw new Error('Usage: node policy.mjs schema <verdict|audit>');
    }
    console.log(JSON.stringify(loadInlineSchema(name), null, 2));
    return;
  }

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
    else if (arg === '--files') opts.files.push(next());
    else if (arg === '--threads') opts.threads.push(next());
    else if (arg === '--interval') opts.interval = Number(next());
    else if (arg === '--timeout') opts.timeout = Number(next());
    else throw new Error(`Unknown option: ${arg}`);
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

  if (sub === 'merge-audits') {
    const paths = opts.files
      .flatMap((s) => s.split(','))
      .map((s) => s.trim())
      .filter(Boolean);
    if (paths.length === 0) {
      throw new Error('merge-audits requires --files a.json,b.json');
    }
    const reports = paths.map((p) => {
      const raw = JSON.parse(readFileSync(p, 'utf-8'));
      return { audit: raw.audit ?? raw.output ?? raw, seat: raw.seat ?? p };
    });
    console.log(JSON.stringify(mergeAuditReports(reports), null, 2));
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
    'Usage: node policy.mjs <resolve|enforce|log-cut|merge-audits|wait-thread|schema> [options]'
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
