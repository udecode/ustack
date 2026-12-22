import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  formatUnblindMarkdown,
  prepareRound,
  unblindVotes,
  validateSpec,
} from './arena.mjs';

function makeProfile(words, extra = '') {
  const base = Array.from({ length: words }, (_, i) => `fact${i}`).join(' ');
  return extra ? `${base} ${extra}` : base;
}

function makeBaseSpec(overrides = {}) {
  return {
    candidates: [
      {
        id: 'ours',
        leakTerms: ['acme.dev', '@acme/sdk'],
        name: 'AcmeKit',
        profile: makeProfile(30),
        sources: ['local commit 1234567'],
        subject: true,
      },
      {
        id: 'rival-a',
        leakTerms: ['globex.io'],
        name: 'Globex',
        profile: makeProfile(32),
        sources: ['https://globex.io/pricing'],
      },
      {
        id: 'rival-b',
        leakTerms: ['initech.dev'],
        name: 'Initech',
        profile: makeProfile(29),
        sources: ['https://initech.dev/docs'],
      },
    ],
    criteria: [
      { name: 'Adoption', weight: 50 },
      { name: 'Defensibility', weight: 50 },
    ],
    persona: 'Staff engineer evaluating SDKs',
    topic: 'SDK ergonomics',
    ...overrides,
  };
}

test('validateSpec rejects brand leaks in profile, context, and attachment names', () => {
  const spec = makeBaseSpec({
    context: 'Compare against globex.io defaults.',
  });
  spec.candidates[0].profile = makeProfile(28, 'uses @acme/sdk internally');
  spec.candidates[1].attachments = ['/tmp/shots/Initech-home.png'];

  const res = validateSpec(spec);
  assert.ok(res.errors.some((e) => e.includes('context') && e.includes('globex.io')));
  assert.ok(res.errors.some((e) => e.includes('candidate:ours:profile') && e.includes('@acme/sdk')));
  assert.ok(res.errors.some((e) => e.includes('candidate:rival-a:attachment') && e.includes('Initech')));
});

test('validateSpec enforces word-count parity and allows explicit override with warning', () => {
  const spec = makeBaseSpec();
  spec.candidates[0].profile = makeProfile(60);

  const strict = validateSpec(spec, { maxRatio: 1.35 });
  assert.ok(strict.errors.some((e) => e.includes('word-count asymmetry')));

  const relaxed = validateSpec(spec, { allowRatio: true, maxRatio: 1.35 });
  assert.equal(relaxed.errors.length, 0);
  assert.ok(relaxed.warnings.some((w) => w.includes('word-count asymmetry')));
});

test('validateSpec enforces artifactDelta on round > 1 and hard 3-round cap', () => {
  const spec = makeBaseSpec();
  const r2NoDelta = validateSpec(spec, { round: 2 });
  assert.ok(r2NoDelta.errors.some((e) => e.includes('artifactDelta')));

  const r2WithDelta = validateSpec(
    { ...spec, artifactDelta: 'Cut Pro quota and raised governed write credit cost 10x' },
    { round: 2 }
  );
  assert.equal(r2WithDelta.errors.length, 0);

  const r4 = validateSpec(
    { ...spec, artifactDelta: 'Another real change to API' },
    { round: 4 }
  );
  assert.ok(r4.errors.some((e) => e.includes('exceeds hard cap')));
});

test('prepareRound shuffles labels, avoids repeating subject label on round 2, and hides names from prompt', () => {
  const dir = mkdtempSync(join(tmpdir(), 'blind-arena-test-'));
  try {
    const specPath = join(dir, 'spec.json');
    const spec = makeBaseSpec();
    writeFileSync(specPath, JSON.stringify(spec, null, 2));

    const r1 = prepareRound({ inputPath: specPath, outDir: dir, round: 1, seed: 'fixed-seed-1' });
    assert.equal(r1.ok, true);
    const prompt1 = readFileSync(r1.promptPath, 'utf8');
    assert.ok(!prompt1.includes('AcmeKit'));
    assert.ok(!prompt1.includes('Globex'));
    assert.ok(!prompt1.includes('Initech'));

    const subjectLabelR1 = Object.entries(r1.keyData.mapping).find(([, v]) => v.subject)[0];

    writeFileSync(
      specPath,
      JSON.stringify({ ...spec, artifactDelta: 'Shipped unified zero-config API helper' }, null, 2)
    );
    const r2 = prepareRound({ inputPath: specPath, outDir: dir, round: 2, seed: 'fixed-seed-1' });
    assert.equal(r2.ok, true);
    const subjectLabelR2 = Object.entries(r2.keyData.mapping).find(([, v]) => v.subject)[0];
    assert.notEqual(subjectLabelR2, subjectLabelR1);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test('unblindVotes aggregates unanimous and split verdicts and flags non-clean-room judges', () => {
  const keyData = {
    mapping: {
      'Option A': { id: 'rival-a', name: 'Globex', subject: false },
      'Option B': { id: 'ours', name: 'AcmeKit', subject: true },
      'Option C': { id: 'rival-b', name: 'Initech', subject: false },
    },
    round: 2,
    topic: 'Pricing',
  };

  const votes = {
    judges: [
      {
        cleanRoom: true,
        judge: 'Opus',
        rankings: [
          { option: 'Option B', rank: 1, score: 8.6 },
          { option: 'Option A', rank: 2, score: 7.5 },
          { option: 'Option C', rank: 3, score: 6.0 },
        ],
        winnerFlaws: ['Tighten free tier cap'],
      },
      {
        cleanRoom: false,
        judge: 'Astra',
        rankings: [
          { option: 'Option B', rank: 1, score: 8.8 },
          { option: 'Option C', rank: 2, score: 7.8 },
          { option: 'Option A', rank: 3, score: 7.0 },
        ],
        winnerFlaws: ['Clarify overage pricing'],
      },
      {
        cleanRoom: true,
        judge: 'Neon',
        rankings: [
          { option: 'Option B', rank: 1, score: 8.4 },
          { option: 'Option A', rank: 2, score: 7.4 },
          { option: 'Option C', rank: 3, score: 6.2 },
        ],
        winnerFlaws: ['Cap attachment compute size'],
      },
    ],
  };

  const result = unblindVotes(keyData, votes);
  assert.equal(result.ok, true);
  assert.equal(result.winner.id, 'ours');
  assert.equal(result.consensus, 'unanimous (3/3)');
  assert.deepEqual(result.nonCleanRoom, ['Astra']);

  const md = formatUnblindMarkdown(result);
  assert.ok(md.includes('AcmeKit (Option B) - unanimous (3/3)'));
  assert.ok(md.includes('NON-CLEAN-ROOM WARNING'));
  assert.ok(md.includes('Tighten free tier cap'));
});
