import { createAuthenticatorFromEnv } from './auth.mjs';
import { createPlatformApi } from './http-api.mjs';
import { LegacyProjectImporter } from './migrate-legacy.mjs';
import { ModelAdapterRegistry } from './model-adapters.mjs';
import { createObjectStorage } from './object-storage.mjs';
import { PlatformService } from './service.mjs';
import { createPlatformStore } from './store.mjs';

export const createPlatform = async ({
  root,
  projectsDir,
  engines,
  connectionString = process.env.DATABASE_URL,
  authenticateRequest = createAuthenticatorFromEnv(),
  objectStorage = createObjectStorage(),
}) => {
  const store = createPlatformStore({ root, connectionString });
  const models = new ModelAdapterRegistry(engines);
  const service = new PlatformService({
    store,
    models,
    root,
    localUserId: process.env.HIGSGEN_LOCAL_USER_ID || 'local-user',
    objectStorage,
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
    authenticateRequest,
    objectStorage,
    handleApi: createPlatformApi({ service, importer, authenticateRequest }),
    importLegacyProject: (slug) => importer.importOne(slug),
    close: () => store.close(),
  };
};

export { LegacyProjectImporter } from './migrate-legacy.mjs';
export { ModelAdapterRegistry } from './model-adapters.mjs';
export { PlatformService } from './service.mjs';
export { JsonPlatformStore, PostgresPlatformStore } from './store.mjs';
export { createAuthenticatorFromEnv, createRequestAuthenticator } from './auth.mjs';
export { DisabledObjectStorage, S3CompatibleObjectStorage, createObjectStorage } from './object-storage.mjs';
export {
  HIGGSFIELD_BLENDER_FEATURE,
  VISUAL_PLANNING_MODES,
  blenderCameraDirective,
  blenderPlanToStoryboardMarkdown,
  blenderPlanToTimeline,
  normalizeBlenderPlan,
  resolveVisualPlanning,
  validateBlenderPlan,
} from './visual-planning.mjs';
