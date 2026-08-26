import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMusicVideoPlan, validateMusicVideoPlan } from '../platform/music-video.mjs';

test('three-minute music video becomes six contiguous 30-second lip-sync segments', () => {
  const plan = buildMusicVideoPlan({
    duration: 180,
    masterAudioPath: 'assets/audio/master.wav',
    vocalStemPath: 'assets/audio/vocals.wav',
  });

  assert.equal(plan.segments.length, 6);
  assert.deepEqual(plan.segments.map(({ start, end }) => [start, end]), [
    [0, 30], [30, 60], [60, 90], [90, 120], [120, 150], [150, 180],
  ]);
  assert.ok(plan.segments.every((segment) => segment.lipSyncAudio.source === 'assets/audio/vocals.wav'));
  assert.ok(plan.segments.every((segment) => segment.generatedAudioPolicy === 'discard'));
  assert.equal(plan.finalRender.masterAudioPath, 'assets/audio/master.wav');
  assert.equal(plan.masterAudio.finalMuxCount, 1);
  assert.deepEqual(validateMusicVideoPlan(plan), { ok: true, errors: [] });
});

test('final short segment covers the exact master duration without a gap', () => {
  const plan = buildMusicVideoPlan({ duration: 181.25, masterAudioPath: 'assets/audio/master.wav' });
  assert.equal(plan.segments.length, 7);
  assert.deepEqual(plan.segments.at(-1), {
    index: 7,
    start: 180,
    end: 181.25,
    duration: 1.25,
    lipSyncAudio: { source: null, start: 180, end: 181.25, purpose: 'isolated-vocal-only' },
    generatedAudioPolicy: 'discard',
    boundaryVisual: 'cutaway-or-match-cut',
  });
});

test('validator rejects plans that would splice generated segment audio', () => {
  const plan = buildMusicVideoPlan({ duration: 60, masterAudioPath: 'assets/audio/master.wav' });
  plan.segments[1].generatedAudioPolicy = 'keep';
  plan.masterAudio.finalMuxCount = 2;
  const result = validateMusicVideoPlan(plan);
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /exactly once/);
  assert.match(result.errors.join('\n'), /segment 2 audio must be discarded/);
});
