#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';

export function parseTweetUrl(input) {
  const m = String(input).trim().match(/^https?:\/\/(?:www\.)?(?:x\.com|twitter\.com)\/([^/]+)\/status\/(\d+)/i);
  if (!m) return null;
  return { user: m[1], id: m[2] };
}

export function pickMp4Variant(variants, { maxHeight = 720, full = false } = {}) {
  const mp4s = (variants || [])
    .filter((v) => v?.url && (v.content_type === 'video/mp4' || /\.mp4(\?|$)/i.test(v.url)))
    .map((v) => {
      const dim = v.url.match(/\/(\d+)x(\d+)\//);
      const width = dim ? Number(dim[1]) : 0;
      const height = dim ? Number(dim[2]) : 0;
      return { ...v, width, height, bitrate: Number(v.bitrate || 0) };
    });
  if (mp4s.length === 0) return null;
  const eligible = full ? mp4s : mp4s.filter((v) => v.height > 0 && v.height <= maxHeight);
  const pool = eligible.length > 0 ? eligible : mp4s;
  return pool.sort((a, b) => (b.bitrate - a.bitrate) || (b.height - a.height))[0];
}

export function computeSheetGrid(durationSec, fps = 0.5, cols = 6) {
  const frames = Math.max(1, Math.ceil(Math.max(1, Number(durationSec) || 1) * fps));
  const rows = Math.max(1, Math.ceil(frames / cols));
  return { cols, rows, frames };
}

export function parseEbur128(stderrText) {
  const text = String(stderrText || '');
  const summaryIdx = text.lastIndexOf('Summary:');
  const tail = summaryIdx >= 0 ? text.slice(summaryIdx) : text;
  const iMatch = tail.match(/I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/);
  const lraMatch = tail.match(/LRA:\s*(-?\d+(?:\.\d+)?)\s*LU/);
  const peakMatch = tail.match(/Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/);
  return {
    integratedLufs: iMatch ? Number(iMatch[1]) : null,
    lraLu: lraMatch ? Number(lraMatch[1]) : null,
    truePeakDbtp: peakMatch ? Number(peakMatch[1]) : null,
  };
}

function parseFps(rate) {
  if (!rate || rate === '0/0') return null;
  const [n, d] = String(rate).split('/').map(Number);
  return d ? Number((n / d).toFixed(3)) : Number(n) || null;
}

function probeMedia(mp4Path) {
  const raw = execFileSync(
    'ffprobe',
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', mp4Path],
    { encoding: 'utf8' }
  );
  const info = JSON.parse(raw);
  const v = info.streams?.find((s) => s.codec_type === 'video');
  const a = info.streams?.find((s) => s.codec_type === 'audio');
  return {
    durationSec: Number(Number(info.format?.duration || 0).toFixed(3)),
    sizeBytes: Number(info.format?.size || 0),
    video: v
      ? { codec: v.codec_name, width: v.width, height: v.height, fps: parseFps(v.avg_frame_rate || v.r_frame_rate) }
      : null,
    audio: a
      ? { codec: a.codec_name, sampleRate: Number(a.sample_rate || 0), channels: a.channels || 0 }
      : null,
  };
}

function measureLoudness(mp4Path) {
  const res = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-nostats', '-i', mp4Path, '-filter_complex', 'ebur128=peak=true', '-f', 'null', '-'],
    { encoding: 'utf8' }
  );
  return parseEbur128(`${res.stderr || ''}\n${res.stdout || ''}`);
}

