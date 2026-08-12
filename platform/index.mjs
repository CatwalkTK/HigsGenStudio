import { createPlatformApi } from './http-api.mjs';
import { LegacyProjectImporter } from './migrate-legacy.mjs';
import { ModelAdapterRegistry } from './model-adapters.mjs';
import { PlatformService } from './service.mjs';
import { createPlatformStore } from './store.mjs';

export const createPlatform = async ({ root, projectsDir, engines, connectionString = process.env.DATABASE_URL }) => {
  const store = createPlatformStore({ root, connectionString });
  const models = new ModelAdapterRegistry(engines);
  const service = new PlatformService({
    store,
    models,
    root,
    localUserId: process.env.HIGSGEN_LOCAL_USER_ID || 'local-user',
  });
  await service.initialize();
  const importer = new LegacyProjectImporter({ projectsDir, service });
  const migrated = await importer.importAll();
  return {
    store,
    models,
    service,
    importer,
    migrated,
    handleApi: createPlatformApi({ service, importer }),
    importLegacyProject: (slug) => importer.importOne(slug),
    close: () => store.close(),
  };
};

export { LegacyProjectImporter } from './migrate-legacy.mjs';
export { ModelAdapterRegistry } from './model-adapters.mjs';
export { PlatformService } from './service.mjs';
export { JsonPlatformStore, PostgresPlatformStore } from './store.mjs';
