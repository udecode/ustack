import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import test from 'node:test';

import {
  DAY,
  DUP,
  SCAN,
  age,
  commitOnDetachedHead,
  fixture,
  git,
  landedOf,
  pstackFixture,
  quietGit,
  realLsof,
  unbundle,
  verdictOf,
  verdicts,
} from './scan-test-support.mjs';
import { brief, deleteSafe, findCaches, removeLanded, scan } from './scan.mjs';

test('scan classifies live/idle/pinned/unclaimed worktrees, Next.js caches, server locks, invoking worktree, quiet git vs recent files, and brief', async (t) => {
  const f = fixture();
  const deep = join(f.archived, 'l1', 'l2', 'l3', 'l4', '.next-deep', 'dev');
  mkdirSync(deep, { recursive: true });
  writeFileSync(join(deep, 'lock'), '');
  const server = spawn('tail', ['-f', f.lock, f.buildLock, join(deep, 'lock')], { cwd: f.root, stdio: 'ignore' });
  realLsof(t, server.pid);
  await new Promise((done) => setTimeout(done, 250));
  try {
    const now = Date.now();
    const byPath = verdicts(scan({ repo: f.main, sessions: f.sessions, sizes: false, now }).items);
    assert.equal(byPath[f.open], 'keep');
    assert.equal(byPath[f.archived], 'keep', 'deep server lock inside worktree keeps it');
    assert.equal(byPath[f.landed], 'safe');
    assert.equal(byPath[f.unlanded], 'safe');
    assert.equal(byPath[f.orphan], 'keep');
    assert.equal(verdicts(scan({ repo: f.main, sessions: f.sessions, sizes: false, now: now + 2 * DAY }).items)[f.orphan], 'safe');
    assert.equal(byPath[join(f.caches, '.next', 'dev')], 'keep');
    assert.equal(byPath[join(f.caches, '.next', 'cache')], 'keep');
    assert.equal(byPath[join(f.caches, '.next-plite', 'dev')], 'keep');
    assert.equal(byPath[join(f.caches, '.next-plite', 'cache')], 'safe');
    assert.equal(byPath[join(f.caches, '.next-s5')], 'keep');
    assert.equal(byPath[join(f.caches, '.next-3000')], 'keep');
    assert.equal(byPath[f.keptPort], 'safe');
    assert.equal(byPath[join(f.caches, '.next-3001')], 'keep');
    assert.equal(byPath[join(f.caches, '.next-chip-a1')], 'safe');
    assert.equal(byPath[f.keptCache], 'safe');

    const unclaimed = f.sessions.filter((s) => s.cwd !== f.orphan);
    assert.equal(verdicts(scan({ repo: f.main, sessions: unclaimed, sizes: false, now }).items)[f.orphan], 'keep');
    const later = verdicts(scan({ repo: f.main, sessions: unclaimed, sizes: false, now: now + 3 * DAY }).items);
    assert.equal(later[f.orphan], 'safe');
    assert.equal(later[join(f.caches, '.next-3000')], 'safe');

    // Pinned archived session stays keep; invoking worktree stays keep.
    const pinned = f.sessions.map((s) => (s.cwd === f.landed ? { ...s, pinned: true } : s));
    assert.equal(verdicts(scan({ repo: f.main, sessions: pinned, sizes: false, now }).items)[f.landed], 'keep');
    const fromWt = verdicts(scan({ repo: f.landed, sessions: f.sessions, sizes: false, now }).items);
    assert.equal(fromWt[f.landed], 'keep');
    assert.equal(fromWt[f.unlanded], 'safe');

    // quietGit vs recent file write on unclaimed worktree.
    quietGit(f.orphan, 3);
    assert.equal(verdictOf({ ...f, sessions: unclaimed }, f.orphan), 'safe');
    mkdirSync(join(f.orphan, 'artifacts'));
    const proof = join(f.orphan, 'artifacts', 'proof.log');
    writeFileSync(proof, 'fresh\n');
    assert.equal(verdictOf({ ...f, sessions: unclaimed }, f.orphan), 'keep');
    age(proof, 3);
    assert.equal(verdictOf({ ...f, sessions: unclaimed }, f.orphan), 'safe');

    assert.equal(
      brief({ repo: f.main, now }),
      'cleanup: 0 worktrees and 3 Next cache folders here show no git or cache writes for 3 days; /cleanup removes the ones nothing uses and lists the rest.'
    );
  } finally {
    server.kill();
  }
});

