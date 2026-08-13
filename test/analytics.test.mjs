import assert from 'node:assert/strict';
import test from 'node:test';
import { analyticsRows, analyticsSummary } from '../platform/analytics.mjs';
import { emptyState } from '../platform/state.mjs';

test('analytics projections flatten the production graph into stable relational rows', () => {
  const state = emptyState();
  state.organizations.push({ id: 'org-1', name: 'Studio', slug: 'studio', plan: 'enterprise', createdAt: '2026-01-01', updatedAt: '2026-01-01' });
  state.workspaces.push({ id: 'ws-1', organizationId: 'org-1', name: 'Work', slug: 'work', createdAt: '2026-01-01', updatedAt: '2026-01-01' });
  state.productions.push({ id: 'prod-1', workspaceId: 'ws-1', title: 'Film', status: 'production', targetDuration: 30, createdAt: '2026-01-01', updatedAt: '2026-01-02' });
  state.sequences.push({ id: 'seq-1', productionId: 'prod-1' });
  state.scenes.push({ id: 'scene-1', sequenceId: 'seq-1' });
  state.shots.push({ id: 'shot-1', sceneId: 'scene-1' });
  state.assets.push({ id: 'asset-1', productionId: 'prod-1', kind: 'video', storageProvider: 's3', size: 42, status: 'ready', createdAt: '2026-01-01', updatedAt: '2026-01-01' });
  state.jobs.push({ id: 'job-1', productionId: 'prod-1', type: 'render', status: 'succeeded', progress: 1, createdAt: '2026-01-01', updatedAt: '2026-01-01' });
  state.cinemaExecutions.push({ id: 'exec-1', productionId: 'prod-1', status: 'succeeded', creditLimit: 100, quotedCredits: 50, actualCredits: 48, createdAt: '2026-01-01', updatedAt: '2026-01-01' });

  const rows = analyticsRows(state);
  assert.deepEqual(rows.productions[0], {
    id: 'prod-1', workspaceId: 'ws-1', organizationId: 'org-1', title: 'Film', status: 'production',
    targetDuration: 30, sequenceCount: 1, sceneCount: 1, shotCount: 1, assetCount: 1, jobCount: 1,
    createdAt: '2026-01-01', updatedAt: '2026-01-02',
  });
  const summary = analyticsSummary(state, 'org-1');
  assert.equal(summary.totals.productions, 1);
  assert.equal(summary.totals.assetBytes, 42);
  assert.equal(summary.totals.actualCredits, 48);
  assert.deepEqual(summary.jobsByStatus, { succeeded: 1 });
});
