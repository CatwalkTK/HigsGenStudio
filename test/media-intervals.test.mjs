import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { analyzeMedia, MEDIA_ANALYSIS_VERSION } from '../platform/media-analysis.mjs';

const execute = promisify(execFile);
const executable = (name) => process.env[`${name.toUpperCase()}_PATH`] || [`/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`, `/usr/bin/${name}`].find(existsSync);
const ffmpeg = executable('ffmpeg');
const ffprobe = executable('ffprobe');
const available = { skip: !ffmpeg || !ffprobe };
const fixture = async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'higsgen-intervals-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const outputDir = path.join(root, 'frames');
  await mkdir(outputDir);
  return { root, outputDir, sourcePath: path.join(root, 'input.mov'), ffmpeg, ffprobe };
};
const script = async (root, name, body) => {
  const file = path.join(root, name);
  await writeFile(file, `#!${process.execPath}\n${body}\n`, { mode: 0o700 });
  return file;
};
const near = (actual, expected, tolerance = 0.01) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);
const simpleVideo = (input, duration = '1') => execute(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', `color=white:s=160x90:r=25:d=${duration}`, '-c:v', 'libx264', input.sourcePath]);
const cutsAndSilence = async (input) => {
  const args = ['-v', 'error'];
  for (const [color, duration] of [['white', '0.6'], ['black', '0.4'], ['white', '0.6'], ['black', '0.4']]) args.push('-f', 'lavfi', '-i', `color=${color}:s=160x90:r=25:d=${duration}`);
  args.push('-f', 'lavfi', '-i', "aevalsrc='if(between(t,0.4,1.4),0.2*sin(2*PI*440*t),0)':s=48000:d=2",
    '-filter_complex', '[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0[v]', '-map', '[v]', '-map', '4:a', '-c:v', 'libx264', '-c:a', 'pcm_s16le', input.sourcePath);
  await execute(ffmpeg, args);
};

test('interval analysis measures known cuts, black intervals and silence including EOF tails', available, async (t) => {
  const input = await fixture(t);
  await cutsAndSilence(input);
  const original = await readFile(input.sourcePath);
  const result = await analyzeMedia(input);
  assert.equal(MEDIA_ANALYSIS_VERSION, 2);
  assert.equal(result.analysisVersion, 2);
  assert.equal(result.verification.intervals, 'measured', JSON.stringify(result.intervals));
  for (const item of Object.values(result.intervals)) {
    assert.equal(item.status, 'complete');
    near(item.coverage.start, 0);
    near(item.coverage.end, 2);
  }
  assert.equal(result.intervals.sceneChanges.items.length, 3);
  for (const [index, time] of [0.6, 1, 1.6].entries()) {
    near(result.intervals.sceneChanges.items[index].time, time);
    assert.ok(result.intervals.sceneChanges.items[index].score >= 10);
  }
  assert.deepEqual(result.intervals.sceneChanges.settings, { threshold: 10 });
  assert.deepEqual(result.intervals.black.settings, { minDuration: 0.2, pixelThreshold: 0.1, pictureRatio: 0.98 });
  assert.deepEqual(result.intervals.silence.settings, { noiseDb: -40, minDuration: 0.3 });
  assert.equal(result.intervals.black.items.length, 2);
  for (const [index, [start, end]] of [[0.6, 1], [1.6, 2]].entries()) {
    near(result.intervals.black.items[index].start, start);
    near(result.intervals.black.items[index].end, end, 0.001);
    near(result.intervals.black.items[index].duration, end - start);
  }
  assert.equal(result.intervals.silence.items.length, 2);
  near(result.intervals.silence.items[0].start, 0);
  near(result.intervals.silence.items[0].end, 0.4);
  near(result.intervals.silence.items[1].start, 1.4);
  near(result.intervals.silence.items[1].end, 2, 0.001);
  assert.match(result.warnings.join(' '), /固定しきい値.*候補/);
  assert.deepEqual(await readFile(input.sourcePath), original);
});

test('interval analysis distinguishes no audio from measured silence', available, async (t) => {
  const input = await fixture(t);
  await simpleVideo(input);
  const result = await analyzeMedia(input);
  assert.equal(result.intervals.silence.status, 'not-applicable');
  assert.equal(result.intervals.silence.audioStream, 0);
  assert.deepEqual(result.intervals.silence.items, []);
  assert.equal(result.intervals.silence.coverage, null);
  assert.equal(result.verification.intervals, 'measured');
  assert.deepEqual(result.intervals.sceneChanges.items, []);
  assert.deepEqual(result.intervals.black.items, []);
});

test('interval analysis keeps nonzero video PTS and delayed audio in the same video-relative clock', available, async (t) => {
  const input = await fixture(t);
  await execute(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=160x90:r=25:d=2', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=1',
    '-filter_complex', '[0:v]setpts=PTS+3/TB[v];[1:a]asetpts=PTS+3.4/TB[a]', '-map', '[v]', '-map', '[a]', '-fps_mode', 'passthrough', '-c:v', 'libx264', '-c:a', 'pcm_s16le', '-avoid_negative_ts', 'disabled', input.sourcePath]);
  const { stdout } = await execute(ffprobe, ['-v', 'error', '-show_entries', 'stream=start_time,duration', '-of', 'json', input.sourcePath]);
  const probed = JSON.parse(stdout).streams;
  assert.ok(Number(probed[0].start_time) > 0);
  near(Number(probed[1].start_time) - Number(probed[0].start_time), 0.4);
  const result = await analyzeMedia(input);
  assert.equal(result.verification.intervals, 'measured', JSON.stringify(result.intervals));
  near(result.intervals.black.items[0].start, 0);
  near(result.intervals.black.items[0].end, 2);
  near(result.intervals.silence.coverage.start, 0.4);
  near(result.intervals.silence.coverage.end, 1.4);
  assert.equal(result.intervals.silence.items.length, 1);
  near(result.intervals.silence.items[0].start, 0.4);
  near(result.intervals.silence.items[0].end, 1.4);
});

