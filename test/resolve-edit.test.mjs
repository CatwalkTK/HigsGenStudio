import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildResolveEditPackage } from '../platform/resolve-edit.mjs';

const fixture = async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'higsgen-resolve-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectDir = path.join(root, 'project');
  await mkdir(projectDir);
  // The compiler checks filesystem evidence; the importer verifies media streams.
  await writeFile(path.join(projectDir, 'clip.mp4'), 'non-empty media fixture');
  const scene = (id, start = 0, end = 2) => ({
    id, name: `Scene ${id}`, duration: end - start,
    source: { asset: 'clip.mp4', in: start, out: end },
    transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 },
    crop: { l: 0, r: 0, t: 0, b: 0 },
    video: { enabled: true, stabilized: false, blendMode: 'normal' },
    audio: { enabled: true, detached: false, muted: false, volume: 1, pan: 0, fadeIn: 0, fadeOut: 0, stems: {} },
    speed: 1, transition: { type: 'cut', duration: 0.35 },
  });
  const timeline = { version: 2, revision: 4, fps: 24, project: 'demo', canvas: { width: 1920, height: 1080, background: '#000000' }, scenes: [scene('a'), scene('b', 1, 4)], tracks: [{ id: 'v1', type: 'video', hidden: false, locked: false }], markers: [], duration: 5 };
  return { root, projectDir, timeline, scene };
};

test('Resolve package preserves ordered trims, mute, boundaries and an independent full snapshot', async (t) => {
  const { projectDir, timeline } = await fixture(t);
  timeline.scenes[1].audio.muted = true;
  const { manifest, report } = await buildResolveEditPackage({ timeline, projectDir, projectName: '作品' });
  assert.equal(manifest.kind, 'higsgen-resolve-assembly');
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.name, '作品');
  assert.equal(manifest.revision, 4);
  assert.equal(manifest.totalFrames, 120);
  assert.deepEqual(manifest.blockers, []);
  assert.deepEqual(manifest.clips.map(({ recordFrame, durationFrames, sourceInSeconds, sourceOutSeconds, muted }) => ({ recordFrame, durationFrames, sourceInSeconds, sourceOutSeconds, muted })), [
    { recordFrame: 0, durationFrames: 48, sourceInSeconds: 0, sourceOutSeconds: 2, muted: false },
    { recordFrame: 48, durationFrames: 72, sourceInSeconds: 1, sourceOutSeconds: 4, muted: true },
  ]);
  assert.ok(path.isAbsolute(manifest.clips[0].path));
  assert.deepEqual(manifest.sourceTimeline, timeline);
  timeline.scenes[0].name = 'changed later';
  assert.equal(manifest.sourceTimeline.scenes[0].name, 'Scene a');
  assert.ok(manifest.warnings.some((item) => item.code === 'live-unverified'));
  assert.match(report, /未検証|未実施/);
});

test('Resolve compiler quantizes fractional cuts and blocks mismatched source and record frame counts', async (t) => {
  const { projectDir, timeline, scene } = await fixture(t);
  timeline.scenes = Array.from({ length: 10 }, (_, index) => scene(String(index), 0, 0.1));
  timeline.duration = 1;
  const { manifest } = await buildResolveEditPackage({ timeline, projectDir });
  assert.equal(manifest.totalFrames, 24);
  for (let index = 1; index < manifest.clips.length; index++) {
    const previous = manifest.clips[index - 1];
    assert.equal(manifest.clips[index].recordFrame, previous.recordFrame + previous.durationFrames);
  }
  assert.ok(manifest.warnings.some((item) => item.code === 'frame-rounding'));
  assert.ok(manifest.blockers.some((item) => item.code === 'source-frame-alignment'));
  assert.equal(manifest.clips[0].sourceOutSeconds, 2 / 24);
  assert.equal(manifest.sourceTimeline.scenes[0].source.out, 0.1);
});

test('Resolve compiler blocks every known unsupported active edit instead of silently dropping it', async (t) => {
  const { projectDir, timeline } = await fixture(t);
  Object.assign(timeline.scenes[0], {
    speed: 2, duration: 1, crop: { l: 0.1 }, transform: { scale: 1.1 },
    transition: { type: 'dissolve' }, audio: { asset: 'voice.wav' },
    video: { stabilized: true }, titles: [{ text: 'hello' }],
  });
  timeline.tracks[0].locked = true;
  timeline.tracks[0].clips = [{ asset: 'overlay.mp4' }];
  timeline.captions = [{ text: 'subtitle' }];
  timeline.fps = 29.97;
  const { manifest, report } = await buildResolveEditPackage({ timeline, projectDir });
  const codes = new Set(manifest.blockers.map((item) => item.code));
  for (const code of ['retime', 'crop', 'transform', 'transition', 'audio-processing', 'video-processing', 'scene-feature', 'track-state', 'track-clips', 'timeline-feature', 'unsupported-fps']) assert.ok(codes.has(code), code);
  assert.match(report, /取り込み不可/);
  assert.equal(manifest.sourceTimeline.captions[0].text, 'subtitle');
});

