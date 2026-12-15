import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { tmpdir } from 'node:os';

test('Project media API and downloads enforce authentication, validation and project boundaries', async (t) => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const slug = `media-boundary-${randomUUID()}`;
  const dir = path.join(root, 'projects', slug);
  const key = randomUUID();
  const temp = await mkdtemp(path.join(tmpdir(), 'higsgen-media-api-'));
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'sample.mp4'), 'sample-content');
  const child = spawn(process.execPath, ['ui/server.mjs'], { cwd: root,
    env: { ...process.env, PORT: '0', NODE_ENV: 'test', DATABASE_URL: '', HIGSGEN_AUTH_MODE: 'trusted-proxy', HIGSGEN_PROXY_SHARED_SECRET: key, HIGSGEN_PLATFORM_FILE: path.join(temp, 'platform.json'), HIGSGEN_MARKETING_FILE: path.join(temp, 'marketing.json'), HIGSGEN_MARKETING_ASSETS_DIR: path.join(temp, 'assets') },
    stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    const stopped = new Promise((resolve) => child.once('close', resolve));
    child.kill();
    await stopped;
    await rm(dir, { recursive: true, force: true });
    await rm(temp, { recursive: true, force: true });
  });
  const base = await new Promise((resolve, reject) => {
    let text = '';
    const timeout = setTimeout(() => reject(new Error('server did not start')), 20000);
    child.once('error', reject);
    child.stdout.on('data', (chunk) => {
      text += chunk;
      const match = text.match(/http:\/\/localhost:\d+/);
      if (match) { clearTimeout(timeout); resolve(match[0]); }
    });
  });
  const auth = { 'x-higsgen-proxy-secret': key, 'x-higsgen-user-id': 'local-user', 'x-higsgen-csrf': '1', 'Content-Type': 'application/json' };
  const endpoint = `${base}/api/projects/${slug}/media-analysis`;
  const valid = { asset: 'assets/videos/sample.mp4' };
  assert.equal((await fetch(`${base}/api/projects`)).status, 401);
  assert.equal((await fetch(endpoint, { method: 'POST', body: JSON.stringify(valid) })).status, 401);
  assert.equal((await fetch(`${base}/files/${slug}/sample.mp4`)).status, 401);
  assert.equal((await fetch(endpoint, { method: 'POST', headers: { ...auth, 'x-higsgen-csrf': '' }, body: JSON.stringify(valid) })).status, 403);
  assert.equal((await fetch(endpoint, { headers: { ...auth, 'x-higsgen-user-id': 'unrelated-user' } })).status, 403);
  assert.equal((await fetch(`${base}/files/${slug}/sample.mp4`, { headers: { ...auth, 'x-higsgen-user-id': 'unrelated-user' } })).status, 403);
  assert.deepEqual(await (await fetch(endpoint, { headers: auth })).json(), { analyses: [] });
  assert.equal((await fetch(endpoint, { method: 'POST', headers: auth, body: JSON.stringify({ ...valid, code: 'import os' }) })).status, 422);
  assert.equal((await fetch(endpoint, { method: 'POST', headers: auth, body: JSON.stringify({ name: 'x'.repeat(70000) }) })).status, 413);
  assert.equal((await fetch(`${base}/api/projects/missing-${slug}/media-analysis`, { headers: auth })).status, 404);
  const download = await fetch(`${base}/files/${slug}/sample.mp4`, { headers: auth });
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-type'), /video\/mp4/);
  assert.equal(await download.text(), 'sample-content');
  assert.equal((await fetch(`${base}/files/${slug}/..%2f${slug}-sibling/sample.mp4`, { headers: auth })).status, 400);
});