test('scan respects agent folders/branches, --repos discovery, submodules, nested worktrees, and cache-named worktrees', () => {
  const f = fixture();
  const codex = join(f.root, 'ellie-codex-lane');
  const claude = join(f.root, 'ellie-claude-lane');
  const proof = join(f.root, 'ellie-proof');
  git(f.main, 'worktree', 'add', '-q', '-b', 'codex/lane', codex);
  git(f.main, 'worktree', 'add', '-q', '-b', 'claude/lane', claude);
  git(f.main, 'worktree', 'add', '-q', '--detach', proof);
  for (const p of [codex, claude, proof, f.orphan]) quietGit(p, 3);
  const elsewhere = realpathSync(mkdtempSync(join(f.root, 'tmp-')));
  const run = spawnSync(process.execPath, [SCAN, '--repo', f.main, '--no-sizes'], { encoding: 'utf8', env: { ...process.env, TMPDIR: elsewhere } });
  for (const p of [codex, claude, proof]) assert.match(run.stdout, new RegExp(`SAFE .*${p} `), run.stdout);
  assert.match(run.stdout, new RegExp(`ASK .*${f.orphan}  it sits outside the folders agents make worktrees in`), run.stdout);

  // Submodule with uncommitted work, nested worktree, and cache-named worktree.
  const lib = join(f.root, 'lib');
  mkdirSync(lib);
  git(lib, 'init', '-q', '-b', 'main');
  writeFileSync(join(lib, 'x.txt'), 'x\n');
  git(lib, 'add', 'x.txt');
  git(lib, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'x');
  git(f.archived, 'submodule', 'add', '-q', lib, 'sub');
  git(f.archived, 'commit', '-q', '-m', 'add sub');
  writeFileSync(join(f.archived, 'sub', 'x.txt'), 'dirty\n');
  assert.equal(verdictOf(f, f.archived), 'ask');

  git(f.main, 'worktree', 'add', '-q', '--detach', join(f.landed, 'artifacts', 'inner'));
  assert.equal(verdictOf(f, f.landed), 'ask');

  const cacheNamed = join(f.unlanded, 'apps', 'www', '.next-review');
  git(f.main, 'worktree', 'add', '-q', '--detach', cacheNamed);
  for (const p of [cacheNamed, join(cacheNamed, '.git')]) age(p, 5);
  assert.deepEqual(
    scan({ repo: f.main, sessions: f.sessions, sizes: false })
      .items.filter((i) => i.path === cacheNamed)
      .map((i) => i.kind),
    ['worktree']
  );

  // --repos scans only repos with linked worktrees.
  const repos = realpathSync(mkdtempSync(join(tmpdir(), 'cleanup-repos-')));
  for (const name of ['with', 'without']) {
    mkdirSync(join(repos, name));
    git(join(repos, name), 'init', '-q', '-b', 'next');
    git(join(repos, name), '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base');
  }
  git(join(repos, 'with'), 'worktree', 'add', '-q', '-b', 'w', join(repos, 'with-w'));
  const out = execFileSync('node', [SCAN, '--repos', repos, '--no-sizes'], { cwd: repos, encoding: 'utf8' });
  assert.ok(out.includes(`## ${join(repos, 'with')}\n`) && out.includes(join(repos, 'with-w')) && !out.includes(join(repos, 'without')));

  // --repos isolates a failing repo, still processes subsequent repos, reports the error, and exits nonzero.
  const isoRepos = realpathSync(mkdtempSync(join(tmpdir(), 'cleanup-repos-iso-')));
  for (const name of ['a-broken', 'z-good']) {
    mkdirSync(join(isoRepos, name));
    git(join(isoRepos, name), 'init', '-q', '-b', 'next');
    git(join(isoRepos, name), '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base');
    git(join(isoRepos, name), 'worktree', 'add', '-q', '-b', `${name}-w`, join(isoRepos, `${name}-w`));
  }
  writeFileSync(join(isoRepos, 'a-broken', '.git', 'worktrees', 'a-broken-w', 'index'), 'corrupt-index');
  const isoText = spawnSync(process.execPath, [SCAN, '--repos', isoRepos, '--no-sizes'], { cwd: isoRepos, encoding: 'utf8' });
  assert.equal(isoText.status, 1);
  assert.ok(isoText.stderr.includes(join(isoRepos, 'a-broken')), isoText.stderr);
  assert.ok(isoText.stdout.includes(`## ${join(isoRepos, 'a-broken')}\nERROR  `), isoText.stdout);
  assert.ok(isoText.stdout.includes(`## ${join(isoRepos, 'z-good')}\n`) && isoText.stdout.includes(join(isoRepos, 'z-good-w')), isoText.stdout);

  const isoJson = spawnSync(process.execPath, [SCAN, '--repos', isoRepos, '--no-sizes', '--json'], { cwd: isoRepos, encoding: 'utf8' });
  assert.equal(isoJson.status, 1);
  assert.ok(isoJson.stderr.includes(join(isoRepos, 'a-broken')), isoJson.stderr);
  const parsed = JSON.parse(isoJson.stdout);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].main, join(isoRepos, 'a-broken'));
  assert.ok(typeof parsed[0].error === 'string' && parsed[0].error.length > 0);
  assert.equal(parsed[1].main, join(isoRepos, 'z-good'));
  assert.ok(parsed[1].items.some((item) => item.path === join(isoRepos, 'z-good-w')));
});

