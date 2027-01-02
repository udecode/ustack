import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import test from 'node:test';

import {
  DAY, DUP, SCAN, addWorktree, age, commitFile, commitOnDetachedHead, createT3Env, fixture, git,
  initRepo, landedOf, mkTemp, pstackFixture, quietGit, runScanJson, setupOrigin, startBgTail,
  unbundle, verdictOf, verdicts, writeFile,
} from './scan-test-support.mjs';
import { commitsAheadOf } from './scan-git.mjs';
import { brief, deleteSafe, findCaches, removeLanded, scan } from './scan.mjs';

test('scan classifies live/idle/pinned/unclaimed worktrees, Next.js caches, server locks, invoking worktree, quiet git vs recent files, and brief', async (t) => {
  const f = fixture();
  const deepLock = writeFile(join(f.archived, 'l1/l2/l3/l4/.next-deep/dev/lock'), '');
  await startBgTail(t, f.root, [f.lock, f.buildLock, deepLock]);
  const now = Date.now();
  const byPath = verdicts(scan({ repo: f.main, sessions: f.sessions, sizes: false, now }).items);
  assert.deepEqual([byPath[f.open], byPath[f.archived], byPath[f.landed], byPath[f.unlanded], byPath[f.orphan]], ['keep', 'keep', 'safe', 'safe', 'keep']);
  assert.equal(verdicts(scan({ repo: f.main, sessions: f.sessions, sizes: false, now: now + 2 * DAY }).items)[f.orphan], 'safe');
  for (const [sub, exp] of [
    ['.next/dev', 'keep'], ['.next/cache', 'keep'], ['.next-plite/dev', 'keep'], ['.next-plite/cache', 'safe'],
    ['.next-s5', 'keep'], ['.next-3000', 'keep'], ['.next-3001', 'keep'], ['.next-chip-a1', 'safe'],
  ]) assert.equal(byPath[join(f.caches, sub)], exp);
  assert.deepEqual([byPath[f.keptPort], byPath[f.keptCache]], ['safe', 'safe']);

  const unclaimed = f.sessions.filter((s) => s.cwd !== f.orphan);
  assert.equal(verdicts(scan({ repo: f.main, sessions: unclaimed, sizes: false, now }).items)[f.orphan], 'keep');
  const later = verdicts(scan({ repo: f.main, sessions: unclaimed, sizes: false, now: now + 3 * DAY }).items);
  assert.deepEqual([later[f.orphan], later[join(f.caches, '.next-3000')]], ['safe', 'safe']);

  const pinned = f.sessions.map((s) => (s.cwd === f.landed ? { ...s, pinned: true } : s));
  assert.equal(verdicts(scan({ repo: f.main, sessions: pinned, sizes: false, now }).items)[f.landed], 'keep');
  const fromWt = verdicts(scan({ repo: f.landed, sessions: f.sessions, sizes: false, now }).items);
  assert.deepEqual([fromWt[f.landed], fromWt[f.unlanded]], ['keep', 'safe']);

  quietGit(f.orphan, 3);
  assert.equal(verdictOf({ ...f, sessions: unclaimed }, f.orphan), 'safe');
  const proof = writeFile(join(f.orphan, 'artifacts/proof.log'), 'fresh\n');
  assert.equal(verdictOf({ ...f, sessions: unclaimed }, f.orphan), 'keep');
  age(proof, 3);
  assert.equal(verdictOf({ ...f, sessions: unclaimed }, f.orphan), 'safe');
  assert.equal(
    brief({ repo: f.main, now }),
    'cleanup: 0 worktrees and 3 Next cache folders here show no git or cache writes for 3 days; /cleanup removes the ones nothing uses and lists the rest.'
  );
});

