import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { exportResolvePackage } from './resolve-export.mjs';

test('Resolve export rejects an output symlink before creating anything outside the project', async (t) => {
  const temp = await mkdtemp(path.join(tmpdir(), 'higsgen-resolve-boundary-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const projectDir = path.join(temp, 'project');
  const outside = path.join(temp, 'outside');
  await mkdir(projectDir); await mkdir(outside);
  await writeFile(path.join(projectDir, 'clip.mp4'), 'nonempty');
  await symlink(outside, path.join(projectDir, '_ui'));
  const timeline = { version: 2, revision: 1, fps: 24, canvas: { width: 1920, height: 1080 }, scenes: [
    { id: 'a', duration: 1, source: { asset: 'clip.mp4', in: 0, out: 1 } },
  ] };
  await assert.rejects(exportResolvePackage({ projectDir, timeline }), { statusCode: 422 });
  assert.deepEqual(await readdir(outside), []);
});

test('Resolve export API preserves the current edit, checks permissions, and creates independent packages', async (t) => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const slug = `resolve-test-${randomUUID()}`;
  const dir = path.join(root, 'projects', slug);
  const temp = await mkdtemp(path.join(tmpdir(), 'higsgen-resolve-api-'));
  const key = randomUUID();
  const timeline = { version: 2, revision: 7, fps: 24, canvas: { width: 1920, height: 1080 }, scenes: [
    { id: 'a', name: '最初のカット', duration: 2, source: { asset: 'clip.mp4', in: 1, out: 3 } },
  ] };
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'meta.json'), JSON.stringify({ title: 'Resolve テスト', slug }));
  await writeFile(path.join(dir, 'clip.mp4'), 'filesystem fixture, not decoded');
  await writeFile(path.join(dir, 'timeline.json'), JSON.stringify(timeline));
  const child = spawn(process.execPath, ['ui/server.mjs'], { cwd: root,
    env: { ...process.env, PORT: '0', NODE_ENV: 'test', DATABASE_URL: '', HIGSGEN_AUTH_MODE: 'trusted-proxy', HIGSGEN_PROXY_SHARED_SECRET: key,
      HIGSGEN_PLATFORM_FILE: path.join(temp, 'platform.json'), HIGSGEN_MARKETING_FILE: path.join(temp, 'marketing.json'), HIGSGEN_MARKETING_ASSETS_DIR: path.join(temp, 'assets') },
    stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = new Promise((resolve) => child.once('close', resolve));
      child.kill(); await stopped;
    }
    await rm(dir, { recursive: true, force: true });
    await rm(path.join(root, 'projects', `._${slug}`), { force: true });
    await rm(temp, { recursive: true, force: true });
  });
  const base = await new Promise((resolve, reject) => {
    let output = '';
    const timeout = setTimeout(() => reject(new Error(`Studio did not start: ${output}`)), 20000);
    const fail = (error) => { clearTimeout(timeout); reject(error); };
    child.once('error', fail);
    child.once('exit', (code) => fail(new Error(`Studio exited ${code}: ${output}`)));
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const match = output.match(/http:\/\/localhost:\d+/);
      if (match) { clearTimeout(timeout); resolve(match[0]); }
    });
  });
  const headers = { 'x-higsgen-proxy-secret': key, 'x-higsgen-user-id': 'local-user', 'x-higsgen-csrf': '1', 'Content-Type': 'application/json' };
  const endpoint = `${base}/api/projects/${slug}/resolve-export`;
  const post = (body, auth = headers) => fetch(endpoint, { method: 'POST', headers: auth, body: JSON.stringify(body) });
  assert.equal((await post({}, {})).status, 401);
  assert.equal((await post({}, { ...headers, 'x-higsgen-csrf': '' })).status, 403);
  assert.equal((await post({}, { ...headers, 'x-higsgen-user-id': 'unrelated-user' })).status, 403);
  assert.equal((await post({ timeline: { version: 2, scenes: [] } })).status, 422);
  // Current browser edits are exported, without overwriting the saved timeline.
  const edited = structuredClone(timeline);
  edited.scenes[0].source = { asset: 'clip.mp4', in: 0, out: 2 };
  const response = await post({ timeline: edited });
  assert.equal(response.status, 201);
  const first = await response.json();
  assert.deepEqual(first.manifest.blockers, []);
  assert.equal(first.manifest.clips[0].sourceInSeconds, 0);
  assert.deepEqual(first.verification, { package: 'checked', resolve: 'not-run', render: 'not-run' });
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'timeline.json'), 'utf8')), timeline);
  const second = await (await post({})).json();
  assert.notEqual(second.id, first.id);
  assert.equal(second.manifest.clips[0].sourceInSeconds, 1);
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, first.files.manifest), 'utf8')), first.manifest);
  const download = `${base}/files/${slug}/${first.files.manifest}`;
  assert.equal((await fetch(download)).status, 401);
  assert.equal((await fetch(download, { headers: { ...headers, 'x-higsgen-user-id': 'unrelated-user' } })).status, 403);
  assert.deepEqual(await (await fetch(download, { headers })).json(), first.manifest);
  const importer = await (await fetch(`${base}/files/${slug}/${first.files.importer}`, { headers })).text();
  assert.match(importer, /--check/);
  assert.match(importer, /--apply/);
  const unsupported = structuredClone(edited);
  unsupported.scenes[0].transform = { scale: 2 };
  const blocked = await (await post({ timeline: unsupported })).json();
  assert.ok(blocked.manifest.blockers.some((item) => item.code === 'transform'));
  const packages = (await readdir(path.join(dir, '_ui', 'resolve'), { withFileTypes: true })).filter((entry) => entry.isDirectory());
  assert.equal(packages.length, 3);
});
