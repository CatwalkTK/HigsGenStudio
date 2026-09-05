import test from 'node:test';
import assert from 'node:assert/strict';
import {
  blenderCameraDirective,
  blenderPlanToStoryboardMarkdown,
  blenderPlanToTimeline,
  resolveVisualPlanning,
  validateBlenderPlan,
} from '../platform/visual-planning.mjs';

const blenderPlan = {
  title: 'Spatial chase',
  targetDuration: 10,
  aspectRatio: '16:9',
  fps: 24,
  blendFile: 'assets/blender-previs/spatial-chase.blend',
  scenes: [
    {
      id: 'scene-01',
      name: 'Warehouse aisle',
      duration: 4,
      setPrompt: 'A ten meter warehouse aisle with two marked exits',
      blockingPrompt: 'Mika crosses left to right while the guard enters from the rear door',
      lighting: 'cool overhead practicals',
      cast: ['Mika', 'Guard'],
      camera: {
        focalLength: 35,
        aperture: 2.8,
        movement: 'tracking',
        position: [0, -8, 2],
        rotation: [78, 0, 0],
        target: [0, 0, 1.5],
        keyframes: [
          { frame: 1, position: [0, -8, 2], rotation: [78, 0, 0], focalLength: 35 },
          { frame: 96, position: [5, -8, 2], rotation: [78, 0, 0], focalLength: 35 },
        ],
      },
      preview: { image: 'assets/blender-previs/scene-01.png' },
    },
    {
      id: 'scene-02',
      name: 'Exit reveal',
      duration: 6,
      setPrompt: 'The same aisle opening into a rain-soaked loading bay',
      blockingPrompt: 'Mika stops on the foreground mark and looks toward the open bay',
      lighting: 'warm interior against cool rain',
      cast: ['Mika'],
      camera: { focalLength: 50, movement: 'dolly-in', position: [5, -6, 1.8], target: [5, 0, 1.5] },
      preview: { playblast: 'assets/blender-previs/scene-02.mp4' },
    },
  ],
};

test('existing projects without a mode remain on the legacy storyboard path', () => {
  const decision = resolveVisualPlanning({}, { request: '3D Blender blockout with an orbit camera', style: '3d' });
  assert.equal(decision.requestedMode, 'storyboard');
  assert.equal(decision.resolvedMode, 'storyboard');
  assert.equal(decision.legacyCompatible, true);
});

test('Auto chooses Higgsfield for Blender for spatial 3D camera blocking', () => {
  const decision = resolveVisualPlanning({ mode: 'auto' }, {
    request: '3D倉庫で人物の位置関係を決め、orbitとdollyのカメラ軌道を作る',
    style: '3d',
    productionMode: 'cinema-production',
  });
  assert.equal(decision.resolvedMode, 'higgsfield-blender');
  assert.equal(decision.feature.name, 'Higgsfield for Blender');
  assert.ok(decision.score >= 3);
});

test('Auto falls back to storyboard when a frame-accurate marketing or music review is required', () => {
  const marketing = resolveVisualPlanning({ mode: 'auto' }, {
    request: '3D product turntable',
    marketingCampaignId: 'campaign-1',
    requiresStoryboardStartImage: true,
  });
  const musicVideo = resolveVisualPlanning({ mode: 'higgsfield-blender' }, {
    request: '3D stage with crane moves',
    musicVideo: true,
  });
  assert.equal(marketing.resolvedMode, 'storyboard');
  assert.equal(marketing.fallbackApplied, true);
  assert.match(marketing.reason, /開始フレーム/);
  assert.equal(musicVideo.resolvedMode, 'storyboard');
  assert.match(musicVideo.reason, /歌唱MV/);
});

test('a complete Blender plan validates and produces the legacy timeline and storyboard contracts', () => {
  const validation = validateBlenderPlan(blenderPlan);
  assert.equal(validation.ok, true);
  assert.equal(validation.duration, 10);
  const timeline = blenderPlanToTimeline(validation.plan, { slug: 'spatial-chase' });
  assert.equal(timeline.version, 2);
  assert.equal(timeline.duration, 10);
  assert.equal(timeline.visualPlanning.mode, 'higgsfield-blender');
  assert.match(timeline.scenes[0].camera, /camera keyframes/);
  assert.equal(timeline.scenes[0].blender.camera.position[1], -8);
  assert.equal(timeline.scenes[0].blender.camera.rotationUnit, 'degrees');
  const compatibility = blenderPlanToStoryboardMarkdown(validation.plan);
  assert.match(compatibility, /従来の画像絵コンテではありません/);
  assert.match(compatibility, /\| 秒数 \| \*\*4\*\* \|/);
});

test('Blender approval blocks plans without an editable scene and preview evidence', () => {
  const validation = validateBlenderPlan({ ...blenderPlan, blendFile: '', scenes: blenderPlan.scenes.map((scene) => ({ ...scene, preview: {} })) });
  assert.equal(validation.ok, false);
  assert.ok(validation.errors.some((message) => message.includes('.blend')));
  assert.ok(validation.errors.some((message) => message.includes('playblast')));
});

test('every Blender scene needs its own approval preview', () => {
  const validation = validateBlenderPlan({
    ...blenderPlan,
    scenes: blenderPlan.scenes.map((scene, index) => index === 1 ? { ...scene, preview: {} } : scene),
  });
  assert.equal(validation.ok, false);
  assert.ok(validation.errors.some((message) => message.startsWith('scene-02:')));
});

test('duplicate scene and camera keyframe identities are rejected', () => {
  const validation = validateBlenderPlan({
    ...blenderPlan,
    scenes: blenderPlan.scenes.map((scene, index) => index === 1
      ? { ...scene, id: 'scene-01', camera: { ...scene.camera, keyframes: [{ frame: 2 }, { frame: 2 }] } }
      : scene),
  });
  assert.equal(validation.ok, false);
  assert.ok(validation.errors.some((message) => message.includes('シーンID')));
  assert.ok(validation.errors.some((message) => message.includes('キーフレーム番号')));
});

test('Blender transforms are compiled into a deterministic video-generation directive', () => {
  const directive = blenderCameraDirective(blenderPlan.scenes[0]);
  assert.match(directive, /Higgsfield for Blender previs lock/);
  assert.match(directive, /camera position meters \(0.00, -8.00, 2.00\)/);
  assert.match(directive, /rotation XYZ degrees/);
  assert.match(directive, /f96 pos-m\(5.00, -8.00, 2.00\)/);
  assert.match(directive, /subject blocking: Mika crosses/);
});
