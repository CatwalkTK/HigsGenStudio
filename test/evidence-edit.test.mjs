import assert from 'node:assert/strict';
import test from 'node:test';
import { applyEvidenceEditPlan, buildEvidenceEditPlan, timelineDigest } from '../platform/evidence-edit.mjs';

const segment = (start, end) => ({ start, end, duration: end - start });
const scene = (id = 'one', start = 2, end = 10) => ({ id, name: `シーン ${id}`, number: 1, order: 0,
  source: { asset: 'assets/clips/main.mp4', in: start, out: end }, duration: end - start, sourceDuration: end - start,
  speed: 1, lengthStrategy: 'auto', audio: { enabled: true, muted: false, volume: 1, pan: 0, detached: false, fadeIn: 0, fadeOut: 0 },
  transition: { type: 'cut', duration: 0.35 }, transform: { x: 2, y: 1, scale: 1.1, rotation: 0, opacity: 1 },
  crop: { l: 0.1, r: 0, t: 0, b: 0 }, notes: '保持する', references: { props: [] } });
const fixture = () => ({ timeline: { version: 2, revision: 4, updatedAt: '2026-09-13T00:00:00.000Z', fps: 24, project: 'demo',
  scenes: [scene()], duration: 8, settings: { totalLock: false, snapping: true }, markers: [], tracks: [{ id: 'v1', type: 'video', locked: false }] },
  analyses: [{ id: 'analysis-one', analysisVersion: 2, asset: 'assets/clips/main.mp4', status: 'completed', createdAt: '2026-09-13T00:00:00.000Z',
    verification: { metadata: 'measured', frames: 'extracted', intervals: 'measured', semantics: 'not-run' },
    media: { duration: 12, video: { frameRate: { numerator: 24, denominator: 1, value: 24 } }, audio: { present: true, streams: [{ channels: 2 }] } },
    intervals: {
      sceneChanges: { status: 'complete', items: [], coverage: { start: 0, end: 12 }, settings: { threshold: 10 } },
      black: { status: 'complete', items: [segment(1, 3), segment(5, 6), segment(9, 11)], coverage: { start: 0, end: 12 }, settings: { minDuration: 0.2, pixelThreshold: 0.1, pictureRatio: 0.98 } },
      silence: { status: 'complete', items: [segment(1, 4)], coverage: { start: 0, end: 12 }, settings: { noiseDb: -40, minDuration: 0.3 }, audioStream: 0 },
    } }], id: 'plan-one', createdAt: '2026-09-13T01:00:00.000Z' });
const applyAll = (input, plan = buildEvidenceEditPlan(input)) => applyEvidenceEditPlan({ timeline: input.timeline, plan, selectedChangeIds: plan.changes.map((change) => change.id) });

test('nonzero source head/tail trims combine into one conservative frame-aligned change', () => {
  const input = fixture();
  const before = structuredClone(input);
  const plan = buildEvidenceEditPlan(input);
  assert.equal(plan.changes.length, 1);
  const change = plan.changes[0];
  assert.deepEqual(change.before, { in: 2, out: 10, duration: 8 });
  assert.equal(change.after.in, 2.875);
  assert.equal(change.after.out, 9.125);
  assert.equal(change.after.duration, 6.25);
  assert.equal(change.removedDuration, 1.75);
  assert.deepEqual(change.evidence, [{ kind: 'black', side: 'head', start: 1, end: 3 }, { kind: 'black', side: 'tail', start: 9, end: 11 }]);
  assert.equal(plan.beforeDuration, 8);
  assert.equal(plan.afterDuration, 6.25);
  assert.deepEqual(input, before);
  assert.deepEqual(buildEvidenceEditPlan(input), plan);
  assert.match(plan.warnings[0], /発話.*判定していません/);
});

test('one-sided edges trim but internal intervals and whole-black scenes never remove a scene', () => {
  for (const [items, side] of [[[segment(1, 3)], 'head'], [[segment(9, 12)], 'tail']]) {
    const input = fixture(); input.analyses[0].intervals.black.items = items;
    const plan = buildEvidenceEditPlan(input);
    assert.equal(plan.changes.length, 1);
    assert.equal(plan.changes[0].evidence[0].side, side);
  }
  for (const items of [[segment(4, 6)], [segment(0, 12)], [segment(1, 2.25)]]) {
    const input = fixture(); input.analyses[0].intervals.black.items = items;
    const plan = buildEvidenceEditPlan(input);
    assert.equal(plan.changes.length, 0);
    assert.equal(plan.skipped.length, 1);
  }
});

