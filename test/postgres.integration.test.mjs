import assert from 'node:assert/strict';
import test from 'node:test';
import { ModelAdapterRegistry } from '../platform/model-adapters.mjs';
import { PlatformService } from '../platform/service.mjs';
import { PostgresPlatformStore } from '../platform/store.mjs';

test('PostgreSQL state transaction updates normalized analytics projections', {
  skip: !process.env.TEST_DATABASE_URL,
}, async () => {
  const store = new PostgresPlatformStore(process.env.TEST_DATABASE_URL);
  const service = new PlatformService({
    store,
    models: new ModelAdapterRegistry({ demo: { model: 'demo', duration: 10, estCost: 1, nativeAudio: false } }),
    localUserId: `postgres-test-${Date.now()}`,
  });
  await service.initialize();
  try {
    const production = await service.createProduction({
      workspaceId: service.defaultWorkspaceId,
      title: `PostgreSQL projection ${Date.now()}`,
    }, service.localUserId);
    const result = await store.pool.query(
      'SELECT title, organization_id, sequence_count, asset_count FROM higsgen_analytics_productions WHERE id = $1',
      [production.id],
    );
    assert.equal(result.rows.length, 1);
    assert.equal(result.rows[0].title, production.title);
    assert.equal(result.rows[0].organization_id, service.defaultOrganizationId);
    assert.equal(result.rows[0].sequence_count, 0);
    assert.equal(result.rows[0].asset_count, 0);
  } finally {
    await service.store.close();
  }
});
