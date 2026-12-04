#!/usr/bin/env node
// Mutation gap-checker and oracle calibration/reach helpers for check-audit.
// Mutates owned production files one surgical edit at a time, runs the oracle/invariant
// command, restores original bytes unconditionally, and reports surviving mutants (gaps).
// Usage:
//   oracle-gaps.mjs --files <a.ts,b.ts> --cmd "<command>" [--cwd <dir>] [--max-mutants 30] [--timeout-ms 60000] [--allow-dirty] [--strict] [--json]

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKIP_LINE_RE =
  /^\s*(?:$|\/\/|\/\*|\*|import\b|export\s+(?:type|interface)\b|type\s+\w+\s*=|interface\s+\w+|console\.)/u;

const MUTATION_RULES = [
  { kind: 'boundary-le-lt', re: /<=/u, replace: '<' },
  { kind: 'boundary-lt-le', re: /(?<![<=-])<(?![<=A-Za-z/])/u, replace: '<=' },
  { kind: 'boundary-ge-gt', re: />=/u, replace: '>' },
  { kind: 'boundary-gt-ge', re: /(?<![>=-])>(?![>=])/u, replace: '>=' },
  { kind: 'eq-strict', re: /===/u, replace: '!==' },
  { kind: 'neq-strict', re: /!==/u, replace: '===' },
  { kind: 'logic-and', re: /&&/u, replace: '||' },
  { kind: 'logic-or', re: /\|\|/u, replace: '&&' },
  { kind: 'bool-true', re: /\btrue\b/u, replace: 'false' },
  { kind: 'bool-false', re: /\bfalse\b/u, replace: 'true' },
  { kind: 'step-plus1', re: /\+\s*1\b/u, replace: '- 1' },
  { kind: 'step-minus1', re: /-\s*1\b/u, replace: '+ 1' },
];

export function assertCalibration(name, expectedLawId, runCorrupted) {
  let caught = null;
  try {
    runCorrupted();
  } catch (err) {
    caught = err;
  }
  if (!caught) {
    throw new Error(`Calibration "${name}" failed: corrupted observation was accepted (expected law "${expectedLawId}").`);
  }
  const msg = String(caught?.message ?? caught);
  if (expectedLawId && !msg.includes(expectedLawId)) {
    throw new Error(
      `Calibration "${name}" rejected with wrong failure: expected "${expectedLawId}", got "${msg.slice(0, 160)}".`,
    );
  }
}

export function assertReached(name, reached, detail = '') {
  if (!reached) {
    throw new Error(`Reach check "${name}" failed: history never entered target boundary state${detail ? ` (${detail})` : ''}.`);
  }
}

