import path from 'node:path';
import { realpath, stat } from 'node:fs/promises';

const FPS = new Set([24, 25, 30, 50, 60]);
const VIDEO = new Set(['.mp4', '.mov', '.m4v', '.webm']);
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const fail = (message) => { throw Object.assign(new Error(message), { statusCode: 422 }); };
const frameValue = (seconds, fps, label) => {
  const value = seconds * fps;
  if (!finite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER || !Number.isSafeInteger(Math.round(value))) {
    fail(`${label}: フレーム数が安全に扱える整数の範囲を超えています`);
  }
  return value;
};
const inside = (root, file) => file !== root && file.startsWith(`${root}${path.sep}`);
const active = (value) => Array.isArray(value)
  ? value.some(active)
  : object(value) ? value.enabled !== false && Object.keys(value).length > 0 : Boolean(value);

/** Compile a reviewable assembly plan; this function never connects to Resolve. */
export async function buildResolveEditPackage(input = {}) {
  if (!object(input)) fail('編集パッケージの入力はオブジェクトが必要です');
  const { timeline, projectDir, projectName } = input;
  if (!object(timeline) || timeline.version !== 2 || !Array.isArray(timeline.scenes) || !timeline.scenes.length || timeline.scenes.length > 128) {
    fail('timeline は version=2、1〜128 件の scenes を持つ必要があります');
  }
  if (typeof projectDir !== 'string' || !projectDir) fail('projectDir が必要です');
  if (!finite(timeline.fps) || timeline.fps <= 0) fail('timeline.fps は正の数値が必要です');
  if (timeline.revision !== undefined && (!Number.isSafeInteger(timeline.revision) || timeline.revision < 0)) fail('timeline.revision は 0 以上の安全な整数が必要です');
  if (timeline.duration !== undefined) {
    if (!finite(timeline.duration) || timeline.duration < 0) fail('timeline.duration は 0 以上の数値が必要です');
    frameValue(timeline.duration, timeline.fps, 'timeline.duration');
  }
  if (!object(timeline.canvas) || !['width', 'height'].every((key) => Number.isInteger(timeline.canvas[key]) && timeline.canvas[key] > 0)) {
    fail('canvas.width/height は正の整数が必要です');
  }
  if (timeline.canvas.background !== undefined && typeof timeline.canvas.background !== 'string') fail('canvas.background は文字列が必要です');
  for (const key of ['tracks', 'markers']) {
    if (timeline[key] !== undefined && !Array.isArray(timeline[key])) fail(`${key} は配列が必要です`);
  }
  let root;
  try {
    root = await realpath(projectDir);
    if (!(await stat(root)).isDirectory()) fail('projectDir はディレクトリが必要です');
  } catch { fail('projectDir が存在するディレクトリではありません'); }
  const blockers = [];
  const warnings = [];
  const add = (list, code, message, sceneId) => list.push({ ...(sceneId ? { sceneId } : {}), code, message });
  const block = (code, message, sceneId) => add(blockers, code, message, sceneId);
  const warn = (code, message, sceneId) => add(warnings, code, message, sceneId);
  if (!FPS.has(timeline.fps)) block('unsupported-fps', '対応 fps は整数の 24 / 25 / 30 / 50 / 60 です');
  if (timeline.canvas.background && !['#000000', '#000', 'black'].includes(timeline.canvas.background.toLowerCase())) {
    block('canvas-background', '黒以外のキャンバス背景色は未対応です');
  }
  for (const track of timeline.tracks ?? []) {
    if (!object(track)) fail('tracks の各要素はオブジェクトが必要です');
    if (['hidden', 'muted', 'solo', 'locked'].some((key) => track[key] === true)) {
      block('track-state', `トラック ${track.name || track.id || ''} の非表示・ミュート・ソロ・ロックは未対応です`);
    }
    if (active(track.clips)) block('track-clips', '独立トラック上のクリップは未対応です');
  }
  for (const key of ['titles', 'captions', 'subtitles', 'overlays', 'effects', 'audio', 'music']) {
    if (active(timeline[key])) block('timeline-feature', `タイムラインの ${key} は未対応です`);
  }
  if (timeline.markers?.length) warn('markers-not-imported', 'マーカーはスナップショットに保存されますが Resolve には取り込みません');
  const clips = [];
  const sceneIds = new Set();
  let seconds = 0;
  let totalFrames = 0;
  for (const scene of timeline.scenes) {
    if (!object(scene) || typeof scene.id !== 'string' || !scene.id || sceneIds.has(scene.id)) fail('scene.id は重複しない文字列が必要です');
    sceneIds.add(scene.id);
    if (!finite(scene.duration) || scene.duration <= 0) fail(`${scene.id}: duration は正の数値が必要です`);
    if (!object(scene.source) || !finite(scene.source.in) || !finite(scene.source.out) || scene.source.in < 0 || scene.source.out <= scene.source.in) {
      fail(`${scene.id}: source.in/out は 0 以上の有効な区間が必要です`);
    }
    const frameValues = [scene.source.in, scene.source.out, scene.duration].map((value) => frameValue(value, timeline.fps, scene.id));
    for (const key of ['transform', 'crop', 'audio', 'video', 'transition']) {
      if (scene[key] !== undefined && !object(scene[key])) fail(`${scene.id}: ${key} はオブジェクトが必要です`);
    }
    const sourceDuration = scene.source.out - scene.source.in;
    if ((scene.speed !== undefined && scene.speed !== 1) || Math.abs(sourceDuration - scene.duration) > 1e-6) {
      block('retime', '速度変更・静止延長・素材区間と異なる尺は未対応です', scene.id);
    }
    const defaults = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 };
    if (Object.entries(scene.transform ?? {}).some(([key, value]) => !(key in defaults) || value !== defaults[key])) {
      block('transform', '位置・拡大縮小・回転・不透明度の変更は未対応です', scene.id);
    }
    if (Object.entries(scene.crop ?? {}).some(([key, value]) => !['l', 'r', 't', 'b'].includes(key) || value !== 0)) {
      block('crop', 'クロップは未対応です', scene.id);
    }
    if (scene.transition?.type && scene.transition.type !== 'cut') block('transition', 'カット以外のトランジションは未対応です', scene.id);
    const audio = scene.audio ?? {};
    if (audio.asset || Object.values(audio.stems ?? {}).some(Boolean) || audio.detached || ['volume', 'pan', 'fadeIn', 'fadeOut'].some((key) => audio[key] !== undefined && audio[key] !== (key === 'volume' ? 1 : 0))) {
      block('audio-processing', '外部音声・ステム・音量・パン・フェードの加工は未対応です', scene.id);
    }
    if (scene.video?.enabled === false || scene.video?.stabilized || (scene.video?.blendMode && scene.video.blendMode !== 'normal')) {
      block('video-processing', '動画の無効化・手ぶれ補正・合成モードは未対応です', scene.id);
    }
    for (const key of ['titles', 'captions', 'subtitles', 'overlays', 'effects', 'keyframes', 'color']) {
      if (active(scene[key])) block('scene-feature', `シーンの ${key} は未対応です`, scene.id);
    }
    let sourcePath = null;
    const asset = scene.source.asset;
    if (typeof asset !== 'string' || !asset.trim()) block('missing-asset', '動画素材のパスが設定されていません', scene.id);
    else {
      const candidate = path.resolve(root, asset);
      if (!inside(root, candidate)) block('asset-outside-project', '素材は対象プロジェクト内に配置してください', scene.id);
      else if (!VIDEO.has(path.extname(candidate).toLowerCase())) block('unsupported-media', '対応動画形式は mp4 / mov / m4v / webm です', scene.id);
      else {
        try {
          const resolved = await realpath(candidate);
          if (!inside(root, resolved)) block('asset-outside-project', '素材のシンボリックリンクがプロジェクト外を参照しています', scene.id);
          else if (!VIDEO.has(path.extname(resolved).toLowerCase())) block('unsupported-media', '素材リンク先が対応動画形式ではありません', scene.id);
          else {
            const info = await stat(resolved);
            if (!info.isFile() || info.size === 0) block('invalid-asset', '素材が空または通常ファイルではありません', scene.id);
            else sourcePath = resolved;
          }
        } catch { block('missing-asset', '動画素材が存在しないか読み取れません', scene.id); }
      }
    }
    const recordFrame = totalFrames;
    seconds += scene.duration;
    totalFrames = Math.round(frameValue(seconds, timeline.fps, '累積編集尺'));
    const durationFrames = totalFrames - recordFrame;
    if (durationFrames < 1) block('subframe-duration', 'シーンの尺が 1 フレーム未満です', scene.id);
    if (frameValues.some((value) => Math.abs(value - Math.round(value)) > 1e-6)) {
      warn('frame-rounding', '素材区間または尺に端数フレームがあります。編集境界を累積時間から丸めます', scene.id);
    }
    const sourceInFrame = Math.round(scene.source.in * timeline.fps);
    const sourceOutFrame = Math.round(scene.source.out * timeline.fps);
    if (sourceOutFrame - sourceInFrame !== durationFrames) {
      block('source-frame-alignment', '素材区間と配置尺を丸めた結果、フレーム数が一致しません。素材区間または編集尺をフレーム単位で調整してください', scene.id);
    }
    clips.push({ sceneId: scene.id, name: String(scene.name || scene.id), path: sourcePath, sourceInSeconds: sourceInFrame / timeline.fps, sourceOutSeconds: sourceOutFrame / timeline.fps, recordFrame, durationFrames, muted: audio.muted === true || audio.enabled === false });
  }
  if (timeline.duration !== undefined && (!finite(timeline.duration) || Math.abs(timeline.duration - seconds) > 1e-6)) {
    warn('timeline-duration', '保存された全体尺とシーン合計尺が異なります。シーン合計を使用します');
  }
  warn('live-unverified', 'Resolve での実機取り込み・映像と音声の一致は未検証です');
  warn('media-unprobed', 'ここではファイルの存在・拡張子・サイズを検査します。動画としての読み込み可否、実際の fps・解像度・長さは Resolve 取り込み時に確認します');
  const manifest = {
    schemaVersion: 1, kind: 'higsgen-resolve-assembly', name: String(projectName || timeline.project || 'HigsGen assembly'),
    revision: timeline.revision ?? 0, fps: timeline.fps,
    canvas: { width: timeline.canvas.width, height: timeline.canvas.height }, totalFrames, clips, blockers, warnings,
    sourceTimeline: structuredClone(timeline),
  };
  const lines = ['# Resolve 編集アセンブリ', '', `作品: ${manifest.name}`, `リビジョン: ${manifest.revision}`, `シーン: ${clips.length} / ${manifest.fps} fps / ${totalFrames} フレーム`, '', blockers.length ? `取り込み不可: ${blockers.length} 件の問題を解消してください。` : '基本カットの取り込み計画を作成しました。実機検証は未実施です。', '', '## クリップ', '', ...clips.map((clip) => `- ${clip.sceneId}: ${clip.recordFrame} → ${clip.recordFrame + clip.durationFrames} フレーム / 素材 ${clip.sourceInSeconds}–${clip.sourceOutSeconds} 秒 / ${clip.path || '素材なし'}`), '', '## 問題', '', ...(blockers.length ? blockers.map((item) => `- ${item.sceneId ? `${item.sceneId}: ` : ''}${item.message} (${item.code})`) : ['なし']), '', '## 確認事項', '', ...warnings.map((item) => `- ${item.sceneId ? `${item.sceneId}: ` : ''}${item.message} (${item.code})`), '', '元の編集データ全体は manifest.sourceTimeline に保存されています。', ''];
  return { manifest, report: lines.join('\n') };
}
