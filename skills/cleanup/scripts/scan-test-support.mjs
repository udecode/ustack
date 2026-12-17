import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { landed, scan } from './scan.mjs';

Object.assign(process.env, {
  CODEX_HOME: mkdtempSync(join(tmpdir(), 'cleanup-codex-')),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
});

const LSOF = execFileSync('sh', ['-c', 'command -v lsof'], { encoding: 'utf8' }).trim();
const BIN = mkdtempSync(join(tmpdir(), 'cleanup-bin-'));
writeFileSync(
  join(BIN, 'lsof'),
  `#!/bin/sh\nif [ -n "$CLEANUP_REAL_LSOF_PID" ]; then\n  case " $* " in *" cwd "*) '${LSOF}' -a -p "$CLEANUP_REAL_LSOF_PID" "$@"; exit 0 ;; esac\n  exec '${LSOF}' -a -p "$CLEANUP_REAL_LSOF_PID" "$@"\nfi\n[ -n "$CLEANUP_REAL_LSOF" ] && exec '${LSOF}' "$@"\ncase " $* " in *" cwd "*) exit 0 ;; esac\nexit 1\n`,
  { mode: 0o755 }
);
process.env.PATH = `${BIN}:${process.env.PATH}`;

export const realLsof = (t, pid) => {
  if (pid) process.env.CLEANUP_REAL_LSOF_PID = String(pid);
  else process.env.CLEANUP_REAL_LSOF = '1';
  t.after(() => {
    delete process.env.CLEANUP_REAL_LSOF;
    delete process.env.CLEANUP_REAL_LSOF_PID;
  });
};

export const DAY = 86_400_000;
export const SCAN = join(dirname(fileURLToPath(import.meta.url)), 'scan.mjs');
export const BLOCK = (word) => `a\nb\nc\n${word}\nd\ne\nf\n`;
export const FILLER = (tag) => Array.from({ length: 10 }, (_, n) => `${tag} ${n}\n`).join('');
export const DUP = `${FILLER('head')}${BLOCK('OLD')}${FILLER('middle')}${BLOCK('NEW')}${FILLER('tail')}`;

export const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'protocol.file.allow=always', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

export const age = (path, days) => {
  const old = new Date(Date.now() - days * DAY);
  utimesSync(path, old, old);
};

export const ageTree = (path, days) => {
  if (statSync(path).isDirectory()) for (const name of readdirSync(path)) ageTree(join(path, name), days);
  age(path, days);
};

const FIXTURE_WORKTREES = ['open', 'archived', 'landed', 'unlanded', 'orphan'];
let fixtureTemplate;

function baseFixture() {
  if (fixtureTemplate) return fixtureTemplate;
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cleanup-scan-tpl-')));
  const main = join(root, 'main');
  mkdirSync(main);
  git(main, 'init', '-q', '-b', 'next');
  git(main, 'config', 'user.email', 't@example.com');
  git(main, 'config', 'user.name', 't');
  writeFileSync(join(main, 'a.txt'), 'one\n');
  writeFileSync(join(main, 'dup.txt'), DUP);
  writeFileSync(join(main, '.gitignore'), '.next*\nartifacts/\nnode_modules/\n.env.local\ndist/\n');
  mkdirSync(join(main, 'packages', 'p'), { recursive: true });
  writeFileSync(join(main, 'packages', 'p', 'package.json'), '{}\n');
  git(main, 'add', '-A');
  git(main, 'commit', '-q', '-m', 'base');
  const wt = (name) => {
    const p = join(root, name);
    git(main, 'worktree', 'add', '-q', '-b', name, p);
    return p;
  };
  const open = wt('open');
  wt('archived');
  const landedWt = wt('landed');
  writeFileSync(join(landedWt, 'a.txt'), 'two\n');
  writeFileSync(join(landedWt, 'new.txt'), 'new\n');
  writeFileSync(join(main, 'a.txt'), 'two\n');
  writeFileSync(join(main, 'new.txt'), 'new\n');
  writeFileSync(join(wt('unlanded'), 'a.txt'), 'three\n');
  wt('orphan');
  const caches = join(main, 'apps', 'www');
  for (const [name, days] of Object.entries({ '.next': 5, '.next-plite': 5, '.next-3000': 5, '.next-3001': 5, '.next-chip-a1': 5, '.next-s5': 3 })) {
    const dev = join(caches, name, 'dev');
    mkdirSync(dev, { recursive: true });
    if (name === '.next-3001') writeFileSync(join(dev, 'lock'), '');
    if (name === '.next-s5') writeFileSync(join(caches, name, 'BUILD_ID'), 'b\n');
    for (const p of [join(dev, 'lock'), join(caches, name, 'BUILD_ID'), dev, join(caches, name)]) if (existsSync(p)) age(p, days);
  }
  const buildLock = join(caches, '.next', 'dev', 'lock');
  writeFileSync(buildLock, '');
  const manifest = join(caches, '.next-plite', 'dev', 'server', 'app-paths-manifest.json');
  mkdirSync(dirname(manifest));
  writeFileSync(manifest, '{}\n');
  for (const p of [join(caches, '.next', 'cache'), join(caches, '.next', 'server'), join(caches, '.next-plite', 'cache')]) mkdirSync(p);
  for (const p of [buildLock, join(caches, '.next', 'dev'), join(caches, '.next', 'cache'), dirname(manifest), join(caches, '.next-plite', 'dev'), join(caches, '.next-plite', 'cache')]) age(p, 5);
  mkdirSync(join(open, 'apps', 'www', '.next-chip-z'), { recursive: true });
  mkdirSync(join(open, 'apps', 'www', '.next-3002'));
  fixtureTemplate = { root };
  return fixtureTemplate;
}