test('scan respects agent folders/branches, --repos discovery, submodules, nested worktrees, and cache-named worktrees', () => {
  const f = fixture({ outsideAgentRoots: true });
  const [codex, claude, proof] = [
    addWorktree(f.main, join(f.root, 'ellie-codex-lane'), 'codex/lane'),
    addWorktree(f.main, join(f.root, 'ellie-claude-lane'), 'claude/lane'),
    addWorktree(f.main, join(f.root, 'ellie-proof')),
  ];
  for (const p of [codex, claude, proof, f.orphan]) quietGit(p, 3);
  const run = spawnSync(process.execPath, [SCAN, '--repo', f.main, '--no-sizes'], { encoding: 'utf8', env: { ...process.env, TMPDIR: mkTemp('tmp-', f.root) } });
  for (const p of [codex, claude, proof]) assert.match(run.stdout, new RegExp(`SAFE .*${p} `), run.stdout);
  assert.match(run.stdout, new RegExp(`ASK .*${f.orphan}  it sits outside the folders agents make worktrees in`), run.stdout);

  const lib = initRepo(join(f.root, 'lib'), 'main');
  commitFile(lib, 'x.txt', 'x\n', 'x');
  git(f.archived, 'submodule', 'add', '-q', lib, 'sub');
  git(f.archived, 'commit', '-q', '-m', 'add sub');
  writeFile(join(f.archived, 'sub/x.txt'), 'dirty\n');
  assert.equal(verdictOf(f, f.archived), 'ask');

  addWorktree(f.main, join(f.landed, 'artifacts/inner'));
  assert.equal(verdictOf(f, f.landed), 'ask');

  const cacheNamed = addWorktree(f.main, join(f.unlanded, 'apps/www/.next-review'));
  for (const p of [cacheNamed, join(cacheNamed, '.git')]) age(p, 5);
  assert.deepEqual(scan({ repo: f.main, sessions: f.sessions, sizes: false }).items.filter((i) => i.path === cacheNamed).map((i) => i.kind), ['worktree']);

  const repos = mkTemp('cleanup-repos-');
  for (const name of ['with', 'without']) git(initRepo(join(repos, name)), 'commit', '-q', '--allow-empty', '-m', 'base');
  addWorktree(join(repos, 'with'), join(repos, 'with-w'), 'w');
  const out = execFileSync('node', [SCAN, '--repos', repos, '--no-sizes'], { cwd: repos, encoding: 'utf8' });
  assert.ok(out.includes(`## ${join(repos, 'with')}\n`) && out.includes(join(repos, 'with-w')) && !out.includes(join(repos, 'without')));

  const isoRepos = mkTemp('cleanup-repos-iso-');
  for (const name of ['a-broken', 'z-good']) {
    git(initRepo(join(isoRepos, name)), 'commit', '-q', '--allow-empty', '-m', 'base');
    addWorktree(join(isoRepos, name), join(isoRepos, `${name}-w`), `${name}-w`);
  }
  writeFile(join(isoRepos, 'a-broken/.git/worktrees/a-broken-w/index'), 'corrupt-index');
  const isoText = spawnSync(process.execPath, [SCAN, '--repos', isoRepos, '--no-sizes'], { cwd: isoRepos, encoding: 'utf8' });
  assert.equal(isoText.status, 1);
  assert.ok(isoText.stderr.includes(join(isoRepos, 'a-broken')) && isoText.stdout.includes(`## ${join(isoRepos, 'a-broken')}\nERROR  `) && isoText.stdout.includes(join(isoRepos, 'z-good-w')));
  const isoJson = spawnSync(process.execPath, [SCAN, '--repos', isoRepos, '--no-sizes', '--json'], { cwd: isoRepos, encoding: 'utf8' });
  assert.equal(isoJson.status, 1);
  const parsed = JSON.parse(isoJson.stdout);
  assert.equal(parsed.length, 2);
  assert.ok(typeof parsed[0].error === 'string' && parsed[0].error.length > 0 && parsed[1].items.some((i) => i.path === join(isoRepos, 'z-good-w')));
});