test('--landed verifies checkout parity, concurrent patches, staged/duplicate/case/symlink/build-log hazards, and pstack artifacts/squashes', () => {
  // Plain repo cases
  const f = fixture();
  assert.equal(spawnSync(process.execPath, [SCAN, '--landed', f.landed]).status, 0);
  assert.equal(spawnSync(process.execPath, [SCAN, '--landed'], { cwd: f.landed }).status, 0);

  // Concurrent patch in same file + ignored copies & node_modules/dist pass.
  const card = DUP.replace('head 0', 'HEAD 0');
  writeFileSync(join(f.archived, 'dup.txt'), card);
  writeFileSync(join(f.main, 'dup.txt'), card.replace('tail 9', 'TAIL 9'));
  writeFileSync(join(f.main, '.env.local'), 'KEY=1\n');
  writeFileSync(join(f.archived, '.env.local'), 'KEY=1\n');
  mkdirSync(join(f.archived, 'node_modules', 'pkg'), { recursive: true });
  writeFileSync(join(f.archived, 'node_modules', 'pkg', 'index.js'), '');
  mkdirSync(join(f.archived, 'packages', 'p', 'dist'), { recursive: true });
  writeFileSync(join(f.archived, 'packages', 'p', 'dist', 'index.js'), '');
  assert.equal(landedOf(f.archived), 'safe');

  // Unique .env.local fails CLI.
  writeFileSync(join(f.landed, '.env.local'), 'ONLY_HERE=1\n');
  assert.equal(spawnSync(process.execPath, [SCAN, '--landed', f.landed]).status, 1);

  // Proof log under artifacts/run/build asks; symlink resolving back into worktree asks; staged-differs asks; dup reverse patch asks; case-only rename asks.
  const f2 = fixture();
  mkdirSync(join(f2.archived, 'artifacts', 'run', 'build'), { recursive: true });
  writeFileSync(join(f2.archived, 'artifacts', 'run', 'build', 'mutants-a1.log'), 'caught\n');
  assert.equal(landedOf(f2.archived), 'ask');
  symlinkSync(join(f2.archived, 'artifacts'), join(f2.main, 'artifacts'));
  assert.equal(landedOf(f2.archived), 'ask');

  writeFileSync(join(f2.orphan, 'a.txt'), 'staged only\n');
  git(f2.orphan, 'add', 'a.txt');
  writeFileSync(join(f2.orphan, 'a.txt'), 'one\n');
  assert.equal(landedOf(f2.orphan), 'ask');

  writeFileSync(join(f2.open, 'dup.txt'), DUP.replace('OLD', 'NEW'));
  assert.equal(landedOf(f2.open), 'ask');

  git(f2.landed, 'mv', 'dup.txt', 'Dup.txt');
  assert.equal(landedOf(f2.landed), 'ask');

  // Pstack repo: .source ignored, missing run artifacts ask until checkout holds copy, reflog squash & landed unreached commit pass.
  const p = pstackFixture();
  mkdirSync(join(p.archived, 'apps', 'www', '.source'), { recursive: true });
  writeFileSync(join(p.archived, 'apps', 'www', '.source', 'browser.ts'), 'gen\n');
  assert.equal(landedOf(p.archived), 'safe');
  mkdirSync(join(p.archived, 'docs', 'plans', 'artifacts', 'run'), { recursive: true });
  writeFileSync(join(p.archived, 'docs', 'plans', 'artifacts', 'run', 'proof.log'), 'exit 0\n');
  assert.equal(landedOf(p.archived), 'ask');
  mkdirSync(join(p.main, 'docs', 'plans', 'artifacts', 'run'), { recursive: true });
  writeFileSync(join(p.main, 'docs', 'plans', 'artifacts', 'run', 'proof.log'), 'merged\n');
  assert.equal(landedOf(p.archived), 'safe');

  for (const name of ['b.txt', 'c.txt']) {
    writeFileSync(join(p.open, name), `${name}\n`);
    git(p.open, 'add', name);
    git(p.open, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', name);
  }
  git(p.open, 'reset', '-q', '--soft', 'HEAD~2');
  git(p.open, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'squashed');
  assert.equal(landedOf(p.open), 'safe');

  commitOnDetachedHead(p.orphan);
  git(p.orphan, 'switch', '-q', 'orphan');
  writeFileSync(join(p.main, 'lost.txt'), 'only here\n');
  git(p.main, 'add', 'lost.txt');
  git(p.main, 'commit', '-q', '-m', 'landed squash');
  assert.equal(landedOf(p.orphan), 'safe');
});

test('--delete removes safe set, saves patches/staged/force-added/ignored/FIFOs, keeps process-held worktrees, and cleans stale refs/saves', async (t) => {
  const f = fixture();
  const proc = spawn('tail', ['-f', '/dev/null'], { cwd: f.landed, stdio: 'ignore' });
  realLsof(t, proc.pid);
  await new Promise((done) => setTimeout(done, 200));

  // Set up archived with staged-differs + FIFO + ignored file, and stale/fresh cleanup refs & week-old saves.
  writeFileSync(join(f.archived, 'a.txt'), 'draft\n');
  git(f.archived, 'add', 'a.txt');
  writeFileSync(join(f.archived, 'a.txt'), 'one\n');
  writeFileSync(join(f.archived, '.env.local'), 'ONLY_HERE=1\n');
  mkdirSync(join(f.archived, 'artifacts'));
  execFileSync('mkfifo', [join(f.archived, 'artifacts', 'pipe')]);
  writeFileSync(join(f.archived, 'artifacts', 'proof.log'), 'exit 0\n');
  writeFileSync(join(f.archived, 'artifacts', 'tracked.log'), 'forced\n');
  git(f.archived, 'add', '-f', 'artifacts/tracked.log');

  const head = git(f.main, 'rev-parse', 'HEAD').trim();
  const cleanup = join(f.main, '.git', 'cleanup');
  const [staleRef, freshRef] = [`proof-${(Date.now() - 2 * DAY).toString(36)}-abcdef`, `proof-${Date.now().toString(36)}-abcdef`];
  for (const each of [staleRef, freshRef]) {
    git(f.main, 'update-ref', `refs/cleanup/${each}/1`, head);
    mkdirSync(join(cleanup, `${each}.partial`), { recursive: true });
  }
  const [oldFolder, oldPatch, recentPatch, report] = ['old-wt-mvbdgkzl-abcdef', 'old-clone-mvbdgkzl.patch', 'recent-clone.patch', 'last-run'].map((n) => join(cleanup, n));
  mkdirSync(oldFolder, { recursive: true });
  writeFileSync(join(oldFolder, 'changes.patch'), 'x\n');
  for (const p of [oldPatch, recentPatch, report]) writeFileSync(p, 'x\n');
  for (const p of [oldFolder, oldPatch, report]) age(p, 3);
  age(recentPatch, 1);

  try {
    const { removed } = deleteSafe({ repo: f.main, sessions: f.sessions });
    assert.ok(existsSync(f.landed), 'process-held worktree stays');
    assert.ok(existsSync(f.open) && existsSync(f.orphan));
    assert.ok(!existsSync(f.archived) && !existsSync(f.unlanded));

    const archSaved = removed.find((i) => i.path === f.archived).saved;
    assert.match(readFileSync(join(archSaved, 'staged.patch'), 'utf8'), /^\+draft$/mu);
    assert.match(readFileSync(join(archSaved, 'changes.patch'), 'utf8'), /^\+forced$/mu);
    assert.equal(readFileSync(join(archSaved, 'ignored', '.env.local'), 'utf8'), 'ONLY_HERE=1\n');
    assert.equal(readFileSync(join(archSaved, 'ignored', 'artifacts', 'proof.log'), 'utf8'), 'exit 0\n');

    const unSaved = removed.find((i) => i.path === f.unlanded).saved;
    assert.match(readFileSync(join(unSaved, 'worktree'), 'utf8'), /^branch refs\/heads\/unlanded$/mu);
    assert.match(readFileSync(join(unSaved, 'changes.patch'), 'utf8'), /^\+three$/mu);
    git(f.main, 'checkout', '-q', '--', 'a.txt');
    git(f.main, 'apply', '--check', join(unSaved, 'changes.patch'));

    assert.equal(git(f.main, 'for-each-ref', '--format=%(refname)', 'refs/cleanup/').trim(), `refs/cleanup/${freshRef}/1`);
    assert.deepEqual(
      readdirSync(cleanup).filter((n) => n.endsWith('.partial')),
      [`${freshRef}.partial`]
    );
    assert.ok(!existsSync(oldFolder) && !existsSync(oldPatch) && existsSync(recentPatch) && existsSync(report));
  } finally {
    proc.kill();
  }

  // Pstack project copies only run artifacts, never generated .source/.
  const p = pstackFixture();
  mkdirSync(join(p.archived, 'apps', 'www', '.source'), { recursive: true });
  writeFileSync(join(p.archived, 'apps', 'www', '.source', 'browser.ts'), 'gen\n');
  mkdirSync(join(p.archived, 'docs', 'plans', 'artifacts', 'run'), { recursive: true });
  writeFileSync(join(p.archived, 'docs', 'plans', 'artifacts', 'run', 'proof.log'), 'exit 0\n');
  const pSaved = join(deleteSafe({ repo: p.main, sessions: p.sessions }).removed.find((i) => i.path === p.archived).saved, 'ignored');
  assert.equal(readFileSync(join(pSaved, 'docs', 'plans', 'artifacts', 'run', 'proof.log'), 'utf8'), 'exit 0\n');
  assert.ok(!existsSync(join(pSaved, 'apps')));
});

test('--delete handles save failures, same-ms collisions, missing folders, lost .git links, and unreached/PR-branch bundles', () => {
  // Save failure rollback (chmod 000), missing folder, lost .git link (empty vs files), same-ms collision.
  const f = fixture();
  const paths = ['x', 'y'].map((parent) => {
    const p = join(f.root, parent, 'proof');
    git(f.main, 'worktree', 'add', '-q', '-b', `proof-${parent}`, p);
    mkdirSync(join(p, 'artifacts'));
    writeFileSync(join(p, 'artifacts', 'p.log'), `${parent}\n`);
    return p;
  });
  // Missing folder (with unreached commit bundled from git record)
  const lostMissing = commitOnDetachedHead(f.unlanded);
  git(f.unlanded, 'switch', '-q', 'unlanded');
  renameSync(f.unlanded, `${f.unlanded}-moved`);
  // Lost .git link: empty with symlink vs non-empty
  rmSync(f.landed, { recursive: true });
  mkdirSync(join(f.landed, 'packages', 'p'), { recursive: true });
  symlinkSync(f.main, join(f.landed, 'node_modules'));
  rmSync(join(f.archived, '.git'));

  const sessions = [...f.sessions, ...paths.map((cwd) => ({ cwd, isArchived: true, title: 'done' }))];
  const clock = Date.now;
  const at = clock() + 1000;
  Date.now = () => at;
  let res;
  try {
    res = deleteSafe({ repo: f.main, sessions });
  } finally {
    Date.now = clock;
  }
  assert.ok(!existsSync(f.landed) && existsSync(join(f.main, 'a.txt')), 'empty broken worktree removed, symlink target kept');
  assert.ok(existsSync(join(f.archived, 'a.txt')), 'non-empty broken worktree kept');
  assert.ok(existsSync(`${f.unlanded}-moved`));
  assert.equal(unbundle(f.root, join(res.removed.find((i) => i.path === f.unlanded).saved, 'commits.bundle')).show(`${lostMissing}:lost.txt`), 'only here\n');
  for (const [p, parent] of [
    [paths[0], 'x'],
    [paths[1], 'y'],
  ]) {
    assert.equal(readFileSync(join(res.removed.find((i) => i.path === p).saved, 'ignored', 'artifacts', 'p.log'), 'utf8'), `${parent}\n`);
  }

  if (process.getuid?.() !== 0) {
    const fLock = fixture();
    mkdirSync(join(fLock.archived, 'artifacts'));
    const locked = join(fLock.archived, 'artifacts', 'b.log');
    writeFileSync(locked, 'b\n');
    chmodSync(locked, 0);
    try {
      const item = deleteSafe({ repo: fLock.main, sessions: fLock.sessions }).items.find((i) => i.path === fLock.archived);
      assert.match(item.reason, /^removal failed: /u);
      assert.ok(existsSync(locked));
      assert.deepEqual(
        readdirSync(join(fLock.main, '.git', 'cleanup')).filter((n) => n.startsWith('archived-')),
        []
      );
    } finally {
      chmodSync(locked, 0o644);
    }
  }

  // Unreached merge commit & PR-branch ancestor survive branch deletion + gc via commits.bundle.
  const fb = fixture();
  const remote = join(fb.root, 'remote.git');
  git(fb.root, 'init', '-q', '--bare', '-b', 'next', remote);
  git(fb.main, 'remote', 'add', 'origin', remote);
  git(fb.main, 'push', '-q', 'origin', 'next');
  git(fb.main, 'remote', 'set-head', 'origin', 'next');
  git(fb.archived, 'switch', '-q', '-c', 'pr');
  writeFileSync(join(fb.archived, 'pr.txt'), 'pull request\n');
  git(fb.archived, 'add', 'pr.txt');
  git(fb.archived, 'commit', '-q', '-m', 'pr');
  git(fb.archived, 'push', '-q', 'origin', 'pr');
  const lost = commitOnDetachedHead(fb.archived);
  git(fb.archived, 'switch', '-q', '-c', 'side', 'next');
  writeFileSync(join(fb.archived, 'side.txt'), 'side\n');
  git(fb.archived, 'add', 'side.txt');
  git(fb.archived, 'commit', '-q', '-m', 'side');
  git(fb.archived, 'switch', '-q', '--detach', lost);
  git(fb.archived, 'merge', '-q', '--no-ff', '--no-commit', 'side');
  writeFileSync(join(fb.archived, 'resolution.txt'), 'only in merge\n');
  git(fb.archived, 'add', 'resolution.txt');
  git(fb.archived, 'commit', '-q', '-m', 'merge side');
  const merge = git(fb.archived, 'rev-parse', 'HEAD').trim();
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
  assert.equal(git(fb.main, 'show', `${merge}:resolution.txt`), 'only in merge\n');
  assert.equal(git(fb.main, 'show', `${lost}:pr.txt`), 'pull request\n');
});

test('--remove stops processes, runs companion detach, bundles unreached commits, parses flags, and refuses unresolved/locked/outside/broken worktrees', async (t) => {
  const f = fixture();
  const saved = join(dirname(f.main), 'detached');
  mkdirSync(join(f.main, '.agents'), { recursive: true });
  writeFileSync(join(f.main, '.agents/pstack.json'), JSON.stringify({ companion: { dir: '.git-private', detach: `cp .git-private ${saved}` } }));
  writeFileSync(join(f.open, '.git-private'), 'gitdir: shared\n');
  writeFileSync(join(f.open, 'a.txt'), 'four\n');

  const server = spawn('tail', ['-f', '/dev/null'], { cwd: f.open, stdio: 'ignore' });
  realLsof(t, server.pid);
  await new Promise((done) => setTimeout(done, 200));
  const exited = new Promise((done) => server.on('exit', done));
  const [rOpen] = removeLanded({ repo: f.main, worktrees: [f.open] });
  assert.equal(rOpen.removed, true, rOpen.reason);
  assert.equal(rOpen.stopped, 1);
  await exited;
  assert.equal(readFileSync(saved, 'utf8'), 'gitdir: shared\n');
  assert.match(readFileSync(join(rOpen.saved, 'changes.patch'), 'utf8'), /^\+four$/mu);

  // CLI --remove bundles unreached commit and stops path parsing at next flag.
  const lost = commitOnDetachedHead(f.archived);
  git(f.archived, 'switch', '-q', 'archived');
  const cli = spawnSync(process.execPath, [SCAN, '--remove', f.archived, '--repo', f.main], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stdout);
  const bundleDir = cli.stdout.match(/ {2}saved (\S+)/u)?.[1];
  assert.equal(unbundle(f.root, join(bundleDir, 'commits.bundle')).show(`${lost}:lost.txt`), 'only here\n');

  // Refusals: unresolved merge, lost .git link with files, main checkout, locked, outside agent folders.
  const f2 = fixture();
  git(f2.archived, 'switch', '-q', '-c', 'theirs');
  writeFileSync(join(f2.archived, 'a.txt'), 'theirs\n');
  git(f2.archived, 'commit', '-q', '-am', 'theirs');
  git(f2.archived, 'switch', '-q', 'archived');
  writeFileSync(join(f2.archived, 'a.txt'), 'mine\n');
  git(f2.archived, 'commit', '-q', '-am', 'mine');
  assert.equal(spawnSync('git', ['merge', '-q', 'theirs'], { cwd: f2.archived }).status, 1);
  assert.equal(verdictOf(f2, f2.archived), 'ask');
  const [mergeRes] = removeLanded({ repo: f2.main, worktrees: [f2.archived] });
  assert.equal(mergeRes.removed, false);
  assert.match(mergeRes.reason, /unresolved merge/u);

  rmSync(join(f2.orphan, '.git'));
  const [brokenRes] = removeLanded({ repo: f2.main, worktrees: [f2.orphan] });
  assert.equal(brokenRes.removed, false);
  assert.match(brokenRes.reason, /lost its link/u);

  git(f2.main, 'worktree', 'lock', '--reason', 'owner keeps it', f2.unlanded);
  const elsewhere = realpathSync(mkdtempSync(join(f2.root, 'tmp-')));
  const kept = spawnSync(process.execPath, [SCAN, '--repo', f2.main, '--remove', f2.main, f2.unlanded, f2.landed], {
    encoding: 'utf8',
    env: { ...process.env, TMPDIR: elsewhere },
  });
  assert.equal(kept.status, 1);
  assert.match(kept.stdout, new RegExp(`KEPT  ${f2.main}  git does not list it as a linked worktree`));
  assert.match(kept.stdout, new RegExp(`KEPT  ${f2.unlanded}  locked: owner keeps it`));
  assert.match(kept.stdout, new RegExp(`KEPT  ${f2.landed}  it sits outside the folders agents make worktrees in`));
});

test('findCaches ignores ENOENT and deleteSafe continues past a concurrent vanish without aborting the queue', () => {
  const f = fixture();
  const remote = join(f.root, 'remote.git');
  git(f.root, 'init', '-q', '--bare', '-b', 'next', remote);
  git(f.main, 'remote', 'add', 'origin', remote);
  git(f.main, 'push', '-q', 'origin', 'next');
  git(f.main, 'remote', 'set-head', 'origin', 'next');

  assert.deepEqual(findCaches(join(f.root, 'vanished-worktree', 'config'), 2, []), []);

  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cleanup-enoent-home-')));
  const wtRoot = join(home, '.t3', 'worktrees', 'repo');
  mkdirSync(wtRoot, { recursive: true });
  const wtVanished = join(wtRoot, 't3-a-vanished');
  const wtSurviving = join(wtRoot, 't3-b-surviving');
  git(f.main, 'worktree', 'add', '-q', '-b', 't3/a-vanished', wtVanished);
  git(f.main, 'worktree', 'add', '-q', '-b', 't3/b-surviving', wtSurviving);

  // Remove the first worktree directory directly (leaving git's worktree record intact) to simulate a concurrent delete.
  rmSync(wtVanished, { force: true, recursive: true });

  const threads = [
    { archived: true, deleted: false, settled: true, title: 'Vanished', worktreePath: wtVanished },
    { archived: true, deleted: false, settled: true, title: 'Surviving', worktreePath: wtSurviving },
  ];
  const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'cleanup-enoent-tmp-')));
  const env = { ...process.env, CLEANUP_T3_THREADS_JSON: JSON.stringify(threads), HOME: home, TMPDIR: elsewhere };

  const drainRun = spawnSync(process.execPath, [SCAN, '--repo', f.main, '--delete', '--clean-landed-only', '--json'], { encoding: 'utf8', env });
  assert.equal(drainRun.status, 0, drainRun.stderr);
  const drained = JSON.parse(drainRun.stdout).removed.map((item) => item.path);
  assert.ok(drained.includes(wtSurviving), `expected surviving worktree to be drained, got ${JSON.stringify(drained)}`);
  assert.ok(!existsSync(wtSurviving));
});

