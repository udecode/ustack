import { execFile, execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { availableParallelism, homedir, tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import process from 'node:process';

import { isMainModule, within } from './scan-common.mjs';

const GB = 1024 ** 3;
const LEVELS = 5;
const SPLIT_LIMIT = 1000;
const ARG_BYTES = 100_000;

const output = (cmd, args) =>
  new Promise((done) => execFile(cmd, args, { encoding: 'utf8', maxBuffer: GB }, (_err, stdout) => done(stdout ?? '')));

async function pool(items, run) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(availableParallelism(), items.length) }, async () => {
      while (next < items.length) {
        const at = next++;
        results[at] = await run(items[at]);
      }
    })
  );
  return results;
}

const entries = (dir) => {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => !e.isSymbolicLink()).map((e) => join(dir, e.name));
  } catch {
    return [];
  }
};

function batchesOf(paths) {
  const runs = Math.min(availableParallelism() * 4, paths.length);
  const batches = [];
  for (let run = 0; run < runs; run++) {
    let batch = [];
    let bytes = 0;
    for (let at = run; at < paths.length; at += runs) {
      if (batch.length > 0 && bytes + paths[at].length > ARG_BYTES) {
        batches.push(batch);
        batch = [];
        bytes = 0;
      }
      batch.push(paths[at]);
      bytes += paths[at].length + 1;
    }
    batches.push(batch);
  }
  return batches;
}

async function measure(roots, floor) {
  const sizes = new Map();
  const listed = roots.map((root) => [root, entries(root)]);
  const runs = [];
  for (const [, firsts] of listed) {
    const split = firsts.length <= SPLIT_LIMIT;
    const paths = split ? firsts.flatMap((p) => { const inner = entries(p); return inner.length > 0 ? inner : [p]; }) : firsts;
    for (const batch of batchesOf(paths)) runs.push([LEVELS - (split ? 2 : 1), batch]);
  }
  const given = new Set(runs.flatMap(([, paths]) => paths));
  for (const out of await pool(runs, ([depth, paths]) => output('du', ['-k', '-l', '-x', '-d', String(depth), ...paths]))) {
    for (const line of out.split('\n')) {
      const tab = line.indexOf('\t');
      if (tab <= 0) continue;
      const p = line.slice(tab + 1);
      const bytes = Number(line.slice(0, tab)) * 1024;
      if (bytes >= floor || given.has(p)) sizes.set(p, bytes);
    }
  }
  for (const [root, firsts] of listed) {
    for (const p of firsts) if (!sizes.has(p)) sizes.set(p, entries(p).reduce((s, e) => s + (sizes.get(e) ?? 0), 0));
    sizes.set(root, firsts.reduce((s, p) => s + sizes.get(p), 0));
  }
  return sizes;
}

function worktreeOf(p) {
  try {
    const dotgit = join(p, '.git');
    if (!lstatSync(dotgit).isFile()) return null;
    const gitdir = /^gitdir: (.+)$/mu.exec(readFileSync(dotgit, 'utf8'))?.[1];
    if (!gitdir?.includes(`${sep}worktrees${sep}`)) return null;
    const common = resolve(p, gitdir, '..', '..');
    return common.endsWith(`${sep}.git`) ? dirname(common) : common;
  } catch {
    return null;
  }
}

function rowsOf(roots, sizes, min) {
  const kids = new Map();
  for (const p of sizes.keys()) {
    if (roots.includes(p)) continue;
    const parent = dirname(p);
    (kids.get(parent) ?? kids.set(parent, []).get(parent)).push(p);
  }
  const rows = [];
  const visit = (p, level) => {
    const big = [];
    const small = new Map();
    for (const kid of kids.get(p) ?? []) {
      const bytes = sizes.get(kid);
      const worktree = worktreeOf(kid);
      if (bytes >= min) big.push({ path: kid, level, bytes, worktree });
      else if (worktree) (small.get(worktree) ?? small.set(worktree, []).get(worktree)).push({ path: kid, bytes });
    }
    const groups = [...small]
      .map(([repo, members]) => ({ path: p, level, repo, members, bytes: members.reduce((s, m) => s + m.bytes, 0) }))
      .filter((g) => g.bytes >= min);
    for (const row of [...big, ...groups].sort((a, b) => b.bytes - a.bytes)) {
      rows.push(row);
      if (!row.repo) visit(row.path, level + 1);
    }
  };
  for (const root of roots) {
    rows.push({ path: root, level: 0, bytes: sizes.get(root) });
    visit(root, 1);
  }
  return rows;
}