test('--landed verifies checkout parity, concurrent patches, staged/duplicate/case/symlink/build-log hazards, and pstack artifacts/squashes', () => {
  const f = fixture();
  assert.equal(spawnSync(process.execPath, [SCAN, '--landed', f.landed]).status, 0);
  assert.equal(spawnSync(process.execPath, [SCAN, '--landed'], { cwd: f.landed }).status, 0);

  const card = DUP.replace('head 0', 'HEAD 0');
  for (const [p, body] of [
    [join(f.archived, 'dup.txt'), card], [join(f.main, 'dup.txt'), card.replace('tail 9', 'TAIL 9')],
    [join(f.main, '.env.local'), 'KEY=1\n'], [join(f.archived, '.env.local'), 'KEY=1\n'],
    [join(f.archived, 'node_modules/pkg/index.js'), ''], [join(f.archived, 'packages/p/dist/index.js'), ''],
  ]) writeFile(p, body);
  assert.equal(landedOf(f.archived), 'safe');

  writeFile(join(f.landed, '.env.local'), 'ONLY_HERE=1\n');
  assert.equal(spawnSync(process.execPath, [SCAN, '--landed', f.landed]).status, 1);

  const f2 = fixture();
  writeFile(join(f2.archived, 'artifacts/run/build/mutants-a1.log'), 'caught\n');
  assert.equal(landedOf(f2.archived), 'ask');
  symlinkSync(join(f2.archived, 'artifacts'), join(f2.main, 'artifacts'));
  assert.equal(landedOf(f2.archived), 'ask');

  writeFile(join(f2.orphan, 'a.txt'), 'staged only\n');
  git(f2.orphan, 'add', 'a.txt');
  writeFile(join(f2.orphan, 'a.txt'), 'one\n');
  writeFile(join(f2.open, 'dup.txt'), DUP.replace('OLD', 'NEW'));
  git(f2.landed, 'mv', 'dup.txt', 'Dup.txt');
  assert.deepEqual([landedOf(f2.orphan), landedOf(f2.open), landedOf(f2.landed)], ['ask', 'ask', 'ask']);

  const p = pstackFixture();
  writeFile(join(p.archived, 'apps/www/.source/browser.ts'), 'gen\n');
  assert.equal(landedOf(p.archived), 'safe');
  writeFile(join(p.archived, 'docs/plans/artifacts/run/proof.log'), 'exit 0\n');
  assert.equal(landedOf(p.archived), 'ask');
  writeFile(join(p.main, 'docs/plans/artifacts/run/proof.log'), 'merged\n');
  assert.equal(landedOf(p.archived), 'safe');

  for (const name of ['b.txt', 'c.txt']) commitFile(p.open, name, `${name}\n`, name);
  git(p.open, 'reset', '-q', '--soft', 'HEAD~2');
  git(p.open, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'squashed');
  assert.equal(landedOf(p.open), 'safe');

  commitOnDetachedHead(p.orphan);
  git(p.orphan, 'switch', '-q', 'orphan');
  commitFile(p.main, 'lost.txt', 'only here\n', 'landed squash');
  assert.equal(landedOf(p.orphan), 'safe');
});

