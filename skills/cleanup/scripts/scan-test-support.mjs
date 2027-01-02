import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { landed, scan } from './scan.mjs';

const tempDirs = [];
const trackTemp = (dir) => {
  tempDirs.push(dir);
  return dir;
};
process.once('exit', () => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { force: true, recursive: true });
  }
});

Object.assign(process.env, { CODEX_HOME: trackTemp(mkdtempSync(join(tmpdir(), 'cleanup-codex-'))), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', T3CODE_HOME: trackTemp(mkdtempSync(join(tmpdir(), 'cleanup-t3-home-'))) });

const LSOF = execFileSync('sh', ['-c', 'command -v lsof'], { encoding: 'utf8' }).trim();
const BIN = trackTemp(mkdtempSync(join(tmpdir(), 'cleanup-bin-')));
writeFileSync(
  join(BIN, 'lsof'),
  `#!/bin/sh\nif [ -n "$CLEANUP_REAL_LSOF_PID" ]; then\n  case " $* " in *" cwd "*) '${LSOF}' -a -p "$CLEANUP_REAL_LSOF_PID" "$@"; exit 0 ;; esac\n  exec '${LSOF}' -a -p "$CLEANUP_REAL_LSOF_PID" "$@"\nfi\n[ -n "$CLEANUP_REAL_LSOF" ] && exec '${LSOF}' "$@"\ncase " $* " in *" cwd "*) exit 0 ;; esac\nexit 1\n`,
  { mode: 0o755 }
);
process.env.PATH = `${BIN}:${process.env.PATH}`;

export const DAY = 86_400_000;
export const SCAN = join(dirname(fileURLToPath(import.meta.url)), 'scan.mjs');
const FILLER = (tag) => Array.from({ length: 10 }, (_, n) => `${tag} ${n}\n`).join('');
export const DUP = `${FILLER('head')}a\nb\nc\nOLD\nd\ne\nf\n${FILLER('middle')}a\nb\nc\nNEW\nd\ne\nf\n${FILLER('tail')}`;

export const mkTemp = (prefix, base = tmpdir()) => trackTemp(realpathSync(mkdtempSync(join(base, prefix))));
export const writeFile = (p, content) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, content); return p; };
export const git = (cwd, ...args) => execFileSync('git', ['-c', 'protocol.file.allow=always', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

export const initRepo = (dir, branch = 'next') => {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', branch);
  git(dir, 'config', 'user.email', 't@example.com');
  git(dir, 'config', 'user.name', 't');
  return dir;
};

export const commitFile = (cwd, rel, content, msg = rel, gitPrefix = []) => {
  writeFile(join(cwd, rel), content);
  git(cwd, ...gitPrefix, 'add', rel);
  git(cwd, ...gitPrefix, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', msg);
  return git(cwd, ...gitPrefix, 'rev-parse', 'HEAD').trim();
};

export const setupOrigin = (f, branch = 'next') => {
  const remote = join(f.root, 'remote.git');
  git(f.root, 'init', '-q', '--bare', '-b', branch, remote);
  git(f.main, 'remote', 'add', 'origin', remote);
  git(f.main, 'push', '-q', 'origin', branch);
  git(f.main, 'remote', 'set-head', 'origin', branch);
  return remote;
};

export const addWorktree = (main, p, branch = null) => {
  mkdirSync(dirname(p), { recursive: true });
  git(main, 'worktree', 'add', '-q', ...(branch ? ['-b', branch] : ['--detach']), p);
  return p;
};

export const realLsof = (t, pid) => {
  if (pid) process.env.CLEANUP_REAL_LSOF_PID = String(pid);
  else process.env.CLEANUP_REAL_LSOF = '1';
  t.after(() => { delete process.env.CLEANUP_REAL_LSOF; delete process.env.CLEANUP_REAL_LSOF_PID; });
};

export const startBgTail = async (t, cwd, files = ['/dev/null']) => {
  const proc = spawn('tail', ['-f', ...files], { cwd, stdio: 'ignore' });
  realLsof(t, proc.pid);
  t.after(() => proc.kill());
  await new Promise((done) => setTimeout(done, 250));
  return proc;
};

export const age = (path, days) => { const old = new Date(Date.now() - days * DAY); utimesSync(path, old, old); };
export const ageTree = (path, days) => {
  if (statSync(path).isDirectory()) for (const name of readdirSync(path)) ageTree(join(path, name), days);
  age(path, days);
};

export const quietGit = (path, days) => {
  const admin = git(path, 'rev-parse', '--absolute-git-dir').trim();
  const log = join(admin, 'logs', 'HEAD');
  const old = Math.floor((Date.now() - days * DAY) / 1000);
  writeFileSync(log, readFileSync(log, 'utf8').replace(/> \d+ /gu, `> ${old} `));
  for (const file of ['index', 'HEAD']) age(join(admin, file), days);
};

export const commitOnDetachedHead = (path) => {
  git(path, 'switch', '-q', '--detach');
  return commitFile(path, 'lost.txt', 'only here\n', 'made on a detached HEAD');
};

export const unbundle = (root, bundle) => {
  const fresh = trackTemp(mkdtempSync(join(root, 'fresh-')));
  git(fresh, 'init', '-q');
  git(fresh, 'fetch', '-q', bundle, 'refs/cleanup/*:refs/restored/*');
  const tip = git(fresh, 'for-each-ref', '--format=%(objectname)', 'refs/restored').trim().split('\n')[0];
  return { tip, show: (rev) => git(fresh, 'show', rev) };
};

export const verdicts = (items) => Object.fromEntries(items.map((item) => [item.path, item.verdict]));
export const verdictOf = (f, path) => scan({ repo: f.main, sessions: f.sessions, sizes: false }).items.find((i) => i.path === path)?.verdict;
export const landedOf = (path) => landed({ worktree: path })[0];
export const runVerdictMap = (repo, sessions, opts = {}) =>
  Object.fromEntries(scan({ repo, sessions, sizes: false, ...opts }).items.filter((i) => i.kind === 'run').map((i) => [i.path, `${i.verdict} ${i.action ?? ''}`.trim()]));

export const mkBlobRun = (base, rel, days, size = 100) => {
  const dir = join(base, rel);
  writeFile(join(dir, 'blob.bin'), 'x'.repeat(size));
  ageTree(dir, days);
  return dir;
};

export const runScanJson = (main, env, extraArgs = []) => {
  const res = spawnSync(process.execPath, [SCAN, '--repo', main, '--no-sizes', '--json', ...extraArgs], { encoding: 'utf8', env });
  assert.equal(res.status, 0, res.stderr);
  return JSON.parse(res.stdout);
};

export const createT3Env = (f, specs, { prefix = 'cleanup-t3-', withOrigin = true } = {}) => {
  if (withOrigin) setupOrigin(f);
  const home = mkTemp(prefix);
  const elsewhere = mkTemp('tmp-', f.root);
  const wtRoot = join(home, '.t3', 'worktrees', 'repo');
  mkdirSync(wtRoot, { recursive: true });
  const wts = Object.fromEntries(specs.map(([key, name, branch]) => [key, addWorktree(f.main, join(wtRoot, name), branch)]));
  return { elsewhere, envFor: (extra = {}) => ({ ...process.env, HOME: home, TMPDIR: elsewhere, ...extra }), home, wtRoot, wts };
};

export function seedT3Db(dbPath, threads, runs = [], { messages = [], plans = [], projects = [] } = {}) {
  const sqlVal = (v) => (v == null ? 'NULL' : `'${String(v).replaceAll("'", "''")}'`);
  const stmts = [
    ...(projects.length > 0
      ? [
          'CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, workspace_root TEXT NOT NULL, deleted_at TEXT);',
          ...projects.map(({ deletedAt = null, id, workspaceRoot }) =>
            `INSERT INTO projection_projects VALUES (${[id, workspaceRoot, deletedAt].map(sqlVal).join(', ')});`),
        ]
      : []),
    `CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY${projects.length > 0 ? ', project_id TEXT' : ''}, title TEXT NOT NULL, archived_at TEXT, deleted_at TEXT, payload_json TEXT NOT NULL);`,
    'CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, ordinal INTEGER NOT NULL, status TEXT NOT NULL);',
    ...(messages.length > 0
      ? [
          'CREATE TABLE orchestration_v2_projection_messages (message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, created_at TEXT NOT NULL, payload_json TEXT NOT NULL);',
          ...messages.map(({ createdAt, id, payload, threadId }) =>
            `INSERT INTO orchestration_v2_projection_messages VALUES (${[id, threadId, createdAt, JSON.stringify(payload)].map(sqlVal).join(', ')});`),
        ]
      : []),
    ...(plans.length > 0
      ? [
          'CREATE TABLE orchestration_v2_projection_plans (plan_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, status TEXT NOT NULL, payload_json TEXT NOT NULL);',
          ...plans.map(({ id, payload, status = 'active', threadId }) =>
            `INSERT INTO orchestration_v2_projection_plans VALUES (${[id, threadId, status, JSON.stringify(payload)].map(sqlVal).join(', ')});`),
        ]
      : []),
    ...threads.map(({ archivedAt = null, deletedAt = null, id, payload, projectId = null, title }) =>
      `INSERT INTO orchestration_v2_projection_threads VALUES (${(projects.length > 0 ? [id, projectId, title, archivedAt, deletedAt, JSON.stringify(payload)] : [id, title, archivedAt, deletedAt, JSON.stringify(payload)]).map(sqlVal).join(', ')});`),
    ...runs.map(([runId, threadId, ordinal, status]) =>
      `INSERT INTO orchestration_v2_projection_runs VALUES (${sqlVal(runId)}, ${sqlVal(threadId)}, ${ordinal}, ${sqlVal(status)});`),
  ];
  execFileSync('sqlite3', [dbPath, stmts.join('\n')], { stdio: 'ignore' });
}

const FIXTURE_WORKTREES = ['open', 'archived', 'landed', 'unlanded', 'orphan'];
const CACHE_AGES = { '.next': 5, '.next-plite': 5, '.next-3000': 5, '.next-3001': 5, '.next-chip-a1': 5, '.next-s5': 3 };
let fixtureTemplate;

function ageFixtureCaches(caches) {
  for (const [name, days] of Object.entries(CACHE_AGES)) {
    const dev = join(caches, name, 'dev');
    for (const p of [join(dev, 'lock'), join(caches, name, 'BUILD_ID'), dev, join(caches, name)]) if (existsSync(p)) age(p, days);
  }
  for (const rel of ['.next/dev/lock', '.next/dev', '.next/cache', '.next-plite/dev/server', '.next-plite/dev', '.next-plite/cache']) age(join(caches, rel), 5);
}

function baseFixture() {
  if (fixtureTemplate) return fixtureTemplate;
  const root = mkTemp('cleanup-scan-tpl-');
  const main = initRepo(join(root, 'main'));
  for (const [rel, body] of [['a.txt', 'one\n'], ['dup.txt', DUP], ['.gitignore', '.next*\nartifacts/\nnode_modules/\n.env.local\ndist/\n'], ['packages/p/package.json', '{}\n']]) {
    writeFile(join(main, rel), body);
  }
  git(main, 'add', '-A');
  git(main, 'commit', '-q', '-m', 'base');
  const [open, , landedWt, unlanded] = FIXTURE_WORKTREES.map((n) => addWorktree(main, join(root, n), n));
  for (const dir of [landedWt, main]) { writeFile(join(dir, 'a.txt'), 'two\n'); writeFile(join(dir, 'new.txt'), 'new\n'); }
  writeFile(join(unlanded, 'a.txt'), 'three\n');
  const caches = join(main, 'apps', 'www');
  for (const name of Object.keys(CACHE_AGES)) mkdirSync(join(caches, name, 'dev'), { recursive: true });
  writeFile(join(caches, '.next-3001', 'dev', 'lock'), '');
  writeFile(join(caches, '.next-s5', 'BUILD_ID'), 'b\n');
  writeFile(join(caches, '.next', 'dev', 'lock'), '');
  writeFile(join(caches, '.next-plite', 'dev', 'server', 'app-paths-manifest.json'), '{}\n');
  for (const rel of ['.next/cache', '.next/server', '.next-plite/cache']) mkdirSync(join(caches, rel));
  mkdirSync(join(open, 'apps', 'www', '.next-chip-z'), { recursive: true });
  mkdirSync(join(open, 'apps', 'www', '.next-3002'));
  ageFixtureCaches(caches);
  fixtureTemplate = { root };
  return fixtureTemplate;
}

const outsideAgentBase = () => {
  const current = realpathSync(tmpdir());
  if (
    current !== '/tmp' &&
    current !== '/private/tmp' &&
    !current.startsWith('/tmp/') &&
    !current.startsWith('/private/tmp/')
  ) {
    return current;
  }
  if (process.platform === 'darwin') {
    try {
      const userTmp = execFileSync('getconf', ['DARWIN_USER_TEMP_DIR'], {
        encoding: 'utf8',
      }).trim();
      if (userTmp && existsSync(userTmp)) return realpathSync(userTmp);
    } catch {
      // Fall through to current tmpdir when getconf is unavailable.
    }
  }
  return current;
};

export function fixture({ outsideAgentRoots = false } = {}) {
  const tpl = baseFixture();
  const root = mkTemp(
    'cleanup-scan-',
    outsideAgentRoots ? outsideAgentBase() : tmpdir()
  );
  cpSync(tpl.root, root, { recursive: true, preserveTimestamps: true });
  const main = join(root, 'main');
  for (const name of FIXTURE_WORKTREES) {
    for (const file of [join(root, name, '.git'), join(main, '.git', 'worktrees', name, 'gitdir')]) {
      writeFileSync(file, readFileSync(file, 'utf8').replaceAll(tpl.root, root));
    }
  }
  const [open, archived, landedWt, unlanded, orphan] = FIXTURE_WORKTREES.map((n) => join(root, n));
  const caches = join(main, 'apps', 'www');
  ageFixtureCaches(caches);
  const [keptCache, keptPort] = [join(open, 'apps', 'www', '.next-chip-z'), join(open, 'apps', 'www', '.next-3002')];
  age(keptCache, 5);
  age(keptPort, 5);
  const sessions = [
    { cwd: open, isArchived: false, isRunning: true, title: 'still running' },
    { cwd: orphan, isArchived: false, isRunning: false, title: 'open but idle' },
    { cwd: archived, isArchived: true, title: 'done' },
    { cwd: landedWt, isArchived: true, title: 'landed card' },
    { cwd: unlanded, isArchived: true, title: 'lost work' },
  ];
  return { archived, buildLock: join(caches, '.next/dev/lock'), caches, keptCache, keptPort, landed: landedWt, lock: join(caches, '.next-3001/dev/lock'), main, open, orphan, root, sessions, unlanded };
}

export function pstackFixture() {
  const f = fixture();
  writeFile(join(f.main, '.agents/pstack.json'), '{"plans":"docs/plans"}\n');
  writeFile(join(f.main, '.git/info/exclude'), '.source/\ndocs/plans/artifacts/\n');
  return f;
}
