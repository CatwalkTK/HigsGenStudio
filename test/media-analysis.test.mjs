import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { analyzeMedia } from '../platform/media-analysis.mjs';

const execute = promisify(execFile);
const executable = (name) => process.env[`${name.toUpperCase()}_PATH`] || [`/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`, `/usr/bin/${name}`].find(existsSync);
const ffmpeg = executable('ffmpeg');
const ffprobe = executable('ffprobe');
const mediaAvailable = { skip: !ffmpeg || !ffprobe };
const fixture = async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'higsgen-analysis-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const outputDir = path.join(root, 'frames');
  await mkdir(outputDir);
  return { root, outputDir, sourcePath: path.join(root, 'video with spaces.mp4'), ffmpeg, ffprobe };
};
const video = async (input, { audio = false, rate = '24', duration = '0.6' } = {}) => {
  const args = ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=160x90:rate=${rate}:duration=${duration}`];
  if (audio) args.push('-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${duration}`, '-c:a', 'aac');
  args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', input.sourcePath);
  await execute(ffmpeg, args);
};
const script = async (root, name, body) => {
  const file = path.join(root, name);
  await writeFile(file, `#!${process.execPath}\n${body}\n`, { mode: 0o700 });
  return file;
};

test('media analysis measures video and audio, extracts valid JPEGs, and leaves the source unchanged', mediaAvailable, async (t) => {
  const input = await fixture(t);
  await video(input, { audio: true });
  const original = await readFile(input.sourcePath);
  const result = await analyzeMedia(input);
  assert.ok(Math.abs(result.media.duration - 0.625) < 0.05);
  assert.equal(result.media.video.width, 160);
  assert.equal(result.media.video.height, 90);
  assert.equal(result.media.video.codec, 'h264');
  assert.equal(result.media.video.rotation, 0);
  assert.deepEqual(result.media.video.frameRate, { numerator: 24, denominator: 1, value: 24 });
  assert.equal(result.media.audio.present, true);
  assert.equal(result.media.audio.streams[0].sampleRate, 48000);
  assert.equal(result.media.audio.streams[0].channels, 1);
  assert.equal(result.frames.length, 6);
  assert.deepEqual(result.verification, { metadata: 'measured', frames: 'extracted', semantics: 'not-run', intervals: 'measured' });
  assert.match(result.warnings.join(' '), /意味理解.*未実施/);
  for (const [index, frame] of result.frames.entries()) {
    assert.equal(frame.file, `frame-0${index + 1}.jpg`);
    assert.ok(frame.time >= 0 && frame.time < result.media.duration);
    assert.ok((await stat(path.join(input.outputDir, frame.file))).size > 0);
    const { stdout } = await execute(ffprobe, ['-v', 'error', '-show_entries', 'stream=width,height,codec_name', '-of', 'json', path.join(input.outputDir, frame.file)]);
    const stream = JSON.parse(stdout).streams[0];
    assert.equal(stream.codec_name, 'mjpeg');
    assert.ok(stream.width <= 640 && stream.height <= 360);
  }
  assert.deepEqual(await readFile(input.sourcePath), original);
});

test('media analysis preserves fractional FPS and reports a silent video', mediaAvailable, async (t) => {
  const input = await fixture(t);
  await video(input, { rate: '30000/1001' });
  const result = await analyzeMedia(input);
  assert.deepEqual(result.media.video.frameRate, { numerator: 30000, denominator: 1001, value: 30000 / 1001 });
  assert.deepEqual(result.media.audio, { present: false, streams: [] });
  assert.equal(result.frames.length, 6);
});

test('media analysis handles a one-frame video without seeking beyond its end', mediaAvailable, async (t) => {
  const input = await fixture(t);
  await video(input, { duration: '0.02' });
  const result = await analyzeMedia(input);
  assert.equal(result.frames.length, 1);
  assert.equal(result.frames[0].time, 0);
  assert.equal(result.verification.frames, 'extracted');
});

