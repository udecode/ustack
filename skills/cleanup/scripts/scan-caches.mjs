import { existsSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { HOUR, WEEK, entriesOf, newestMtime, within } from './scan-common.mjs';
import { held } from './scan-processes.mjs';

const BUILD_OUTPUT = /^\.next(-plite)?$/u;
const BUILD_PARTS = ['dev', 'cache'];
const PORT_CACHE = /^\.next(-plite)?-\d+$/u;
export const CACHE = /^\.next(-|$)/u;
const SKIP_DIRS = new Set(['node_modules', '.git', '.claude', '.turbo']);

export function findCaches(root, depth, worktrees) {
  const others = worktrees.map((entry) => entry.path).filter((path) => path !== root);
  const found = [];
  const walk = (dir, left) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return;
      throw error;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const path = join(dir, entry.name);
      if (others.includes(path)) continue;
      if (CACHE.test(entry.name)) {
        if (!others.some((other) => within(other, path))) found.push(path);
      } else if (left > 0 && !SKIP_DIRS.has(entry.name)) walk(path, left - 1);
    }
  };
  walk(root, depth);
  return found;
}

const isBuildPart = (path) => BUILD_PARTS.includes(basename(path)) && BUILD_OUTPUT.test(basename(dirname(path)));

const isDevCache = (path) => PORT_CACHE.test(basename(path)) || (basename(path) === 'dev' && isBuildPart(path));

// next start serves a build output's own files, so only its dev and cache
// folders, which Next recreates, can go.
export const cacheRows = (path) =>
  BUILD_OUTPUT.test(basename(path)) ? BUILD_PARTS.map((part) => join(path, part)).filter(existsSync) : [path];

export const cacheLocks = (path) => {
  const owner = isBuildPart(path) ? dirname(path) : path;
  return [join(owner, 'dev', 'lock'), join(owner, 'lock')];
};

export function cacheMtime(path) {
  if (!isBuildPart(path)) return newestMtime([path, join(path, 'dev'), join(path, 'BUILD_ID'), ...cacheLocks(path)]);
  // A dev server rewrites its manifests up to two levels down, which leaves
  // the folder's own mtime alone.
  const children = entriesOf(path);
  return newestMtime([path, ...children, ...children.flatMap(entriesOf), join(dirname(path), 'BUILD_ID'), ...cacheLocks(path)]);
}

export function cacheFacts(path, now, inMain) {
  return {
    path,
    inMain,
    held: held(cacheLocks(path)),
    production: existsSync(join(path, 'BUILD_ID')),
    hoursIdle: (now - cacheMtime(path)) / HOUR,
  };
}

export function classifyCache(facts) {
  if (facts.held === null) return ['keep', 'lsof could not tell whether a server holds it'];
  if (facts.held) return ['keep', 'a running server holds its lock'];
  if (facts.inMain && isDevCache(facts.path) && facts.hoursIdle < WEEK) {
    return ['keep', "the main checkout's next dev reads its cache back after a restart"];
  }
  if (isBuildPart(facts.path)) {
    return facts.hoursIdle < 24 ? ['keep', 'used in the last day'] : ['safe', 'next dev or next build recreates it, and nothing used it for a day'];
  }
  if (facts.production && facts.hoursIdle < WEEK) return ['keep', 'a production build used this week, which next start may serve'];
  if (facts.hoursIdle < 1) return ['keep', 'written in the last hour'];
  return ['safe', 'no server holds it'];
}

export function heldCaches(path, worktrees) {
  const locks = findCaches(path, Number.POSITIVE_INFINITY, worktrees).flatMap(cacheLocks);
  const open = held(locks);
  return open === null ? null : open ? 1 : 0;
}
