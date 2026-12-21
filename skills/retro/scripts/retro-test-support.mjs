import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const tmpDir = (t, prefix) => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
};

export const writeFile = (file, content) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
};

export const jsonl = (rows) => `${rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n')}\n`;
export const writeJsonl = (file, rows) => writeFile(file, jsonl(rows));

export const git = (cwd, args, opts = {}) =>
  execFileSync('git', args, { cwd, encoding: 'utf-8', ...opts }).trim();

export const initGitRepo = (dir, branch = 'next') => {
  mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q', '-b', branch]);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'Test']);
  return dir;
};

export const commitFile = (cwd, rel, content, msg, env) => {
  writeFile(path.join(cwd, rel), content);
  git(cwd, ['add', rel]);
  git(cwd, ['commit', '-q', '-m', msg], env ? { env: { ...process.env, ...env } } : {});
  return git(cwd, ['rev-parse', 'HEAD']);
};

export const writeHealthStub = (dir, payload) =>
  writeFile(path.join(dir, 'tooling/scripts/ceo/health-snapshot.mjs'), `console.log(${JSON.stringify(JSON.stringify(payload))});\n`);

export const agyInput = (content, created_at, extra = {}) => ({ content, created_at, source: 'USER_EXPLICIT', type: 'USER_INPUT', ...extra });
export const claudeUsage = (id, usage, timestamp) => ({ message: { id, usage }, timestamp, type: 'assistant' });
export const codexUsage = (total_token_usage, timestamp) => ({ payload: { info: { total_token_usage }, type: 'token_count' }, timestamp, type: 'event_msg' });

export function seedT3PromptDb(dbPath, { messages = [], projects = [], threads = [] }) {
  mkdirSync(path.dirname(dbPath), { recursive: true });
  const sqlVal = (v) => (v == null ? 'NULL' : `'${String(v).replaceAll("'", "''")}'`);
  const stmts = [
    'CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_root TEXT NOT NULL, deleted_at TEXT);',
    'CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, default_provider TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL);',
    'CREATE TABLE orchestration_v2_projection_messages (message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, role TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL);',
    ...projects.map(([id, title, root, del = null]) => `INSERT INTO projection_projects VALUES (${[id, title, root, del].map(sqlVal).join(', ')});`),
    ...threads.map(([id, pid, title, prov, at, payload = '{}']) => `INSERT INTO orchestration_v2_projection_threads VALUES (${[id, pid, title, prov, at, at, payload].map(sqlVal).join(', ')});`),
    ...messages.map(([id, tid, role, at, payload]) => `INSERT INTO orchestration_v2_projection_messages VALUES (${[id, tid, role, at, at, JSON.stringify(payload)].map(sqlVal).join(', ')});`),
  ];
  execFileSync('sqlite3', [dbPath, stmts.join('\n')]);
}
