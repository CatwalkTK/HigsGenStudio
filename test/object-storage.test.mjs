import assert from 'node:assert/strict';
import test from 'node:test';
import { S3CompatibleObjectStorage, createObjectStorage } from '../platform/object-storage.mjs';

const config = {
  endpoint: 'https://objects.example.test',
  region: 'us-east-1',
  bucket: 'higsgen-media',
  accessKeyId: 'access-key',
  secretAccessKey: 'secret-key',
  forcePathStyle: true,
  clock: () => new Date('2026-08-13T00:00:00.000Z'),
};

test('S3-compatible storage creates scoped SigV4 upload and download URLs', async () => {
  const storage = new S3CompatibleObjectStorage(config);
  const upload = await storage.presignUpload('organizations/org-1/productions/prod-1/clip.mp4', {
    contentType: 'video/mp4',
    expiresIn: 600,
  });
  const url = new URL(upload.url);
  assert.equal(upload.method, 'PUT');
  assert.equal(url.pathname, '/higsgen-media/organizations/org-1/productions/prod-1/clip.mp4');
  assert.equal(url.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256');
  assert.equal(url.searchParams.get('X-Amz-Expires'), '600');
  assert.match(url.searchParams.get('X-Amz-Signature'), /^[a-f0-9]{64}$/);
  assert.equal(upload.headers['content-type'], 'video/mp4');

  const download = await storage.presignDownload('organizations/org-1/productions/prod-1/clip.mp4');
  assert.equal(download.method, 'GET');
  assert.notEqual(new URL(download.url).searchParams.get('X-Amz-Signature'), url.searchParams.get('X-Amz-Signature'));
});

test('object storage configuration is disabled unless every credential is supplied', () => {
  assert.equal(createObjectStorage({ env: {} }).configured, false);
  assert.throws(() => createObjectStorage({ env: { HIGSGEN_S3_ENDPOINT: 'https://s3.example.test' } }), /incomplete/);
  assert.equal(createObjectStorage({ env: {
    HIGSGEN_S3_ENDPOINT: config.endpoint,
    HIGSGEN_S3_REGION: config.region,
    HIGSGEN_S3_BUCKET: config.bucket,
    HIGSGEN_S3_ACCESS_KEY_ID: config.accessKeyId,
    HIGSGEN_S3_SECRET_ACCESS_KEY: config.secretAccessKey,
  } }).configured, true);
});

test('S3 object keys reject traversal and control characters', async () => {
  const storage = new S3CompatibleObjectStorage(config);
  await assert.rejects(storage.presignUpload('../escape.mp4', { contentType: 'video/mp4' }), /object key/);
  await assert.rejects(storage.presignDownload('safe/line\nfeed.mp4'), /object key/);
});