export function generateMutants(source, relPath) {
  const lines = String(source).split('\n');
  const mutants = [];
  let inBlockComment = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (inBlockComment) {
      if (line.includes('*/')) inBlockComment = false;
      continue;
    }
    if (/^\s*\/\*/u.test(line)) {
      if (!line.includes('*/')) inBlockComment = true;
      continue;
    }
    if (SKIP_LINE_RE.test(line)) continue;

    for (const rule of MUTATION_RULES) {
      const m = line.match(rule.re);
      if (!m || m.index == null) continue;
      // Avoid mutating inside string literals on simple key/message lines.
      const before = line.slice(0, m.index);
      const quoteCount = (before.match(/['"`]/gu) ?? []).length;
      if (quoteCount % 2 === 1) continue;

      const mutatedLine = `${before}${rule.replace}${line.slice(m.index + m[0].length)}`;
      if (mutatedLine === line) continue;
      mutants.push({
        file: relPath,
        line: i + 1,
        kind: rule.kind,
        original: line,
        mutated: mutatedLine,
      });
      break;
    }
  }
  return mutants;
}

function sampleEvenly(items, max) {
  if (max <= 0 || items.length <= max) return items;
  const step = items.length / max;
  const out = [];
  for (let i = 0; i < max; i++) {
    out.push(items[Math.floor(i * step)]);
  }
  return out;
}

function isFileDirty(cwd, relPath) {
  try {
    const out = execFileSync('git', ['status', '--porcelain', '--', relPath], {
      cwd,
      encoding: 'utf8',
    }).trim();
    return out.length > 0;
  } catch {
    return false;
  }
}

function runCommand(cmd, cwd, timeoutMs) {
  const started = Date.now();
  const res = spawnSync(cmd, {
    cwd,
    shell: true,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 10 * 1024 * 1024,
  });
  return {
    status: res.status,
    signal: res.signal,
    timedOut: res.error?.code === 'ETIMEDOUT',
    ms: Date.now() - started,
    output: `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim(),
  };
}

export function runOracleGaps({
  cwd = process.cwd(),
  files = [],
  cmd,
  maxMutants = 30,
  timeoutMs = 60_000,
  allowDirty = false,
}) {
  const root = path.resolve(cwd);
  const relFiles = [...new Set(files.map((f) => String(f).trim()).filter(Boolean))];
  if (relFiles.length === 0) throw new Error('oracle-gaps requires --files <csv>');
  if (!cmd) throw new Error('oracle-gaps requires --cmd "<command>"');

  const originals = new Map();
  for (const rel of relFiles) {
    const abs = path.resolve(root, rel);
    if (!existsSync(abs)) throw new Error(`File not found: ${rel}`);
    if (!allowDirty && isFileDirty(root, rel)) {
      throw new Error(`Refusing to mutate dirty file without --allow-dirty: ${rel}`);
    }
    originals.set(rel, { abs, content: readFileSync(abs, 'utf8') });
  }

  const baseline = runCommand(cmd, root, timeoutMs);
  if (baseline.timedOut || baseline.status !== 0) {
    throw new Error(
      `Baseline command failed before mutation (exit ${baseline.status ?? baseline.signal}):\n${baseline.output.slice(-600)}`,
    );
  }

  const allMutants = [];
  for (const [rel, { content }] of originals.entries()) {
    allMutants.push(...generateMutants(content, rel));
  }
  const selected = sampleEvenly(allMutants, maxMutants);

  let activeRestore = null;
  const onSignal = (sig) => {
    if (activeRestore) activeRestore();
    process.exit(sig === 'SIGINT' ? 130 : 143);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  const gaps = [];
  let killed = 0;
  let timeouts = 0;

  try {
    for (const mutant of selected) {
      const { abs, content } = originals.get(mutant.file);
      const lines = content.split('\n');
      lines[mutant.line - 1] = mutant.mutated;
      const restore = () => {
        writeFileSync(abs, content, 'utf8');
        activeRestore = null;
      };
      activeRestore = restore;
      try {
        writeFileSync(abs, lines.join('\n'), 'utf8');
        const res = runCommand(cmd, root, timeoutMs);
        if (res.timedOut) {
          timeouts += 1;
        } else if (res.status !== 0) {
          killed += 1;
        } else {
          gaps.push({
            ...mutant,
            ms: res.ms,
          });
        }
      } finally {
        restore();
      }
    }
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }

  const totalMutants = selected.length;
  const caught = killed + timeouts;
  const killRate = totalMutants > 0 ? Number(((caught / totalMutants) * 100).toFixed(1)) : 100;

  return {
    ok: gaps.length === 0,
    baselineMs: baseline.ms,
    scannedCandidates: allMutants.length,
    totalMutants,
    killed,
    timeouts,
    survived: gaps.length,
    killRate,
    gaps,
  };
}

function formatReport(res) {
  const lines = [
    `Oracle gap check: ${res.killed + res.timeouts}/${res.totalMutants} mutants killed (${res.killRate}%, baseline ${res.baselineMs}ms, timeouts ${res.timeouts}, survived ${res.survived})`,
  ];
  if (res.gaps.length > 0) {
    lines.push(
      '',
      'Surviving mutants (investigate each: missed history, unobserved driver, weak model/checker, or prove equivalent behavior; never silently waive):',
    );
    for (const g of res.gaps) {
      lines.push(`  - ${g.file}:${g.line} [${g.kind}]`);
      lines.push(`      - ${g.original.trim()}`);
      lines.push(`      + ${g.mutated.trim()}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

function parseFlags(args) {
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = args[i + 1];
      if (!next || next.startsWith('--')) flags[key] = true;
      else {
        flags[key] = next;
        i += 1;
      }
    }
  }
  return flags;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flags = parseFlags(process.argv.slice(2));
  const res = runOracleGaps({
    cwd: flags.cwd ?? process.cwd(),
    files: flags.files ? String(flags.files).split(',') : [],
    cmd: flags.cmd,
    maxMutants: flags['max-mutants'] ? Number(flags['max-mutants']) : 30,
    timeoutMs: flags['timeout-ms'] ? Number(flags['timeout-ms']) : 60_000,
    allowDirty: Boolean(flags['allow-dirty']),
  });
  process.stdout.write(flags.json ? `${JSON.stringify(res, null, 2)}\n` : formatReport(res));
  if (flags.strict && !res.ok) process.exit(1);
}
