import { createHash, randomUUID } from 'node:crypto';

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const fail = (message, statusCode = 422) => { throw Object.assign(new Error(message), { statusCode }); };
const active = (value) => Array.isArray(value) ? value.some(active) : object(value) ? Object.values(value).some(active) : Boolean(value);
const round = (value) => Math.round(value * 1e9) / 1e9;
const sumDuration = (timeline) => round(timeline.scenes.reduce((sum, scene) => sum + scene.duration, 0));
const text = (value) => typeof value === 'string' && value.length > 0;

// Canonical JSON includes every field, including revision and updatedAt. Reject
// non-JSON values rather than silently omitting fields from the stale-plan guard.
export function timelineDigest(timeline) {
  const parents = new Set();
  const canonical = (value) => {
    if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
    if (finite(value)) return JSON.stringify(value);
    if ((!object(value) && !Array.isArray(value)) || (object(value) && ![Object.prototype, null].includes(Object.getPrototypeOf(value)))) fail('タイムラインに JSON で表せない値があります');
    if (parents.has(value)) fail('タイムラインに循環参照があります');
    parents.add(value);
    const result = Array.isArray(value) ? `[${Array.from(value, canonical).join(',')}]` :
      `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
    parents.delete(value);
    return result;
  };
  return createHash('sha256').update(canonical(timeline)).digest('hex');
}

const validateTimeline = (timeline) => {
  if (!object(timeline) || timeline.version !== 2 || !Array.isArray(timeline.scenes) || !timeline.scenes.length || timeline.scenes.length > 128 ||
      !finite(timeline.fps) || timeline.fps <= 0 || timeline.fps > 120 ||
      !Number.isSafeInteger(timeline.revision ?? 0) || (timeline.revision ?? 0) < 0) fail('version 2 の有効なタイムラインが必要です');
  if (timeline.settings !== undefined && !object(timeline.settings)) fail('settings はオブジェクトが必要です');
  for (const key of ['tracks', 'markers']) if (timeline[key] !== undefined && !Array.isArray(timeline[key])) fail(`${key} は配列が必要です`);
  if (timeline.tracks?.some((track) => !object(track))) fail('トラックの形式が不正です');
  const ids = new Set();
  for (const scene of timeline.scenes) {
    if (!object(scene) || !text(scene.id) || ids.has(scene.id)) fail('scene.id は重複しない文字列が必要です');
    ids.add(scene.id);
    if (!finite(scene.duration) || scene.duration < 0.2 || scene.duration > 120 || !object(scene.source) ||
        !finite(scene.source.in) || !finite(scene.source.out) || scene.source.in < 0 || scene.source.out <= scene.source.in ||
        !Number.isSafeInteger(Math.round(scene.source.out * timeline.fps))) fail(`${scene.id}: 素材範囲または尺が不正です`);
  }
  timelineDigest(timeline);
};

const timelineKeys = new Set(['version', 'revision', 'project', 'fps', 'canvas', 'settings', 'scenes', 'markers', 'tracks', 'duration', 'updatedAt', 'createdAt']);
const sceneKeys = new Set(['id', 'order', 'number', 'name', 'camera', 'action', 'dialogue', 'notes', 'transition', 'source', 'duration', 'sourceDuration',
  'lengthStrategy', 'transform', 'crop', 'video', 'audio', 'speed', 'prompt', 'references', 'takeId', 'approval', 'cinema', 'aiEditHistory']);
const unknownActive = (value, known) => Object.entries(value ?? {}).some(([key, item]) => !known.has(key) &&
  (Array.isArray(item) ? item.length > 0 : object(item) ? Object.keys(item).length > 0 : ![null, false, '', undefined].includes(item)));
const noncut = (scene) => scene?.transition !== undefined && (!object(scene.transition) || ![undefined, 'cut'].includes(scene.transition.type));

const globalSkip = (timeline) => {
  if (timeline.settings?.totalLock) return '全体尺が固定されているため、尺を短縮する案は作成しません。';
  if (timeline.tracks?.some((track) => track.locked)) return 'ロックされたトラックがあるため、尺を変更しません。';
  if (timeline.markers?.length) return 'マーカーの再配置に未対応のため、尺を変更しません。';
  if (unknownActive(timeline, timelineKeys) || timeline.tracks?.some((track) => unknownActive(track, new Set(['id', 'type', 'name', 'order', 'locked', 'hidden', 'muted', 'solo'])))) {
    return '独立音声・字幕など、時間に紐づく追加データの再配置に未対応です。';
  }
  return null;
};

const sceneSkip = (timeline, index, mode) => {
  const scene = timeline.scenes[index];
  if (!text(scene.source.asset)) return '動画素材が設定されていません。';
  if (noncut(scene) || noncut(timeline.scenes[index - 1]) || noncut(timeline.scenes[index + 1])) return 'このシーンまたは隣接シーンにカット以外のトランジションがあります。';
  // A cut's duration is a dormant UI value (often 0.35), not an active transition.
  if (scene.speed !== undefined && scene.speed !== 1 || Math.abs(scene.source.out - scene.source.in - scene.duration) > 0.0011 ||
      ![undefined, 'auto', 'trim'].includes(scene.lengthStrategy)) return '速度変更・延長、または素材範囲と再生尺の違いに未対応です。';
  if (unknownActive(scene, sceneKeys)) return '字幕・キーフレームなど、時間に紐づく追加データに未対応です。';
  const nested = { source: ['asset', 'in', 'out'], transform: ['x', 'y', 'scale', 'rotation', 'opacity'], crop: ['l', 'r', 't', 'b'],
    video: ['enabled', 'stabilized', 'blendMode'], audio: ['enabled', 'detached', 'muted', 'volume', 'pan', 'fadeIn', 'fadeOut', 'asset', 'stems'], transition: ['type', 'duration'] };
  for (const [key, fields] of Object.entries(nested)) {
    if (scene[key] !== undefined && (!object(scene[key]) || unknownActive(scene[key], new Set(fields)))) return `${key} に未対応の時間編集データがあります。`;
  }
  const audio = scene.audio ?? {};
  if (audio.detached || active(audio.asset) || active(audio.stems) || active(audio.fadeIn) || active(audio.fadeOut)) return '分離音声・外部音声・音声フェードの位置保持に未対応です。';
  if (scene.video?.enabled === false) return '映像が無効なシーンは対象にしません。';
  if (mode === 'silence' && (audio.enabled === false || audio.muted === true || audio.volume === 0 ||
      timeline.tracks?.some((track) => track.type === 'audio' && (track.muted || track.hidden)))) return '無音案は音声を有効にしたシーンだけが対象です。';
  return null;
};

const analysisReason = (analysis, scene, fps, mode) => {
  if (!object(analysis) || analysis.analysisVersion !== 2 || analysis.status !== 'completed' || analysis.stale || analysis.upgradeRequired ||
      !text(analysis.id) || !text(analysis.createdAt) || !Number.isFinite(Date.parse(analysis.createdAt)) || analysis.verification?.metadata !== 'measured' || analysis.verification?.frames !== 'extracted' || analysis.verification?.intervals !== 'measured') {
    return '現在の素材に対する、現行版の完了済み区間解析が必要です。';
  }
  const media = analysis.media;
  const rate = media?.video?.frameRate;
  if (!finite(media?.duration) || media.duration <= 0 || !object(media.audio) || typeof media.audio.present !== 'boolean' || !Array.isArray(media.audio.streams) ||
      !finite(rate?.value) || !finite(rate.numerator) || !finite(rate.denominator) || rate.numerator <= 0 || rate.denominator <= 0 ||
      Math.abs(rate.numerator / rate.denominator - rate.value) > 1e-6) return '解析メタデータの形式が不正です。';
  if (Math.abs(rate.value - fps) > 1e-6) return '素材とタイムラインの fps が異なるため、境界を変更しません。';
  if (scene.source.out > media.duration + 0.0001) return 'シーンの素材範囲が解析済みの素材尺を超えています。';
  if (mode === 'silence' && (!media.audio.present || media.audio.streams.length !== 1)) return '無音案は音声ストリームが1本の素材だけが対象です。';
  const settings = { sceneChanges: { threshold: 10 }, black: { minDuration: 0.2, pixelThreshold: 0.1, pictureRatio: 0.98 }, silence: { noiseDb: -40, minDuration: 0.3 } };
  for (const [key, expected] of Object.entries(settings)) {
    const scan = analysis.intervals?.[key];
    if (!object(scan) || !Array.isArray(scan.items) || Object.entries(expected).some(([field, value]) => scan.settings?.[field] !== value)) return '区間解析データの形式が不正です。';
    if (key === 'silence' && scan.audioStream !== 0) return '音声解析のストリームが不正です。';
    if (key === 'silence' && scan.status === 'not-applicable' && !media.audio.present && !scan.items.length && scan.coverage === null) continue;
    const coverage = scan.coverage;
    if (scan.status !== 'complete' || !finite(coverage?.start) || !finite(coverage?.end) || coverage.start < 0 || coverage.end <= coverage.start || coverage.end > media.duration + 0.0001) {
      return '完了した有効な解析範囲が必要です。';
    }
    let previous = coverage.start;
    for (const item of scan.items) {
      if (!object(item)) return '区間解析の候補が不正です。';
      if (key === 'sceneChanges') {
        if (!finite(item.time) || item.time < previous || item.time > coverage.end + 0.0001 || !finite(item.score) || item.score < 0 || item.score > 100) return 'ショット境界の時刻が不正です。';
        previous = item.time;
      } else {
        if (![item.start, item.end, item.duration].every(finite) || item.start < previous - 0.0001 || item.start < 0 || item.end <= item.start ||
            item.end > coverage.end + 0.0001 || Math.abs(item.end - item.start - item.duration) > 0.0001) return '区間候補の時刻が不正です。';
        previous = item.end;
      }
    }
  }
  const coverage = analysis.intervals[mode].coverage;
  if (!coverage || coverage.start > scene.source.in + 0.0001 || coverage.end < scene.source.out - 0.0001) return 'シーン全体がこの区間解析の確認範囲に含まれていません。';
  return null;
};

export function buildEvidenceEditPlan(input = {}) {
  if (!object(input)) fail('編集案の入力が不正です');
  const { timeline, analyses, mode = 'black', id = randomUUID(), createdAt = new Date().toISOString() } = input;
  validateTimeline(timeline);
  if (!['black', 'silence'].includes(mode) || !Array.isArray(analyses) || !text(id) || !text(createdAt) || !Number.isFinite(Date.parse(createdAt))) fail('編集案の入力が不正です');
  const plan = { version: 1, id, createdAt, kind: 'edge-trim', mode, baseRevision: timeline.revision ?? 0, baseDigest: timelineDigest(timeline),
    beforeDuration: sumDuration(timeline), afterDuration: sumDuration(timeline), changes: [], skipped: [],
    warnings: [mode === 'black' ? '黒画面の実測値だけを根拠にしています。発話・音楽・演出上の意図は判定していません。' : '先頭の音声ストリームの音量だけを根拠にしています。映像の内容や演出上必要な間は判定していません。',
      '区間の境界に0.1秒以上を残し、フレーム単位で控えめに短縮します。途中の区間は変更しません。'],
    verification: { basis: 'measured-intervals', semantics: 'not-run' } };
  const allSkip = globalSkip(timeline);
  for (let index = 0; index < timeline.scenes.length; index++) {
    const scene = timeline.scenes[index];
    const skip = (reason) => plan.skipped.push({ sceneId: scene.id, reason });
    const unsupported = allSkip || sceneSkip(timeline, index, mode);
    if (unsupported) { skip(unsupported); continue; }
    const analysis = analyses.filter((item) => object(item) && item.asset === scene.source.asset)
      .sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')) || String(b.id ?? '').localeCompare(String(a.id ?? '')))[0];
    const invalid = analysisReason(analysis, scene, timeline.fps, mode);
    if (invalid) { skip(invalid); continue; }
    const items = analysis.intervals[mode].items;
    const head = items.find((item) => item.start <= scene.source.in + 1e-8 && item.end > scene.source.in);
    const tail = items.find((item) => item.start < scene.source.out && item.end >= scene.source.out - 1e-8);
    if ((head && head.end >= scene.source.out) || (tail && tail.start <= scene.source.in)) { skip('シーン全体が候補区間に含まれるため、自動で短縮しません。'); continue; }
    let start = scene.source.in;
    let end = scene.source.out;
    const evidence = [];
    if (head) {
      start = Math.max(start, Math.floor((head.end - 0.1) * timeline.fps + 1e-8) / timeline.fps);
      if (start > scene.source.in) evidence.push({ kind: mode, side: 'head', start: head.start, end: head.end });
    }
    if (tail) {
      end = Math.min(end, Math.ceil((tail.start + 0.1) * timeline.fps - 1e-8) / timeline.fps);
      if (end < scene.source.out) evidence.push({ kind: mode, side: 'tail', start: tail.start, end: tail.end });
    }
    const duration = round(end - start);
    const removedDuration = round(scene.duration - duration);
    if (duration < 0.2 || removedDuration < 0.2 || !evidence.length) { skip('余白と最低尺を保つと、0.2秒以上短縮できる端の区間がありません。'); continue; }
    const changeId = createHash('sha256').update(JSON.stringify([id, scene.id])).digest('hex').slice(0, 24);
    plan.changes.push({ id: changeId, sceneId: scene.id, sceneName: String(scene.name || scene.id), asset: scene.source.asset, analysisId: analysis.id,
      before: { in: scene.source.in, out: scene.source.out, duration: scene.duration }, after: { in: start === scene.source.in ? start : round(start), out: end === scene.source.out ? end : round(end), duration }, removedDuration, evidence,
      reason: `${mode === 'black' ? '黒画面' : '無音'}の実測区間がシーンの${evidence.map((item) => item.side === 'head' ? '先頭' : '末尾').join('と')}に接しています。境界に余白を残す短縮案です。` });
  }
  plan.afterDuration = round(plan.beforeDuration - plan.changes.reduce((sum, change) => sum + change.removedDuration, 0));
  return plan;
}

export function applyEvidenceEditPlan(input = {}) {
  if (!object(input)) fail('編集案の適用入力が不正です');
  const { timeline, plan, selectedChangeIds } = input;
  validateTimeline(timeline);
  if (!object(plan) || plan.version !== 1 || plan.kind !== 'edge-trim' || !['black', 'silence'].includes(plan.mode) || !Array.isArray(plan.changes)) fail('編集案が不正です');
  if (plan.baseRevision !== (timeline.revision ?? 0) || plan.baseDigest !== timelineDigest(timeline)) fail('タイムラインが変更されています。編集案を作り直してください。', 409);
  if (!Array.isArray(selectedChangeIds) || !selectedChangeIds.length || selectedChangeIds.some((id) => !text(id)) || new Set(selectedChangeIds).size !== selectedChangeIds.length) fail('採用する変更IDを重複なく選んでください');
  const changes = new Map();
  const scenes = new Set();
  for (const change of plan.changes) {
    if (!object(change) || !text(change.id) || changes.has(change.id) || !text(change.sceneId) || scenes.has(change.sceneId)) fail('編集案に重複または不正な変更があります');
    changes.set(change.id, change); scenes.add(change.sceneId);
  }
  if (selectedChangeIds.some((id) => !changes.has(id))) fail('選択した変更が編集案に存在しません');
  if (globalSkip(timeline)) fail('現在のタイムラインには短縮を適用できません');
  const result = structuredClone(timeline);
  for (const id of selectedChangeIds) {
    const change = changes.get(id);
    const index = timeline.scenes.findIndex((scene) => scene.id === change.sceneId);
    const original = timeline.scenes[index];
    const after = change.after;
    if (!original || sceneSkip(timeline, index, plan.mode) || change.asset !== original.source.asset ||
        change.before?.in !== original.source.in || change.before?.out !== original.source.out || change.before?.duration !== original.duration ||
        !object(after) || ![after.in, after.out, after.duration].every(finite) || after.in < original.source.in || after.out > original.source.out ||
        after.duration < 0.2 || after.duration > 120 || after.out <= after.in || Math.abs(after.out - after.in - after.duration) > 1e-6 ||
        original.duration - after.duration < 0.2 - 1e-8) fail('変更内容の素材範囲・尺が不正です');
    for (const [key, originalValue] of [['in', original.source.in], ['out', original.source.out]]) {
      if (after[key] !== originalValue && Math.abs(after[key] * timeline.fps - Math.round(after[key] * timeline.fps)) > 1e-6) fail('トリム境界はフレーム単位で指定してください');
    }
    const target = result.scenes[index];
    target.source.in = after.in; target.source.out = after.out;
    target.sourceDuration = after.duration; target.duration = after.duration; target.lengthStrategy = 'trim';
  }
  result.duration = sumDuration(result);
  return result;
}
