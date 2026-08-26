import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeVoiceConsistency,
  voiceProfilesForShot,
  voiceReferenceInputs,
} from '../platform/voice-consistency.mjs';

test('voice consistency normalizes stable speaker attributes and project audio references', () => {
  const config = normalizeVoiceConsistency({
    enabled: true,
    profiles: [{
      id: 'mio-voice', characterName: 'MIO', castId: 'cast-mio', language: 'ja-JP', age: '20s',
      pitch: 'high', pace: 'natural', tone: 'clear and warm', accent: 'Tokyo', emotion: 'confident',
      referenceAudioPath: 'assets/voice-references/mio.wav',
    }],
  });
  assert.match(config.profiles[0].canonicalDescription, /VOICE LOCK \[MIO\]/);
  assert.match(config.profiles[0].canonicalDescription, /pitch high/);
  assert.deepEqual(voiceProfilesForShot(config, { dialogue: '「始めよう」', cast: [{ id: 'cast-mio', name: 'MIO' }] }).map((profile) => profile.id), ['mio-voice']);
  assert.deepEqual(voiceReferenceInputs(config, { dialogue: '「始めよう」', cast: [{ id: 'cast-mio', name: 'MIO' }], projectSlug: 'demo' })[0].storageKeys, ['projects/demo/assets/voice-references/mio.wav']);
  assert.throws(() => normalizeVoiceConsistency({ profiles: [{ referenceAudioPath: '../outside.wav' }] }), /voice-references/);
});

test('voice consistency uses a single configured speaker as a dialogue fallback', () => {
  const config = normalizeVoiceConsistency({ profiles: [{ id: 'narrator', characterName: 'Narrator' }] });
  assert.equal(voiceProfilesForShot(config, { dialogue: '「本文」', cast: [] })[0].id, 'narrator');
  assert.deepEqual(voiceProfilesForShot({ ...config, enabled: false }, { dialogue: '「本文」' }), []);
});
