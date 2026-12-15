import assert from 'node:assert/strict';
import { mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { inspectReferenceInputs, providerMediaRole } from '../platform/reference-inspector.mjs';

test('providerMediaRole exposes the actual Higgsfield media role', () => {
  assert.equal(providerMediaRole('start_image'), 'start_image');
  assert.equal(providerMediaRole('image'), 'image_references');
  assert.equal(providerMediaRole('video'), 'video_references');
  assert.equal(providerMediaRole('audio'), 'audio_references');
});

test('inspectReferenceInputs distinguishes local, uploaded, remote, and missing references', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'higsgen-reference-inspector-'));
  const productKey = 'projects/demo/assets/product.png';
  const startKey = 'projects/demo/assets/cut-01.png';
  const productPath = path.join(root, productKey);
  const startPath = path.join(root, startKey);
  await mkdir(path.dirname(productPath), { recursive: true });
  await writeFile(productPath, Buffer.alloc(1024, 1));
  await writeFile(startPath, Buffer.alloc(1024, 2));
  const productInfo = await stat(productPath);

  const inspection = await inspectReferenceInputs({
    root,
    projectSlug: 'demo',
    inputs: [
      { id: 'start', kind: 'storyboard', label: '@start', role: 'start_image', storageKeys: [startKey], required: true },
      { id: 'product', kind: 'product', label: '@product', role: 'image', storageKeys: [productKey], required: true },
      { id: 'cast', kind: 'cast', label: 'Mika', role: 'image', higgsfieldElementId: 'element-1', storageKeys: [] },
      { id: 'missing', kind: 'location', label: 'Studio', role: 'image', storageKeys: ['projects/demo/assets/missing.png'], required: true },
    ],
    registry: {
      entries: {
        [productPath]: {
          mediaId: 'media-1',
          size: productInfo.size,
          mtimeMs: productInfo.mtimeMs,
          confirmedAt: '2026-09-04T00:00:00.000Z',
        },
      },
    },
  });

  assert.deepEqual(inspection.summary, { ready: false, requiredReady: 2, requiredTotal: 3, total: 4 });
  assert.equal(inspection.items[0].sourceStatus, 'local');
  assert.equal(inspection.items[0].deliveryStatus, 'pending');
  assert.equal(inspection.items[0].providerRole, 'start_image');
  assert.equal(inspection.items[0].previewUrl, '/files/demo/assets/cut-01.png');
  assert.equal(inspection.items[1].sourceStatus, 'local');
  assert.equal(inspection.items[1].deliveryStatus, 'uploaded');
  assert.equal(inspection.items[1].providerRole, 'image_references');
  assert.equal(inspection.items[2].sourceStatus, 'remote');
  assert.equal(inspection.items[2].deliveryStatus, 'element');
  assert.equal(inspection.items[3].sourceStatus, 'missing');
  assert.equal(inspection.items[3].ready, false);
});