test('Resolve compiler blocks missing, empty, directory and escaping media including symlinks', async (t) => {
  const { root, projectDir, timeline, scene } = await fixture(t);
  await writeFile(path.join(root, 'outside.mp4'), 'outside');
  await writeFile(path.join(projectDir, 'empty.mp4'), '');
  await mkdir(path.join(projectDir, 'folder.mp4'));
  await symlink(path.join(root, 'outside.mp4'), path.join(projectDir, 'escape.mp4'));
  const assets = ['', 'missing.mp4', 'empty.mp4', 'folder.mp4', '../outside.mp4', 'escape.mp4'];
  timeline.scenes = assets.map((asset, index) => ({ ...scene(String(index)), source: { asset, in: 0, out: 2 } }));
  const { manifest } = await buildResolveEditPackage({ timeline, projectDir });
  assert.equal(manifest.blockers.length, assets.length);
  assert.ok(manifest.clips.every((clip) => clip.path === null));
  assert.equal(manifest.blockers.filter((item) => item.code === 'asset-outside-project').length, 2);
  const evidenceWarning = manifest.warnings.find((item) => item.code === 'media-unprobed').message;
  assert.match(evidenceWarning, /検査します/);
  assert.doesNotMatch(evidenceWarning, /確認しました/);
});

test('Resolve compiler rejects malformed timeline shapes with 422', async (t) => {
  const { projectDir, timeline } = await fixture(t);
  const invalid = [null, {}, { ...timeline, scenes: [] }, { ...timeline, fps: '24' }, { ...timeline, canvas: null }, { ...timeline, tracks: {} }, { ...timeline, scenes: [timeline.scenes[0], timeline.scenes[0]] }, { ...timeline, scenes: [{ ...timeline.scenes[0], duration: NaN }] }, { ...timeline, scenes: [{ ...timeline.scenes[0], source: { in: -1, out: 2 } }] }];
  for (const candidate of invalid) await assert.rejects(buildResolveEditPackage({ timeline: candidate, projectDir }), { statusCode: 422 });
  await assert.rejects(buildResolveEditPackage(null), { statusCode: 422 });
});

test('Resolve compiler permits inactive decorations and exposes stale duration and markers', async (t) => {
  const { projectDir, timeline } = await fixture(t);
  timeline.scenes[0].effects = [{ enabled: false, type: 'blur' }];
  timeline.titles = [];
  timeline.markers = [{ frame: 2, label: 'review' }];
  timeline.duration = 999;
  timeline.scenes[0].audio.enabled = false;
  const { manifest } = await buildResolveEditPackage({ timeline, projectDir });
  assert.deepEqual(manifest.blockers, []);
  assert.equal(manifest.clips[0].muted, true);
  assert.equal(manifest.totalFrames, 120);
  assert.ok(manifest.warnings.some((item) => item.code === 'markers-not-imported'));
  assert.ok(manifest.warnings.some((item) => item.code === 'timeline-duration'));
});

test('Resolve compiler individually blocks audio edits and active track flags', async (t) => {
  const { projectDir, timeline } = await fixture(t);
  for (const audioPatch of [{ stems: { dialogue: 'voice.wav' } }, { detached: true }, { volume: 0.5 }, { pan: -1 }, { fadeIn: 1 }, { fadeOut: 1 }]) {
    const edited = structuredClone(timeline);
    Object.assign(edited.scenes[0].audio, audioPatch);
    const { manifest } = await buildResolveEditPackage({ timeline: edited, projectDir });
    assert.ok(manifest.blockers.some((item) => item.code === 'audio-processing'), JSON.stringify(audioPatch));
  }
  for (const flag of ['hidden', 'muted', 'solo', 'locked']) {
    const edited = structuredClone(timeline);
    edited.tracks[0][flag] = true;
    const { manifest } = await buildResolveEditPackage({ timeline: edited, projectDir });
    assert.ok(manifest.blockers.some((item) => item.code === 'track-state'), flag);
  }
  timeline.scenes[0].audio.stems = { dialogue: null, bgm: null };
  assert.deepEqual((await buildResolveEditPackage({ timeline, projectDir })).manifest.blockers, []);
});

test('Resolve compiler enforces a nonnegative integer revision and safe frame arithmetic', async (t) => {
  const { projectDir, timeline, scene } = await fixture(t);
  for (const revision of [-1, 0.5, '4', null, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(buildResolveEditPackage({ projectDir, timeline: { ...timeline, revision } }), { statusCode: 422 });
  }
  const withoutRevision = structuredClone(timeline);
  delete withoutRevision.revision;
  assert.equal((await buildResolveEditPackage({ projectDir, timeline: withoutRevision })).manifest.revision, 0);
  const invalid = [
    { ...timeline, fps: Number.MAX_VALUE },
    { ...timeline, duration: Number.MAX_VALUE },
    { ...timeline, duration: 5, scenes: [scene('huge-source', 0, Number.MAX_VALUE)] },
    { ...timeline, duration: 5, scenes: [{ ...scene('huge-duration'), duration: Number.MAX_VALUE }] },
    // Each individual clip is representable; their sum is not.
    { ...timeline, duration: 5, scenes: [scene('a', 0, 2 ** 48), scene('b', 0, 2 ** 48)] },
  ];
  for (const candidate of invalid) await assert.rejects(buildResolveEditPackage({ projectDir, timeline: candidate }), { statusCode: 422 });
});