test('deleteSafe prunes orphaned companion worktree records and merged unattached local branches in public and companion repos', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cleanup-companion-prune-')));
  try {
    const remotePub = join(root, 'remote-pub.git');
    const remotePriv = join(root, 'remote-priv.git');
    git(root, 'init', '--bare', '-q', '-b', 'next', remotePub);
    git(root, 'init', '--bare', '-q', '-b', 'next', remotePriv);

    const main = join(root, 'main');
    mkdirSync(main);
    git(main, 'init', '-q', '-b', 'next');
    git(main, 'config', 'user.email', 't@example.com');
    git(main, 'config', 'user.name', 't');
    git(main, 'remote', 'add', 'origin', remotePub);
    mkdirSync(join(main, '.agents'), { recursive: true });
    writeFileSync(join(main, '.agents', 'pstack.json'), JSON.stringify({ companion: { dir: '.git-private' } }));
    writeFileSync(join(main, 'a.txt'), 'one\n');
    git(main, 'add', '-A');
    git(main, 'commit', '-q', '-m', 'base');
    git(main, 'push', '-q', '-u', 'origin', 'next');
    git(main, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/next');

    // Create a merged unattached branch, an unmerged branch, and an active worktree branch in public.
    git(main, 'branch', 'merged-stale');
    git(main, 'checkout', '-q', '-b', 'unmerged-wip');
    writeFileSync(join(main, 'wip.txt'), 'wip\n');
    git(main, 'add', 'wip.txt');
    git(main, 'commit', '-q', '-m', 'wip');
    git(main, 'checkout', '-q', 'next');
    const activeWt = join(root, 'active-wt');
    git(main, 'worktree', 'add', '-q', '-b', 'active-wt-branch', activeWt);

    // Initialize companion .git-private repo with a merged branch and an orphaned worktree record.
    const privGit = join(main, '.git-private');
    git(main, '--git-dir', privGit, 'init', '-q', '-b', 'next');
    git(main, '--git-dir', privGit, 'config', 'user.email', 't@example.com');
    git(main, '--git-dir', privGit, 'config', 'user.name', 't');
    git(main, '--git-dir', privGit, 'remote', 'add', 'origin', remotePriv);
    writeFileSync(join(main, 'secret.txt'), 's\n');
    git(main, '--git-dir', privGit, '--work-tree', main, 'add', 'secret.txt');
    git(main, '--git-dir', privGit, '--work-tree', main, 'commit', '-q', '-m', 'priv base');
    git(main, '--git-dir', privGit, 'push', '-q', '-u', 'origin', 'next');
    git(main, '--git-dir', privGit, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/next');
    // Advance companion origin/next ahead of local companion HEAD to prove stale HEAD still prunes merged branches.
    const privTip = git(main, '--git-dir', privGit, 'rev-parse', 'HEAD').trim();
    writeFileSync(join(main, 'secret2.txt'), 's2\n');
    git(main, '--git-dir', privGit, '--work-tree', main, 'add', 'secret2.txt');
    git(main, '--git-dir', privGit, '--work-tree', main, 'commit', '-q', '-m', 'priv ahead');
    git(main, '--git-dir', privGit, 'push', '-q', 'origin', 'next');
    git(main, '--git-dir', privGit, 'branch', 'priv-merged-stale');
    git(main, '--git-dir', privGit, '--work-tree', main, 'reset', '-q', '--hard', privTip);
    const orphanPrivDir = join(privGit, 'worktrees', 'vanished-wt');
    mkdirSync(orphanPrivDir, { recursive: true });
    writeFileSync(join(orphanPrivDir, 'gitdir'), `${join(root, 'does-not-exist', '.git-private')}\n`);
    writeFileSync(join(orphanPrivDir, 'HEAD'), 'ref: refs/heads/next\n');

    const res = deleteSafe({
      cleanLandedOnly: true,
      repo: main,
      sessions: [{ cwd: activeWt, isArchived: false, isRunning: true, title: 'active' }],
    });
    assert.equal(res.prunedCompanionWorktrees, 1);
    assert.equal(existsSync(orphanPrivDir), false);
    assert.equal(res.prunedBranches.public, 1);
    assert.equal(res.prunedBranches.companion, 1);

    const pubBranches = git(main, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n');
    assert.ok(!pubBranches.includes('merged-stale'));
    assert.ok(pubBranches.includes('next'));
    assert.ok(pubBranches.includes('unmerged-wip'));
    assert.ok(pubBranches.includes('active-wt-branch'));

    const privBranches = git(main, '--git-dir', privGit, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n');
    assert.ok(!privBranches.includes('priv-merged-stale'));
    assert.ok(privBranches.includes('next'));
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
