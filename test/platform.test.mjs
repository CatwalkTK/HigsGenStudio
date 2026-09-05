import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LegacyProjectImporter } from '../platform/migrate-legacy.mjs';
import { ModelAdapterRegistry } from '../platform/model-adapters.mjs';
import { PlatformService } from '../platform/service.mjs';
import { entity, makeId } from '../platform/state.mjs';
import { JsonPlatformStore } from '../platform/store.mjs';
import { blenderPlanToTimeline } from '../platform/visual-planning.mjs';

const engines = {
  'seedance-2': { model: 'seedance_2_0', duration: 15, estCost: 67.5, nativeAudio: true, label: 'Seedance 2' },
  'seedance-2.5': { model: 'seedance_2_5', duration: 30, estCost: 195, nativeAudio: true, label: 'Seedance 2.5' },
  'minimax-h3': { model: 'minimax_h3', duration: 15, estCost: 60, nativeAudio: false, label: 'MiniMax H3' },
  auto: { virtual: true, model: '(auto)', duration: 15, estCost: null, nativeAudio: null, label: 'Auto' },
};

const fixture = async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'higsgen-platform-'));
  const projectsDir = path.join(root, 'projects');
  await mkdir(projectsDir, { recursive: true });
  const store = new JsonPlatformStore(path.join(root, 'state', 'platform.json'));
  const models = new ModelAdapterRegistry(engines);
  const service = new PlatformService({ store, models, root, localUserId: 'owner-user' });
  await service.initialize();
  return { root, projectsDir, store, models, service };
};

const approvedCinemaProduction = async (service, { creditLimit = 100 } = {}) => {
  const production = await service.createProduction({
    workspaceId: service.defaultWorkspaceId,
    title: 'Approved Cinema Film',
    targetDuration: 30,
    metadata: {
      creditLimit,
      cinema: { mode: 'cinema-production', targetDuration: 30, defaultModelAdapter: 'auto' },
    },
  }, 'owner-user');
  const sequence = await service.createGraphNode('sequences', production.id, { name: 'Master', duration: 30 }, 'owner-user');
  const scene = await service.createGraphNode('scenes', sequence.id, { name: 'Scene', duration: 30 }, 'owner-user');
  await service.createGraphNode('shots', scene.id, { name: 'Dialogue', duration: 15, metadata: { dialogue: '「行こう」' } }, 'owner-user');
  await service.createGraphNode('shots', scene.id, { name: 'Silent', duration: 15, metadata: { dialogue: '' } }, 'owner-user');
  await service.store.transaction((state) => {
    for (const scopeId of ['brief', 'story', 'characters', 'storyboard']) {
      state.approvals.push(entity(makeId('approval'), { productionId: production.id, scopeType: 'stage', scopeId, status: 'approved' }));
    }
  });
  return production;
};

test('Production Graph and RBAC are persisted', async () => {
  const { root, service } = await fixture();
  const production = await service.createProduction({ workspaceId: service.defaultWorkspaceId, title: 'Enterprise Film' }, 'owner-user');
  const sequence = await service.createGraphNode('sequences', production.id, { name: 'Act 1' }, 'owner-user');
  const scene = await service.createGraphNode('scenes', sequence.id, { name: 'Arrival', duration: 8 }, 'owner-user');
  const shot = await service.createGraphNode('shots', scene.id, { name: 'Wide', duration: 8 }, 'owner-user');
  await service.createGraphNode('takes', shot.id, { name: 'Take 1', status: 'selected' }, 'owner-user');
  await service.addMember(service.defaultOrganizationId, { userId: 'viewer-user', role: 'viewer' }, 'owner-user');

  const graph = await service.productionGraph(production.id, 'viewer-user');
  assert.equal(graph.sequences[0].scenes[0].shots[0].takes.length, 1);
  await assert.rejects(
    service.createGraphNode('scenes', sequence.id, { name: 'Forbidden' }, 'viewer-user'),
    /viewer cannot graph.write/,
  );

  const reloaded = new JsonPlatformStore(path.join(root, 'state', 'platform.json'));
  await reloaded.initialize();
  const state = await reloaded.read();
  assert.equal(state.productions.length, 1);
  assert.equal(state.takes.length, 1);
});

