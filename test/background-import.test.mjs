import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LegacyProjectImporter } from '../platform/migrate-legacy.mjs';
import { ModelAdapterRegistry } from '../platform/model-adapters.mjs';
import { PlatformService } from '../platform/service.mjs';
import { JsonPlatformStore } from '../platform/store.mjs';

test('Background import ignores AppleDouble and reconciles only its imported phantom locations', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'higsgen-background-import-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectsDir = path.join(root, 'projects');
  const projectDir = path.join(projectsDir, 'demo');
  for (const dir of ['assets/backgrounds', 'assets/characters', '_ui']) {
    await mkdir(path.join(projectDir, dir), { recursive: true });
  }
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aO8sAAAAASUVORK5CYII=', 'base64');
  const background = 'assets/backgrounds/sunset.png';
  const metadata = 'assets/backgrounds/._sunset.png';
  const characterMetadata = 'assets/characters/._legacy.png';
  const appleDouble = Buffer.from('0005160700020000', 'hex');
  await writeFile(path.join(projectDir, background), png);
  await writeFile(path.join(projectDir, metadata), appleDouble);
  await writeFile(path.join(projectDir, 'assets/backgrounds/._forest.webp'), appleDouble);
  await writeFile(path.join(projectDir, characterMetadata), appleDouble);
  await writeFile(path.join(projectDir, '_ui/assets.json'), JSON.stringify([
    { path: background }, { path: metadata }, { path: 'assets/backgrounds/._studio.jpg' },
  ]));
  await writeFile(path.join(projectDir, 'meta.json'), JSON.stringify({ title: 'Background test', duration: 15 }));

  const store = new JsonPlatformStore(path.join(root, 'state/platform.json'));
  const service = new PlatformService({ store, models: new ModelAdapterRegistry({}), root });
  await service.initialize();
  const importer = new LegacyProjectImporter({ projectsDir, service });
  const first = await importer.importOne('demo');
  assert.equal(first.locations, 1);
  let state = await store.read();
  assert.deepEqual(state.locations.map((item) => item.referenceStorageKeys), [[`projects/demo/${background}`]]);
  assert.deepEqual(state.assets.map((item) => item.storageKey).sort(), [`projects/demo/${background}`, `projects/demo/${characterMetadata}`]);
  const assetIds = state.assets.map((item) => item.id).sort();
  assert.equal(assetIds.length, 2); // The unrelated legacy metadata asset remains unchanged.
  const validLocationId = state.locations[0].id;
  const importedPhantom = {
    id: 'old-background-location', managedBy: 'legacy-project-import',
    metadata: { sourceProductionId: first.productionId },
    referenceStorageKeys: [`projects/demo/${metadata}`],
  };
  const preserved = [
    { ...importedPhantom, id: 'manual-location', managedBy: 'user' },
    { ...importedPhantom, id: 'other-production-location', metadata: { sourceProductionId: 'other-production' } },
    { ...importedPhantom, id: 'other-project-location', referenceStorageKeys: [`projects/other/${metadata}`] },
    { ...importedPhantom, id: 'unrelated-imported-location', referenceStorageKeys: [`projects/demo/${characterMetadata}`] },
    { ...importedPhantom, id: 'normal-background-location', referenceStorageKeys: ['projects/demo/assets/backgrounds/legacy.png'] },
  ];
  await store.transaction((current) => {
    current.assets.push({ id: 'old-background-asset', productionId: first.productionId, managedBy: 'legacy-project-import', storageKey: `projects/demo/${metadata}` });
    current.locations.push(importedPhantom, ...preserved);
  });
  await importer.importOne('demo');
  await importer.importOne('demo');
  state = await store.read();
  assert.deepEqual(state.assets.map((item) => item.id).sort(), assetIds);
  assert.deepEqual(state.locations.map((item) => item.id).sort(), [validLocationId, ...preserved.map((item) => item.id)].sort());
  for (const item of preserved) assert.deepEqual(state.locations.find((location) => location.id === item.id), item);
});