test('--delete removes safe set, saves patches/staged/force-added/ignored/FIFOs, keeps process-held worktrees, and cleans stale refs/saves', async (t) => {
  const f = fixture();
  await startBgTail(t, f.landed);
  writeFile(join(f.archived, 'a.txt'), 'draft\n');
  git(f.archived, 'add', 'a.txt');
  for (const [rel, body] of [['a.txt', 'one\n'], ['.env.local', 'ONLY_HERE=1\n'], ['artifacts/proof.log', 'exit 0\n'], ['artifacts/tracked.log', 'forced\n']]) {
    writeFile(join(f.archived, rel), body);
  }
  execFileSync('mkfifo', [join(f.archived, 'artifacts/pipe')]);
  git(f.archived, 'add', '-f', 'artifacts/tracked.log');

  const head = git(f.main, 'rev-parse', 'HEAD').trim();
  const cleanup = join(f.main, '.git/cleanup');
  const [staleRef, freshRef] = [`proof-${(Date.now() - 2 * DAY).toString(36)}-abcdef`, `proof-${Date.now().toString(36)}-abcdef`];
  for (const each of [staleRef, freshRef]) {
    git(f.main, 'update-ref', `refs/cleanup/${each}/1`, head);
    mkdirSync(join(cleanup, `${each}.partial`), { recursive: true });
  }
  const [oldFolder, oldPatch, recentPatch, report] = ['old-wt-mvbdgkzl-abcdef', 'old-clone-mvbdgkzl.patch', 'recent-clone.patch', 'last-run'].map((n) => join(cleanup, n));
  writeFile(join(oldFolder, 'changes.patch'), 'x\n');
  for (const p of [oldPatch, recentPatch, report]) writeFile(p, 'x\n');
  for (const p of [oldFolder, oldPatch, report]) age(p, 3);
  age(recentPatch, 1);

  const { removed } = deleteSafe({ repo: f.main, sessions: f.sessions });
  assert.ok(existsSync(f.landed) && existsSync(f.open) && existsSync(f.orphan) && !existsSync(f.archived) && !existsSync(f.unlanded));

  const archSaved = removed.find((i) => i.path === f.archived).saved;
  assert.match(readFileSync(join(archSaved, 'staged.patch'), 'utf8'), /^\+draft$/mu);
  assert.match(readFileSync(join(archSaved, 'changes.patch'), 'utf8'), /^\+forced$/mu);
  assert.equal(readFileSync(join(archSaved, 'ignored/.env.local'), 'utf8'), 'ONLY_HERE=1\n');
  assert.equal(readFileSync(join(archSaved, 'ignored/artifacts/proof.log'), 'utf8'), 'exit 0\n');

  const unSaved = removed.find((i) => i.path === f.unlanded).saved;
  assert.match(readFileSync(join(unSaved, 'worktree'), 'utf8'), /^branch refs\/heads\/unlanded$/mu);
  assert.match(readFileSync(join(unSaved, 'changes.patch'), 'utf8'), /^\+three$/mu);
  git(f.main, 'checkout', '-q', '--', 'a.txt');
  git(f.main, 'apply', '--check', join(unSaved, 'changes.patch'));

  assert.equal(git(f.main, 'for-each-ref', '--format=%(refname)', 'refs/cleanup/').trim(), `refs/cleanup/${freshRef}/1`);
  assert.deepEqual(readdirSync(cleanup).filter((n) => n.endsWith('.partial')), [`${freshRef}.partial`]);
  assert.ok(!existsSync(oldFolder) && !existsSync(oldPatch) && existsSync(recentPatch) && existsSync(report));

  const p = pstackFixture();
  writeFile(join(p.archived, 'apps/www/.source/browser.ts'), 'gen\n');
  writeFile(join(p.archived, 'docs/plans/artifacts/run/proof.log'), 'exit 0\n');
  const pSaved = join(deleteSafe({ repo: p.main, sessions: p.sessions }).removed.find((i) => i.path === p.archived).saved, 'ignored');
  assert.equal(readFileSync(join(pSaved, 'docs/plans/artifacts/run/proof.log'), 'utf8'), 'exit 0\n');
  assert.ok(!existsSync(join(pSaved, 'apps')));
});