const pattern = (p) => p.replace(/[*?[\]\\]/gu, '\\$&');
const writtenWithin = async (p, minutes, walked) => {
  const prune = walked.length > 0 ? ['(', ...walked.flatMap((e, at) => [...(at > 0 ? ['-o'] : []), '-path', pattern(e)]), ')', '-prune', '-o'] : [];
  return (await output('find', [p, '-xdev', ...prune, '-mmin', `-${minutes}`, '-print', '-quit'])).trim() !== '';
};

async function markWrites(rows, minutes) {
  for (const level of [...new Set(rows.map((r) => r.level))].sort((a, b) => b - a)) {
    const checks = [];
    for (const row of rows.filter((e) => e.level === level)) {
      if (row.repo) {
        for (const member of row.members) checks.push({ item: member, walked: [] });
        continue;
      }
      const holdsWritten = rows.some((o) => o.level > level && o.written && (o.repo ? o.members.some((m) => within(m.path, row.path)) : within(o.path, row.path)));
      if (holdsWritten) {
        row.written = true;
        continue;
      }
      const below = rows.filter((o) => o.level === level + 1 && (o.repo ? o.path === row.path : dirname(o.path) === row.path));
      checks.push({ item: row, walked: below.flatMap((o) => (o.repo ? o.members.map((m) => m.path) : [o.path])) });
    }
    const results = await pool(checks, (c) => writtenWithin(c.item.path, minutes, c.walked));
    checks.forEach((c, at) => { c.item.written = results[at]; });
    for (const row of rows.filter((e) => e.level === level && e.repo)) row.written = row.members.some((m) => m.written);
  }
}

function volumeOf(p) {
  const fields = execFileSync('df', ['-kP', p], { encoding: 'utf8' }).trim().split('\n').at(-1).split(/\s+/u);
  const mount = fields.slice(5).join(' ');
  let snapshots = null;
  try {
    snapshots = execFileSync('tmutil', ['listlocalsnapshots', mount], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\n')
      .filter((l) => l.includes('com.apple')).length;
  } catch {}
  return { mount, bytes: Number(fields[1]) * 1024, used: Number(fields[2]) * 1024, free: Number(fields[3]) * 1024, snapshots };
}

export async function diskReport({ roots = [homedir(), '/private/tmp', tmpdir(), '/Applications'], min = 10 * GB, hours = 24 } = {}) {
  const realRoots = [...new Set(roots.filter(existsSync).map((r) => realpathSync(r)))];
  const tops = realRoots.filter((r) => !realRoots.some((o) => o !== r && within(r, o)));
  const rows = rowsOf(tops, await measure(tops, min / 64), min);
  await markWrites(rows, Math.round(hours * 60));
  return { volume: volumeOf(tops[0] ?? homedir()), hours, rows };
}

const gb = (bytes) => `${(bytes / GB).toFixed(bytes >= 100 * GB ? 0 : 1)}G`;

function render({ volume, hours, rows }) {
  const home = homedir();
  const tilde = (p) => (within(p, home) ? `~${p.slice(home.length)}` : p);
  const snapshots = volume.snapshots === null ? '' : `, ${volume.snapshots} local snapshots`;
  const lines = [`${volume.mount}: ${gb(volume.bytes)}, ${gb(volume.used)} used, ${gb(volume.free)} free${snapshots}`, '', `${'size'.padStart(7)}  ${`last ${hours}h`.padEnd(10)}  folder`];
  for (const row of rows) {
    const indent = '  '.repeat(row.level);
    if (row.repo) {
      const quiet = row.members.filter((m) => !m.written);
      const label = `${row.members.length} worktrees of ${tilde(row.repo)} in ${tilde(row.path)}, ${quiet.length} quiet (${gb(quiet.reduce((s, m) => s + m.bytes, 0))})`;
      lines.push(`${gb(row.bytes).padStart(7)}  ${`${quiet.length}/${row.members.length} quiet`.padEnd(10)}  ${indent}${label}`);
    } else {
      const wt = row.worktree ? `  (worktree of ${tilde(row.worktree)})` : '';
      lines.push(`${gb(row.bytes).padStart(7)}  ${(row.written ? 'written' : 'quiet').padEnd(10)}  ${indent}${tilde(row.path)}${wt}`);
    }
  }
  lines.push('', 'du counts each APFS clone and each hard link in full, so rows can add up to more than the used space. Quiet means nothing in it was written, not that nothing reads it.');
  return lines.join('\n');
}

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2);
  const values = (flag) => argv.flatMap((arg, at) => (arg === flag ? [argv[at + 1]] : []));
  const roots = values('--root').map((p) => resolve(p));
  const report = await diskReport({ ...(roots.length > 0 ? { roots } : {}), min: Number(values('--min')[0] ?? 10) * GB, hours: Number(values('--hours')[0] ?? 24) });
  console.log(argv.includes('--json') ? JSON.stringify(report, null, 2) : render(report));
}