test('durable jobs survive reload and running jobs recover as interrupted', async () => {
  const { root, service } = await fixture();
  const production = await service.createProduction({ workspaceId: service.defaultWorkspaceId, title: 'Job Film' }, 'owner-user');
  const job = await service.createJob({ productionId: production.id, type: 'pipeline', target: 'storyboard' });
  await service.updateJob(job.id, { status: 'running', attempts: 1 });

  const secondStore = new JsonPlatformStore(path.join(root, 'state', 'platform.json'));
  const secondService = new PlatformService({ store: secondStore, models: service.models, localUserId: 'owner-user' });
  await secondService.initialize();
  const jobs = await secondService.listJobs({ productionId: production.id }, 'owner-user');
  assert.equal(jobs[0].status, 'interrupted');
  assert.match(jobs[0].error, /restarted/);
});

test('platform status counts are scoped to the authenticated organizations', async () => {
  const { service } = await fixture();
  await service.createProduction({ workspaceId: service.defaultWorkspaceId, title: 'Visible' }, 'owner-user');
  const privateOrganization = await service.createOrganization({ name: 'Private Studio' }, 'private-owner');
  const privateWorkspace = await service.createWorkspace({ organizationId: privateOrganization.id, name: 'Private Work' }, 'private-owner');
  await service.createProduction({ workspaceId: privateWorkspace.id, title: 'Hidden' }, 'private-owner');

  const ownerStatus = await service.status('owner-user');
  const privateStatus = await service.status('private-owner');
  assert.equal(ownerStatus.counts.organizations, 1);
  assert.equal(ownerStatus.counts.productions, 1);
  assert.equal(privateStatus.counts.organizations, 1);
  assert.equal(privateStatus.counts.productions, 1);
});

test('legacy project import is idempotent and creates graph assets and approvals', async () => {
  const { projectsDir, service } = await fixture();
  const projectDir = path.join(projectsDir, 'demo-film');
  await mkdir(path.join(projectDir, 'assets', 'characters'), { recursive: true });
  await mkdir(path.join(projectDir, '_ui'), { recursive: true });
  await writeFile(path.join(projectDir, 'meta.json'), JSON.stringify({ title: 'Demo', style: 'live', duration: 15 }));
  await writeFile(path.join(projectDir, 'timeline.json'), JSON.stringify({ duration: 15, scenes: [{ id: 'scene-1', name: 'Opening', duration: 15, source: { asset: 'assets/clips/main.mp4', in: 0, out: 15 } }] }));
  await writeFile(path.join(projectDir, 'approvals.json'), JSON.stringify({ stages: { brief: { status: 'approved' }, story: { status: 'pending' } }, characters: {} }));
  await writeFile(path.join(projectDir, 'assets', 'characters', 'hero.png'), Buffer.alloc(32));

  const importer = new LegacyProjectImporter({ projectsDir, service });
  const first = await importer.importOne('demo-film');
  const second = await importer.importOne('demo-film');
  const graph = await service.productionGraph(first.productionId, 'owner-user');
  assert.equal(first.productionId, second.productionId);
  assert.equal(graph.sequences.length, 1);
  assert.equal(graph.sequences[0].scenes.length, 1);
  assert.equal(graph.assets.length, 1);
  assert.equal(graph.approvals.length, 2);
  const stateText = await readFile(service.store.file, 'utf-8');
  const importedState = JSON.parse(stateText);
  assert.equal(importedState.productions.length, 1);
  assert.equal(importedState.productions[0].metadata.cinema.mode, 'single-generation');
  assert.equal(importedState.productions[0].metadata.visualPlanning.resolvedMode, 'storyboard');
  assert.equal(importedState.productions[0].metadata.visualPlanning.legacyCompatible, true);
});

