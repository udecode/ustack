// Judges databases on local Docker Postgres servers referenced by checkout env files.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { HOUR, firstLineError, plural } from './scan-common.mjs';

const ENV_FILES = ['.env', '.env.local', '.env.development', '.env.development.local', '.env.test', '.env.test.local'];
const LOCAL_URL = /postgres(?:ql)?:\/\/([^:@/\s'"]+)(?::[^@/\s'"]*)?@(?:localhost|127\.0\.0\.1|\[::1\]):(\d+)\/([\w-]+)/gu;
const SYSTEM = new Set(['postgres', 'template0', 'template1']);
const LIST = `select d.datname, s.numbackends, coalesce(extract(epoch from (select max((pg_stat_file('base/' || d.oid || '/' || f)).modification) from pg_ls_dir('base/' || d.oid) f)), 0)::bigint, pg_database_size(d.datname)
from pg_database d join pg_stat_database s using (datname) where not d.datistemplate`;

const docker = (args, input) => execFileSync('docker', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], timeout: 20_000 });
const label = (port, name) => `postgres://localhost:${port}/${name}`;

const siblings = (main) => {
  try {
    return readdirSync(dirname(main), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(dirname(main), e.name));
  } catch {
    return [];
  }
};

export function envDatabases(dirs) {
  const servers = new Map();
  for (const dir of dirs) {
    for (const name of ENV_FILES) {
      const file = join(dir, name);
      if (!existsSync(file)) continue;
      for (const [, user, port, database] of readFileSync(file, 'utf8').matchAll(LOCAL_URL)) {
        const server = servers.get(port) ?? { port, users: new Set(), named: new Set() };
        server.users.add(user);
        server.named.add(database);
        servers.set(port, server);
      }
    }
  }
  return servers;
}

const containerFor = (port) =>
  docker(['ps', '--format', '{{.Names}}\t{{.Ports}}'])
    .split('\n')
    .find((each) => new RegExp(`:${port}->5432/tcp`, 'u').test(each))
    ?.split('\t')[0] ?? null;

const listDatabases = (container, user) =>
  docker(['exec', '-i', container, 'psql', '-U', user, '-d', 'postgres', '-At', '-F', '\t', '-v', 'ON_ERROR_STOP=1'], LIST)
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [name, connections, written, bytes] = line.split('\t');
      return { name, connections: Number(connections), written: Number(written) * 1000, bytes: Number(bytes) };
    });

export function classifyDatabase({ named, connections, hoursQuiet }) {
  if (named) return ['keep', 'an env file of a checkout names it'];
  if (connections > 0) return ['keep', plural(connections, 'open connection')];
  if (hoursQuiet < 24) return ['keep', `written ${Math.max(0, Math.round(hoursQuiet))}h ago`];
  return ['safe', `no env file names it and nothing wrote it for ${Math.round(hoursQuiet / 24)}d`];
}

export function databaseItems({ main, worktrees, now = Date.now() }) {
  const servers = envDatabases([...new Set([main, ...worktrees.map((e) => e.path), ...siblings(main)])]);
  const items = [];
  for (const server of servers.values()) {
    const user = [...server.users][0];
    let container;
    let databases;
    try {
      container = containerFor(server.port);
      if (!container) continue;
      databases = listDatabases(container, user);
    } catch (error) {
      items.push({ kind: 'database', path: label(server.port, '*'), verdict: 'ask', reason: `could not list its databases: ${firstLineError(error)}`, bytes: null });
      continue;
    }
    for (const db of databases.filter((each) => !SYSTEM.has(each.name))) {
      const [verdict, reason] = classifyDatabase({ named: server.named.has(db.name), connections: db.connections, hoursQuiet: (now - db.written) / HOUR });
      items.push({ kind: 'database', path: label(server.port, db.name), verdict, reason, bytes: db.bytes, server: { container, user, named: [...server.named] }, name: db.name });
    }
  }
  return items;
}

// Re-judges right before drop and drops without FORCE so a new connection aborts it.
export function dropDatabase(item, now = Date.now()) {
  const { container, user, named } = item.server;
  const db = listDatabases(container, user).find((each) => each.name === item.name);
  if (!db) return ['keep', 'already gone'];
  const judged = classifyDatabase({ named: named.includes(item.name), connections: db.connections, hoursQuiet: (now - db.written) / HOUR });
  if (judged[0] !== 'safe') return judged;
  docker(['exec', '-i', container, 'psql', '-U', user, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q'], `drop database "${item.name.replaceAll('"', '""')}"`);
  item.bytes = db.bytes;
  return null;
}