test('--delete handles save failures, same-ms collisions, missing folders, lost .git links, and unreached/PR-branch bundles', () => {
  const f = fixture();
  const paths = ['x', 'y'].map((parent) => {
    const p = addWorktree(f.main, join(f.root, parent, 'proof'), `proof-${parent}`);
    writeFile(join(p, 'artifacts/p.log'), `${parent}\n`);
    return p;
  });
  const lostMissing = commitOnDetachedHead(f.unlanded);
  git(f.unlanded, 'switch', '-q', 'unlanded');
  renameSync(f.unlanded, `${f.unlanded}-moved`);
  rmSync(f.landed, { recursive: true });
  mkdirSync(join(f.landed, 'packages/p'), { recursive: true });
  symlinkSync(f.main, join(f.landed, 'node_modules'));
  rmSync(join(f.archived, '.git'));

  const sessions = [...f.sessions, ...paths.map((cwd) => ({ cwd, isArchived: true, title: 'done' }))];
  const clock = Date.now;
  const at = clock() + 1000;
  Date.now = () => at;
  let res;
  try { res = deleteSafe({ repo: f.main, sessions }); } finally { Date.now = clock; }
  assert.ok(!existsSync(f.landed) && existsSync(join(f.main, 'a.txt')) && existsSync(join(f.archived, 'a.txt')) && existsSync(`${f.unlanded}-moved`));
  assert.equal(unbundle(f.root, join(res.removed.find((i) => i.path === f.unlanded).saved, 'commits.bundle')).show(`${lostMissing}:lost.txt`), 'only here\n');
  for (const [p, parent] of [[paths[0], 'x'], [paths[1], 'y']]) {
    assert.equal(readFileSync(join(res.removed.find((i) => i.path === p).saved, 'ignored/artifacts/p.log'), 'utf8'), `${parent}\n`);
  }

  if (process.getuid?.() !== 0) {
    const fLock = fixture();
    const locked = writeFile(join(fLock.archived, 'artifacts/b.log'), 'b\n');
    chmodSync(locked, 0);
    try {
      assert.match(deleteSafe({ repo: fLock.main, sessions: fLock.sessions }).items.find((i) => i.path === fLock.archived).reason, /^removal failed: /u);
      assert.ok(existsSync(locked));
      assert.deepEqual(readdirSync(join(fLock.main, '.git/cleanup')).filter((n) => n.startsWith('archived-')), []);
    } finally { chmodSync(locked, 0o644); }
  }

  const fb = fixture();
  setupOrigin(fb);
  git(fb.archived, 'switch', '-q', '-c', 'pr');
  commitFile(fb.archived, 'pr.txt', 'pull request\n', 'pr');
  git(fb.archived, 'push', '-q', 'origin', 'pr');
  const lost = commitOnDetachedHead(fb.archived);
  git(fb.archived, 'switch', '-q', '-c', 'side', 'next');
  commitFile(fb.archived, 'side.txt', 'side\n', 'side');
  git(fb.archived, 'switch', '-q', '--detach', lost);
  git(fb.archived, 'merge', '-q', '--no-ff', '--no-commit', 'side');
  const merge = commitFile(fb.archived, 'resolution.txt', 'only in merge\n', 'merge side');
  git(fb.archived, 'switch', '-q', 'archived');
  git(fb.main, 'branch', '-D', '-q', 'pr');
  assert.equal(landedOf(fb.archived), 'ask');
  git(fb.main, 'branch', 'saved', merge);
  assert.equal(landedOf(fb.archived), 'safe');
  git(fb.main, 'branch', '-D', '-q', 'saved');

  const bundled = deleteSafe({ repo: fb.main, sessions: fb.sessions }).removed.find((i) => i.path === fb.archived);
  git(fb.main, 'push', '-q', 'origin', '--delete', 'pr');
  git(fb.main, 'reflog', 'expire', '--expire=now', '--expire-unreachable=now', '--all');
  git(fb.main, 'gc', '-q', '--prune=now');
  git(fb.main, 'fetch', '-q', join(bundled.saved, 'commits.bundle'), 'refs/cleanup/*:refs/restored/*');
  assert.deepEqual([git(fb.main, 'show', `${merge}:resolution.txt`), git(fb.main, 'show', `${lost}:pr.txt`)], ['only in merge\n', 'pull request\n']);
});