test('Blender visual planning imports editable assets and preserves camera metadata through Cinema', async () => {
  const { projectsDir, service } = await fixture();
  const projectDir = path.join(projectsDir, 'blender-film');
  await mkdir(path.join(projectDir, 'assets', 'blender-previs'), { recursive: true });
  await mkdir(path.join(projectDir, '_ui'), { recursive: true });
  const blenderPlan = {
    title: 'Blender film', targetDuration: 15, aspectRatio: '16:9', fps: 24,
    blendFile: 'assets/blender-previs/blender-film.blend',
    scenes: [{
      id: 'scene-01', name: 'Warehouse', duration: 15,
      setPrompt: 'A twelve meter warehouse aisle',
      blockingPrompt: 'Mika crosses left to right',
      lighting: 'cool overhead practicals', sceneScaleMeters: 12,
      camera: { focalLength: 35, position: [0, -8, 2], rotation: [78, 0, 0], target: [0, 0, 1.5] },
      preview: { image: 'assets/blender-previs/scene-01.png' },
    }],
  };
  await writeFile(path.join(projectDir, 'meta.json'), JSON.stringify({
    title: 'Blender film', style: '3d', targetDuration: 15, duration: 15,
    visualPlanningMode: 'higgsfield-blender', productionMode: 'cinema-production',
  }));
  await writeFile(path.join(projectDir, 'blender-plan.json'), JSON.stringify(blenderPlan));
  await writeFile(path.join(projectDir, 'timeline.json'), JSON.stringify(blenderPlanToTimeline(blenderPlan, { slug: 'blender-film' })));
  await writeFile(path.join(projectDir, '_ui', 'visual-planning.json'), JSON.stringify({
    version: 1, requestedMode: 'higgsfield-blender', resolvedMode: 'higgsfield-blender', reason: 'manual',
  }));
  await writeFile(path.join(projectDir, 'approvals.json'), JSON.stringify({ stages: { storyboard: { status: 'approved' } } }));
  await writeFile(path.join(projectDir, 'assets', 'blender-previs', 'blender-film.blend'), Buffer.from('blend'));
  await writeFile(path.join(projectDir, 'assets', 'blender-previs', 'scene-01.png'), Buffer.from('png'));

  const importer = new LegacyProjectImporter({ projectsDir, service });
  await importer.importOne('blender-film');
  const production = await service.findProductionByLegacySlug('blender-film');
  const graph = await service.productionGraph(production.id, 'owner-user');
  assert.equal(production.metadata.visualPlanning.resolvedMode, 'higgsfield-blender');
  assert.equal(production.metadata.blenderPlan.blendFile, 'assets/blender-previs/blender-film.blend');
  assert.deepEqual(graph.assets.map((asset) => asset.kind).sort(), ['blender-preview', 'blender-scene']);
  assert.equal(graph.sequences[0].scenes[0].shots[0].metadata.blender.camera.position[1], -8);
  const cinema = await service.cinemaPlan(production.id, 'owner-user');
  assert.match(cinema.shots[0].cameraDirective, /Higgsfield for Blender previs lock/);
  assert.equal(cinema.shots[0].blenderPrevis.sceneScaleMeters, 12);
});

test('Marketing import records the exact product and first storyboard frame as generation references', async () => {
  const { projectsDir, service } = await fixture();
  const projectDir = path.join(projectsDir, 'marketing-film');
  await mkdir(path.join(projectDir, 'assets', 'character-references'), { recursive: true });
  await mkdir(path.join(projectDir, 'assets', 'frames'), { recursive: true });
  await writeFile(path.join(projectDir, 'meta.json'), JSON.stringify({
    title: 'Marketing', duration: 15, targetDuration: 15,
    marketingCampaignId: 'campaign-1', productImagePath: 'assets/character-references/product.png',
  }));
  await writeFile(path.join(projectDir, 'timeline.json'), JSON.stringify({ duration: 15, scenes: [] }));
  await writeFile(path.join(projectDir, 'approvals.json'), JSON.stringify({ stages: {} }));
  await writeFile(path.join(projectDir, 'assets', 'character-references', 'product.png'), Buffer.alloc(32));
  await writeFile(path.join(projectDir, 'assets', 'frames', 'cut-01.png'), Buffer.alloc(32));
  await writeFile(path.join(projectDir, 'assets', 'frames', 'storyboard-sheet.png'), Buffer.alloc(32));

  const importer = new LegacyProjectImporter({ projectsDir, service });
  const imported = await importer.importOne('marketing-film');
  const production = await service.findProductionByLegacySlug('marketing-film');
  assert.equal(production.id, imported.productionId);
  assert.equal(production.metadata.productImagePath, 'projects/marketing-film/assets/character-references/product.png');
  assert.equal(production.metadata.storyboardStartImagePath, 'projects/marketing-film/assets/frames/cut-01.png');
});