test('interval analysis scans only the first audio stream and explicitly reports that limit', available, async (t) => {
  const input = await fixture(t);
  await execute(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=white:s=160x90:r=25:d=1', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=1', '-map', '0:v', '-map', '1:a', '-map', '2:a', '-c:v', 'libx264', '-c:a', 'pcm_s16le', input.sourcePath]);
  const result = await analyzeMedia(input);
  assert.equal(result.media.audio.streams.length, 2);
  assert.equal(result.intervals.silence.status, 'complete');
  assert.deepEqual(result.intervals.silence.items, []);
  assert.match(result.warnings.join(' '), /最初の音声ストリーム.*のみ/);
});

test('interval failures preserve measured metadata and thumbnails without false complete results', available, async (t) => {
  const input = await fixture(t);
  await cutsAndSilence(input);
  const wrapper = await script(input.root, 'scan-failure', `
const args = process.argv.slice(2);
if (args.includes('framehash')) { process.stderr.write('scan failed'); process.exit(1); }
const result = require('node:child_process').spawnSync(${JSON.stringify(ffmpeg)}, args);
process.exit(result.status ?? 1);`);
  const result = await analyzeMedia({ ...input, ffmpeg: wrapper });
  assert.equal(result.verification.metadata, 'measured');
  assert.equal(result.frames.length, 6);
  assert.equal(result.verification.intervals, 'partial');
  for (const section of Object.values(result.intervals)) {
    assert.equal(section.status, 'failed');
    assert.equal(section.coverage, null);
    assert.deepEqual(section.items, []);
    assert.match(section.error, /scan failed/);
  }
});

