import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

globalThis.T3 = {
  agent: Object.assign(() => {}, { try: () => {} }),
  step: () => {},
  tags: () => {},
  title: () => {},
  workflow: (_name, _cfg, fn) => fn,
};
globalThis.Schema = {
  Array: () => ({}),
  Boolean: {},
  Number: {},
  String: {},
  Struct: () => ({}),
  Union: () => ({}),
  Void: {},
  optional: () => ({}),
};
globalThis.Effect = {
  fn: (fn) => fn,
  sync: (fn) => fn,
  tryPromise: (fn) => fn,
};

const {
  evaluateGoalFailureStep,
  evaluateScoreStep,
  normalizeScoreDirection,
  parseScoreOutput,
  pruneCleanLandedWorktree,
} = await import('../workflows/loop.ts');

describe('loop hillclimb score parser and plateau detector', () => {
  it('parses SCORE= tags, JSON lines, and plain numeric tails while stripping ANSI', () => {
    assert.equal(parseScoreOutput('running bench...\n\x1b[32mSCORE=42.5\x1b[0m\n'), 42.5);
    assert.equal(parseScoreOutput('{"ok":true,"score":18.25}\n'), 18.25);
    assert.equal(parseScoreOutput('header\nmedian: 12.7 ms\n'), 12.7);
    assert.equal(parseScoreOutput('no numbers here'), null);
    assert.equal(normalizeScoreDirection('higher'), 'higher');
    assert.equal(normalizeScoreDirection('LOWER'), 'lower');
    assert.equal(normalizeScoreDirection(undefined), 'lower');
  });

  it('tracks improvements, regressions, targets, and plateau pivot triggers for lower-is-better', () => {
    let state = {
      baseline: 100,
      best: 100,
      last: 100,
      consecutiveFlatRounds: 0,
      direction: 'lower',
      minImprovementPct: 2,
      plateauRounds: 2,
      target: 50,
    };

    const r1 = evaluateScoreStep(state, 90);
    assert.equal(r1.improved, true);
    assert.equal(r1.targetMet, false);
    assert.equal(r1.plateauTriggered, false);
    assert.equal(r1.nextState.best, 90);
    assert.equal(r1.nextState.consecutiveFlatRounds, 0);
    state = r1.nextState;

    // 1% drop is below minImprovementPct=2 -> flat round 1
    const r2 = evaluateScoreStep(state, 89.1);
    assert.equal(r2.improved, false);
    assert.equal(r2.plateauTriggered, false);
    assert.equal(r2.nextState.consecutiveFlatRounds, 1);
    state = r2.nextState;

    // Regression -> flat round 2 -> triggers plateau pivot
    const r3 = evaluateScoreStep(state, 95);
    assert.equal(r3.improved, false);
    assert.equal(r3.plateauTriggered, true);
    assert.equal(r3.nextState.best, 90);
    state = { ...r3.nextState, consecutiveFlatRounds: 0 };

    // Big cut clears target
    const r4 = evaluateScoreStep(state, 45);
    assert.equal(r4.improved, true);
    assert.equal(r4.targetMet, true);
    assert.equal(r4.plateauTriggered, false);
  });

  it('supports higher-is-better direction', () => {
    const base = {
      baseline: 50,
      best: 50,
      last: 50,
      consecutiveFlatRounds: 0,
      direction: 'higher',
      minImprovementPct: 0,
      plateauRounds: 2,
      target: 80,
    };
    const r1 = evaluateScoreStep(base, 85);
    assert.equal(r1.improved, true);
    assert.equal(r1.targetMet, true);
    assert.equal(r1.nextState.best, 85);
  });

  it('triggers Wall-Hit Rescue Scout once per consecutive goalCmd failure streak and resets on pass', () => {
    let state = { consecutiveFailures: 0, rescueUsedForStreak: false, threshold: 2 };

    const f1 = evaluateGoalFailureStep(state, false);
    assert.equal(f1.rescueTriggered, false);
    assert.equal(f1.nextState.consecutiveFailures, 1);
    state = f1.nextState;

    const f2 = evaluateGoalFailureStep(state, false);
    assert.equal(f2.rescueTriggered, true);
    assert.equal(f2.nextState.rescueUsedForStreak, true);
    state = f2.nextState;

    // Third straight failure on same wall must NOT trigger another rescue loop
    const f3 = evaluateGoalFailureStep(state, false);
    assert.equal(f3.rescueTriggered, false);
    assert.equal(f3.nextState.consecutiveFailures, 3);
    state = f3.nextState;

    // Pass clears streak so a future distinct wall can trigger one rescue
    const ok = evaluateGoalFailureStep(state, true);
    assert.equal(ok.rescueTriggered, false);
    assert.deepEqual(ok.nextState, {
      consecutiveFailures: 0,
      rescueUsedForStreak: false,
      threshold: 2,
    });
  });
});

describe('loop pruneCleanLandedWorktree', () => {
  it('refuses dirty or unlanded worktrees and prunes clean merged ones', async () => {
    const root = mkdtempSync(join(tmpdir(), 'loop-prune-'));
    try {
      const repo = join(root, 'repo');
      const wt = join(root, 'wt-feat');
      execFileSync('git', ['init', '-b', 'main', repo]);
      execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@example.com']);
      execFileSync('git', ['-C', repo, 'config', 'user.name', 'Test']);
      writeFileSync(join(repo, 'a.txt'), 'v1\n');
      execFileSync('git', ['-C', repo, 'add', '.']);
      execFileSync('git', ['-C', repo, 'commit', '-m', 'init']);
      execFileSync('git', ['-C', repo, 'worktree', 'add', '-b', 'loop/feat', wt, 'main']);

      // Unlanded commit on worktree -> refuse
      writeFileSync(join(wt, 'a.txt'), 'v2\n');
      execFileSync('git', ['-C', wt, 'add', '.']);
      execFileSync('git', ['-C', wt, 'commit', '-m', 'feat']);
      const unlanded = await pruneCleanLandedWorktree({
        projectRoot: repo,
        worktreePath: wt,
        baseRef: 'main',
        branch: 'loop/feat',
      });
      assert.deepEqual(unlanded, { pruned: false, reason: 'unlanded' });
      assert.equal(existsSync(wt), true);

      // Merge into main, then dirty worktree -> refuse
      execFileSync('git', ['-C', repo, 'merge', '--ff-only', 'loop/feat']);
      writeFileSync(join(wt, 'dirty.txt'), 'tmp\n');
      const dirty = await pruneCleanLandedWorktree({
        projectRoot: repo,
        worktreePath: wt,
        baseRef: 'main',
        branch: 'loop/feat',
      });
      assert.deepEqual(dirty, { pruned: false, reason: 'dirty-worktree' });
      assert.equal(existsSync(wt), true);

      // Clean and merged -> prunes cleanly
      rmSync(join(wt, 'dirty.txt'));
      const pruned = await pruneCleanLandedWorktree({
        projectRoot: repo,
        worktreePath: wt,
        baseRef: 'main',
        branch: 'loop/feat',
      });
      assert.deepEqual(pruned, { pruned: true, reason: 'pruned' });
      assert.equal(existsSync(wt), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