test('Marketing image storyboard keeps cut-01 as a required path even when the worker omitted it', async () => {
  const { projectsDir, service } = await fixture();
  const projectDir = path.join(projectsDir, 'missing-start-frame');
  await mkdir(path.join(projectDir, 'assets', 'frames'), { recursive: true });
  await writeFile(path.join(projectDir, 'meta.json'), JSON.stringify({
    title: 'Missing frame', duration: 15, targetDuration: 15,
    marketingCampaignId: 'campaign-2', storyboardMode: 'both',
  }));
  await writeFile(path.join(projectDir, 'timeline.json'), JSON.stringify({ duration: 15, scenes: [] }));
  await writeFile(path.join(projectDir, 'approvals.json'), JSON.stringify({ stages: {} }));
  await writeFile(path.join(projectDir, 'assets', 'frames', 'storyboard-sheet.png'), Buffer.alloc(1024));

  const importer = new LegacyProjectImporter({ projectsDir, service });
  await importer.importOne('missing-start-frame');
  const production = await service.findProductionByLegacySlug('missing-start-frame');
  assert.equal(production.metadata.storyboardStartImagePath, 'projects/missing-start-frame/assets/frames/cut-01.png');
});

test('model adapters resolve auto mode and preserve credit guard', () => {
  const models = new ModelAdapterRegistry(engines);
  assert.equal(models.estimate('auto', { dialogue: true }).resolvedAdapterId, 'seedance-2');
  assert.equal(models.estimate('auto', { dialogue: false }).resolvedAdapterId, 'minimax-h3');
  const handoff = models.buildHandoff('seedance-2.5', { prompt: 'A cinematic shot', medias: ['character.png'] });
  assert.equal(handoff.request.model, 'seedance_2_5');
  assert.equal(handoff.request.duration, 30);
  assert.deepEqual(handoff.guard, { operation: 'estimate_video_cost', use_unlim: false });
});

test('shared cast and locations obey workspace RBAC and feed cinema plans', async () => {
  const { service } = await fixture();
  const production = await service.createProduction({
    workspaceId: service.defaultWorkspaceId,
    title: 'Cinema Film',
    targetDuration: 60,
  }, 'owner-user');
  const sequence = await service.createGraphNode('sequences', production.id, { name: 'Master', duration: 60 }, 'owner-user');
  const scene = await service.createGraphNode('scenes', sequence.id, { name: 'Arrival', duration: 60 }, 'owner-user');
  const cast = await service.createSharedElement('cast', service.defaultWorkspaceId, {
    name: 'Mika',
    canonicalDescription: 'MIKA, silver hair, red jacket',
  }, 'owner-user');
  const location = await service.createSharedElement('location', service.defaultWorkspaceId, {
    name: 'Night Station',
    canonicalDescription: 'rainy station platform at night',
  }, 'owner-user');
  await service.createGraphNode('shots', scene.id, {
    name: 'Close-up',
    duration: 60,
    metadata: {
      dialogue: '「待って」',
      cinema: { modelAdapter: 'auto', castIds: [cast.id], locationId: location.id },
    },
  }, 'owner-user');
  await service.addMember(service.defaultOrganizationId, { userId: 'viewer-user', role: 'viewer' }, 'owner-user');

  const library = await service.workspaceLibrary(service.defaultWorkspaceId, 'viewer-user');
  assert.equal(library.cast[0].name, 'Mika');
  assert.equal(library.locations[0].name, 'Night Station');
  await assert.rejects(
    service.createSharedElement('cast', service.defaultWorkspaceId, { name: 'Forbidden' }, 'viewer-user'),
    /viewer cannot asset.write/,
  );
  await assert.rejects(
    service.updateProductionCinema(production.id, { targetDuration: 45 }, 'viewer-user'),
    /viewer cannot production.manage/,
  );

  const plan = await service.cinemaPlan(production.id, 'viewer-user');
  assert.equal(plan.shots[0].resolvedAdapterId, 'seedance-2');
  assert.match(plan.shots[0].cameraDirective, /MIKA|Mika/);
  assert.match(plan.shots[0].cameraDirective, /rainy station platform/);
});

