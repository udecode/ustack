import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { age, ageTree, fixture, git, pstackFixture, realLsof } from './scan-test-support.mjs';
import { runFacts, runFolders } from './scan-runs.mjs';
import { deleteSafe, scan } from './scan.mjs';

test('run folders strip after 1 day and expire after 3 unless cited; loose files, stale ledgers, CEO refs, and budget eviction behave safely; ignored .tmp expires safely while keeping unpushed/stashed/broken clones', () => {
  const f = pstackFixture();
  const runs = join(f.main, 'docs', 'plans', 'artifacts');
  const mkRun = (name, days) => {
    mkdirSync(join(runs, name, 'export', 'node_modules', 'dep'), { recursive: true });
    mkdirSync(join(runs, name, 'export', '.next', 'cache'), { recursive: true });
    writeFileSync(join(runs, name, 'proof.log'), 'exit 0\n');
    writeFileSync(join(runs, name, 'export', 'node_modules', 'dep', 'index.js'), '\n');
    ageTree(join(runs, name), days);
    return join(runs, name);
  };
  const [old, cited, active, stale, quiet, fresh] = [mkRun('old', 4), mkRun('cited', 4), mkRun('active', 4), mkRun('stale', 4), mkRun('quiet', 2), mkRun('fresh', 0)];
  mkdirSync(join(old, 'readonly-dir'), { recursive: true });
  writeFileSync(join(old, 'readonly-dir', 'locked.txt'), 'x\n');
  ageTree(join(old, 'readonly-dir'), 4);
  chmodSync(join(old, 'readonly-dir'), 0o555);
  const ceoCited = mkRun('ceo-cited', 4);
  const archivedCited = mkRun('archived-cited', 4);
  const looseOld = join(runs, 'stale-export.html');
  const looseFresh = join(runs, 'fresh-export.html');
  const archivedTsv = join(runs, 'suggested-tasks-archive-2026-11-27.decisions.tsv');
  writeFileSync(looseOld, '<html>old</html>\n');
  writeFileSync(looseFresh, '<html>new</html>\n');
  writeFileSync(archivedTsv, 'chip\tt1\tproof: docs/plans/artifacts/archived-cited/proof.log\t\toffered\n');
  age(looseOld, 4);
  age(archivedTsv, 10);
  writeFileSync(join(runs, 'suggested-tasks.decisions.tsv'), 'chip\tt1\tproof: docs/plans/artifacts/cited/proof.log\t\toffered\n');
  writeFileSync(join(f.main, 'docs', 'plans', 'active.decisions.tsv'), 'build\tx\ty\tproof: docs/plans/artifacts/active/proof.log\tpartial\n');
  writeFileSync(join(f.main, 'docs', 'plans', 'stale.decisions.tsv'), 'build\tx\ty\tproof: docs/plans/artifacts/stale/proof.log\tpartial\n');
  age(join(f.main, 'docs', 'plans', 'stale.decisions.tsv'), 10);
  writeFileSync(
    join(f.main, '.git', 'ceo-queue.json'),
    JSON.stringify({
      cards: [{ id: 'open-card', proof: 'docs/plans/artifacts/ceo-cited/proof.log', status: 'ready' }],
      inbox: [{ id: 'done-bet', proof: 'docs/plans/artifacts/old/proof.log', status: 'resolved' }],
    })
  );

  const runMap = () =>
    Object.fromEntries(
      scan({ repo: f.main, sessions: f.sessions, sizes: false })
        .items.filter((i) => i.kind === 'run')
        .map((i) => [i.path, `${i.verdict} ${i.action ?? ''}`.trim()])
    );
  assert.deepEqual(runMap(), {
    [old]: 'safe expire',
    [stale]: 'safe expire',
    [archivedCited]: 'safe expire',
    [looseOld]: 'safe expire',
    [archivedTsv]: 'safe expire',
    [cited]: 'safe strip',
    [active]: 'safe strip',
    [ceoCited]: 'safe strip',
    [quiet]: 'safe strip',
    [fresh]: 'keep',
  });
  deleteSafe({ repo: f.main, sessions: f.sessions });
  assert.ok(!existsSync(old) && !existsSync(archivedCited) && !existsSync(looseOld) && !existsSync(archivedTsv));
  assert.ok(existsSync(join(fresh, 'export', 'node_modules')) && existsSync(join(runs, 'suggested-tasks.decisions.tsv')) && existsSync(looseFresh));
  for (const k of [cited, active, ceoCited, quiet]) {
    assert.ok(existsSync(join(k, 'proof.log')) && !existsSync(join(k, 'export', 'node_modules')) && !existsSync(join(k, 'export', '.next')));
  }

  // Budget-based LRU eviction expires oldest quiet >=24h uncited folders while preserving <24h and cited runs.
  const fb = pstackFixture();
  const bRuns = join(fb.main, 'docs', 'plans', 'artifacts');
  const mkBlob = (name, days, size) => {
    const dir = join(bRuns, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'blob.bin'), 'x'.repeat(size));
    ageTree(dir, days);
    return dir;
  };
  const bOlder = mkBlob('older-quiet', 2, 700);
  const bNewer = mkBlob('newer-quiet', 1.2, 700);
  const bFresh = mkBlob('fresh-big', 0.2, 700);
  const bMap = Object.fromEntries(
    scan({ artifactBudgetBytes: 1200, artifactBudgetTargetBytes: 1000, repo: fb.main, sessions: fb.sessions, sizes: false })
      .items.filter((i) => i.kind === 'run')
      .map((i) => [i.path, `${i.verdict} ${i.action ?? ''}`.trim()])
  );
  assert.deepEqual(bMap, { [bOlder]: 'safe expire', [bNewer]: 'safe expire' });
  deleteSafe({ artifactBudgetBytes: 1200, artifactBudgetTargetBytes: 1000, repo: fb.main, sessions: fb.sessions });
  assert.ok(!existsSync(bOlder) && !existsSync(bNewer) && existsSync(bFresh));

  // .tmp scratch copies
  const t = fixture();
  const tmp = join(t.main, '.tmp');
  const mkCommit = (repo, name) => {
    writeFileSync(join(repo, name), `${name}\n`);
    git(repo, 'add', name);
    git(repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', name);
  };
  mkdirSync(join(tmp, 'copy', 'node_modules', 'dep'), { recursive: true });
  writeFileSync(join(tmp, 'copy', 'result.json'), '{}\n');
  git(tmp, 'clone', '-q', t.main, 'synced');
  writeFileSync(join(tmp, 'synced', 'a.txt'), 'edited\n');
  git(tmp, 'clone', '-q', t.main, 'ahead');
  mkCommit(join(tmp, 'ahead'), 'b.txt');
  git(tmp, 'clone', '-q', t.main, 'stashed');
  writeFileSync(join(tmp, 'stashed', 'a.txt'), 'shelved\n');
  git(join(tmp, 'stashed'), '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'stash', '-q');
  mkdirSync(join(tmp, 'scratch'));
  git(join(tmp, 'scratch'), 'init', '-q');
  mkCommit(join(tmp, 'scratch'), 'c.txt');
  mkdirSync(join(tmp, 'unborn'));
  git(join(tmp, 'unborn'), 'init', '-q');
  writeFileSync(join(tmp, 'unborn', 'd.txt'), 'draft\n');
  git(t.main, 'worktree', 'add', '-q', '--detach', join(tmp, 'dropped'));
  rmSync(readFileSync(join(tmp, 'dropped', '.git'), 'utf8').replace('gitdir: ', '').trim(), { recursive: true });
  ageTree(tmp, 10);

  const tmpMap = () =>
    Object.fromEntries(
      scan({ repo: t.main, sessions: t.sessions, sizes: false })
        .items.filter((i) => i.kind === 'run')
        .map((i) => [i.path, `${i.verdict} ${i.action ?? ''}`.trim()])
    );
  assert.deepEqual(tmpMap(), {}, 'unignored .tmp left alone');
  writeFileSync(join(t.main, '.git', 'info', 'exclude'), '.tmp/\n');
  assert.deepEqual(tmpMap(), {
    [join(tmp, 'copy')]: 'safe expire',
    [join(tmp, 'synced')]: 'safe expire',
    [join(tmp, 'ahead')]: 'ask',
    [join(tmp, 'stashed')]: 'ask',
    [join(tmp, 'scratch')]: 'ask',
    [join(tmp, 'unborn')]: 'safe expire',
    [join(tmp, 'dropped')]: 'ask',
  });
  const { removed } = deleteSafe({ repo: t.main, sessions: t.sessions });
  assert.match(readFileSync(removed.find((i) => i.path === join(tmp, 'synced')).patches[0], 'utf8'), /^\+edited$/mu);
  assert.match(readFileSync(removed.find((i) => i.path === join(tmp, 'unborn')).patches[0], 'utf8'), /^\+draft$/mu);
  assert.ok(existsSync(join(tmp, 'ahead', 'b.txt')) && existsSync(join(tmp, 'scratch', 'c.txt')) && existsSync(join(tmp, 'dropped', 'a.txt')));
});

test('dated run containers (local-ci/YYYY-MM-DD) expire old uncited days while preserving fresh, cited, active-red, state-held, process-held, and loose sibling files', async (t) => {
  const f = pstackFixture();
  const runs = join(f.main, 'docs', 'plans', 'artifacts');
  const localCi = join(runs, 'local-ci');
  const ciStateDir = join(f.main, '.git', 'plate-local-ci');
  mkdirSync(localCi, { recursive: true });
  mkdirSync(ciStateDir, { recursive: true });

  const mkDay = (day, daysOld, { withBuild = false } = {}) => {
    const dir = join(localCi, day);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${day}T1200-abc-ci.log`), 'log\n');
    if (withBuild) {
      mkdirSync(join(dir, '.next', 'cache'), { recursive: true });
      writeFileSync(join(dir, '.next', 'cache', 'x'), '1\n');
    }
    ageTree(dir, daysOld);
    return dir;
  };

  const oldUncited = mkDay('2026-11-16', 10);
  const oldClearedRed = mkDay('2026-11-17', 10);
  const oldCited = mkDay('2026-11-18', 10);
  const oldActiveRed = mkDay('2026-11-19', 10);
  const oldDeployRed = mkDay('2026-11-20', 10);
  const oldPerfRed = mkDay('2026-11-23', 10);
  const oldStateHeld = mkDay('2026-11-21', 10);
  const oldProcessHeld = mkDay('2026-11-22', 10);
  const quietWithinWindow = mkDay('2026-12-06', 1.5);
  const expiredAfterTwoDays = mkDay('2026-12-05', 3);
  const freshLogOnly = mkDay('2026-12-07', 0);
  const freshWithBuild = mkDay('2026-12-08', 0, { withBuild: true });

  const looseFile = join(localCi, 'auto-resume-verdicts.json');
  writeFileSync(looseFile, '{"ok":true}\n');
  age(looseFile, 10);

  // Normal non-dated run folder beside local-ci retains exact existing behavior.
  const normalOld = join(runs, 'normal-old');
  mkdirSync(normalOld, { recursive: true });
  writeFileSync(join(normalOld, 'proof.log'), 'done\n');
  ageTree(normalOld, 10);

  writeFileSync(join(runs, 'suggested-tasks.decisions.tsv'), `chip\tt1\tLog: ${oldCited}/2026-11-18T1200-abc-ci.log\t\toffered\n`);
  writeFileSync(
    join(ciStateDir, 'state.json'),
    JSON.stringify({
      fullDay: '2026-11-21',
      lastRun: '2026-12-08T1200-abc-ci',
      lastRunAt: '2026-12-08T12:00:00.000Z',
      passed: {},
    })
  );
  const events = [
    { at: '2026-11-17T12:00:00.000Z', kind: 'red', log: `${oldClearedRed}/2026-11-17T1200-abc-ci.log`, step: 'lint' },
    { at: '2026-11-17T13:00:00.000Z', kind: 'passed', step: 'lint' },
    { at: '2026-11-20T12:00:00.000Z', kind: 'red', log: `${oldDeployRed}/2026-11-20T1200-abc-ci.log`, step: 'deploy-potion' },
    { at: '2026-11-23T12:00:00.000Z', kind: 'red', log: `${oldPerfRed}/2026-11-23T1200-abc-ci.log`, step: 'cross-editor-perf-gate' },
    { at: '2026-11-20T13:00:00.000Z', kind: 'green', log: `${freshLogOnly}/2026-12-07T1200-abc-ci.log` },
    { at: '2026-11-19T12:00:00.000Z', kind: 'red', log: `${oldActiveRed}/2026-11-19T1200-abc-ci.log`, step: 'test' },
  ];
  writeFileSync(join(ciStateDir, 'events.jsonl'), `${events.map((ev) => JSON.stringify(ev)).join('\n')}\n`);

  const proc = spawn('tail', ['-f', '/dev/null'], { cwd: oldProcessHeld, stdio: 'ignore' });
  realLsof(t, proc.pid);
  await new Promise((done) => setTimeout(done, 200));

  try {
    const runMap = () =>
      Object.fromEntries(
        scan({ repo: f.main, sessions: f.sessions, sizes: false })
          .items.filter((i) => i.kind === 'run')
          .map((i) => [i.path, `${i.verdict} ${i.action ?? ''}`.trim()])
      );

    assert.deepEqual(runMap(), {
      [expiredAfterTwoDays]: 'safe expire',
      [freshWithBuild]: 'keep',
      [normalOld]: 'safe expire',
      [oldClearedRed]: 'safe expire',
      [oldProcessHeld]: 'keep',
      [oldUncited]: 'safe expire',
    });

    // Corrupt state.json fails closed for all local-ci dated dirs without affecting normal runs.
    const goodState = readFileSync(join(ciStateDir, 'state.json'), 'utf8');
    writeFileSync(join(ciStateDir, 'state.json'), '{corrupt');
    assert.deepEqual(runMap(), { [freshWithBuild]: 'keep', [normalOld]: 'safe expire' });
    writeFileSync(join(ciStateDir, 'state.json'), goodState);

    // Unsearchable plate-local-ci directory (0o400 / 0o000) fails closed instead of treating files as missing.
    for (const mode of [0o400, 0o000]) {
      chmodSync(ciStateDir, mode);
      try {
        assert.deepEqual(runMap(), { [freshWithBuild]: 'keep', [normalOld]: 'safe expire' });
      } finally {
        chmodSync(ciStateDir, 0o755);
      }
    }

    deleteSafe({ repo: f.main, sessions: f.sessions });
    assert.ok(!existsSync(oldUncited), 'old uncited local-ci day removed');
    assert.ok(!existsSync(oldClearedRed), 'old local-ci day with cleared red removed');
    assert.ok(!existsSync(expiredAfterTwoDays), 'local-ci day older than 2 days removed');
    assert.ok(!existsSync(normalOld), 'normal old non-dated run folder removed');
    for (const kept of [
      oldCited,
      oldActiveRed,
      oldDeployRed,
      oldPerfRed,
      oldStateHeld,
      oldProcessHeld,
      quietWithinWindow,
      freshLogOnly,
      freshWithBuild,
      looseFile,
    ]) {
      assert.ok(existsSync(kept), `expected ${kept} to be preserved`);
    }
  } finally {
    proc.kill();
  }

  // Container named local-ci with no dated children never expires loose sibling files.
  const fEmpty = pstackFixture();
  const emptyLocalCi = join(fEmpty.main, 'docs', 'plans', 'artifacts', 'local-ci');
  mkdirSync(emptyLocalCi, { recursive: true });
  const onlyLoose = join(emptyLocalCi, 'auto-resume-verdicts.json');
  writeFileSync(onlyLoose, '{}\n');
  ageTree(emptyLocalCi, 10);
  assert.deepEqual(
    scan({ repo: fEmpty.main, sessions: fEmpty.sessions, sizes: false }).items.filter((i) => i.kind === 'run'),
    []
  );
  deleteSafe({ repo: fEmpty.main, sessions: fEmpty.sessions });
  assert.ok(existsSync(onlyLoose));
});

test('artifact retention spans kept worktrees, expands ISO-timestamped run containers, and ignores self-citing cleanup CEO cards', () => {
  const f = pstackFixture();
  const mainRuns = join(f.main, 'docs', 'plans', 'artifacts');
  const wtRuns = join(f.open, 'docs', 'plans', 'artifacts');
  const mkBlob = (base, rel, days, size = 100) => {
    const dir = join(base, rel);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'blob.bin'), 'x'.repeat(size));
    ageTree(dir, days);
    return dir;
  };

  // Tracked artifact roots in either main or the kept worktree stay untouched.
  const trackedDir = join(wtRuns, 'tracked-root');
  mkdirSync(trackedDir, { recursive: true });
  writeFileSync(join(trackedDir, 'note.md'), 'tracked\n');
  git(f.open, 'add', '-f', 'docs/plans/artifacts/tracked-root/note.md');
  ageTree(trackedDir, 10);
  const mainTrackedInMain = join(mainRuns, 'main-tracked-root');
  const mainTrackedInWt = join(wtRuns, 'main-tracked-root');
  mkdirSync(mainTrackedInMain, { recursive: true });
  mkdirSync(mainTrackedInWt, { recursive: true });
  writeFileSync(join(mainTrackedInMain, 'note.md'), 'tracked in main\n');
  writeFileSync(join(mainTrackedInWt, 'note.md'), 'copy in worktree without companion index\n');
  git(f.main, 'add', '-f', 'docs/plans/artifacts/main-tracked-root/note.md');
  ageTree(mainTrackedInMain, 10);
  ageTree(mainTrackedInWt, 10);

  // Main and kept-worktree runs share one combined artifact budget.
  const mainFresh = mkBlob(mainRuns, 'main-fresh', 0.2, 600);
  const wtAged = mkBlob(wtRuns, 'wt-aged', 4, 200);
  const wtTripwireTarget = mkBlob(wtRuns, 'tripwire-target', 4, 200);
  const wtCeoKept = mkBlob(wtRuns, 'ceo-kept', 4, 200);
  const wtLedgerCited = mkBlob(wtRuns, 'wt-cited', 4, 200);
  const tsOld = mkBlob(wtRuns, 'pandora-measure/2026-12-11T19-51-32-240Z-old', 1.5, 700);
  const tsFresh = mkBlob(wtRuns, 'pandora-measure/2026-12-12T23-50-00-000Z-fresh', 0.2, 700);
  const tsSibling = join(wtRuns, 'pandora-measure', 'summary.json');
  writeFileSync(tsSibling, '{}\n');
  age(tsSibling, 4);

  // Worktree's own active decision log protects its cited artifact.
  writeFileSync(join(f.open, 'docs', 'plans', 'wt.decisions.tsv'), 'run\tx\ty\tproof: docs/plans/artifacts/wt-cited/blob.bin\tok\n');
  // Cleanup tripwire card naming bloated paths in its brief must not self-pin them.
  writeFileSync(
    join(f.main, '.git', 'ceo-queue.json'),
    JSON.stringify({
      cards: [
        {
          brief: 'Prune docs/plans/artifacts/tripwire-target and docs/plans/artifacts/pandora-measure',
          id: 'prune-worktree-artifacts-1gb-tripwire',
          skill: 'cleanup',
          source: 'tripwire:factory:unpruned-artifacts',
          status: 'ready',
        },
        {
          id: 'regular-card',
          proof: 'docs/plans/artifacts/ceo-kept/blob.bin',
          status: 'ready',
        },
      ],
    })
  );

  const runMap = Object.fromEntries(
    scan({ artifactBudgetBytes: 1500, artifactBudgetTargetBytes: 1200, repo: f.main, sessions: f.sessions, sizes: false })
      .items.filter((i) => i.kind === 'run')
      .map((i) => [i.path, `${i.verdict} ${i.action ?? ''}`.trim()])
  );
  assert.deepEqual(runMap, {
    [tsOld]: 'safe expire',
    [wtAged]: 'safe expire',
    [wtTripwireTarget]: 'safe expire',
  });

  deleteSafe({ artifactBudgetBytes: 1500, artifactBudgetTargetBytes: 1200, repo: f.main, sessions: f.sessions });
  assert.ok(!existsSync(wtAged) && !existsSync(wtTripwireTarget) && !existsSync(tsOld));
  assert.ok(
    existsSync(mainFresh) &&
      existsSync(tsFresh) &&
      existsSync(tsSibling) &&
      existsSync(wtCeoKept) &&
      existsSync(wtLedgerCited) &&
      existsSync(trackedDir) &&
      existsSync(mainTrackedInWt)
  );
});

test('content-deduped bounded cited chunks collapse duplicate worktree logs while protecting descendants, loose files, dated children, .tmp, boundary-straddling refs, and divergent edits', () => {
  const f = pstackFixture();
  const wt2 = join(f.root, 'wt2');
  git(f.main, 'worktree', 'add', '-q', '-b', 'wt2', wt2);
  const sessions = [...f.sessions, { cwd: wt2, isArchived: false, title: 'wt2' }];
  const runs = join(f.main, 'docs', 'plans', 'artifacts');
  const tmpDir = join(f.main, '.tmp');
  writeFileSync(join(f.main, '.git', 'info', 'exclude'), '.tmp/\n');

  const mkAged = (dir, file) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, file), 'evidence\n');
    ageTree(dir, 4);
    return dir;
  };
  const descendantRun = mkAged(join(runs, 'descendant-run'), 'proof.log');
  const boundaryRun = mkAged(join(runs, 'boundary-straddle-run'), 'proof.log');
  const datedDay = mkAged(join(runs, 'local-ci', '2026-11-18'), 'ci.log');
  const tmpCopy = mkAged(join(tmpDir, 'cited-copy'), 'result.json');
  const wt2Only = mkAged(join(runs, 'wt2-only'), 'proof.log');
  const uncited = mkAged(join(runs, 'uncited-run'), 'proof.log');
  const looseCited = join(runs, 'loose-cited.html');
  writeFileSync(looseCited, '<html>keep</html>\n');
  age(looseCited, 4);

  // Single long line places the boundary-straddle-run path across the 256-char chunk split.
  const longLine = `${'x'.repeat(240)}docs/plans/artifacts/boundary-straddle-run/proof.log${'y'.repeat(120)}`;
  const sharedLog = [
    `row1\tdocs/plans/artifacts/descendant-run/proof.log`,
    `row2\tdocs/plans/artifacts/loose-cited.html`,
    `row3\tdocs/plans/artifacts/local-ci/2026-11-18/ci.log`,
    `row4\t.tmp/cited-copy/result.json`,
    longLine,
  ].join('\n');
  for (const checkout of [f.main, f.open, wt2]) {
    mkdirSync(join(checkout, 'docs', 'plans'), { recursive: true });
    writeFileSync(join(checkout, 'docs', 'plans', 'shared.decisions.tsv'), sharedLog);
  }

  const now = Date.now();
  const singleChunks = runFolders(f.main, now, [], { maxChunkBytes: 256 }).cited;
  const dupedRun = runFolders(f.main, now, [f.open, wt2], { maxChunkBytes: 256 });
  assert.ok(Array.isArray(dupedRun.cited) && dupedRun.cited.length > 1, 'large log splits into multiple bounded chunks');
  assert.equal(dupedRun.cited.length, singleChunks.length, 'identical logs across worktrees dedupe to one copy');
  assert.ok(dupedRun.cited.every((chunk) => chunk.length <= 256), 'every chunk stays within maxChunkBytes');
  const ctx = { cwds: [], now, worktrees: [] };
  assert.equal(runFacts({ checkout: f.main, path: boundaryRun }, ctx, dupedRun).cited, true, 'citation straddling chunk boundary stays protected');

  // Divergent edits with the same filename in a second worktree must both be scanned.
  writeFileSync(join(f.open, 'docs', 'plans', 'divergent.decisions.tsv'), 'row\tother-unrelated\n');
  writeFileSync(join(wt2, 'docs', 'plans', 'divergent.decisions.tsv'), 'row\tdocs/plans/artifacts/wt2-only/proof.log\n');

  const runMap = Object.fromEntries(
    scan({ repo: f.main, sessions, sizes: false })
      .items.filter((i) => i.kind === 'run')
      .map((i) => [i.path, `${i.verdict} ${i.action ?? ''}`.trim()])
  );
  assert.deepEqual(runMap, { [uncited]: 'safe expire' });

  deleteSafe({ repo: f.main, sessions });
  assert.ok(!existsSync(uncited), 'uncited run expires');
  for (const kept of [descendantRun, boundaryRun, datedDay, tmpCopy, wt2Only, looseCited]) {
    assert.ok(existsSync(kept), `expected ${kept} to remain protected`);
  }
});
