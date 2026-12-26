#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';

export function detectImageFormat(buf) {
  if (!buf || buf.length < 4) return 'unknown';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  return 'unknown';
}

export function mimeForFormat(fmt) {
  if (fmt === 'png') return 'image/png';
  if (fmt === 'jpeg') return 'image/jpeg';
  if (fmt === 'webp') return 'image/webp';
  return 'application/octet-stream';
}

export function parseCliArgs(argv) {
  const mode = argv[0] || '';
  const flags = { refs: [] };
  for (let i = 1; i < argv.length; i++) {
    const cur = argv[i];
    if (cur === '--force') flags.force = true;
    else if (cur === '--ref') flags.refs.push(argv[++i]);
    else if (cur.startsWith('--')) flags[cur.slice(2)] = argv[++i];
  }
  return { mode, flags };
}

export function buildImagePayload({ prompt, refBuffers = [], aspectRatio = '16:9' }) {
  const parts = refBuffers.map((buf) => ({
    inlineData: { mimeType: mimeForFormat(detectImageFormat(buf)), data: buf.toString('base64') },
  }));
  parts.push({ text: prompt });
  return {
    contents: [{ role: 'user', parts }],
    generationConfig: {
      responseModalities: ['IMAGE'],
      imageConfig: { aspectRatio },
    },
  };
}

let cachedKey = null;
function resolveApiKey(opCfg = {}) {
  if (cachedKey) return cachedKey;
  if (process.env.GEMINI_API_KEY?.trim()) {
    cachedKey = process.env.GEMINI_API_KEY.trim();
    return cachedKey;
  }

  const itemId = opCfg.opItem || process.env.GEMINI_OP_ITEM;
  const vaultId = opCfg.opVault || process.env.GEMINI_OP_VAULT;
  if (!itemId || !vaultId) {
    throw new Error('Set GEMINI_API_KEY, or pass --op-item and --op-vault (with OP_SERVICE_ACCOUNT_TOKEN or --op-service).');
  }

  let saToken = process.env.OP_SERVICE_ACCOUNT_TOKEN?.trim() || '';
  const service = opCfg.opService || process.env.GEMINI_OP_KEYCHAIN_SERVICE;
  const account = opCfg.opAccount || process.env.GEMINI_OP_KEYCHAIN_ACCOUNT;
  if (!saToken && service) {
    const secArgs = ['find-generic-password', '-s', service, '-w'];
    if (account) secArgs.splice(1, 0, '-a', account);
    saToken = execFileSync('/usr/bin/security', secArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  }
  if (!saToken) throw new Error('1Password service-account token unavailable in env or Keychain.');

  const env = { PATH: process.env.PATH, HOME: process.env.HOME, OP_SERVICE_ACCOUNT_TOKEN: saToken };
  const raw = execFileSync('op', ['item', 'get', itemId, '--vault', vaultId, '--format', 'json'], {
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const item = JSON.parse(raw);
  const val = item.fields?.find((f) => f.id === 'credential' || f.label === 'credential' || f.type === 'CONCEALED')?.value?.trim();
  if (!val) throw new Error('Credential field missing in requested 1Password item.');
  cachedKey = val;
  return cachedKey;
}

function writeNormalizedImage(buf, outPath) {
  mkdirSync(dirname(outPath), { recursive: true });
  const wantPng = extname(outPath).toLowerCase() === '.png';
  const actual = detectImageFormat(buf);
  if (!wantPng || actual === 'png') {
    writeFileSync(outPath, buf);
    return actual;
  }
  const tmpPath = `${outPath}.tmp.${actual === 'unknown' ? 'img' : actual}`;
  writeFileSync(tmpPath, buf);
  try {
    if (process.platform === 'darwin') {
      execFileSync('/usr/bin/sips', ['-s', 'format', 'png', tmpPath, '--out', outPath], { stdio: 'ignore' });
    } else {
      execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', tmpPath, outPath], { stdio: 'ignore' });
    }
    unlinkSync(tmpPath);
    return 'png';
  } catch {
    renameSync(tmpPath, outPath);
    return actual;
  }
}

export async function generateImage({
  prompt,
  outPath,
  refPaths = [],
  aspectRatio = '16:9',
  models = ['gemini-3-pro-image', 'gemini-3.1-flash-image'],
  opCfg = {},
}) {
  const key = resolveApiKey(opCfg);
  const refBuffers = refPaths.filter(Boolean).map((p) => readFileSync(resolve(p)));
  const payload = buildImagePayload({ prompt, refBuffers, aspectRatio });

  let lastErr = '';
  for (const model of models) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    const imgPart = data?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
    if (res.ok && imgPart) {
      const buf = Buffer.from(imgPart.inlineData.data, 'base64');
      const format = writeNormalizedImage(buf, resolve(outPath));
      return { ok: true, model, format, outPath: resolve(outPath) };
    }
    lastErr = `${model}: HTTP ${res.status} ${data?.error?.message?.slice(0, 140) || 'no image data'}`;
  }
  throw new Error(`generateImage failed: ${lastErr}`);
}

export async function generateMusic({
  prompt,
  outPath,
  models = ['lyria-4', 'lyria-3.5'],
  opCfg = {},
}) {
  const key = resolveApiKey(opCfg);
  let lastErr = '';
  for (const model of models) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { responseModalities: ['AUDIO'] },
      }),
    });
    const data = await res.json().catch(() => ({}));
    const audPart = data?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
    if (res.ok && audPart) {
      const target = resolve(outPath);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, Buffer.from(audPart.inlineData.data, 'base64'));
      return { ok: true, model, mimeType: audPart.inlineData.mimeType || 'audio/mpeg', outPath: target };
    }
    lastErr = `${model}: HTTP ${res.status} ${data?.error?.message?.slice(0, 140) || 'no audio data'}`;
  }
  throw new Error(`generateMusic failed: ${lastErr}`);
}