export function fixture() {
  const tpl = baseFixture();
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cleanup-scan-')));
  cpSync(tpl.root, root, { recursive: true, preserveTimestamps: true });
  const main = join(root, 'main');
  for (const name of FIXTURE_WORKTREES) {
    const wtGit = join(root, name, '.git');
    writeFileSync(wtGit, readFileSync(wtGit, 'utf8').replaceAll(tpl.root, root));
    const gitdir = join(main, '.git', 'worktrees', name, 'gitdir');
    writeFileSync(gitdir, readFileSync(gitdir, 'utf8').replaceAll(tpl.root, root));
  }
  const [open, archived, landedWt, unlanded, orphan] = FIXTURE_WORKTREES.map((n) => join(root, n));
  const caches = join(main, 'apps', 'www');
  const lock = join(caches, '.next-3001', 'dev', 'lock');
  const buildLock = join(caches, '.next', 'dev', 'lock');
  for (const [name, days] of Object.entries({ '.next': 5, '.next-plite': 5, '.next-3000': 5, '.next-3001': 5, '.next-chip-a1': 5, '.next-s5': 3 })) {
    const dev = join(caches, name, 'dev');
    for (const p of [join(dev, 'lock'), join(caches, name, 'BUILD_ID'), dev, join(caches, name)]) if (existsSync(p)) age(p, days);
  }
  for (const p of [buildLock, join(caches, '.next', 'dev'), join(caches, '.next', 'cache'), join(caches, '.next-plite', 'dev', 'server'), join(caches, '.next-plite', 'dev'), join(caches, '.next-plite', 'cache')]) age(p, 5);
  const keptCache = join(open, 'apps', 'www', '.next-chip-z');
  const keptPort = join(open, 'apps', 'www', '.next-3002');
  age(keptCache, 5);
  age(keptPort, 5);
  const sessions = [
    { cwd: open, isArchived: false, isRunning: true, title: 'still running' },
    { cwd: orphan, isArchived: false, isRunning: false, title: 'open but idle' },
    { cwd: archived, isArchived: true, title: 'done' },
    { cwd: landedWt, isArchived: true, title: 'landed card' },
    { cwd: unlanded, isArchived: true, title: 'lost work' },
  ];
  return { archived, buildLock, caches, keptCache, keptPort, landed: landedWt, lock, main, open, orphan, root, sessions, unlanded };
}

export function pstackFixture() {
  const f = fixture();
  mkdirSync(join(f.main, '.agents'), { recursive: true });
  writeFileSync(join(f.main, '.agents', 'pstack.json'), '{"plans":"docs/plans"}\n');
  writeFileSync(join(f.main, '.git', 'info', 'exclude'), '.source/\ndocs/plans/artifacts/\n');
  return f;
}

export const verdicts = (items) => Object.fromEntries(items.map((item) => [item.path, item.verdict]));
export const verdictOf = (f, path) => scan({ repo: f.main, sessions: f.sessions, sizes: false }).items.find((item) => item.path === path)?.verdict;
export const landedOf = (path) => landed({ worktree: path })[0];

export const quietGit = (path, days) => {
  const admin = git(path, 'rev-parse', '--absolute-git-dir').trim();
  const log = join(admin, 'logs', 'HEAD');
  const old = Math.floor((Date.now() - days * DAY) / 1000);
  writeFileSync(log, readFileSync(log, 'utf8').replace(/> \d+ /gu, `> ${old} `));
  for (const file of ['index', 'HEAD']) age(join(admin, file), days);
};

export const commitOnDetachedHead = (path) => {
  git(path, 'switch', '-q', '--detach');
  writeFileSync(join(path, 'lost.txt'), 'only here\n');
  git(path, 'add', 'lost.txt');
  git(path, 'commit', '-q', '-m', 'made on a detached HEAD');
  return git(path, 'rev-parse', 'HEAD').trim();
};

export const unbundle = (root, bundle) => {
  const fresh = mkdtempSync(join(root, 'fresh-'));
  git(fresh, 'init', '-q');
  git(fresh, 'fetch', '-q', bundle, 'refs/cleanup/*:refs/restored/*');
  const tip = git(fresh, 'for-each-ref', '--format=%(objectname)', 'refs/restored').trim().split('\n')[0];
  return { tip, show: (rev) => git(fresh, 'show', rev) };
};