test('interval scanning shares the global timeout and retains completed thumbnails', available, async (t) => {
  const input = await fixture(t);
  await simpleVideo(input);
  const wrapper = await script(input.root, 'slow-scan', `
const args = process.argv.slice(2);
if (args.includes('framehash')) setTimeout(() => process.exit(0), 5000);
else { const result = require('node:child_process').spawnSync(${JSON.stringify(ffmpeg)}, args); process.exit(result.status ?? 1); }`);
  const result = await analyzeMedia({ ...input, ffmpeg: wrapper, timeoutMs: 2000 });
  assert.equal(result.frames.length, 6);
  assert.equal(result.verification.intervals, 'partial');
  assert.equal(result.intervals.black.status, 'failed');
  assert.match(result.intervals.black.error, /制限時間/);
});

test('interval analysis rejects apparently successful scans that stop before the declared stream end', available, async (t) => {
  const input = await fixture(t);
  await simpleVideo(input);
  const wrapper = await script(input.root, 'truncated-scan', `
const args = process.argv.slice(2);
if (args.includes('framehash')) args.splice(args.indexOf('-f'), 0, '-t', '0.4');
const result = require('node:child_process').spawnSync(${JSON.stringify(ffmpeg)}, args, {encoding:'utf8'});
process.stdout.write(result.stdout || ''); process.stderr.write(result.stderr || ''); process.exit(result.status ?? 1);`);
  const result = await analyzeMedia({ ...input, ffmpeg: wrapper });
  assert.equal(result.intervals.sceneChanges.status, 'failed');
  assert.equal(result.intervals.black.status, 'failed');
  assert.deepEqual(result.intervals.black.items, []);
  assert.equal(result.intervals.black.coverage, null);
  assert.match(result.intervals.black.error, /未完走|フレーム数/);
});

test('interval analysis clips an audio stream that begins before the video without inventing leading silence', available, async (t) => {
  const input = await fixture(t);
  await execute(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=white:s=160x90:r=25:d=2', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=2',
    '-filter_complex', '[0:v]setpts=PTS+1/TB[v];[1:a]asetpts=PTS+0.5/TB[a]', '-map', '[v]', '-map', '[a]', '-fps_mode', 'passthrough', '-c:v', 'libx264', '-c:a', 'pcm_s16le', '-avoid_negative_ts', 'disabled', input.sourcePath]);
  const result = await analyzeMedia(input);
  assert.equal(result.intervals.silence.status, 'complete', JSON.stringify(result.intervals.silence));
  near(result.intervals.silence.coverage.start, 0);
  near(result.intervals.silence.coverage.end, 1.5);
  assert.equal(result.intervals.silence.items.length, 1);
  near(result.intervals.silence.items[0].start, 0);
  near(result.intervals.silence.items[0].end, 1.5);
});

test('interval analysis includes the final black frame at the minimum duration and excludes shorter silence', available, async (t) => {
  const input = await fixture(t);
  await execute(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=160x90:r=25:d=0.2', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=0.2', '-c:v', 'libx264', '-c:a', 'pcm_s16le', input.sourcePath]);
  const result = await analyzeMedia(input);
  assert.equal(result.intervals.black.status, 'complete');
  assert.equal(result.intervals.black.items.length, 1);
  near(result.intervals.black.items[0].duration, 0.2, 0.0001);
  assert.equal(result.intervals.silence.status, 'complete');
  assert.deepEqual(result.intervals.silence.items, []);
});

test('interval analysis rejects oversized process output while preserving thumbnails', available, async (t) => {
  const input = await fixture(t);
  await simpleVideo(input);
  const wrapper = await script(input.root, 'verbose-scan', `
const args = process.argv.slice(2);
if (args.includes('framehash')) process.stdout.write('x'.repeat(3 * 1024 * 1024));
else { const result = require('node:child_process').spawnSync(${JSON.stringify(ffmpeg)}, args); process.exit(result.status ?? 1); }`);
  const result = await analyzeMedia({ ...input, ffmpeg: wrapper });
  assert.equal(result.frames.length, 6);
  assert.equal(result.verification.intervals, 'partial');
  assert.equal(result.intervals.black.status, 'failed');
  assert.equal(result.intervals.black.coverage, null);
  assert.match(result.intervals.black.error, /出力.*上限/);
});
