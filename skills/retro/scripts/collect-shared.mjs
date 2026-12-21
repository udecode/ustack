import { execFileSync, spawnSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs';
import path from 'node:path';

export const CMD_TIMEOUT_MS = 20_000;
export const STREAM_CHUNK_BYTES = 512 * 1024;
export const MAX_STREAM_LINE_BYTES = 32 * 1024 * 1024;

export const round1 = (n) => Math.round(n * 10) / 10;
export const round2 = (n) => Math.round(n * 100) / 100;
export const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

export const runCmd = (cmd, args, { cwd, env, timeout = CMD_TIMEOUT_MS } = {}) => {
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf-8',
    ...(env ? { env } : {}),
    maxBuffer: 16 << 20,
    timeout,
  });
  return {
    error: res.error?.code || res.error?.message || null,
    ok: res.status === 0 && !res.error,
    stderr: (res.stderr ?? '').trim(),
    stdout: (res.stdout ?? '').trim(),
    timedOut: res.error?.code === 'ETIMEDOUT',
  };
};

export const parseJsonSafe = (text, fallback = null) => {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
};

export const readJsonSafe = (file, fallback = null) => {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, 'utf-8'));
  } catch {
    return fallback;
  }
};

export const listSubdirs = (dir) =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
        .map((e) => e.name)
        .sort()
    : [];

export function gitCommonDir(resolved) {
  try {
    return execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd: resolved,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

export function scanFileLines(file, onLine, { chunkBuf, maxLineBytes = MAX_STREAM_LINE_BYTES, needleBuf = null } = {}) {
  const buf = chunkBuf ?? Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
  const overlap = needleBuf ? Math.max(0, needleBuf.length - 1) : 0;
  let fd;
  let truncated = false;
  try {
    fd = openSync(file, 'r');
    let carry = Buffer.alloc(0);
    let skipping = false;
    while (true) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      let slice = buf.subarray(0, n);
      if (skipping) {
        const combined = needleBuf && carry.length > 0 ? Buffer.concat([carry, slice]) : slice;
        const firstNl = combined.indexOf(10);
        if (firstNl === -1) {
          if (needleBuf) {
            if (combined.indexOf(needleBuf) !== -1) truncated = true;
            carry = overlap > 0 && combined.length > overlap ? Buffer.from(combined.subarray(combined.length - overlap)) : Buffer.from(combined);
          }
          continue;
        }
        if (needleBuf && combined.subarray(0, firstNl).indexOf(needleBuf) !== -1) truncated = true;
        skipping = false;
        carry = Buffer.alloc(0);
        slice = combined.subarray(firstNl + 1);
        if (slice.length === 0) continue;
      }
      const data = carry.length > 0 ? Buffer.concat([carry, slice]) : slice;
      const lastNl = data.lastIndexOf(10);
      if (lastNl === -1) {
        if (data.length > maxLineBytes) {
          if (!needleBuf || data.indexOf(needleBuf) !== -1) truncated = true;
          skipping = true;
          carry = overlap > 0 ? Buffer.from(data.subarray(data.length - overlap)) : Buffer.alloc(0);
        } else {
          carry = Buffer.from(data);
        }
        continue;
      }
      const complete = data.subarray(0, lastNl);
      if (needleBuf) {
        let pos = 0;
        while (pos < complete.length) {
          const hit = complete.indexOf(needleBuf, pos);
          if (hit === -1) break;
          const prevNl = complete.lastIndexOf(10, hit);
          const nextNl = complete.indexOf(10, hit);
          onLine(complete.subarray(prevNl === -1 ? 0 : prevNl + 1, nextNl === -1 ? complete.length : nextNl).toString('utf-8'));
          if (nextNl === -1) break;
          pos = nextNl + 1;
        }
      } else {
        let start = 0;
        while (start <= lastNl) {
          const nextNl = data.indexOf(10, start);
          if (nextNl === -1 || nextNl > lastNl) break;
          const len = nextNl - start;
          if (len > maxLineBytes) truncated = true;
          else if (len > 0) onLine(data.subarray(start, nextNl).toString('utf-8'));
          start = nextNl + 1;
        }
      }
      carry = lastNl + 1 < data.length ? Buffer.from(data.subarray(lastNl + 1)) : Buffer.alloc(0);
    }
    if (!skipping && carry.length > 0) {
      if (carry.length > maxLineBytes) {
        if (!needleBuf || carry.indexOf(needleBuf) !== -1) truncated = true;
      } else if (!needleBuf || carry.indexOf(needleBuf) !== -1) {
        onLine(carry.toString('utf-8'));
      }
    }
  } catch {
    return { readFailed: true, truncated: needleBuf ? truncated : true };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return { readFailed: false, truncated };
}
