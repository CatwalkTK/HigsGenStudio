import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compileCameraDirective,
  createCinemaPlan,
  normalizeCinemaConfig,
  normalizeSceneCinema,
} from '../platform/cinema.mjs';
import { ModelAdapterRegistry } from '../platform/model-adapters.mjs';
import { buildGenerationTasks } from '../platform/execution.mjs';

const models = new ModelAdapterRegistry({
  'seedance-2': { model: 'seedance_2_0', duration: 15, estCost: 67.5, nativeAudio: true, label: 'Seedance 2' },
  'seedance-2.5': { model: 'seedance_2_5', duration: 30, estCost: 195, nativeAudio: true, label: 'Seedance 2.5' },
  'minimax-h3': { model: 'minimax_h3', duration: 15, estCost: 60, nativeAudio: false, label: 'MiniMax H3' },
  auto: { virtual: true, model: '(auto)', duration: 15, estCost: null, nativeAudio: null, label: 'Auto' },
});

test('cinema config clamps productions to 60 seconds and builds pacing targets', () => {
  const config = normalizeCinemaConfig({ targetDuration: 90, pacing: 'calm', resolution: '4k' });
  assert.equal(config.mode, 'single-generation');
  assert.equal(config.targetDuration, 60);
  assert.equal(config.resolution, '4k');
  assert.equal(config.pacingPlan.recommendedShots, 8);
});

test('cinema production is opt-in and remains available at project scope', () => {
  const config = normalizeCinemaConfig({ mode: 'cinema-production', targetDuration: 45 });
  assert.equal(config.mode, 'cinema-production');
  assert.equal(config.targetDuration, 45);
});

test('music-video cinema config preserves a three-minute target', () => {
  const config = normalizeCinemaConfig(
    { mode: 'cinema-production', targetDuration: 180, pacing: 'dynamic' },
    { minTargetDuration: 1, maxTargetDuration: 3600 },
  );
  assert.equal(config.targetDuration, 180);
  assert.equal(config.pacingPlan.targetDuration, 180);
  assert.equal(config.pacingPlan.recommendedShots, 45);
});

test('camera grammar normalizes shot controls and reports contradictory movement', () => {
  const config = normalizeCinemaConfig({ continuity: { locationLock: true } });
  const scene = normalizeSceneCinema({
    camera: { shotSize: 'ECU', focalLength: 135, movement: 'drone', motionIntensity: 80 },
  }, config);
  const result = compileCameraDirective(scene, config, { hasDialogue: true });
  assert.match(result.directive, /ECU/);
  assert.match(result.directive, /135mm/);
  assert.ok(result.warnings.some((warning) => warning.includes('ECU')));
  assert.ok(result.warnings.some((warning) => warning.includes('Cast')));
});

test('Higgsfield for Blender previs survives camera compilation and generation task creation', () => {
  const blender = {
    sceneScaleMeters: 12,
    setPrompt: 'A twelve meter warehouse aisle',
    blockingPrompt: 'Mika crosses left to right on the foreground mark',
    camera: {
      focalLength: 35,
      position: [0, -8, 2],
      rotation: [78, 0, 0],
      target: [0, 0, 1.5],
      movement: 'tracking',
      keyframes: [{ frame: 1, position: [0, -8, 2], rotation: [78, 0, 0], focalLength: 35 }],
    },
  };
  const plan = createCinemaPlan({
    production: { id: 'production-blender', targetDuration: 15, metadata: {} },
    sequences: [{ id: 'sequence-blender', duration: 15, scenes: [{ id: 'scene-blender', shots: [{
      id: 'shot-blender', name: 'Warehouse tracking', duration: 15,
      metadata: { blender, cinema: { modelAdapter: 'seedance-2' } },
    }] }] }],
    config: { mode: 'cinema-production', targetDuration: 15 },
    models,
  });

  assert.equal(plan.shots[0].blenderPrevis, blender);
  assert.equal(plan.shots[0].camera.movement, 'tracking');
  assert.equal(plan.shots[0].camera.focalLength, 35);
  assert.match(plan.shots[0].cameraDirective, /Higgsfield for Blender previs lock/);
  assert.match(plan.shots[0].cameraDirective, /camera keyframes: f1/);
  const task = buildGenerationTasks(plan)[0];
  assert.equal(task.payload.blenderPrevis, blender);
  assert.match(task.payload.prompt, /editable scene scale 12m/);

  const masterPlan = createCinemaPlan({
    production: { id: 'production-blender-master', targetDuration: 15, metadata: {} },
    sequences: [{ id: 'sequence-blender-master', duration: 15, scenes: [{ id: 'scene-blender-master', shots: [{
      id: 'shot-blender-master', name: 'Warehouse master', duration: 15,
      metadata: { blender, cinema: { modelAdapter: 'seedance-2' } },
    }] }] }],
    config: { mode: 'single-generation', targetDuration: 15, defaultModelAdapter: 'seedance-2' },
    models,
  });
  const masterTask = buildGenerationTasks(masterPlan)[0];
  assert.deepEqual(masterTask.payload.blenderPrevis, [blender]);
  assert.match(masterTask.payload.prompt, /Higgsfield for Blender previs lock/);
});

