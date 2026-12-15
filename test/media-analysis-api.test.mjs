import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ffmpeg = process.env.FFMPEG_PATH || ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].find(existsSync);
const ffprobe = process.env.FFPROBE_PATH || ['/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe', '/usr/bin/ffprobe'].find(existsSync);

test('Media analysis API measures real video, protects results, reuses current sources and exposes failures', { skip: !ffmpeg || !ffprobe }, async (t) => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const slug = `media-analysis-api-${randomUUID()}`;
  const dir = path.join(root, 'projects', slug);
  const temp = await mkdtemp(path.join(tmpdir(), 'higsgen-analysis-api-'));
  const secret = randomUUID();
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'meta.json'), JSON.stringify({ title: '素材解析 API 検証', slug }));
  const timeline = JSON.stringify({ version: 2, scenes: [] });
  await writeFile(path.join(dir, 'timeline.json'), timeline);
  const source = path.join(dir, 'clip.mp4');
  const generated = spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=white:s=160x90:r=24:d=3', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-vf', "drawbox=color=black:t=fill:enable='gte(t,1)*lt(t,2)'", '-af', "volume=0:enable='gte(t,1)*lt(t,2)'", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', source], { encoding: 'utf8' });
  assert.equal(generated.status, 0, generated.stderr);
  const original = await readFile(source);
  await writeFile(path.join(dir, 'broken.mp4'), 'broken video');
  const child = spawn(process.execPath, ['ui/server.mjs'], { cwd: root,
    env: { ...process.env, PORT: '0', NODE_ENV: 'test', DATABASE_URL: '', HIGSGEN_AUTH_MODE: 'trusted-proxy', HIGSGEN_PROXY_SHARED_SECRET: secret,
      FFMPEG_PATH: ffmpeg, FFPROBE_PATH: ffprobe,
      HIGSGEN_PLATFORM_FILE: path.join(temp, 'platform.json'), HIGSGEN_MARKETING_FILE: path.join(temp, 'marketing.json'), HIGSGEN_MARKETING_ASSETS_DIR: path.join(temp, 'assets') },
    stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = new Promise((resolve) => child.once('close', resolve)); child.kill(); await stopped;
    }
    await rm(dir, { recursive: true, force: true });
    await rm(path.join(root, 'projects', `._${slug}`), { force: true });
    await rm(temp, { recursive: true, force: true });
  });
  const base = await new Promise((resolve, reject) => {
    let output = '';
    const timeout = setTimeout(() => reject(new Error(output || 'Server did not start')), 20000);
    child.once('error', (error) => { clearTimeout(timeout); reject(error); });
    child.once('exit', () => { clearTimeout(timeout); reject(new Error(output || 'Server exited')); });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const match = output.match(/http:\/\/localhost:\d+/);
      if (match) { clearTimeout(timeout); resolve(match[0]); }
    });
  });
  const headers = { 'x-higsgen-proxy-secret': secret, 'x-higsgen-user-id': 'local-user', 'x-higsgen-csrf': '1', 'Content-Type': 'application/json' };
  const endpoint = `${base}/api/projects/${slug}/media-analysis`;
  const post = (body, auth = headers) => fetch(endpoint, { method: 'POST', headers: auth, body: JSON.stringify(body) });
  const list = async () => (await (await fetch(endpoint, { headers })).json()).analyses;
  const finish = async (id) => {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      const analysis = (await list()).find((item) => item.id === id);
      if (analysis && analysis.status !== 'running') return analysis;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('Analysis timed out');
  };
  assert.equal((await fetch(endpoint)).status, 401);
  assert.equal((await fetch(endpoint, { headers: { ...headers, 'x-higsgen-user-id': 'unrelated-user' } })).status, 403);
  assert.equal((await post({ asset: 'clip.mp4' }, { ...headers, 'x-higsgen-csrf': '' })).status, 403);
  assert.deepEqual(await list(), []);
  assert.equal((await post(null)).status, 422);
  assert.equal((await post({ asset: 'clip.mp4', command: 'ignored' })).status, 422);
  assert.equal((await post({ asset: '../outside.mp4' })).status, 422);
  const response = await post({ asset: 'clip.mp4' });
  assert.equal(response.status, 202);
  const started = await response.json();
  assert.equal(started.reused, false);
  const analysis = await finish(started.analysis.id);
  assert.equal(analysis.status, 'completed', analysis.error);
  assert.equal(analysis.media.video.width, 160);
  assert.equal(analysis.media.video.frameRate.value, 24);
  assert.equal(analysis.media.audio.present, true);
  assert.ok(Math.abs(analysis.media.duration - 3) < 0.1);
  assert.equal(analysis.analysisVersion, 2);
  assert.equal(analysis.verification.intervals, 'measured');
  assert.equal(analysis.intervals.sceneChanges.status, 'complete');
  assert.equal(analysis.intervals.sceneChanges.items.length, 2);
  assert.ok(Math.abs(analysis.intervals.sceneChanges.items[0].time - 1) < 0.05);
  assert.equal(analysis.intervals.black.items.length, 1);
  assert.ok(Math.abs(analysis.intervals.black.items[0].start - 1) < 0.05);
  assert.ok(Math.abs(analysis.intervals.black.items[0].end - 2) < 0.05);
  assert.equal(analysis.intervals.silence.status, 'complete');
  assert.equal(analysis.intervals.silence.audioStream, 0);
  assert.equal(analysis.intervals.silence.items.length, 1);
  assert.ok(Math.abs(analysis.intervals.silence.items[0].start - 1) < 0.06);
  assert.ok(Math.abs(analysis.intervals.silence.items[0].end - 2) < 0.06);
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, '_ui', 'media-analysis', analysis.id, 'analysis.json'), 'utf8')).intervals, analysis.intervals);
  assert.equal(analysis.verification.semantics, 'not-run');
  assert.equal(analysis.frames.length, 6);
  const preview = `${base}/files/${slug}/${analysis.frames[0].path}`;
  assert.equal((await fetch(preview)).status, 401);
  assert.equal((await fetch(preview, { headers: { ...headers, 'x-higsgen-user-id': 'unrelated-user' } })).status, 403);
  const image = await fetch(preview, { headers });
  assert.equal(image.status, 200);
  assert.match(image.headers.get('content-type'), /image\/jpeg/);
  assert.ok((await image.arrayBuffer()).byteLength > 100);
  const cached = await post({ asset: 'clip.mp4' });
  assert.equal(cached.status, 200);
  assert.equal((await cached.json()).analysis.id, analysis.id);
  await utimes(source, new Date(), new Date(Date.now() + 10000));
  assert.equal((await list()).find((item) => item.id === analysis.id).stale, true);
  const restarted = await (await post({ asset: 'clip.mp4' })).json();
  assert.notEqual(restarted.analysis.id, analysis.id);
  assert.equal((await finish(restarted.analysis.id)).status, 'completed');
  const broken = await (await post({ asset: 'broken.mp4' })).json();
  const failed = await finish(broken.analysis.id);
  assert.equal(failed.status, 'failed');
  assert.ok(failed.error);
  assert.deepEqual(await readFile(source), original);
  assert.equal(await readFile(path.join(dir, 'timeline.json'), 'utf8'), timeline);
});
