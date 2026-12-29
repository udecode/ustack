import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { age, ageTree, commitFile, fixture, git, mkBlobRun, pstackFixture, runVerdictMap, seedT3Db, startBgTail, writeFile } from './scan-test-support.mjs';
import { runFacts, runFolders } from './scan-runs.mjs';
import { deleteSafe, scan } from './scan.mjs';

test('run folders strip after 1 day and expire after 3 unless cited; loose files, stale ledgers, CEO refs, and budget eviction behave safely; ignored .tmp expires safely while keeping unpushed/stashed/broken clones', () => {
  const f = pstackFixture();
  const runs = join(f.main, 'docs/plans/artifacts');
  const mkRun = (name, days) => {
    const dir = join(runs, name);
    mkdirSync(join(dir, 'export/.next/cache'), { recursive: true });
    writeFile(join(dir, 'proof.log'), 'exit 0\n');
    writeFile(join(dir, 'export/node_modules/dep/index.js'), '\n');
    ageTree(dir, days);
    return dir;
  };
  const [old, cited, active, stale, quiet, fresh, ceoCited, archivedCited] = [
    ['old', 4], ['cited', 4], ['active', 4], ['stale', 4], ['quiet', 2], ['fresh', 0], ['ceo-cited', 4], ['archived-cited', 4],
  ].map(([n, d]) => mkRun(n, d));
  writeFile(join(old, 'readonly-dir/locked.txt'), 'x\n');
  ageTree(join(old, 'readonly-dir'), 4);
  chmodSync(join(old, 'readonly-dir'), 0o555);
  const looseOld = writeFile(join(runs, 'stale-export.html'), '<html>old</html>\n');
  const looseFresh = writeFile(join(runs, 'fresh-export.html'), '<html>new</html>\n');
  const archivedTsv = writeFile(join(runs, 'suggested-tasks-archive-2026-11-27.decisions.tsv'), 'chip\tt1\tproof: docs/plans/artifacts/archived-cited/proof.log\t\toffered\n');
  age(looseOld, 4);
  age(archivedTsv, 10);
  writeFile(join(runs, 'suggested-tasks.decisions.tsv'), 'chip\tt1\tproof: docs/plans/artifacts/cited/proof.log\t\toffered\n');
  writeFile(join(f.main, 'docs/plans/active.decisions.tsv'), 'build\tx\ty\tproof: docs/plans/artifacts/active/proof.log\tpartial\n');
  age(writeFile(join(f.main, 'docs/plans/stale.decisions.tsv'), 'build\tx\ty\tproof: docs/plans/artifacts/stale/proof.log\tpartial\n'), 10);
  writeFile(join(f.main, '.git/ceo-queue.json'), JSON.stringify({
    cards: [{ id: 'open-card', proof: 'docs/plans/artifacts/ceo-cited/proof.log', status: 'ready' }],
    inbox: [{ id: 'done-bet', proof: 'docs/plans/artifacts/old/proof.log', status: 'resolved' }],
  }));

  assert.deepEqual(runVerdictMap(f.main, f.sessions), {
    [old]: 'safe expire', [stale]: 'safe expire', [archivedCited]: 'safe expire', [looseOld]: 'safe expire', [archivedTsv]: 'safe expire',
    [cited]: 'safe strip', [active]: 'safe strip', [ceoCited]: 'safe strip', [quiet]: 'safe strip', [fresh]: 'keep',
  });
  deleteSafe({ repo: f.main, sessions: f.sessions });
  assert.ok(!existsSync(old) && !existsSync(archivedCited) && !existsSync(looseOld) && !existsSync(archivedTsv));
  assert.ok(existsSync(join(fresh, 'export/node_modules')) && existsSync(join(runs, 'suggested-tasks.decisions.tsv')) && existsSync(looseFresh));
  for (const k of [cited, active, ceoCited, quiet]) {
    assert.ok(existsSync(join(k, 'proof.log')) && !existsSync(join(k, 'export/node_modules')) && !existsSync(join(k, 'export/.next')));
  }

  const fb = pstackFixture();
  const bRuns = join(fb.main, 'docs/plans/artifacts');
  const [bOlder, bNewer, bSubDay, bFresh] = [mkBlobRun(bRuns, 'older-quiet', 2, 700), mkBlobRun(bRuns, 'newer-quiet', 1.2, 700), mkBlobRun(bRuns, 'subday-quiet', 0.35, 700), mkBlobRun(bRuns, 'fresh-big', 0.2, 700)];
  assert.deepEqual(runVerdictMap(fb.main, fb.sessions, { artifactBudgetBytes: 1200, artifactBudgetTargetBytes: 1000 }), { [bOlder]: 'safe expire', [bNewer]: 'safe expire' });
  deleteSafe({ artifactBudgetBytes: 1200, artifactBudgetTargetBytes: 1000, repo: fb.main, sessions: fb.sessions });
  assert.ok(!existsSync(bOlder) && !existsSync(bNewer) && existsSync(bSubDay) && existsSync(bFresh));

  const t = fixture();
  const tmp = join(t.main, '.tmp');
  mkdirSync(join(tmp, 'copy/node_modules/dep'), { recursive: true });
  writeFile(join(tmp, 'copy/result.json'), '{}\n');
  for (const name of ['synced', 'ahead', 'stashed']) git(tmp, 'clone', '-q', t.main, name);
  writeFile(join(tmp, 'synced/a.txt'), 'edited\n');
  commitFile(join(tmp, 'ahead'), 'b.txt', 'b.txt\n', 'b.txt');
  writeFile(join(tmp, 'stashed/a.txt'), 'shelved\n');
  git(join(tmp, 'stashed'), '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'stash', '-q');
  for (const name of ['scratch', 'unborn']) { mkdirSync(join(tmp, name)); git(join(tmp, name), 'init', '-q'); }
  commitFile(join(tmp, 'scratch'), 'c.txt', 'c.txt\n', 'c.txt');
  writeFile(join(tmp, 'unborn/d.txt'), 'draft\n');
  git(t.main, 'worktree', 'add', '-q', '--detach', join(tmp, 'dropped'));
  rmSync(readFileSync(join(tmp, 'dropped/.git'), 'utf8').replace('gitdir: ', '').trim(), { recursive: true });
  ageTree(tmp, 10);

  assert.deepEqual(runVerdictMap(t.main, t.sessions), {}, 'unignored .tmp left alone');
  writeFile(join(t.main, '.git/info/exclude'), '.tmp/\n');
  assert.deepEqual(runVerdictMap(t.main, t.sessions), {
    [join(tmp, 'copy')]: 'safe expire', [join(tmp, 'synced')]: 'safe expire', [join(tmp, 'ahead')]: 'ask',
    [join(tmp, 'stashed')]: 'ask', [join(tmp, 'scratch')]: 'ask', [join(tmp, 'unborn')]: 'safe expire', [join(tmp, 'dropped')]: 'ask',
  });
  const { removed } = deleteSafe({ repo: t.main, sessions: t.sessions });
  assert.match(readFileSync(removed.find((i) => i.path === join(tmp, 'synced')).patches[0], 'utf8'), /^\+edited$/mu);
  assert.match(readFileSync(removed.find((i) => i.path === join(tmp, 'unborn')).patches[0], 'utf8'), /^\+draft$/mu);
  assert.ok(existsSync(join(tmp, 'ahead/b.txt')) && existsSync(join(tmp, 'scratch/c.txt')) && existsSync(join(tmp, 'dropped/a.txt')));
});

test('dated run containers (local-ci/YYYY-MM-DD) expire old uncited days while preserving fresh, cited, active-red, state-held, process-held, and loose sibling files', async (t) => {
  const f = pstackFixture();
  const runs = join(f.main, 'docs/plans/artifacts');
  const localCi = join(runs, 'local-ci');
  const ciStateDir = join(f.main, '.git/plate-local-ci');
  const mkDay = (day, daysOld, withBuild = false) => {
    const dir = join(localCi, day);
    writeFile(join(dir, `${day}T1200-abc-ci.log`), 'log\n');
    if (withBuild) writeFile(join(dir, '.next/cache/x'), '1\n');
    ageTree(dir, daysOld);
    return dir;
  };
  const [oldUncited, oldClearedRed, oldCited, oldActiveRed, oldDeployRed, oldPerfRed, oldStateHeld, oldProcessHeld, quietWithinWindow, expiredAfterTwoDays, freshLogOnly, freshWithBuild] = [
    ['2026-11-16', 10], ['2026-11-17', 10], ['2026-11-18', 10], ['2026-11-19', 10], ['2026-11-20', 10], ['2026-11-23', 10],
    ['2026-11-21', 10], ['2026-11-22', 10], ['2026-12-06', 1.5], ['2026-12-05', 3], ['2026-12-07', 0], ['2026-12-08', 0, true],
  ].map(([d, a, b]) => mkDay(d, a, b));
  const looseFile = writeFile(join(localCi, 'auto-resume-verdicts.json'), '{"ok":true}\n');
  age(looseFile, 10);
  const normalOld = join(runs, 'normal-old');
  writeFile(join(normalOld, 'proof.log'), 'done\n');
  ageTree(normalOld, 10);

  writeFile(join(runs, 'suggested-tasks.decisions.tsv'), `chip\tt1\tLog: ${oldCited}/2026-11-18T1200-abc-ci.log\t\toffered\n`);
  const statePath = writeFile(join(ciStateDir, 'state.json'), JSON.stringify({ fullDay: '2026-11-21', lastRun: '2026-12-08T1200-abc-ci', lastRunAt: '2026-12-08T12:00:00.000Z', passed: {} }));
  writeFile(
    join(ciStateDir, 'events.jsonl'),
    `${[
      { at: '2026-11-17T12:00:00.000Z', kind: 'red', log: `${oldClearedRed}/2026-11-17T1200-abc-ci.log`, step: 'lint' },
      { at: '2026-11-17T13:00:00.000Z', kind: 'passed', step: 'lint' },
      { at: '2026-11-20T12:00:00.000Z', kind: 'red', log: `${oldDeployRed}/2026-11-20T1200-abc-ci.log`, step: 'deploy-potion' },
      { at: '2026-11-23T12:00:00.000Z', kind: 'red', log: `${oldPerfRed}/2026-11-23T1200-abc-ci.log`, step: 'cross-editor-perf-gate' },
      { at: '2026-11-20T13:00:00.000Z', kind: 'green', log: `${freshLogOnly}/2026-12-07T1200-abc-ci.log` },
      { at: '2026-11-19T12:00:00.000Z', kind: 'red', log: `${oldActiveRed}/2026-11-19T1200-abc-ci.log`, step: 'test' },
    ].map((ev) => JSON.stringify(ev)).join('\n')}\n`
  );

  await startBgTail(t, oldProcessHeld);
  const runMap = () => runVerdictMap(f.main, f.sessions);
  assert.deepEqual(runMap(), {
    [expiredAfterTwoDays]: 'safe expire', [freshWithBuild]: 'keep', [normalOld]: 'safe expire',
    [oldClearedRed]: 'safe expire', [oldProcessHeld]: 'keep', [oldUncited]: 'safe expire',
  });

  const goodState = readFileSync(statePath, 'utf8');
  writeFileSync(statePath, '{corrupt');
  assert.deepEqual(runMap(), { [freshWithBuild]: 'keep', [normalOld]: 'safe expire' });
  writeFileSync(statePath, goodState);

  for (const mode of [0o400, 0o000]) {
    chmodSync(ciStateDir, mode);
    try { assert.deepEqual(runMap(), { [freshWithBuild]: 'keep', [normalOld]: 'safe expire' }); } finally { chmodSync(ciStateDir, 0o755); }
  }

  deleteSafe({ repo: f.main, sessions: f.sessions });
  for (const gone of [oldUncited, oldClearedRed, expiredAfterTwoDays, normalOld]) assert.ok(!existsSync(gone));
  for (const kept of [oldCited, oldActiveRed, oldDeployRed, oldPerfRed, oldStateHeld, oldProcessHeld, quietWithinWindow, freshLogOnly, freshWithBuild, looseFile]) {
    assert.ok(existsSync(kept), `expected ${kept} to be preserved`);
  }

  const fEmpty = pstackFixture();
  const emptyLocalCi = join(fEmpty.main, 'docs/plans/artifacts/local-ci');
  const onlyLoose = writeFile(join(emptyLocalCi, 'auto-resume-verdicts.json'), '{}\n');
  ageTree(emptyLocalCi, 10);
  assert.deepEqual(scan({ repo: fEmpty.main, sessions: fEmpty.sessions, sizes: false }).items.filter((i) => i.kind === 'run'), []);
  deleteSafe({ repo: fEmpty.main, sessions: fEmpty.sessions });
  assert.ok(existsSync(onlyLoose));
});

test('artifact retention spans kept worktrees, expands ISO-timestamped run containers, and ignores self-citing cleanup CEO cards', () => {
  const f = pstackFixture();
  const [mainRuns, wtRuns] = [join(f.main, 'docs/plans/artifacts'), join(f.open, 'docs/plans/artifacts')];
  const [trackedDir, mainTrackedInMain, mainTrackedInWt] = [join(wtRuns, 'tracked-root'), join(mainRuns, 'main-tracked-root'), join(wtRuns, 'main-tracked-root')];
  writeFile(join(trackedDir, 'note.md'), 'tracked\n');
  git(f.open, 'add', '-f', 'docs/plans/artifacts/tracked-root/note.md');
  writeFile(join(mainTrackedInMain, 'note.md'), 'tracked in main\n');
  writeFile(join(mainTrackedInWt, 'note.md'), 'copy in worktree without companion index\n');
  git(f.main, 'add', '-f', 'docs/plans/artifacts/main-tracked-root/note.md');
  for (const d of [trackedDir, mainTrackedInMain, mainTrackedInWt]) ageTree(d, 10);

  const [mainFresh, wtAged, wtTripwireTarget, wtCeoKept, wtLedgerCited, tsOld, tsFresh] = [
    mkBlobRun(mainRuns, 'main-fresh', 0.2, 600), mkBlobRun(wtRuns, 'wt-aged', 4, 200), mkBlobRun(wtRuns, 'tripwire-target', 4, 200),
    mkBlobRun(wtRuns, 'ceo-kept', 4, 200), mkBlobRun(wtRuns, 'wt-cited', 4, 200),
    mkBlobRun(wtRuns, 'pandora-measure/2026-12-11T19-51-32-240Z-old', 1.5, 700),
    mkBlobRun(wtRuns, 'pandora-measure/2026-12-12T23-50-00-000Z-fresh', 0.2, 700),
  ];
  const tsSibling = writeFile(join(wtRuns, 'pandora-measure/summary.json'), '{}\n');
  age(tsSibling, 4);

  writeFile(join(f.open, 'docs/plans/wt.decisions.tsv'), 'run\tx\ty\tproof: docs/plans/artifacts/wt-cited/blob.bin\tok\n');
  writeFile(join(f.main, '.git/ceo-queue.json'), JSON.stringify({
    cards: [
      { brief: 'Prune docs/plans/artifacts/tripwire-target and docs/plans/artifacts/pandora-measure', id: 'prune-worktree-artifacts-1gb-tripwire', skill: 'cleanup', source: 'tripwire:factory:unpruned-artifacts', status: 'ready' },
      { id: 'regular-card', proof: 'docs/plans/artifacts/ceo-kept/blob.bin', status: 'ready' },
    ],
  }));

  assert.deepEqual(runVerdictMap(f.main, f.sessions, { artifactBudgetBytes: 1500, artifactBudgetTargetBytes: 1200 }), {
    [tsOld]: 'safe expire', [wtAged]: 'safe expire', [wtTripwireTarget]: 'safe expire',
  });
  deleteSafe({ artifactBudgetBytes: 1500, artifactBudgetTargetBytes: 1200, repo: f.main, sessions: f.sessions });
  assert.ok(!existsSync(wtAged) && !existsSync(wtTripwireTarget) && !existsSync(tsOld));
  for (const kept of [mainFresh, tsFresh, tsSibling, wtCeoKept, wtLedgerCited, trackedDir, mainTrackedInWt]) assert.ok(existsSync(kept));
});

test('content-deduped bounded cited chunks collapse duplicate worktree logs while protecting descendants, loose files, dated children, .tmp, boundary-straddling refs, and divergent edits', () => {
  const f = pstackFixture();
  const wt2 = join(f.root, 'wt2');
  git(f.main, 'worktree', 'add', '-q', '-b', 'wt2', wt2);
  const sessions = [...f.sessions, { cwd: wt2, isArchived: false, title: 'wt2' }];
  const runs = join(f.main, 'docs/plans/artifacts');
  const tmpDir = join(f.main, '.tmp');
  writeFile(join(f.main, '.git/info/exclude'), '.tmp/\n');
  const mkAged = (dir, file) => { writeFile(join(dir, file), 'evidence\n'); ageTree(dir, 4); return dir; };
  const [descendantRun, boundaryRun, datedDay, tmpCopy, wt2Only, uncited] = [
    mkAged(join(runs, 'descendant-run'), 'proof.log'), mkAged(join(runs, 'boundary-straddle-run'), 'proof.log'),
    mkAged(join(runs, 'local-ci/2026-11-18'), 'ci.log'), mkAged(join(tmpDir, 'cited-copy'), 'result.json'),
    mkAged(join(runs, 'wt2-only'), 'proof.log'), mkAged(join(runs, 'uncited-run'), 'proof.log'),
  ];
  const looseCited = writeFile(join(runs, 'loose-cited.html'), '<html>keep</html>\n');
  age(looseCited, 4);

  const sharedLog = [
    'row1\tdocs/plans/artifacts/descendant-run/proof.log',
    'row2\tdocs/plans/artifacts/loose-cited.html',
    'row3\tdocs/plans/artifacts/local-ci/2026-11-18/ci.log',
    'row4\t.tmp/cited-copy/result.json',
    `${'x'.repeat(240)}docs/plans/artifacts/boundary-straddle-run/proof.log${'y'.repeat(120)}`,
  ].join('\n');
  for (const checkout of [f.main, f.open, wt2]) writeFile(join(checkout, 'docs/plans/shared.decisions.tsv'), sharedLog);

  const now = Date.now();
  const singleChunks = runFolders(f.main, now, [], { maxChunkBytes: 256 }).cited;
  const dupedRun = runFolders(f.main, now, [f.open, wt2], { maxChunkBytes: 256 });
  assert.ok(Array.isArray(dupedRun.cited) && dupedRun.cited.length > 1);
  assert.equal(dupedRun.cited.length, singleChunks.length);
  assert.ok(dupedRun.cited.every((chunk) => chunk.length <= 256));
  assert.equal(runFacts({ checkout: f.main, path: boundaryRun }, { cwds: [], now, worktrees: [] }, dupedRun).cited, true);

  writeFile(join(f.open, 'docs/plans/divergent.decisions.tsv'), 'row\tother-unrelated\n');
  writeFile(join(wt2, 'docs/plans/divergent.decisions.tsv'), 'row\tdocs/plans/artifacts/wt2-only/proof.log\n');
  assert.deepEqual(runVerdictMap(f.main, sessions), { [uncited]: 'safe expire' });
  deleteSafe({ repo: f.main, sessions });
  assert.ok(!existsSync(uncited));
  for (const kept of [descendantRun, boundaryRun, datedDay, tmpCopy, wt2Only, looseCited]) assert.ok(existsSync(kept));
});

test('active T3 threads protect referenced artifacts from expiration and budget eviction, budget eviction targets largest runs first and excludes tracked files, and unreadable T3 sqlite fails closed', (t) => {
  const f = pstackFixture();
  const runs = join(f.main, 'docs/plans/artifacts');
  const trackedBig = mkBlobRun(runs, 'tracked-big', 5, 5000);
  git(f.main, 'add', '-f', 'docs/plans/artifacts/tracked-big/blob.bin');
  const [delegatedRef, pinnedRecentRef, childOfActiveRef, planRef, pinnedStaleRef, settledRef, smallOld, bigNewer] = [
    mkBlobRun(runs, 'sota-vnext-number-one-architect', 4, 300),
    mkBlobRun(runs, 'blood-x100-sota', 4, 300),
    mkBlobRun(runs, 'child-pilot-suite', 4, 300),
    mkBlobRun(runs, 'active-plan-run', 4, 300),
    mkBlobRun(runs, 'pinned-stale-run', 4, 300),
    mkBlobRun(runs, 'settled-thread-run', 4, 300),
    mkBlobRun(runs, 'small-older', 2.5, 200),
    mkBlobRun(runs, 'big-newer', 1.2, 2000),
  ];

  const now = Date.now();
  const isoAgo = (hours) => new Date(now - hours * 3_600_000).toISOString();
  const dbPath = join(f.root, 'statev2.sqlite');
  seedT3Db(
    dbPath,
    [
      { id: 't-delegated', payload: { updatedAt: isoAgo(1), worktreePath: f.open }, projectId: 'proj-main', title: 'W2-Hard-Cut' },
      { id: 't-pinned', payload: { pinnedAt: isoAgo(240), updatedAt: isoAgo(1), worktreePath: f.open }, projectId: 'proj-main', title: 'pandora' },
      {
        id: 't-child-settled',
        payload: { lineage: { parentThreadId: 't-pinned' }, settledAt: isoAgo(4), updatedAt: isoAgo(4), worktreePath: f.open },
        projectId: 'proj-main',
        title: 'Settled child of pandora',
      },
      { id: 't-settled', payload: { settledAt: isoAgo(12), updatedAt: isoAgo(12), worktreePath: f.open }, projectId: 'proj-main', title: 'Old done thread' },
    ],
    [['r-1', 't-delegated', 1, 'running']],
    {
      messages: [
        { createdAt: isoAgo(96), id: 'm-1', payload: { text: `Read ${f.main}/docs/plans/artifacts/sota-vnext-number-one-architect/w3-blueprint.md` }, threadId: 't-delegated' },
        { createdAt: isoAgo(10), id: 'm-2', payload: { text: 'Check docs/plans/artifacts/blood-x100-sota/REPORT.md' }, threadId: 't-pinned' },
        { createdAt: isoAgo(120), id: 'm-3', payload: { text: 'Old docs/plans/artifacts/pinned-stale-run/REPORT.md' }, threadId: 't-pinned' },
        { createdAt: isoAgo(5), id: 'm-4', payload: { text: 'Pilot at docs/plans/artifacts/child-pilot-suite/result.md' }, threadId: 't-child-settled' },
        { createdAt: isoAgo(12), id: 'm-5', payload: { text: 'Done docs/plans/artifacts/settled-thread-run/proof.log' }, threadId: 't-settled' },
      ],
      plans: [{ id: 'p-1', payload: { body: 'Follow docs/plans/artifacts/active-plan-run/plan.md' }, status: 'active', threadId: 't-pinned' }],
      projects: [{ id: 'proj-main', workspaceRoot: f.main }],
    }
  );

  const prevDb = process.env.CLEANUP_T3_DB;
  process.env.CLEANUP_T3_DB = dbPath;
  t.after(() => {
    if (prevDb === undefined) delete process.env.CLEANUP_T3_DB;
    else process.env.CLEANUP_T3_DB = prevDb;
  });

  // Tracked-big (5000 B) is excluded from budget; remaining kept runs (1200 B) + smallOld (200 B) + bigNewer (2000 B) = 3400 B > 2000 B.
  // Evicting bigNewer (2000 B) first drops projected to 1400 B <= 1500 B, sparing smallOld.
  assert.deepEqual(runVerdictMap(f.main, f.sessions, { artifactBudgetBytes: 2000, artifactBudgetTargetBytes: 1500 }), {
    [bigNewer]: 'safe expire',
    [pinnedStaleRef]: 'safe expire',
    [settledRef]: 'safe expire',
  });

  // Corrupt T3 sqlite fails closed: refuses to expire or budget-evict any run.
  const corruptDb = join(f.root, 'corrupt.sqlite');
  writeFile(corruptDb, 'not a sqlite database');
  process.env.CLEANUP_T3_DB = corruptDb;
  assert.deepEqual(runVerdictMap(f.main, f.sessions, { artifactBudgetBytes: 100, artifactBudgetTargetBytes: 50 }), {});

  process.env.CLEANUP_T3_DB = dbPath;
  deleteSafe({ artifactBudgetBytes: 2000, artifactBudgetTargetBytes: 1500, repo: f.main, sessions: f.sessions });
  for (const gone of [bigNewer, pinnedStaleRef, settledRef]) assert.ok(!existsSync(gone));
  for (const kept of [trackedBig, delegatedRef, pinnedRecentRef, childOfActiveRef, planRef, smallOld]) assert.ok(existsSync(kept));
});
