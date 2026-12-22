#!/usr/bin/env node
// Deterministic harness for clean-room anonymized blind-arena rounds.
// Enforces brand-leak scanning, symmetric word-count parity, verified sources,
// non-repeating shuffled Option A..Z labels, mandatory round>1 artifactDelta,
// and sealed-key unblinding.

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const DEFAULT_MAX_RATIO = 1.35;
const DEFAULT_MIN_WORDS = 20;
const DEFAULT_MAX_ROUNDS = 3;

function fail(message) {
  console.error(`blind-arena error: ${message}`);
  process.exit(1);
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function buildLeakRegex(term) {
  const escaped = escapeRegExp(term.trim());
  const startsWord = /^\w/u.test(term.trim());
  const endsWord = /\w$/u.test(term.trim());
  const prefix = startsWord ? '\\b' : '';
  const suffix = endsWord ? '\\b' : '';
  return new RegExp(`${prefix}${escaped}${suffix}`, 'giu');
}

export function countWords(text) {
  return String(text ?? '')
    .trim()
    .split(/\s+/u)
    .filter(Boolean).length;
}

function seededFloat(seed, counter) {
  const digest = createHash('sha256')
    .update(`${seed}:${counter}`)
    .digest();
  return digest.readUInt32BE(0) / 0x1_0000_0000;
}

export function shuffleWithSeed(items, seed) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(seededFloat(seed, i) * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function optionLabel(index) {
  return `Option ${String.fromCharCode(65 + index)}`;
}

export function scanLeaks(spec) {
  const terms = [];
  for (const cand of spec.candidates) {
    const rawTerms = [cand.name, ...(cand.leakTerms ?? [])]
      .map((t) => String(t ?? '').trim())
      .filter((t) => t.length >= 2);
    for (const term of rawTerms) {
      terms.push({ ownerId: cand.id, regex: buildLeakRegex(term), term });
    }
  }

  const hits = [];
  const checkText = (location, text) => {
    if (!text) return;
    for (const entry of terms) {
      entry.regex.lastIndex = 0;
      const match = entry.regex.exec(text);
      if (match) {
        hits.push({
          location,
          matched: match[0],
          ownerId: entry.ownerId,
          term: entry.term,
        });
      }
    }
  };

  checkText('context', spec.context);
  checkText('question', spec.question);
  for (const cand of spec.candidates) {
    checkText(`candidate:${cand.id}:profile`, cand.profile);
    for (const att of cand.attachments ?? []) {
      checkText(`candidate:${cand.id}:attachment`, basename(String(att)));
    }
  }
  return hits;
}

export function validateSpec(
  spec,
  {
    allowRatio = false,
    forceRound = false,
    maxRatio = DEFAULT_MAX_RATIO,
    maxRounds = DEFAULT_MAX_ROUNDS,
    minWords = DEFAULT_MIN_WORDS,
    round = 1,
  } = {}
) {
  const errors = [];
  const warnings = [];

  if (!spec || typeof spec !== 'object') {
    return { errors: ['spec must be a JSON object'], stats: null, warnings };
  }
  if (!String(spec.topic ?? '').trim()) errors.push('missing spec.topic');
  if (!String(spec.persona ?? '').trim()) errors.push('missing spec.persona');
  if (!Array.isArray(spec.criteria) || spec.criteria.length < 2) {
    errors.push('spec.criteria must list at least 2 criteria');
  }
  if (
    !Array.isArray(spec.candidates) ||
    spec.candidates.length < 2 ||
    spec.candidates.length > 26
  ) {
    errors.push('spec.candidates must contain between 2 and 26 candidates');
    return { errors, stats: null, warnings };
  }
  if (!Number.isInteger(round) || round < 1) {
    errors.push(`round must be a positive integer (got ${round})`);
  }
  if (!forceRound && round > maxRounds) {
    errors.push(
      `round ${round} exceeds hard cap (${maxRounds}); escalate root architectural gaps instead of looping further`
    );
  }
  if (round > 1) {
    const delta = Array.isArray(spec.artifactDelta)
      ? spec.artifactDelta.map((x) => String(x).trim()).filter(Boolean).join('; ')
      : String(spec.artifactDelta ?? '').trim();
    if (delta.length < 15) {
      errors.push(
        `round ${round} requires a concrete spec.artifactDelta (>= 15 chars) describing real changes since round ${round - 1}`
      );
    }
  }

  const seenIds = new Set();
  const subjects = [];
  const wordCounts = [];

  for (const cand of spec.candidates) {
    if (!cand || typeof cand !== 'object') {
      errors.push('each candidate must be an object');
      continue;
    }
    if (!String(cand.id ?? '').trim()) errors.push('candidate missing id');
    if (seenIds.has(cand.id)) errors.push(`duplicate candidate id: ${cand.id}`);
    seenIds.add(cand.id);
    if (!String(cand.name ?? '').trim()) {
      errors.push(`candidate "${cand.id}" missing name`);
    }
    if (!Array.isArray(cand.sources) || cand.sources.length === 0) {
      errors.push(
        `candidate "${cand.id}" missing primary sources array (ground every dossier in verifiable external artifacts)`
      );
    }
    const words = countWords(cand.profile);
    if (words < minWords) {
      errors.push(
        `candidate "${cand.id}" profile has ${words} words (minimum ${minWords})`
      );
    }
    wordCounts.push({ id: cand.id, name: cand.name, words });
    if (cand.subject) subjects.push(cand.id);
  }

  if (subjects.length > 1) {
    errors.push(`at most one candidate may set subject: true (got ${subjects.join(', ')})`);
  }

  const leaks = scanLeaks(spec);
  for (const hit of leaks) {
    errors.push(
      `brand leak in ${hit.location}: matched "${hit.matched}" (from ${hit.ownerId} term "${hit.term}")`
    );
  }

  let stats = null;
  if (wordCounts.length >= 2) {
    const counts = wordCounts.map((c) => c.words);
    const min = Math.min(...counts);
    const max = Math.max(...counts);
    const ratio = min > 0 ? Number((max / min).toFixed(3)) : Infinity;
    stats = { max, min, ratio, wordCounts };
    if (ratio > maxRatio) {
      const detail = wordCounts.map((c) => `${c.id}=${c.words}w`).join(', ');
      const msg = `word-count asymmetry ${ratio}x exceeds ${maxRatio}x cap (${detail}); equalize candidate detail before judging`;
      if (allowRatio) {
        warnings.push(msg);
      } else {
        errors.push(msg);
      }
    }
  }

  return { errors, stats, warnings };
}

function formatCriteria(criteria) {
  return criteria
    .map((c, idx) => {
      if (typeof c === 'string') return `${idx + 1}. ${c}`;
      const weight =
        typeof c.weight === 'number' ? ` (${c.weight}%)` : '';
      return `${idx + 1}. **${c.name}**${weight}${c.detail ? `: ${c.detail}` : ''}`;
    })
    .join('\n');
}

function buildJudgePrompt(spec, assigned) {
  const lines = [
    `# Blind Evaluation: ${spec.topic}`,
    '',
    '## Clean-room instructions',
    '',
    `- **Persona:** ${spec.persona}`,
    '- **Strict isolation:** Read zero workspace files, run zero shell commands, and run zero web searches. Base every judgment strictly on the evidence below.',
    '- **Bias check:** If your runtime loaded any repository instructions or you suspect non-symmetric bias, report it in the first line of your reply and set `"cleanRoom": false` in your JSON block.',
    '- **No credit for adjectives:** Reward only concrete mechanics, verifiable specs, code ergonomics, or measured numbers.',
    '',
  ];

  if (spec.context) {
    lines.push('## Shared evaluation context', '', String(spec.context).trim(), '');
  }

  lines.push('## Criteria', '', formatCriteria(spec.criteria), '');

  if (spec.question) {
    lines.push('## Core question', '', String(spec.question).trim(), '');
  }

  lines.push('## Anonymized options', '');
  for (const entry of assigned) {
    lines.push(`### ${entry.label}`, '', String(entry.candidate.profile).trim(), '');
    if (Array.isArray(entry.candidate.attachments) && entry.candidate.attachments.length > 0) {
      lines.push(
        `Attachments: ${entry.candidate.attachments.map((a) => `\`${a}\``).join(', ')}`,
        ''
      );
    }
  }

  lines.push(
    '## Required response format',
    '',
    '1. **Weighted ranking table (1 to 10 per criterion, 10 = best):** Rank every option from #1 to last with weighted totals.',
    '2. **Why #1 beats #2 (and what would flip the ranking):** Concrete deltas, not generic praise.',
    '3. **Ruthless teardown of #1 and #2:** Top 3 concrete flaws on #1 (with exact fixes) and top 2 flaws on #2.',
    '4. **Machine-readable vote block (at the very end):**',
    '',
    '```json',
    '{',
    '  "cleanRoom": true,',
    '  "rankings": [',
    '    { "option": "Option A", "rank": 1, "score": 8.5 }',
    '  ],',
    '  "winnerFlaws": ["Concrete flaw 1 on #1", "Concrete flaw 2 on #1"]',
    '}',
    '```',
    ''
  );

  return lines.join('\n');
}

export function prepareRound({
  allowRatio = false,
  forceRound = false,
  inputPath,
  maxRatio = DEFAULT_MAX_RATIO,
  maxRounds = DEFAULT_MAX_ROUNDS,
  minWords = DEFAULT_MIN_WORDS,
  outDir,
  round = 1,
  seed,
}) {
  const spec = JSON.parse(readFileSync(inputPath, 'utf8'));
  const { errors, stats, warnings } = validateSpec(spec, {
    allowRatio,
    forceRound,
    maxRatio,
    maxRounds,
    minWords,
    round,
  });
  if (errors.length > 0) {
    return { errors, ok: false, warnings };
  }

  let priorSubjectLabel = null;
  const subjectCand = spec.candidates.find((c) => c.subject);
  if (round > 1 && subjectCand) {
    const priorKeyPath = join(outDir, `round-${round - 1}`, 'key.json');
    if (existsSync(priorKeyPath)) {
      const priorKey = JSON.parse(readFileSync(priorKeyPath, 'utf8'));
      for (const [label, info] of Object.entries(priorKey.mapping ?? {})) {
        if (info.id === subjectCand.id) {
          priorSubjectLabel = label;
          break;
        }
      }
    }
  }

  const baseSeed = seed || randomBytes(16).toString('hex');
  let activeSeed = baseSeed;
  let shuffled = shuffleWithSeed(spec.candidates, activeSeed);

  if (priorSubjectLabel && spec.candidates.length >= 2) {
    for (let attempt = 1; attempt <= 32; attempt += 1) {
      const subjectIdx = shuffled.findIndex((c) => c.id === subjectCand.id);
      if (optionLabel(subjectIdx) !== priorSubjectLabel) break;
      activeSeed = `${baseSeed}:reshuffle-${attempt}`;
      shuffled = shuffleWithSeed(spec.candidates, activeSeed);
    }
  }

  const assigned = shuffled.map((candidate, index) => ({
    candidate,
    label: optionLabel(index),
  }));

  const roundDir = join(outDir, `round-${round}`);
  mkdirSync(roundDir, { recursive: true });

  const promptPath = join(roundDir, 'prompt.md');
  const keyPath = join(roundDir, 'key.json');

  writeFileSync(promptPath, buildJudgePrompt(spec, assigned));

  const mapping = {};
  for (const entry of assigned) {
    mapping[entry.label] = {
      id: entry.candidate.id,
      name: entry.candidate.name,
      sources: entry.candidate.sources,
      subject: Boolean(entry.candidate.subject),
      words: countWords(entry.candidate.profile),
    };
  }

  const keyData = {
    artifactDelta: spec.artifactDelta ?? null,
    mapping,
    maxRatio,
    order: assigned.map((e) => e.label),
    priorSubjectLabel,
    ratio: stats?.ratio ?? 1,
    round,
    seed: activeSeed,
    subjectId: subjectCand?.id ?? null,
    topic: spec.topic,
    warnings,
  };
  writeFileSync(keyPath, `${JSON.stringify(keyData, null, 2)}\n`);

  return {
    keyData,
    keyPath,
    ok: true,
    promptPath,
    stats,
    warnings,
  };
}

export function unblindVotes(keyData, votesData) {
  const errors = [];
  const mapping = keyData?.mapping ?? {};
  const validOptions = new Set(Object.keys(mapping));
  const judges = votesData?.judges;

  if (!Array.isArray(judges) || judges.length === 0) {
    return { errors: ['votes.judges must be a non-empty array'], ok: false };
  }

  const perCandidate = new Map();
  for (const [label, info] of Object.entries(mapping)) {
    perCandidate.set(info.id, {
      firstPlaceVotes: 0,
      id: info.id,
      label,
      name: info.name,
      ranks: [],
      scores: [],
      subject: Boolean(info.subject),
    });
  }

  const judgeSummaries = [];
  for (const judgeEntry of judges) {
    const judgeName = String(judgeEntry.judge ?? '').trim() || 'unnamed-judge';
    if (!Array.isArray(judgeEntry.rankings) || judgeEntry.rankings.length === 0) {
      errors.push(`judge "${judgeName}" missing rankings array`);
      continue;
    }
    const seen = new Set();
    let winner = null;
    for (const item of judgeEntry.rankings) {
      if (!validOptions.has(item.option)) {
        errors.push(`judge "${judgeName}" referenced unknown option "${item.option}"`);
        continue;
      }
      if (seen.has(item.option)) {
        errors.push(`judge "${judgeName}" ranked "${item.option}" more than once`);
        continue;
      }
      seen.add(item.option);
      const info = mapping[item.option];
      const bucket = perCandidate.get(info.id);
      const rank = Number(item.rank);
      const score = Number(item.score);
      if (!Number.isFinite(rank) || rank < 1) {
        errors.push(`judge "${judgeName}" invalid rank for "${item.option}"`);
        continue;
      }
      bucket.ranks.push(rank);
      if (Number.isFinite(score)) bucket.scores.push(score);
      if (rank === 1) {
        bucket.firstPlaceVotes += 1;
        winner = { id: info.id, label: item.option, name: info.name, score };
      }
    }
    judgeSummaries.push({
      cleanRoom: judgeEntry.cleanRoom !== false,
      judge: judgeName,
      winner,
      winnerFlaws: judgeEntry.winnerFlaws ?? [],
    });
  }

  if (errors.length > 0) return { errors, ok: false };

  const standings = [...perCandidate.values()]
    .map((c) => {
      const meanRank =
        c.ranks.length > 0
          ? Number((c.ranks.reduce((a, b) => a + b, 0) / c.ranks.length).toFixed(2))
          : Infinity;
      const meanScore =
        c.scores.length > 0
          ? Number((c.scores.reduce((a, b) => a + b, 0) / c.scores.length).toFixed(2))
          : null;
      const minScore = c.scores.length > 0 ? Math.min(...c.scores) : null;
      const maxScore = c.scores.length > 0 ? Math.max(...c.scores) : null;
      return {
        firstPlaceVotes: c.firstPlaceVotes,
        id: c.id,
        label: c.label,
        maxScore,
        meanRank,
        meanScore,
        minScore,
        name: c.name,
        ranks: c.ranks,
        subject: c.subject,
      };
    })
    .sort((a, b) => {
      if (b.firstPlaceVotes !== a.firstPlaceVotes) {
        return b.firstPlaceVotes - a.firstPlaceVotes;
      }
      if (a.meanRank !== b.meanRank) return a.meanRank - b.meanRank;
      return (b.meanScore ?? -Infinity) - (a.meanScore ?? -Infinity);
    });

  const top = standings[0];
  const judgeCount = judges.length;
  const consensus =
    top.firstPlaceVotes === judgeCount
      ? `unanimous (${judgeCount}/${judgeCount})`
      : top.firstPlaceVotes > judgeCount / 2
        ? `majority (${top.firstPlaceVotes}/${judgeCount})`
        : `split (${top.firstPlaceVotes}/${judgeCount})`;

  const subject = standings.find((s) => s.subject) ?? null;
  const nonCleanRoom = judgeSummaries.filter((j) => !j.cleanRoom).map((j) => j.judge);

  return {
    consensus,
    judgeCount,
    judgeSummaries,
    nonCleanRoom,
    ok: true,
    round: keyData.round,
    standings,
    subject,
    topic: keyData.topic,
    winner: top,
  };
}

export function formatUnblindMarkdown(result) {
  const lines = [
    `## Blind Arena Round ${result.round}: ${result.topic}`,
    '',
    `**Winner:** ${result.winner.name} (${result.winner.label}) - ${result.consensus}`,
  ];
  if (result.subject) {
    const pos = result.standings.findIndex((s) => s.id === result.subject.id) + 1;
    lines.push(
      `**Subject (${result.subject.name}):** #${pos} (${result.subject.firstPlaceVotes}/${result.judgeCount} first-place votes, mean rank ${result.subject.meanRank}, mean score ${result.subject.meanScore ?? 'n/a'})`
    );
  }
  if (result.nonCleanRoom.length > 0) {
    lines.push(
      `**NON-CLEAN-ROOM WARNING:** Bias or repo context leak reported by ${result.nonCleanRoom.join(', ')}.`
    );
  }
  lines.push(
    '',
    '| Rank | Candidate | Blind Label | #1 Votes | Mean Rank | Mean Score | Score Range |',
    '| --- | --- | --- | --- | --- | --- | --- |'
  );
  result.standings.forEach((row, idx) => {
    const tag = row.subject ? `${row.name} (subject)` : row.name;
    const range =
      row.minScore !== null && row.maxScore !== null
        ? `${row.minScore} to ${row.maxScore}`
        : 'n/a';
    lines.push(
      `| ${idx + 1} | ${tag} | ${row.label} | ${row.firstPlaceVotes}/${result.judgeCount} | ${row.meanRank} | ${row.meanScore ?? 'n/a'} | ${range} |`
    );
  });
  lines.push('', '### Per-judge winners and top flaws', '');
  for (const j of result.judgeSummaries) {
    const winStr = j.winner
      ? `${j.winner.name} (${j.winner.label}, ${j.winner.score})`
      : 'none';
    lines.push(`- **${j.judge}** (${j.cleanRoom ? 'clean-room' : 'NON-CLEAN-ROOM'}): ${winStr}`);
    for (const flaw of j.winnerFlaws) {
      lines.push(`  - Flaw: ${flaw}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'prepare') {
    const { values } = parseArgs({
      args: rest,
      options: {
        'allow-ratio': { default: false, type: 'boolean' },
        'force-round': { default: false, type: 'boolean' },
        input: { type: 'string' },
        'max-ratio': { default: String(DEFAULT_MAX_RATIO), type: 'string' },
        'max-rounds': { default: String(DEFAULT_MAX_ROUNDS), type: 'string' },
        'min-words': { default: String(DEFAULT_MIN_WORDS), type: 'string' },
        out: { type: 'string' },
        round: { default: '1', type: 'string' },
        seed: { type: 'string' },
      },
      strict: true,
    });
    if (!values.input || !values.out) {
      fail('prepare requires --input <spec.json> and --out <run-dir>');
    }
    const res = prepareRound({
      allowRatio: values['allow-ratio'],
      forceRound: values['force-round'],
      inputPath: resolve(values.input),
      maxRatio: Number(values['max-ratio']),
      maxRounds: Number(values['max-rounds']),
      minWords: Number(values['min-words']),
      outDir: resolve(values.out),
      round: Number(values.round),
      seed: values.seed,
    });
    if (!res.ok) {
      for (const err of res.errors) console.error(`- ${err}`);
      process.exit(1);
    }
    for (const warn of res.warnings) console.warn(`warn: ${warn}`);
    console.log(
      `prepared round ${res.keyData.round}: prompt=${res.promptPath} key=${res.keyPath} ratio=${res.stats.ratio}x (min=${res.stats.min}w max=${res.stats.max}w)`
    );
    return;
  }

  if (cmd === 'unblind') {
    const { values } = parseArgs({
      args: rest,
      options: {
        json: { default: false, type: 'boolean' },
        key: { type: 'string' },
        votes: { type: 'string' },
      },
      strict: true,
    });
    if (!values.key || !values.votes) {
      fail('unblind requires --key <key.json> and --votes <votes.json>');
    }
    const keyData = JSON.parse(readFileSync(resolve(values.key), 'utf8'));
    const votesData = JSON.parse(readFileSync(resolve(values.votes), 'utf8'));
    const res = unblindVotes(keyData, votesData);
    if (!res.ok) {
      for (const err of res.errors) console.error(`- ${err}`);
      process.exit(1);
    }
    if (values.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      process.stdout.write(formatUnblindMarkdown(res));
    }
    return;
  }

  fail('usage: node arena.mjs <prepare|unblind> [options]');
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  main();
}
