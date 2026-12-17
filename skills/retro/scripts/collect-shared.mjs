import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

export const CMD_TIMEOUT_MS = 20_000;
export const STREAM_CHUNK_BYTES = 512 * 1024;
export const MAX_STREAM_LINE_BYTES = 32 * 1024 * 1024;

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

export const readJsonSafe = (file, fallback = null) => {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, 'utf-8'));
  } catch {
    return fallback;
  }
};

export const parseJsonSafe = (text, fallback = null) => {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
};