test('completed Higgsfield Elements sync into reusable cast and location records', async () => {
  const { service } = await fixture();
  const synced = await service.syncHiggsfieldElements(service.defaultWorkspaceId, [
    { id: 'char-1', name: 'Remote Mika', category: 'character', status: 'completed', description: 'REMOTE MIKA CANONICAL', medias: [{ id: 'media-1', url: 'https://example.com/mika.png' }] },
    { id: 'env-1', name: 'Remote Station', category: 'environment', status: 'completed', description: 'REMOTE STATION CANONICAL', medias: [{ id: 'media-2', url: 'https://example.com/station.png' }] },
    { id: 'pending-1', name: 'Pending', category: 'character', status: 'processing', medias: [] },
  ], 'owner-user');
  assert.equal(synced.length, 2);
  const library = await service.workspaceLibrary(service.defaultWorkspaceId, 'owner-user');
  assert.equal(library.cast[0].metadata.higgsfieldElementId, 'char-1');
  assert.equal(library.locations[0].metadata.higgsfieldElementId, 'env-1');
  assert.equal(library.cast.some((item) => item.name === 'Pending'), false);
});

test('cinema execution cannot be created before all human approvals', async () => {
  const { service } = await fixture();
  const production = await service.createProduction({ workspaceId: service.defaultWorkspaceId, title: 'Blocked Film' }, 'owner-user');
  await assert.rejects(
    service.createCinemaExecution(production.id, {}, 'owner-user'),
    /動画生成には承認が必要/,
  );
});

test('durable cinema execution requires live quotes then queues render after generation', async () => {
  const { root, service } = await fixture();
  const production = await approvedCinemaProduction(service, { creditLimit: 100 });
  let execution = await service.createCinemaExecution(production.id, {}, 'owner-user');
  assert.equal(execution.status, 'quoting');
  assert.equal(execution.tasks.length, 2);
  assert.ok(execution.tasks.every((task) => task.status === 'awaiting-quote'));
  assert.ok(execution.tasks.every((task) => task.payload.creditGuard.operation === 'estimate_video_cost' && task.payload.creditGuard.useUnlim === false));

  execution = await service.recordExecutionQuotes(execution.id, {
    quotes: [{ taskId: execution.tasks[0].id, credits: 30, live: true }],
  }, 'owner-user');
  assert.equal(execution.status, 'quoting');
  execution = await service.recordExecutionQuotes(execution.id, {
    quotes: [{ taskId: execution.tasks[1].id, credits: 40, live: true }],
  }, 'owner-user');
  assert.equal(execution.status, 'queued');
  assert.equal(execution.quotedCredits, 70);

  for (let index = 0; index < 2; index += 1) {
    const localPath = `projects/film/assets/clips/shots/${index}.mp4`;
    await mkdir(path.dirname(path.join(root, localPath)), { recursive: true });
    await writeFile(path.join(root, localPath), Buffer.from(`video-${index}`));
    const claimed = await service.claimExecutionTask({ productionId: production.id, type: 'generate-shot', workerId: 'mcp-worker' }, 'owner-user');
    assert.equal(claimed.task.status, 'running');
    execution = await service.completeExecutionTask(claimed.task.id, {
      status: 'succeeded',
      result: { localPath, credits: index + 10, jobId: `job-${index}`, ledgerRecorded: true },
    }, 'owner-user');
  }
  assert.equal(execution.status, 'rendering');
  assert.equal(execution.renderTask.status, 'queued');
  assert.equal(execution.renderTask.payload.sources.length, 2);

  const render = await service.claimExecutionTask({ productionId: production.id, type: 'render-final', workerId: 'ffmpeg-worker' }, 'owner-user');
  execution = await service.completeExecutionTask(render.task.id, {
    status: 'succeeded',
    result: { localPath: 'projects/film/out/final.mp4' },
  }, 'owner-user');
  assert.equal(execution.status, 'succeeded');
  assert.equal(execution.actualCredits, 21);
});

