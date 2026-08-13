import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequestAuthenticator } from '../platform/auth.mjs';
import { createPlatform } from '../platform/index.mjs';

const ENGINES = {
  auto: { virtual: true },
  demo: { model: 'demo', duration: 10, estCost: 1, nativeAudio: false },
};

const withPlatformServer = async (callback) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'higsgen-http-'));
  const projectsDir = path.join(root, 'projects');
  await mkdir(projectsDir, { recursive: true });
  const objectStorage = {
    provider: 's3',
    configured: true,
    presignUpload: async (key, options) => ({ method: 'PUT', url: `https://objects.test/${key}`, headers: { 'content-type': options.contentType } }),
    verifyObject: async (_key, { expectedSize }) => ({ size: expectedSize, etag: 'etag-1' }),
    presignDownload: async (key) => ({ method: 'GET', url: `https://objects.test/${key}` }),
  };
  const authenticateRequest = createRequestAuthenticator({ mode: 'trusted-proxy', proxySecret: 'proxy-secret' });
  const platform = await createPlatform({ root, projectsDir, engines: ENGINES, authenticateRequest, objectStorage });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    await platform.handleApi(req, res, url);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await callback({ base, platform });
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await platform.close();
    await rm(root, { recursive: true, force: true });
  }
};

const authHeaders = {
  'x-higsgen-user-id': 'local-user',
  'x-higsgen-proxy-secret': 'proxy-secret',
  'x-higsgen-csrf': '1',
};

test('HTTP API enforces authentication and completes a verified signed-upload lifecycle', async () => {
  await withPlatformServer(async ({ base, platform }) => {
    const denied = await fetch(`${base}/api/platform/status`);
    assert.equal(denied.status, 401);

    const production = await platform.service.createProduction({
      workspaceId: platform.service.defaultWorkspaceId,
      title: 'Signed upload integration',
    }, platform.service.localUserId);
    const csrfDenied = await fetch(`${base}/api/platform/productions/${production.id}/assets/uploads`, {
      method: 'POST',
      headers: { 'x-higsgen-user-id': 'local-user', 'x-higsgen-proxy-secret': 'proxy-secret', 'content-type': 'application/json' },
      body: JSON.stringify({ fileName: 'blocked.mp4', contentType: 'video/mp4', size: 1 }),
    });
    assert.equal(csrfDenied.status, 403);
    const invalidUpload = await fetch(`${base}/api/platform/productions/${production.id}/assets/uploads`, {
      method: 'POST', headers: { ...authHeaders, 'content-type': 'application/json' }, body: 'null',
    });
    assert.equal(invalidUpload.status, 422);
    const uploadResponse = await fetch(`${base}/api/platform/productions/${production.id}/assets/uploads`, {
      method: 'POST',
      headers: { ...authHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ fileName: 'camera master.mp4', contentType: 'video/mp4', size: 2048, kind: 'video' }),
    });
    assert.equal(uploadResponse.status, 201);
    const upload = await uploadResponse.json();
    assert.equal(upload.asset.status, 'uploading');
    assert.equal(upload.upload.method, 'PUT');
    assert.match(upload.asset.storageKey, /organizations\/org_local\/workspaces\/workspace_local\/productions\//);

    const completeResponse = await fetch(`${base}/api/platform/assets/${upload.asset.id}/complete`, {
      method: 'POST', headers: authHeaders,
    });
    assert.equal(completeResponse.status, 200);
    assert.equal((await completeResponse.json()).asset.status, 'ready');

    const downloadResponse = await fetch(`${base}/api/platform/assets/${upload.asset.id}/download-url`, { headers: authHeaders });
    assert.equal(downloadResponse.status, 200);
    assert.equal((await downloadResponse.json()).download.method, 'GET');

    const analyticsResponse = await fetch(`${base}/api/platform/organizations/org_local/analytics`, { headers: authHeaders });
    assert.equal(analyticsResponse.status, 200);
    assert.ok((await analyticsResponse.json()).analytics.totals.assets >= 1);
  });
});

test('JSON platform state survives a full platform close and restart', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'higsgen-restart-'));
  const projectsDir = path.join(root, 'projects');
  await mkdir(projectsDir, { recursive: true });
  const authenticateRequest = createRequestAuthenticator({ mode: 'local' });
  const first = await createPlatform({ root, projectsDir, engines: ENGINES, authenticateRequest });
  const production = await first.service.createProduction({ workspaceId: first.service.defaultWorkspaceId, title: 'Restart proof' }, first.service.localUserId);
  await first.service.createJob({ productionId: production.id, type: 'test', status: 'running' }, first.service.localUserId);
  await first.close();
  const second = await createPlatform({ root, projectsDir, engines: ENGINES, authenticateRequest });
  try {
    const jobs = await second.service.listJobs({ productionId: production.id }, second.service.localUserId);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].status, 'interrupted');
    assert.match(jobs[0].error, /restart/);
  } finally {
    await second.close();
    await rm(root, { recursive: true, force: true });
  }
});