test('media analysis rejects corrupted, empty, and audio-only files', mediaAvailable, async (t) => {
  const input = await fixture(t);
  await writeFile(input.sourcePath, 'not a video');
  await assert.rejects(analyzeMedia(input), /ffprobe/);
  await writeFile(input.sourcePath, '');
  await assert.rejects(analyzeMedia(input), /空/);
  await execute(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=duration=0.2', '-c:a', 'aac', '-f', 'mp4', input.sourcePath]);
  await assert.rejects(analyzeMedia(input), /動画ストリームがありません/);
});

test('media analysis exposes missing dependencies instead of succeeding', mediaAvailable, async (t) => {
  const input = await fixture(t);
  await video(input);
  const missing = path.join(input.root, 'missing-binary');
  await assert.rejects(analyzeMedia({ ...input, ffprobe: missing }), /ffprobe.*実行ファイルが見つかりません/);
  await assert.rejects(analyzeMedia({ ...input, ffmpeg: missing }), /ffmpeg.*実行ファイルが見つかりません/);
  assert.deepEqual(await readdir(input.outputDir), []);
});

test('media analysis reports partial extraction and removes unsuccessful outputs', mediaAvailable, async (t) => {
  const input = await fixture(t);
  await video(input);
  const wrapper = await script(input.root, 'partial-ffmpeg', `
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
if (Number(args[args.indexOf('-ss') + 1]) > 0.3) process.exit(1);
const result = spawnSync(${JSON.stringify(ffmpeg)}, args);
process.exit(result.status ?? 1);`);
  const result = await analyzeMedia({ ...input, ffmpeg: wrapper });
  assert.ok(result.frames.length > 0 && result.frames.length < 6);
  assert.equal(result.verification.frames, 'partial');
  assert.equal(result.verification.semantics, 'not-run');
  assert.match(result.warnings.join(' '), /抽出できません/);
  assert.equal((await readdir(input.outputDir)).length, result.frames.length);
});

test('media analysis rejects invalid duration and rational FPS returned by the probe', async (t) => {
  const input = await fixture(t);
  await writeFile(input.sourcePath, 'probe fixture');
  const normal = { index: 0, codec_type: 'video', codec_name: 'h264', width: 160, height: 90, duration: '1', avg_frame_rate: '24/1', r_frame_rate: '24/1' };
  for (const [index, patch] of [{ duration: '0' }, { duration: 'NaN' }, { avg_frame_rate: '1/0', r_frame_rate: '0/0' }, { avg_frame_rate: '9007199254740992/1', r_frame_rate: '0/0' }].entries()) {
    const probe = await script(input.root, `probe-${index}`, `process.stdout.write(${JSON.stringify(JSON.stringify({ streams: [{ ...normal, ...patch }] }))});`);
    await assert.rejects(analyzeMedia({ ...input, ffprobe: probe }), /尺|分数/);
  }
});

test('media analysis enforces the overall timeout and never treats failed extraction as success', async (t) => {
  const input = await fixture(t);
  await writeFile(input.sourcePath, 'probe fixture');
  const slow = await script(input.root, 'slow-probe', 'setTimeout(() => process.stdout.write("{}"), 2000);');
  const start = Date.now();
  await assert.rejects(analyzeMedia({ ...input, ffprobe: slow, timeoutMs: 100 }), /制限時間/);
  assert.ok(Date.now() - start < 1500);
  const probe = await script(input.root, 'valid-probe', `process.stdout.write(${JSON.stringify(JSON.stringify({ streams: [{ index: 0, codec_type: 'video', width: 160, height: 90, duration: '1', avg_frame_rate: '24/1' }] }))});`);
  const broken = await script(input.root, 'broken-ffmpeg', 'process.exit(1);');
  await assert.rejects(analyzeMedia({ ...input, ffprobe: probe, ffmpeg: broken }), /1 枚も抽出できません/);
});

test('media analysis refuses URL input and prevents playlists from fetching remote segments', mediaAvailable, async (t) => {
  const input = await fixture(t);
  await assert.rejects(analyzeMedia({ ...input, sourcePath: 'https://example.com/video.mp4' }), /ローカルファイル/);
  let requests = 0;
  const server = createServer((_req, res) => { requests++; res.end('remote'); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const playlist = path.join(input.root, 'remote.m3u8');
  await writeFile(playlist, `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:1,\nhttp://127.0.0.1:${server.address().port}/segment.ts\n#EXT-X-ENDLIST\n`);
  await assert.rejects(analyzeMedia({ ...input, sourcePath: playlist }), /ffprobe/);
  assert.equal(requests, 0);
});

test('media analysis rejects a local concat playlist disguised as MP4 at demuxer selection', mediaAvailable, async (t) => {
  const input = await fixture(t);
  await video(input);
  const sourceDir = path.join(input.root, 'source');
  await mkdir(sourceDir);
  const disguised = path.join(sourceDir, 'playlist.mp4');
  await writeFile(disguised, "ffconcat version 1.0\nfile '../video with spaces.mp4'\n");
  await assert.rejects(analyzeMedia({ ...input, sourcePath: disguised }), /concat.*not on whitelist/);
  assert.deepEqual(await readdir(input.outputDir), []);
});

test('media analysis container whitelist still supports WebM', mediaAvailable, async (t) => {
  const input = await fixture(t);
  input.sourcePath = path.join(input.root, 'clip.webm');
  await execute(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=24:duration=0.25', '-c:v', 'libvpx', input.sourcePath]);
  const result = await analyzeMedia(input);
  assert.equal(result.media.video.codec, 'vp8');
  assert.equal(result.verification.frames, 'extracted');
  assert.equal(result.frames.length, 6);
});