test('credit overage needs explicit production-manager authorization', async () => {
  const { service } = await fixture();
  const production = await approvedCinemaProduction(service, { creditLimit: 50 });
  await service.addMember(service.defaultOrganizationId, { userId: 'viewer-user', role: 'viewer' }, 'owner-user');
  let execution = await service.createCinemaExecution(production.id, {}, 'owner-user');
  execution = await service.recordExecutionQuotes(execution.id, {
    quotes: execution.tasks.map((task) => ({ taskId: task.id, credits: 40, live: true })),
  }, 'owner-user');
  assert.equal(execution.status, 'needs-approval');
  assert.equal(execution.overLimit, true);
  assert.ok(execution.tasks.every((task) => task.status === 'quoted'));
  await assert.rejects(
    service.authorizeCinemaExecution(execution.id, { confirm: true }, 'viewer-user'),
    /viewer cannot production.manage/,
  );
  execution = await service.authorizeCinemaExecution(execution.id, { confirm: true }, 'owner-user');
  assert.equal(execution.status, 'queued');
  assert.equal(execution.overageApprovedBy, 'owner-user');
  assert.ok(execution.tasks.every((task) => task.status === 'queued'));
});

test('remote generation checkpoint survives release without submitting a duplicate job', async () => {
  const { service } = await fixture();
  const production = await approvedCinemaProduction(service, { creditLimit: 100 });
  let execution = await service.createCinemaExecution(production.id, {}, 'owner-user');
  execution = await service.recordExecutionQuotes(execution.id, {
    quotes: execution.tasks.map((task) => ({ taskId: task.id, credits: 10, live: true, requestHash: `hash-${task.id}` })),
  }, 'owner-user');
  let claimed = await service.claimExecutionTask({ productionId: production.id, type: 'generate-shot' }, 'owner-user');
  await assert.rejects(
    service.checkpointExecutionTask(claimed.task.id, { jobId: 'job-wrong', requestHash: 'wrong' }, 'owner-user'),
    /does not match the live quote/,
  );
  const checkpoint = await service.checkpointExecutionTask(claimed.task.id, {
    jobId: 'job-resumable', requestHash: `hash-${claimed.task.id}`,
  }, 'owner-user');
  assert.equal(checkpoint.checkpoint.jobId, 'job-resumable');
  execution = await service.releaseExecutionTask(claimed.task.id, 'network unavailable', 'owner-user');
  assert.equal(execution.status, 'queued');
  claimed = await service.claimExecutionTask({ productionId: production.id, type: 'generate-shot' }, 'owner-user');
  assert.equal(claimed.task.id, checkpoint.id);
  assert.equal(claimed.task.checkpoint.jobId, 'job-resumable');
});

test('generation completion is rejected without durable ledger evidence', async () => {
  const { service } = await fixture();
  const production = await approvedCinemaProduction(service, { creditLimit: 100 });
  let execution = await service.createCinemaExecution(production.id, {}, 'owner-user');
  execution = await service.recordExecutionQuotes(execution.id, {
    quotes: execution.tasks.map((task) => ({ taskId: task.id, credits: 10, live: true })),
  }, 'owner-user');
  const claimed = await service.claimExecutionTask({ productionId: production.id, type: 'generate-shot' }, 'owner-user');
  await assert.rejects(
    service.completeExecutionTask(claimed.task.id, {
      status: 'succeeded',
      result: { localPath: 'projects/film/assets/clips/shots/0.mp4', credits: 10 },
    }, 'owner-user'),
    /ledgerRecorded=true/,
  );
});

test('worker failure terminates the execution instead of leaving paid work stuck', async () => {
  const { service } = await fixture();
  const production = await approvedCinemaProduction(service, { creditLimit: 100 });
  let execution = await service.createCinemaExecution(production.id, {}, 'owner-user');
  execution = await service.recordExecutionQuotes(execution.id, {
    quotes: execution.tasks.map((task) => ({ taskId: task.id, credits: 10, live: true })),
  }, 'owner-user');
  await service.claimExecutionTask({ productionId: production.id, type: 'generate-shot' }, 'owner-user');
  execution = await service.failCinemaExecution(execution.id, 'worker crashed', 'owner-user');
  assert.equal(execution.status, 'failed');
  assert.ok(execution.tasks.every((task) => ['failed', 'cancelled'].includes(task.status)));
  assert.match(execution.events.at(-1).message, /worker crashed/);
});