test('cinema plan routes dialogue automatically and honors per-shot adapters', () => {
  const config = normalizeCinemaConfig({ mode: 'cinema-production', targetDuration: 60, pacing: 'dynamic', defaultModelAdapter: 'auto' });
  const production = { id: 'production-1', targetDuration: 60, metadata: { language: '日本語' } };
  const shots = [
    { id: 'shot-1', name: 'Dialogue', duration: 10, metadata: { dialogue: '「行こう」', cinema: { modelAdapter: 'auto' } } },
    { id: 'shot-2', name: 'Silent', duration: 15, metadata: { dialogue: '', cinema: { modelAdapter: 'auto' } } },
    { id: 'shot-3', name: 'Long take', duration: 35, metadata: { dialogue: '', cinema: { modelAdapter: 'seedance-2.5' } } },
  ];
  const sequences = [{ id: 'sequence-1', duration: 60, scenes: [{ id: 'scene-1', metadata: { legacySceneId: 'scene-legacy' }, shots }] }];
  const plan = createCinemaPlan({ production, sequences, config, models });
  assert.equal(plan.targetDuration, 60);
  assert.equal(plan.actualDuration, 60);
  assert.equal(plan.shots[0].resolvedAdapterId, 'seedance-2');
  assert.equal(plan.shots[1].resolvedAdapterId, 'minimax-h3');
  assert.equal(plan.shots[2].resolvedAdapterId, 'seedance-2.5');
  assert.equal(plan.shots[2].segmentCount, 2);
  assert.equal(plan.totalEstimatedCredits, 517.5);
  assert.equal(plan.requiresLiveQuote, true);
  assert.equal(plan.language, '日本語');
  assert.equal(buildGenerationTasks(plan)[0].payload.language, '日本語');
});

test('music-video plan carries singer and immutable audio inputs into segmented rendering', () => {
  const plan = createCinemaPlan({
    production: {
      id: 'production-mv',
      targetDuration: 30,
      metadata: {
        musicVideo: true,
        masterAudioPath: 'projects/demo/assets/audio/master.wav',
        vocalStemPath: 'projects/demo/assets/audio/vocals.wav',
        singerImagePath: 'projects/demo/assets/singers/singer.png',
        mvCostume: 'red stage dress',
      },
    },
    sequences: [{ id: 'sequence-mv', duration: 60, scenes: [{ id: 'scene-mv', shots: [{ id: 'shot-mv', name: 'Performance', duration: 60, metadata: { cinema: { modelAdapter: 'seedance-2.5' } } }] }] }],
    config: { mode: 'cinema-production', targetDuration: 60, defaultModelAdapter: 'seedance-2.5' },
    models,
  });

  assert.equal(plan.musicVideo, true);
  assert.equal(plan.masterAudioPath, 'projects/demo/assets/audio/master.wav');
  assert.equal(plan.vocalStemPath, 'projects/demo/assets/audio/vocals.wav');
  assert.equal(plan.singerImagePath, 'projects/demo/assets/singers/singer.png');
  assert.equal(plan.mvCostume, 'red stage dress');
  assert.equal(plan.shots[0].segmentCount, 2);
  const tasks = buildGenerationTasks(plan);
  assert.deepEqual(tasks.map((task) => [task.payload.lipSyncPolicy.audioStart, task.payload.lipSyncPolicy.audioEnd]), [[0, 30], [30, 60]]);
  assert.ok(tasks.every((task) => task.payload.lipSyncPolicy.vocalStemPath === 'projects/demo/assets/audio/vocals.wav'));
  assert.ok(tasks.every((task) => task.payload.lipSyncPolicy.generatedSegmentAudio === 'discard'));
});

test('single generation estimates one master video instead of every storyboard shot', () => {
  const config = normalizeCinemaConfig({ mode: 'single-generation', targetDuration: 30, defaultModelAdapter: 'seedance-2.5' });
  const production = { id: 'production-single', targetDuration: 30 };
  const sequences = [{
    id: 'sequence-single',
    duration: 30,
    scenes: [{
      id: 'scene-single',
      metadata: {},
      shots: [
        { id: 'shot-a', name: 'A', duration: 15, metadata: { dialogue: '「Hello」' } },
        { id: 'shot-b', name: 'B', duration: 15, metadata: {} },
      ],
    }],
  }];
  const plan = createCinemaPlan({ production, sequences, config, models });
  assert.equal(plan.mode, 'single-generation');
  assert.equal(plan.generationCount, 1);
  assert.equal(plan.masterAdapter.resolvedAdapterId, 'seedance-2.5');
  assert.equal(plan.totalEstimatedCredits, 195);
  assert.ok(plan.shots.every((shot) => shot.estimatedCredits === 0));
});

