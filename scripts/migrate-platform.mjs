import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LegacyProjectImporter, ModelAdapterRegistry, PlatformService } from '../platform/index.mjs';
import { createPlatformStore } from '../platform/store.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const projectsDir = path.join(ROOT, 'projects');
const engines = {
  'seedance-2': { model: 'seedance_2_0', duration: 15, estCost: 67.5, nativeAudio: true },
  'seedance-2.5': { model: 'seedance_2_5', duration: 30, estCost: 195, nativeAudio: true },
  'minimax-h3': { model: 'minimax_h3', duration: 15, estCost: 60, nativeAudio: false },
  auto: { virtual: true, model: '(auto)', duration: 15, estCost: null, nativeAudio: null },
};

const store = createPlatformStore({ root: ROOT });
const service = new PlatformService({ store, models: new ModelAdapterRegistry(engines), localUserId: process.env.HIGSGEN_LOCAL_USER_ID || 'local-user' });
await service.initialize();
const importer = new LegacyProjectImporter({ projectsDir, service });
const results = await importer.importAll();
const status = await service.status();
console.log(JSON.stringify({ backend: status.backend, results, counts: status.counts }, null, 2));
await store.close();
