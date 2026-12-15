import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createEvidenceEditService } from './evidence-edit.mjs';
import { timelineDigest } from '../platform/evidence-edit.mjs';

const fixture = async (t) => {
  const projectsDir = await mkdtemp(path.join(os.tmpdir(), 'evidence-service-'));
  t.after(() => rm(projectsDir, { recursive: true, force: true }));
  const root = path.join(projectsDir, 'demo');
  await mkdir(root);
  const file = path.join(root, 'timeline.json');
  const timeline = { version: 2, revision: 1, fps: 24, project: 'demo', duration: 2, scenes: [{ id: 'one', name: 'one', source: { asset: 'clip.mp4', in: 0, out: 2 }, duration: 2 }] };
  await writeFile(file, JSON.stringify(timeline));
  const analyses = [{ id: 'analysis-one', analysisVersion: 2, asset: 'clip.mp4', status: 'completed', createdAt: '2026-09-13T00:00:00Z', verification: { metadata: 'measured', frames: 'extracted', intervals: 'measured', semantics: 'not-run' }, media: { duration: 2, video: { frameRate: { numerator: 24, denominator: 1, value: 24 } }, audio: { present: false, streams: [] } }, intervals: {
    sceneChanges: { status: 'complete', items: [], coverage: { start: 0, end: 2 }, settings: { threshold: 10 } },
    black: { status: 'complete', items: [{ start: 0, end: 0.5, duration: 0.5 }], coverage: { start: 0, end: 2 }, settings: { minDuration: 0.2, pixelThreshold: 0.1, pictureRatio: 0.98 } },
    silence: { status: 'not-applicable', items: [], coverage: null, audioStream: 0, settings: { noiseDb: -40, minDuration: 0.3 } },
  } }];
  const control = { onAnalysis: null, busy: false };
  const service = createEvidenceEditService({ projectsDir, analyses: async () => { await control.onAnalysis?.(); return analyses; }, validateTimeline: (value) => Array.isArray(value?.scenes), isBusy: () => control.busy });
  const preview = () => service.create('demo', { mode: 'black', baseRevision: 1, baseDigest: timelineDigest(timeline) });
  return { root, file, timeline, service, control, preview };
};

test('failed plan persistence leaves the timeline unchanged and does not poison subsequent application', async (t) => {
  const { root, file, timeline, service, control, preview } = await fixture(t);
  const { plan } = await preview();
  const planFile = path.join(root, '_ui', 'edit-plans', `${plan.id}.json`);
  control.onAnalysis = async () => { await rm(planFile); await mkdir(planFile); };
  await assert.rejects(service.apply('demo', plan.id, { selectedChangeIds: [plan.changes[0].id] }), { statusCode: 422 });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), timeline);
  control.onAnalysis = null;
  await rm(planFile, { recursive: true });
  await writeFile(planFile, JSON.stringify(plan));
  const result = await service.apply('demo', plan.id, { selectedChangeIds: [plan.changes[0].id] });
  assert.equal(result.timeline.revision, 2);
  assert.ok(result.timeline.scenes[0].duration < 2);
});

test('concurrent plan application and manual save with one baseline cannot both commit', async (t) => {
  const { timeline, service, preview } = await fixture(t);
  const { plan } = await preview();
  const results = await Promise.allSettled([
    service.apply('demo', plan.id, { selectedChangeIds: [plan.changes[0].id] }),
    service.updateTimeline('demo', () => timeline, { baseRevision: 1, baseDigest: timelineDigest(timeline) }),
  ]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(results.find((result) => result.status === 'rejected').reason.statusCode, 409);
});

test('a changed snapshot during evidence verification is not overwritten even without a revision increase', async (t) => {
  const { file, timeline, service, control, preview } = await fixture(t);
  const { plan } = await preview();
  const external = { ...timeline, updatedAt: 'external-change' };
  control.onAnalysis = () => writeFile(file, JSON.stringify(external));
  await assert.rejects(service.apply('demo', plan.id, { selectedChangeIds: [plan.changes[0].id] }), { statusCode: 409 });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), external);
});

test('a committed timeline remains idempotent when the final application receipt was interrupted', async (t) => {
  const { root, service, preview } = await fixture(t);
  const { plan } = await preview();
  const input = { selectedChangeIds: [plan.changes[0].id] };
  await service.apply('demo', plan.id, input);
  const planFile = path.join(root, '_ui', 'edit-plans', `${plan.id}.json`);
  const saved = JSON.parse(await readFile(planFile, 'utf8'));
  saved.application.status = 'pending';
  await writeFile(planFile, JSON.stringify(saved));
  await assert.rejects(service.apply('demo', plan.id, input), { statusCode: 409 });
});

test('active workers block manual writes while the explicitly allowed AI completion shares the queue', async (t) => {
  const { service, control, preview, timeline } = await fixture(t);
  control.busy = true;
  await assert.rejects(preview(), { statusCode: 409 });
  await assert.rejects(service.updateTimeline('demo', () => timeline), { statusCode: 409 });
  const result = await service.updateTimeline('demo', (current) => ({ ...current, updatedAt: 'AI completion' }), { allowBusy: true });
  assert.equal(result.timeline.revision, 2);
});