test('Marketingの設定尺内の複数カットを1本の生成タスクへまとめる', () => {
  const config = normalizeCinemaConfig(
    { mode: 'cinema-production', targetDuration: 10, pacing: 'dynamic', defaultModelAdapter: 'seedance-2' },
    { minTargetDuration: 4, maxTargetDuration: 15 },
  );
  const production = {
    id: 'production-marketing',
    legacyProjectSlug: 'marketing-demo',
    targetDuration: 10,
    metadata: {
      marketingCampaignId: 'campaign-1',
      productImagePath: 'projects/marketing-demo/assets/character-references/product.png',
      storyboardStartImagePath: 'projects/marketing-demo/assets/frames/cut-01.png',
    },
  };
  const sequences = [{
    id: 'sequence-marketing',
    duration: 10,
    scenes: [{
      id: 'scene-marketing', metadata: {}, shots: [
        { id: 'shot-hook', name: 'Hook', duration: 3, metadata: { prompt: 'Show the problem' } },
        { id: 'shot-proof', name: 'Proof', duration: 4, metadata: { prompt: 'Demonstrate the product' } },
        { id: 'shot-cta', name: 'CTA', duration: 3, metadata: { prompt: 'Finish with the CTA' } },
      ],
    }],
  }];
  const plan = createCinemaPlan({ production, sequences, config, models });
  assert.equal(plan.mode, 'single-generation');
  const tasks = buildGenerationTasks(plan);
  assert.equal(plan.targetDuration, 10);
  assert.equal(plan.shotCount, 3);
  assert.equal(plan.generationCount, 1);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].type, 'generate-master');
  assert.equal(tasks[0].payload.duration, 10);
  assert.match(tasks[0].payload.prompt, /Shot 1 \/ 3s[\s\S]*Shot 2 \/ 4s[\s\S]*Shot 3 \/ 3s/);
  assert.deepEqual(tasks[0].payload.referenceInputs.filter((item) => ['storyboard', 'product'].includes(item.kind)), [
    {
      id: 'storyboard-start-frame',
      kind: 'storyboard',
      label: '@storyboard_start',
      canonicalDescription: 'Opening keyframe and visual style lock. Start the generated video from this exact storyboard frame.',
      role: 'start_image',
      storageKeys: ['projects/marketing-demo/assets/frames/cut-01.png'],
      required: true,
    },
    {
      id: 'product-reference',
      kind: 'product',
      label: '@product',
      canonicalDescription: 'Exact product identity lock. Preserve this product image’s shape, proportions, colors, cap, pump, label, logo, and packaging unchanged in every shot where the product appears.',
      role: 'image',
      storageKeys: ['projects/marketing-demo/assets/character-references/product.png'],
      required: true,
    },
  ]);
});

test('cinema plan attaches the matching persistent voice profile to dialogue shots', () => {
  const production = {
    id: 'production-voice', legacyProjectSlug: 'voice-demo', targetDuration: 15,
    metadata: {
      voiceConsistency: {
        enabled: true,
        profiles: [{
          id: 'voice-mio', characterName: 'MIO', castId: 'cast-mio', pitch: 'high',
          referenceAudioPath: 'assets/voice-references/mio.wav',
        }],
      },
    },
  };
  const plan = createCinemaPlan({
    production,
    sequences: [{ id: 'sequence-voice', duration: 15, scenes: [{ id: 'scene-voice', shots: [{
      id: 'shot-voice', name: 'Dialogue', duration: 15,
      metadata: { dialogue: 'MIO: Let us begin', cinema: { modelAdapter: 'seedance-2', castIds: ['cast-mio'] } },
    }] }] }],
    config: { mode: 'cinema-production', targetDuration: 15 },
    models,
    castProfiles: [{ id: 'cast-mio', name: 'MIO', canonicalDescription: 'MIO appearance', referenceStorageKeys: ['projects/voice-demo/assets/characters/mio.png'], metadata: {} }],
  });
  const voiceReference = plan.shots[0].referenceInputs.find((item) => item.kind === 'voice');
  assert.equal(voiceReference.role, 'audio');
  assert.deepEqual(voiceReference.storageKeys, ['projects/voice-demo/assets/voice-references/mio.wav']);
  assert.deepEqual(plan.shots[0].voiceProfileIds, ['voice-mio']);
  assert.match(voiceReference.canonicalDescription, /pitch high/);
  assert.deepEqual(buildGenerationTasks(plan)[0].payload.voiceProfileIds, ['voice-mio']);
});