async function runManifest(manifestPath, { force = false, opCfg = {} } = {}) {
  const abs = resolve(manifestPath);
  const baseDir = dirname(abs);
  const spec = JSON.parse(readFileSync(abs, 'utf8'));
  const results = [];

  for (const item of spec.images || []) {
    const outPath = resolve(baseDir, item.out);
    if (!force && existsSync(outPath)) {
      results.push({ ok: true, skipped: true, outPath });
      continue;
    }
    const refs = Array.isArray(item.refs) ? item.refs : item.ref ? [item.ref] : [];
    const refPaths = refs.map((r) => resolve(baseDir, r));
    results.push(
      await generateImage({
        prompt: item.prompt,
        outPath,
        refPaths,
        aspectRatio: item.aspectRatio || item.aspect || '16:9',
        models: item.models,
        opCfg,
      })
    );
  }

  for (const item of spec.music || []) {
    const outPath = resolve(baseDir, item.out);
    if (!force && existsSync(outPath)) {
      results.push({ ok: true, skipped: true, outPath });
      continue;
    }
    results.push(await generateMusic({ prompt: item.prompt, outPath, models: item.models, opCfg }));
  }
  return results;
}

async function main() {
  const { mode, flags } = parseCliArgs(process.argv.slice(2));
  const opCfg = {
    opItem: flags['op-item'],
    opVault: flags['op-vault'],
    opService: flags['op-service'],
    opAccount: flags['op-account'],
  };

  if (mode === 'image' && flags.prompt && flags.out) {
    const models = flags.model ? flags.model.split(',') : undefined;
    console.log(JSON.stringify(await generateImage({ prompt: flags.prompt, outPath: flags.out, refPaths: flags.refs, aspectRatio: flags.aspect || '16:9', models, opCfg })));
  } else if (mode === 'music' && flags.prompt && flags.out) {
    const models = flags.model ? flags.model.split(',') : undefined;
    console.log(JSON.stringify(await generateMusic({ prompt: flags.prompt, outPath: flags.out, models, opCfg })));
  } else if (mode === 'manifest' && flags.input) {
    console.log(JSON.stringify(await runManifest(flags.input, { force: Boolean(flags.force), opCfg }), null, 2));
  } else {
    console.error('usage: gen-media.mjs <image|music|manifest> [--prompt ... --out ... | --input manifest.json] [--ref ...] [--aspect 16:9] [--force]');
    process.exit(2);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
