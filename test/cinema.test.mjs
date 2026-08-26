import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compileCameraDirective,
  createCinemaPlan,
  normalizeCinemaConfig,
  normalizeSceneCinema,
} from '../platform/cinema.mjs';
import { ModelAdapterRegistry } from '../platform/model-adapters.mjs';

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

test('cinema plan routes dialogue automatically and honors per-shot adapters', () => {
  const config = normalizeCinemaConfig({ mode: 'cinema-production', targetDuration: 60, pacing: 'dynamic', defaultModelAdapter: 'auto' });
  const production = { id: 'production-1', targetDuration: 60 };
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