test('minimum retained duration, source start zero, and fractional frame boundaries remain conservative', () => {
  const input = fixture(); input.timeline.scenes = [scene('one', 0, 1)];
  input.analyses[0].intervals.black.items = [segment(0, 0.46), segment(0.55, 1)];
  const plan = buildEvidenceEditPlan(input);
  const change = plan.changes[0];
  assert.ok(change.after.in <= 0.36);
  assert.ok(change.after.out >= 0.65);
  assert.ok(change.after.duration >= 0.2);
  assert.ok(change.after.in * 24 - Math.round(change.after.in * 24) < 1e-6);
  assert.equal(applyAll(input, plan).scenes.length, 1);
});

test('silence requires one enabled audio stream and uses its evidence only', () => {
  const input = fixture(); input.mode = 'silence';
  const plan = buildEvidenceEditPlan(input);
  assert.equal(plan.changes.length, 1);
  assert.equal(plan.changes[0].evidence[0].kind, 'silence');
  assert.equal(plan.changes[0].after.out, 10);
  for (const mutate of [
    (i) => { i.timeline.scenes[0].audio.muted = true; },
    (i) => { i.timeline.scenes[0].audio.enabled = false; },
    (i) => { i.analyses[0].media.audio.streams.push({ channels: 1 }); },
    (i) => { i.analyses[0].media.audio.present = false; i.analyses[0].media.audio.streams = []; },
    (i) => { i.analyses[0].intervals.silence.coverage.start = 4; },
  ]) {
    const altered = structuredClone(input); mutate(altered);
    assert.equal(buildEvidenceEditPlan(altered).changes.length, 0);
  }
});

test('locked duration/tracks, markers, detached audio, fades, retimes, and timed unknown fields are skipped', () => {
  const mutations = [
    (i) => { i.timeline.settings.totalLock = true; },
    (i) => { i.timeline.tracks[0].locked = true; },
    (i) => { i.timeline.markers = [{ time: 2 }]; },
    (i) => { i.timeline.music = { asset: 'music.wav' }; },
    (i) => { i.timeline.scenes[0].audio.detached = true; },
    (i) => { i.timeline.scenes[0].audio.fadeOut = 0.5; },
    (i) => { i.timeline.scenes[0].speed = 2; },
    (i) => { i.timeline.scenes[0].duration = 4; },
    (i) => { i.timeline.scenes[0].captions = [{ start: 0, text: 'caption' }]; },
    (i) => { i.timeline.scenes[0].customTimedField = [{ at: 3 }]; },
    (i) => { i.timeline.scenes[0].startTime = 0; },
    (i) => { i.timeline.tracks[0].keyframes = [{ time: 0 }]; },
    (i) => { i.timeline.scenes[0].transform.keyframes = [{ time: 2, x: 1 }]; },
  ];
  for (const mutate of mutations) {
    const input = fixture(); mutate(input);
    const plan = buildEvidenceEditPlan(input);
    assert.equal(plan.changes.length, 0);
    assert.equal(plan.skipped.length, 1);
  }
});

test('noncut transitions protect both neighboring scenes; dormant cut duration does not block', () => {
  const input = fixture();
  input.timeline.scenes = [scene('a'), scene('b'), scene('c')];
  assert.equal(buildEvidenceEditPlan(input).changes.length, 3);
  input.timeline.scenes[1].transition = { type: 'dissolve', duration: 0.3 };
  assert.equal(buildEvidenceEditPlan(input).changes.length, 0);
});

