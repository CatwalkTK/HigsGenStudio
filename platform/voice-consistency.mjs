const PITCHES = new Set(['low', 'medium', 'high']);
const PACES = new Set(['slow', 'natural', 'fast']);

const text = (value, max = 1000) => String(value ?? '').trim().slice(0, max);

const validationError = (message) => {
  const error = new Error(message);
  error.statusCode = 422;
  return error;
};

const referencePath = (value) => {
  const normalized = text(value, 500);
  if (!normalized) return null;
  if (!normalized.startsWith('assets/voice-references/') || normalized.includes('..')) {
    throw validationError('参照音声はプロジェクトのassets/voice-references内に保存してください');
  }
  return normalized;
};

export const voiceCanonicalDescription = (profile = {}) => [
  `VOICE LOCK [${text(profile.characterName, 160) || 'Speaker'}]`,
  `language ${text(profile.language, 80) || 'ja-JP'}`,
  `age ${text(profile.age, 80) || 'adult'}`,
  `pitch ${PITCHES.has(profile.pitch) ? profile.pitch : 'medium'}`,
  `pace ${PACES.has(profile.pace) ? profile.pace : 'natural'}`,
  `tone ${text(profile.tone, 240) || 'clear and natural'}`,
  `accent ${text(profile.accent, 160) || 'neutral'}`,
  `baseline emotion ${text(profile.emotion, 160) || 'neutral'}`,
  'Keep the same speaker identity, timbre, pitch range, cadence, accent, and apparent age in every shot. Do not substitute another voice.',
].join('; ');

const normalizeProfile = (input = {}, index = 0) => {
  const characterName = text(input.characterName ?? input.name, 160) || `Speaker ${index + 1}`;
  const profile = {
    id: text(input.id, 120) || `voice-${index + 1}`,
    characterName,
    castId: text(input.castId, 200) || null,
    enabled: input.enabled !== false,
    language: text(input.language, 80) || 'ja-JP',
    age: text(input.age, 80) || 'adult',
    pitch: PITCHES.has(input.pitch) ? input.pitch : 'medium',
    pace: PACES.has(input.pace) ? input.pace : 'natural',
    tone: text(input.tone, 240) || 'clear and natural',
    accent: text(input.accent, 160) || 'neutral',
    emotion: text(input.emotion, 160) || 'neutral',
    referenceAudioPath: referencePath(input.referenceAudioPath),
  };
  return { ...profile, canonicalDescription: voiceCanonicalDescription(profile) };
};

export const defaultVoiceConsistency = ({ characters = [] } = {}) => ({
  version: 1,
  enabled: true,
  profiles: (Array.isArray(characters) ? characters : []).slice(0, 8).map((character, index) => normalizeProfile({
    id: `voice-${index + 1}`,
    characterName: character?.name,
    castId: character?.elementId,
  }, index)),
  updatedAt: new Date().toISOString(),
});

export const normalizeVoiceConsistency = (input = {}, { characters = [] } = {}) => {
  const sourceProfiles = Array.isArray(input?.profiles)
    ? input.profiles
    : defaultVoiceConsistency({ characters }).profiles;
  const profiles = sourceProfiles.slice(0, 8).map(normalizeProfile);
  if (new Set(profiles.map((profile) => profile.id)).size !== profiles.length) {
    throw validationError('音声プロファイルIDが重複しています');
  }
  return {
    version: 1,
    enabled: input?.enabled !== false,
    profiles,
    updatedAt: new Date().toISOString(),
  };
};

const comparable = (value) => text(value, 200).toLocaleLowerCase('ja-JP');

export const voiceProfilesForShot = (input, { dialogue = '', cast = [] } = {}) => {
  const config = normalizeVoiceConsistency(input ?? {});
  if (!config.enabled) return [];
  const enabled = config.profiles.filter((profile) => profile.enabled);
  const castIds = new Set((Array.isArray(cast) ? cast : []).map((item) => String(item?.id ?? '')).filter(Boolean));
  const castNames = new Set((Array.isArray(cast) ? cast : []).map((item) => comparable(item?.name)).filter(Boolean));
  let selected = enabled.filter((profile) => (
    (profile.castId && castIds.has(profile.castId)) || castNames.has(comparable(profile.characterName))
  ));
  if (!selected.length) {
    const dialogueText = comparable(dialogue);
    selected = enabled.filter((profile) => dialogueText.includes(comparable(profile.characterName)));
  }
  if (!selected.length && enabled.length === 1) selected = enabled;
  return selected.slice(0, 3);
};

export const voiceReferenceInputs = (input, { dialogue = '', cast = [], projectSlug = '' } = {}) => (
  voiceProfilesForShot(input, { dialogue, cast }).map((profile) => ({
    id: profile.id,
    kind: 'voice',
    lockKind: 'voice',
    label: profile.characterName,
    canonicalDescription: profile.canonicalDescription,
    role: 'audio',
    storageKeys: profile.referenceAudioPath && projectSlug
      ? [`projects/${projectSlug}/${profile.referenceAudioPath}`]
      : [],
    referenceAudioPath: profile.referenceAudioPath,
  }))
);