function dumpVisuals(mp4Path, outDir, slug, durationSec, keyframeCount = 12) {
  const sheetPath = join(outDir, `${slug}-sheet.png`);
  const framesDir = join(outDir, `${slug}-frames`);
  mkdirSync(framesDir, { recursive: true });

  const { cols, rows } = computeSheetGrid(durationSec, 0.5, 6);
  execFileSync(
    'ffmpeg',
    [
      '-y', '-v', 'error', '-i', mp4Path,
      '-vf', `fps=0.5,scale=360:-2,tile=${cols}x${rows}`,
      '-frames:v', '1', sheetPath,
    ],
    { stdio: 'ignore' }
  );

  const count = Math.max(1, keyframeCount);
  const safeDur = Math.max(0.2, durationSec - 0.08);
  const keyframes = [];
  for (let i = 0; i < count; i++) {
    const t = count === 1 ? 0 : (safeDur * i) / (count - 1);
    const framePath = join(framesDir, `f_${String(i + 1).padStart(2, '0')}.png`);
    execFileSync(
      'ffmpeg',
      ['-y', '-v', 'error', '-ss', t.toFixed(3), '-i', mp4Path, '-frames:v', '1', framePath],
      { stdio: 'ignore' }
    );
    keyframes.push({ index: i + 1, tSec: Number(t.toFixed(3)), path: framePath });
  }
  return { sheetPath, framesDir, keyframes };
}

async function fetchTweetVideo(tweet, outDir, slug, { full = false } = {}) {
  const apiUrl = `https://api.fxtwitter.com/${tweet.user}/status/${tweet.id}`;
  const res = await fetch(apiUrl, { headers: { 'user-agent': 'launch-film/1.0' } });
  if (!res.ok) throw new Error(`fxtwitter HTTP ${res.status} for ${apiUrl}`);
  const payload = await res.json();
  const t = payload?.tweet;
  const video = t?.media?.videos?.[0];
  const variant = pickMp4Variant(video?.variants, { full });
  const videoUrl = variant?.url || video?.url;
  if (!videoUrl) throw new Error(`No downloadable MP4 found on ${apiUrl}`);

  const mp4Path = join(outDir, `${slug}.mp4`);
  const vidRes = await fetch(videoUrl);
  if (!vidRes.ok) throw new Error(`Video download failed: HTTP ${vidRes.status}`);
  writeFileSync(mp4Path, Buffer.from(await vidRes.arrayBuffer()));

  return {
    mp4Path,
    source: {
      url: `https://x.com/${tweet.user}/status/${tweet.id}`,
      author: t.author?.screen_name || tweet.user,
      createdAt: t.created_at || null,
      text: t.text || '',
      views: t.views ?? null,
      likes: t.likes ?? null,
      bookmarks: t.bookmarks ?? null,
      retweets: t.retweets ?? null,
      replies: t.replies ?? null,
      videoUrl,
    },
  };
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const cur = argv[i];
    if (cur === '--full') flags.full = true;
    else if (cur.startsWith('--')) flags[cur.slice(2)] = argv[++i];
    else positional.push(cur);
  }
  return { input: positional[0], flags };
}

async function main() {
  const { input, flags } = parseArgs(process.argv.slice(2));
  if (!input || !flags.out) {
    console.error('usage: fetch-ref.mjs <x-status-url-or-mp4> --out <dir> [--slug <name>] [--keyframes <12>] [--full]');
    process.exit(2);
  }

  const outDir = resolve(flags.out);
  mkdirSync(outDir, { recursive: true });
  const tweet = parseTweetUrl(input);
  const slug = flags.slug || (tweet ? `${tweet.user}-${tweet.id}` : basename(input, extname(input)));

  let mp4Path;
  let source;
  if (tweet) {
    ({ mp4Path, source } = await fetchTweetVideo(tweet, outDir, slug, { full: Boolean(flags.full) }));
  } else {
    const srcPath = resolve(input);
    if (!existsSync(srcPath)) throw new Error(`File not found: ${srcPath}`);
    mp4Path = join(outDir, `${slug}.mp4`);
    if (srcPath !== mp4Path) copyFileSync(srcPath, mp4Path);
    source = { file: srcPath };
  }

  const probe = probeMedia(mp4Path);
  const loudness = probe.audio ? measureLoudness(mp4Path) : null;
  const visuals = dumpVisuals(mp4Path, outDir, slug, probe.durationSec, Number(flags.keyframes || 12));
  const metaPath = join(outDir, `${slug}.json`);
  const summary = { slug, mp4Path, ...visuals, probe, loudness, source };
  writeFileSync(metaPath, JSON.stringify(summary, null, 2) + '\n');
  console.log(JSON.stringify({ ok: true, metaPath, mp4Path, sheetPath: visuals.sheetPath, durationSec: probe.durationSec, loudness }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