test('only the latest matching current complete analysis can support a plan', () => {
  const mutations = [
    (a) => { a.stale = true; }, (a) => { a.upgradeRequired = true; }, (a) => { a.status = 'partial'; },
    (a) => { a.analysisVersion = 1; }, (a) => { a.verification.intervals = 'partial'; },
    (a) => { a.media.video.frameRate = { value: 30, numerator: 30, denominator: 1 }; },
    (a) => { a.intervals.black.items[0].duration = NaN; }, (a) => { a.intervals.black.coverage = null; },
    (a) => { a.intervals.black.status = 'failed'; }, (a) => { a.intervals.black.items = [{ start: -1, end: 4, duration: 5 }]; },
  ];
  for (const mutate of mutations) {
    const input = fixture();
    const latest = structuredClone(input.analyses[0]); latest.id = 'new-analysis'; latest.createdAt = '2026-09-14T00:00:00Z'; mutate(latest);
    input.analyses.push(latest);
    const plan = buildEvidenceEditPlan(input);
    assert.equal(plan.changes.length, 0);
    assert.ok(plan.skipped[0].reason);
  }
  const empty = fixture(); empty.analyses = [null, {}];
  assert.equal(buildEvidenceEditPlan(empty).changes.length, 0);
});

test('applying a selected subset preserves all other scene attributes, order, input, and revision', () => {
  const input = fixture(); input.timeline.scenes.push(scene('two')); input.timeline.duration = 16;
  input.timeline.scenes[1].aiEditHistory = [{ requestId: 'generated-edit-1', type: 'regenerate', createdAt: '2026-09-13T00:00:00.000Z' }];
  const original = structuredClone(input.timeline);
  const plan = buildEvidenceEditPlan(input);
  const applied = applyEvidenceEditPlan({ timeline: input.timeline, plan, selectedChangeIds: [plan.changes[1].id] });
  assert.deepEqual(input.timeline, original);
  assert.deepEqual(applied.scenes[0], original.scenes[0]);
  const expected = structuredClone(original.scenes[1]);
  Object.assign(expected.source, { in: 2.875, out: 9.125 });
  Object.assign(expected, { sourceDuration: 6.25, duration: 6.25, lengthStrategy: 'trim' });
  assert.deepEqual(applied.scenes[1], expected);
  assert.equal(applied.duration, 14.25);
  assert.equal(applied.revision, original.revision);
  assert.equal(applied.updatedAt, original.updatedAt);
});

test('revision and digest reject stale plans including same-revision nontrim changes', () => {
  const input = fixture(); const plan = buildEvidenceEditPlan(input);
  for (const mutate of [
    (t) => { t.revision++; }, (t) => { t.updatedAt = 'changed'; },
    (t) => { t.scenes[0].notes = 'changed'; }, (t) => { t.settings.snapping = false; },
  ]) {
    const timeline = structuredClone(input.timeline); mutate(timeline);
    assert.throws(() => applyEvidenceEditPlan({ timeline, plan, selectedChangeIds: [plan.changes[0].id] }), { statusCode: 409 });
  }
});

test('canonical digest ignores object key insertion order, includes all fields, and rejects non-JSON input', () => {
  const input = fixture();
  assert.equal(timelineDigest(input.timeline), timelineDigest(Object.fromEntries(Object.entries(input.timeline).reverse())));
  assert.notEqual(timelineDigest(input.timeline), timelineDigest({ ...input.timeline, extra: null }));
  for (const bad of [{ extra: undefined }, { extra: NaN }, { extra: new Date() }]) assert.throws(() => timelineDigest(bad), { statusCode: 422 });
});

test('invalid IDs, empty/subset selection, duplicate scenes, and unsafe plan boundaries reject with 422', () => {
  const input = fixture(); const plan = buildEvidenceEditPlan(input);
  for (const selectedChangeIds of [[], ['missing'], [plan.changes[0].id, plan.changes[0].id], null]) {
    assert.throws(() => applyEvidenceEditPlan({ timeline: input.timeline, plan, selectedChangeIds }), { statusCode: 422 });
  }
  for (const after of [{ in: 0, out: 10, duration: 10 }, { in: 2, out: 2.1, duration: 0.1 }, { in: 2.2, out: 9.125, duration: 6.925 }]) {
    const altered = structuredClone(plan); altered.changes[0].after = after;
    assert.throws(() => applyEvidenceEditPlan({ timeline: input.timeline, plan: altered, selectedChangeIds: [altered.changes[0].id] }), { statusCode: 422 });
  }
  input.timeline.scenes.push(structuredClone(input.timeline.scenes[0]));
  assert.throws(() => buildEvidenceEditPlan(input), { statusCode: 422 });
  assert.throws(() => buildEvidenceEditPlan(null), { statusCode: 422 });
  assert.throws(() => applyEvidenceEditPlan(null), { statusCode: 422 });
});