test('--remove stops processes, runs companion detach, bundles unreached commits, parses flags, and refuses unresolved/locked/outside/broken worktrees', async (t) => {
  const f = fixture();
  const saved = join(dirname(f.main), 'detached');
  writeFile(join(f.main, '.agents/pstack.json'), JSON.stringify({ companion: { dir: '.git-private', detach: `cp .git-private ${saved}` } }));
  writeFile(join(f.open, '.git-private'), 'gitdir: shared\n');
  writeFile(join(f.open, 'a.txt'), 'four\n');

  const server = await startBgTail(t, f.open);
  const exited = new Promise((done) => server.on('exit', done));
  const [rOpen] = removeLanded({ repo: f.main, worktrees: [f.open] });
  assert.deepEqual([rOpen.removed, rOpen.stopped], [true, 1]);
  await exited;
  assert.equal(readFileSync(saved, 'utf8'), 'gitdir: shared\n');
  assert.match(readFileSync(join(rOpen.saved, 'changes.patch'), 'utf8'), /^\+four$/mu);

  const lost = commitOnDetachedHead(f.archived);
  git(f.archived, 'switch', '-q', 'archived');
  const cli = spawnSync(process.execPath, [SCAN, '--remove', f.archived, '--repo', f.main], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stdout);
  assert.equal(unbundle(f.root, join(cli.stdout.match(/ {2}saved (\S+)/u)?.[1], 'commits.bundle')).show(`${lost}:lost.txt`), 'only here\n');

  const f2 = fixture();
  git(f2.archived, 'switch', '-q', '-c', 'theirs');
  commitFile(f2.archived, 'a.txt', 'theirs\n', 'theirs');
  git(f2.archived, 'switch', '-q', 'archived');
  commitFile(f2.archived, 'a.txt', 'mine\n', 'mine');
  assert.equal(spawnSync('git', ['merge', '-q', 'theirs'], { cwd: f2.archived }).status, 1);
  assert.equal(verdictOf(f2, f2.archived), 'ask');
  const [mergeRes] = removeLanded({ repo: f2.main, worktrees: [f2.archived] });
  assert.equal(mergeRes.removed, false);
  assert.match(mergeRes.reason, /unresolved merge/u);

  rmSync(join(f2.orphan, '.git'));
  const [brokenRes] = removeLanded({ repo: f2.main, worktrees: [f2.orphan] });
  assert.equal(brokenRes.removed, false);
  assert.match(brokenRes.reason, /lost its link/u);

  const f3 = fixture({ outsideAgentRoots: true });
  git(f3.main, 'worktree', 'lock', '--reason', 'owner keeps it', f3.unlanded);
  const kept = spawnSync(process.execPath, [SCAN, '--repo', f3.main, '--remove', f3.main, f3.unlanded, f3.landed], { encoding: 'utf8', env: { ...process.env, TMPDIR: mkTemp('tmp-', f3.root) } });
  assert.equal(kept.status, 1);
  assert.match(kept.stdout, new RegExp(`KEPT  ${f3.main}  git does not list it as a linked worktree`));
  assert.match(kept.stdout, new RegExp(`KEPT  ${f3.unlanded}  locked: owner keeps it`));
  assert.match(kept.stdout, new RegExp(`KEPT  ${f3.landed}  it sits outside the folders agents make worktrees in`));
});

test('findCaches ignores ENOENT and deleteSafe continues past a concurrent vanish without aborting the queue', () => {
  const f = fixture();
  const { envFor, wts } = createT3Env(f, [['vanished', 't3-a-vanished', 't3/a-vanished'], ['surviving', 't3-b-surviving', 't3/b-surviving']], { prefix: 'cleanup-enoent-home-' });
  assert.deepEqual(findCaches(join(f.root, 'vanished-worktree/config'), 2, []), []);
  rmSync(wts.vanished, { force: true, recursive: true });
  const threads = [wts.vanished, wts.surviving].map((worktreePath, i) => ({ archived: true, deleted: false, settled: true, title: i ? 'Surviving' : 'Vanished', worktreePath }));
  const drained = runScanJson(f.main, envFor({ CLEANUP_T3_THREADS_JSON: JSON.stringify(threads) }), ['--delete', '--clean-landed-only']).removed.map((i) => i.path);
  assert.ok(drained.includes(wts.surviving) && !existsSync(wts.surviving));
});

