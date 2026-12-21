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
  const others = worktrees.map((e) => e.path).filter((p) => p !== root);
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
      const p = join(dir, entry.name);
      if (others.includes(p)) continue;
      if (CACHE.test(entry.name)) {
        if (!others.some((other) => within(other, p))) found.push(p);
      } else if (left > 0 && !SKIP_DIRS.has(entry.name)) walk(p, left - 1);
    }
  };
  walk(root, depth);
  return found;
}

const isBuildPart = (p) => BUILD_PARTS.includes(basename(p)) && BUILD_OUTPUT.test(basename(dirname(p)));
const isDevCache = (p) => PORT_CACHE.test(basename(p)) || (basename(p) === 'dev' && isBuildPart(p));

// next start serves a build output's own files, so only its dev and cache folders can go.
export const cacheRows = (p) => (BUILD_OUTPUT.test(basename(p)) ? BUILD_PARTS.map((part) => join(p, part)).filter(existsSync) : [p]);

export const cacheLocks = (p) => {
  const owner = isBuildPart(p) ? dirname(p) : p;
  return [join(owner, 'dev', 'lock'), join(owner, 'lock')];
};

export function cacheMtime(p) {
  if (!isBuildPart(p)) return newestMtime([p, join(p, 'dev'), join(p, 'BUILD_ID'), ...cacheLocks(p)]);
  const children = entriesOf(p);
  return newestMtime([p, ...children, ...children.flatMap(entriesOf), join(dirname(p), 'BUILD_ID'), ...cacheLocks(p)]);
}

export const cacheFacts = (p, now, inMain) => ({
  path: p,
  inMain,
  held: held(cacheLocks(p)),
  production: existsSync(join(p, 'BUILD_ID')),
  hoursIdle: (now - cacheMtime(p)) / HOUR,
});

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

export function heldCaches(p, worktrees) {
  const open = held(findCaches(p, Number.POSITIVE_INFINITY, worktrees).flatMap(cacheLocks));
  return open === null ? null : open ? 1 : 0;
}
