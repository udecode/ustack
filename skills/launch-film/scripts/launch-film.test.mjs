import assert from 'node:assert/strict';
import test from 'node:test';
import { computeSheetGrid, parseEbur128, parseTweetUrl, pickMp4Variant } from './fetch-ref.mjs';
import { buildImagePayload, detectImageFormat, parseCliArgs } from './gen-media.mjs';

test('parseTweetUrl extracts user and status id from x.com and twitter.com links', () => {
  assert.deepEqual(parseTweetUrl('https://x.com/anthropicai/status/2021234567890?s=20'), {
    user: 'anthropicai',
    id: '2021234567890',
  });
  assert.deepEqual(parseTweetUrl('https://twitter.com/OpenAI/status/999'), {
    user: 'OpenAI',
    id: '999',
  });
  assert.equal(parseTweetUrl('/tmp/local.mp4'), null);
});

test('pickMp4Variant selects highest bitrate at or below 720p unless full is requested', () => {
  const variants = [
    { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/a.m3u8' },
    { content_type: 'video/mp4', bitrate: 832000, url: 'https://video.twimg.com/vid/avc1/640x360/a.mp4' },
    { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/vid/avc1/1280x720/b.mp4' },
    { content_type: 'video/mp4', bitrate: 10368000, url: 'https://video.twimg.com/vid/avc1/1920x1080/c.mp4' },
  ];
  assert.equal(pickMp4Variant(variants).height, 720);
  assert.equal(pickMp4Variant(variants, { full: true }).height, 1080);
});

test('computeSheetGrid and parseEbur128 parse ffmpeg metadata accurately', () => {
  assert.deepEqual(computeSheetGrid(48, 0.5, 6), { cols: 6, rows: 4, frames: 24 });
  const sample = `
[Parsed_ebur128_0] Summary:
  Integrated loudness:
    I:         -14.0 LUFS
    Threshold: -24.5 LUFS
  Loudness range:
    LRA:         6.4 LU
  True peak:
    Peak:       -2.6 dBFS
`;
  assert.deepEqual(parseEbur128(sample), {
    integratedLufs: -14,
    lraLu: 6.4,
    truePeakDbtp: -2.6,
  });
});

test('gen-media detects image signatures, builds chained payloads, and collects repeatable --ref flags', () => {
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
  const jpgSig = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
  assert.equal(detectImageFormat(pngSig), 'png');
  assert.equal(detectImageFormat(jpgSig), 'jpeg');

  const payload = buildImagePayload({ prompt: 'Warm lantern', refBuffers: [pngSig, jpgSig], aspectRatio: '16:9' });
  assert.equal(payload.contents[0].parts.length, 3);
  assert.equal(payload.contents[0].parts[0].inlineData.mimeType, 'image/png');
  assert.equal(payload.contents[0].parts[1].inlineData.mimeType, 'image/jpeg');
  assert.equal(payload.contents[0].parts[2].text, 'Warm lantern');

  const parsed = parseCliArgs(['image', '--prompt', 'hi', '--ref', 'a.png', '--ref', 'b.jpg', '--out', 'c.png', '--force']);
  assert.equal(parsed.mode, 'image');
  assert.deepEqual(parsed.flags.refs, ['a.png', 'b.jpg']);
  assert.equal(parsed.flags.force, true);
});