test('deleteSafe prunes orphaned companion worktree records and merged unattached local branches in public and companion repos', (t) => {
  const root = mkTemp('cleanup-companion-prune-');
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const [remotePub, remotePriv] = [join(root, 'remote-pub.git'), join(root, 'remote-priv.git')];
  for (const r of [remotePub, remotePriv]) git(root, 'init', '--bare', '-q', '-b', 'next', r);

  const main = initRepo(join(root, 'main'));
  git(main, 'remote', 'add', 'origin', remotePub);
  writeFile(join(main, '.agents/pstack.json'), JSON.stringify({ companion: { dir: '.git-private' } }));
  commitFile(main, 'a.txt', 'one\n', 'base');
  git(main, 'push', '-q', '-u', 'origin', 'next');
  git(main, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/next');
  git(main, 'branch', 'merged-stale');
  git(main, 'checkout', '-q', '-b', 'unmerged-wip');
  commitFile(main, 'wip.txt', 'wip\n', 'wip');
  git(main, 'checkout', '-q', 'next');
  const activeWt = addWorktree(main, join(root, 'active-wt'), 'active-wt-branch');

  const privGit = join(main, '.git-private');
  const priv = ['--git-dir', privGit];
  const privWt = [...priv, '--work-tree', main];
  for (const args of [['init', '-q', '-b', 'next'], ['config', 'user.email', 't@example.com'], ['config', 'user.name', 't'], ['remote', 'add', 'origin', remotePriv]]) git(main, ...priv, ...args);
  const privTip = commitFile(main, 'secret.txt', 's\n', 'priv base', privWt);
  git(main, ...priv, 'push', '-q', '-u', 'origin', 'next');
  git(main, ...priv, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/next');
  commitFile(main, 'secret2.txt', 's2\n', 'priv ahead', privWt);
  git(main, ...priv, 'push', '-q', 'origin', 'next');
  git(main, ...priv, 'branch', 'priv-merged-stale');
  git(main, ...privWt, 'reset', '-q', '--hard', privTip);
  const orphanPrivDir = join(privGit, 'worktrees/vanished-wt');
  writeFile(join(orphanPrivDir, 'gitdir'), `${join(root, 'does-not-exist/.git-private')}\n`);
  writeFile(join(orphanPrivDir, 'HEAD'), 'ref: refs/heads/next\n');

  const res = deleteSafe({ cleanLandedOnly: true, repo: main, sessions: [{ cwd: activeWt, isArchived: false, isRunning: true, title: 'active' }] });
  assert.deepEqual([res.prunedCompanionWorktrees, existsSync(orphanPrivDir), res.prunedBranches.public, res.prunedBranches.companion], [1, false, 1, 1]);
  const pubBranches = git(main, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n');
  assert.ok(!pubBranches.includes('merged-stale') && pubBranches.includes('next') && pubBranches.includes('unmerged-wip') && pubBranches.includes('active-wt-branch'));
  const privBranches = git(main, ...priv, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n');
  assert.ok(!privBranches.includes('priv-merged-stale') && privBranches.includes('next'));
});

test('commitsAheadOf treats squash-merged worktrees as landed while preserving unmerged worktrees', (t) => {
  const root = mkTemp('cleanup-squash-');
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const bare = join(root, 'origin.git');
  const main = join(root, 'repo');
  git(root, 'init', '--bare', '-q', bare);
  git(root, 'clone', '-q', bare, main);
  git(main, 'checkout', '-qb', 'main');
  git(main, 'config', 'user.email', 'test@example.com');
  git(main, 'config', 'user.name', 'Test');
  writeFile(join(main, 'a.txt'), 'base\n');
  git(main, 'add', 'a.txt');
  git(main, 'commit', '-qm', 'init');
  git(main, 'push', '-qu', 'origin', 'main');
  git(bare, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  git(main, 'remote', 'set-head', 'origin', 'main');

  const squashedWt = join(root, 'wt-squashed');
  const unmergedWt = join(root, 'wt-unmerged');
  const whitespaceDiffWt = join(root, 'wt-whitespace-diff');
  git(main, 'worktree', 'add', '-q', '-b', 'feat/squashed', squashedWt, 'origin/main');
  writeFile(join(squashedWt, 'squashed.txt'), 'landed via squash\n');
  git(squashedWt, 'add', 'squashed.txt');
  git(squashedWt, 'commit', '-qm', 'feat: squashed work part 1');
  writeFile(join(squashedWt, 'squashed-2.txt'), 'part 2\n');
  git(squashedWt, 'add', 'squashed-2.txt');
  git(squashedWt, 'commit', '-qm', 'feat: squashed work part 2');
  const squashedHead = git(squashedWt, 'rev-parse', 'HEAD').trim();

  // Branch whose only difference from main is whitespace inside a literal ("a b" vs "ab").
  git(main, 'worktree', 'add', '-q', '-b', 'feat/ws-diff', whitespaceDiffWt, 'origin/main');
  writeFile(join(whitespaceDiffWt, 'a.txt'), 'const s = "a b";\n');
  git(whitespaceDiffWt, 'add', 'a.txt');
  git(whitespaceDiffWt, 'commit', '-qm', 'feat: spaced literal');
  const whitespaceDiffHead = git(whitespaceDiffWt, 'rev-parse', 'HEAD').trim();

  // Squash-merge the identical diff onto origin/main under a distinct SHA plus a later commit,
  // and commit the whitespace-distinct literal "ab" onto main so git cherry would collide.
  writeFile(join(main, 'squashed.txt'), 'landed via squash\n');
  writeFile(join(main, 'squashed-2.txt'), 'part 2\n');
  git(main, 'add', 'squashed.txt', 'squashed-2.txt');
  git(main, 'commit', '-qm', 'feat: squashed work (#101)');
  writeFile(join(main, 'a.txt'), 'const s = "ab";\n');
  writeFile(join(main, 'other.txt'), 'subsequent commit\n');
  git(main, 'add', 'a.txt', 'other.txt');
  git(main, 'commit', '-qm', 'chore: later commit with distinct literal');
  git(main, 'push', '-q', 'origin', 'main');

  git(main, 'worktree', 'add', '-q', '-b', 'feat/unmerged', unmergedWt, 'origin/main');
  writeFile(join(unmergedWt, 'wip.txt'), 'not landed yet\n');
  git(unmergedWt, 'add', 'wip.txt');
  git(unmergedWt, 'commit', '-qm', 'wip: unmerged change');
  const unmergedHead = git(unmergedWt, 'rev-parse', 'HEAD').trim();

  assert.equal(commitsAheadOf(main, { HEAD: squashedHead }, 'refs/remotes/origin/main'), 0);
  assert.equal(commitsAheadOf(main, { HEAD: unmergedHead }, 'refs/remotes/origin/main'), 1);
  assert.equal(commitsAheadOf(main, { HEAD: whitespaceDiffHead }, 'refs/remotes/origin/main'), 1);

  // A worktree whose landed SHA is recorded in pstack-landings.jsonl stays recognized as landed
  // even after later commits on main overwrite the same lines, while a new commit on top is unmerged.
  writeFile(join(main, 'squashed.txt'), 'overwritten by a later PR\n');
  git(main, 'add', 'squashed.txt');
  git(main, 'commit', '-qm', 'feat: overwrite squashed line');
  git(main, 'push', '-q', 'origin', 'main');
  assert.equal(commitsAheadOf(main, { HEAD: squashedHead }, 'refs/remotes/origin/main'), 2);
  writeFile(join(main, '.git', 'pstack-landings.jsonl'), `${JSON.stringify({ branch: 'main', sha: squashedHead })}\n`);
  assert.equal(commitsAheadOf(main, { HEAD: squashedHead }, 'refs/remotes/origin/main'), 0);
  writeFile(join(squashedWt, 'extra.txt'), 'new unmerged commit after landing\n');
  git(squashedWt, 'add', 'extra.txt');
  git(squashedWt, 'commit', '-qm', 'wip: post-land commit');
  const postLandHead = git(squashedWt, 'rev-parse', 'HEAD').trim();
  assert.equal(commitsAheadOf(main, { HEAD: postLandHead }, 'refs/remotes/origin/main'), 3);
});
