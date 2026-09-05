export const VISUAL_PLANNING_MODES = ['auto', 'storyboard', 'higgsfield-blender'];

export const HIGGSFIELD_BLENDER_FEATURE = Object.freeze({
  id: 'higgsfield-blender',
  name: 'Higgsfield for Blender',
  bridgeName: 'Higgsfield Bridge',
  bridgeUrl: 'https://bridge.higgsfield.ai/mcp',
  officialUrl: 'https://higgsfield.ai/plugins/blender',
});

const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const clamp = (value, min, max) => Math.max(min, Math.min(max, finite(value, min)));
const text = (value, limit = 4000) => String(value ?? '').trim().slice(0, limit);
const list = (value, limit = 16) => Array.isArray(value) ? value.map((item) => text(item, 240)).filter(Boolean).slice(0, limit) : [];
const vector = (value, fallback) => Array.isArray(value) && value.length === 3
  ? value.map((item, index) => finite(item, fallback[index]))
  : [...fallback];

const STRONG_BLENDER_SIGNALS = [
  ['explicit-blender', /\bblender\b|Higgsfield\s+for\s+Blender/i, 5],
  ['3d-blockout', /\b3d\b|3D|三次元|立体|ブロックアウト|blockout|previs|プリビズ|プレビズ/i, 3],
  ['spatial-staging', /空間|位置関係|導線|セット|建築|室内|俯瞰|blocking|ブロッキング|scene\s*builder/i, 2],
  ['camera-path', /dolly|orbit|crane|tracking|camera\s*path|カメラ軌道|ドリー|オービット|クレーン|トラッキング/i, 2],
];

const STORYBOARD_SIGNALS = [
  ['graphic-design', /タイポグラフィ|モーショングラフィックス|インフォグラフィック|文字主体|抽象表現/i, -4],
  ['drawn-2d', /手描き|2Dアニメ|セルアニメ|漫画|コミック|絵本/i, -3],
  ['performance-detail', /口パク|リップシンク|歌唱|振付|表情芝居|顔の演技/i, -3],
];

const fallbackReasons = (context) => [
  context.musicVideo === true ? '歌唱MVは口形・振付・音楽境界の画面確認が必要です' : '',
  context.marketingCampaignId || context.requiresStoryboardStartImage
    ? 'Marketing案件は動画生成時に承認済みの開始フレームが必要です'
    : '',
].filter(Boolean);

export const resolveVisualPlanning = (input = {}, context = {}) => {
  const suppliedMode = input.mode ?? context.visualPlanningMode;
  const legacyCompatible = suppliedMode == null;
  const requestedMode = VISUAL_PLANNING_MODES.includes(String(suppliedMode))
    ? String(suppliedMode)
    : legacyCompatible ? 'storyboard' : 'auto';
  const blockers = fallbackReasons(context);
  const signals = [];
  const source = [context.request, context.story, context.style, context.productionMode].filter(Boolean).join('\n');

  if (legacyCompatible) {
    return {
      version: 1,
      requestedMode: 'storyboard',
      resolvedMode: 'storyboard',
      feature: null,
      score: 0,
      signals: ['legacy-project'],
      fallbackApplied: false,
      reason: '既存プロジェクトの互換性を維持するため従来の絵コンテを使用します',
      legacyCompatible: true,
    };
  }

  if (requestedMode === 'storyboard') {
    return {
      version: 1,
      requestedMode,
      resolvedMode: 'storyboard',
      feature: null,
      score: 0,
      signals: ['manual-storyboard'],
      fallbackApplied: false,
      reason: 'ユーザーが従来の絵コンテを指定しました',
      legacyCompatible: false,
    };
  }

  if (blockers.length) {
    return {
      version: 1,
      requestedMode,
      resolvedMode: 'storyboard',
      feature: null,
      score: 0,
      signals: ['safety-fallback'],
      fallbackApplied: requestedMode !== 'storyboard',
      reason: blockers.join(' / '),
      legacyCompatible: false,
    };
  }

  if (requestedMode === 'higgsfield-blender') {
    return {
      version: 1,
      requestedMode,
      resolvedMode: 'higgsfield-blender',
      feature: HIGGSFIELD_BLENDER_FEATURE,
      score: 100,
      signals: ['manual-higgsfield-blender'],
      fallbackApplied: false,
      reason: 'ユーザーがHiggsfield for Blenderを指定しました',
      legacyCompatible: false,
    };
  }

  let score = 0;
  for (const [name, pattern, weight] of [...STRONG_BLENDER_SIGNALS, ...STORYBOARD_SIGNALS]) {
    if (!pattern.test(source)) continue;
    score += weight;
    signals.push(name);
  }
  if (String(context.style) === '3d') {
    score += 2;
    signals.push('3d-style');
  }
  if (String(context.productionMode) === 'cinema-production') {
    score += 1;
    signals.push('cinema-production');
  }
  const resolvedMode = score >= 3 ? 'higgsfield-blender' : 'storyboard';
  return {
    version: 1,
    requestedMode,
    resolvedMode,
    feature: resolvedMode === 'higgsfield-blender' ? HIGGSFIELD_BLENDER_FEATURE : null,
    score,
    signals,
    fallbackApplied: resolvedMode === 'storyboard',
    reason: resolvedMode === 'higgsfield-blender'
      ? '3D空間・カメラ軌道・ブロッキングを編集可能なシーンで確認できる案件です'
      : '画面デザインや演技の確認には従来の絵コンテが適しています',
    legacyCompatible: false,
  };
};

const safePreviewPath = (value, extensions) => {
  const candidate = text(value, 500).replaceAll('\\', '/').replace(/^\.\//, '');
  if (!candidate.startsWith('assets/blender-previs/') || candidate.includes('../')) return null;
  return extensions.some((extension) => candidate.toLowerCase().endsWith(extension)) ? candidate : null;
};

const normalizeCamera = (input = {}) => ({
  body: text(input.body, 100) || 'cinema-digital',
  shotSize: text(input.shotSize, 20) || 'MS',
  focalLength: clamp(input.focalLength ?? 35, 12, 300),
  aperture: clamp(input.aperture ?? 2.8, 1.2, 22),
  movement: text(input.movement, 80) || 'locked',
  motionIntensity: clamp(input.motionIntensity ?? 25, 0, 100),
  position: vector(input.position, [0, -8, 2]),
  rotation: vector(input.rotation, [0, 0, 0]),
  rotationUnit: ['degrees', 'radians'].includes(String(input.rotationUnit)) ? String(input.rotationUnit) : 'degrees',
  target: vector(input.target, [0, 0, 1.5]),
  keyframes: (Array.isArray(input.keyframes) ? input.keyframes : []).slice(0, 64).map((keyframe, index) => ({
    frame: Math.max(1, Math.round(finite(keyframe.frame, index + 1))),
    position: vector(keyframe.position, [0, -8, 2]),
    rotation: vector(keyframe.rotation, [0, 0, 0]),
    focalLength: clamp(keyframe.focalLength ?? input.focalLength ?? 35, 12, 300),
  })).sort((left, right) => left.frame - right.frame),
});

export const normalizeBlenderPlan = (input = {}, context = {}) => {
  const targetDuration = Math.max(1, finite(input.targetDuration, context.targetDuration ?? 30));
  const scenes = (Array.isArray(input.scenes) ? input.scenes : []).slice(0, 128).map((scene, index) => ({
    id: text(scene.id, 100) || `scene-${String(index + 1).padStart(2, '0')}`,
    order: index,
    name: text(scene.name, 200) || `Scene ${index + 1}`,
    duration: Math.max(0.2, finite(scene.duration, 5)),
    setPrompt: text(scene.setPrompt),
    blockingPrompt: text(scene.blockingPrompt),
    lighting: text(scene.lighting, 1000),
    dialogue: text(scene.dialogue, 2000),
    transition: text(scene.transition, 40) || 'cut',
    cast: list(scene.cast, 8),
    props: list(scene.props, 16),
    sceneScaleMeters: Math.max(0.1, finite(scene.sceneScaleMeters, 10)),
    camera: normalizeCamera(scene.camera),
    videoPrompt: text(scene.videoPrompt),
    preview: {
      image: safePreviewPath(scene.preview?.image, ['.png', '.jpg', '.jpeg', '.webp']),
      playblast: safePreviewPath(scene.preview?.playblast, ['.mp4', '.mov', '.webm']),
    },
  }));
  return {
    version: 1,
    feature: HIGGSFIELD_BLENDER_FEATURE,
    bridge: {
      name: HIGGSFIELD_BLENDER_FEATURE.bridgeName,
      url: text(input.bridge?.url, 500) || HIGGSFIELD_BLENDER_FEATURE.bridgeUrl,
    },
    title: text(input.title, 300) || text(context.title, 300),
    targetDuration,
    aspectRatio: text(input.aspectRatio, 20) || text(context.aspectRatio, 20) || '16:9',
    fps: Math.round(clamp(input.fps ?? 24, 1, 120)),
    blendFile: safePreviewPath(input.blendFile, ['.blend']),
    scenes,
    notes: text(input.notes),
  };
};

export const validateBlenderPlan = (input, context = {}) => {
  const plan = normalizeBlenderPlan(input, context);
  const errors = [];
  if (!plan.scenes.length) errors.push('Blenderプレビズにシーンがありません');
  const duration = plan.scenes.reduce((total, scene) => total + scene.duration, 0);
  if (Math.abs(duration - plan.targetDuration) > 0.25) {
    errors.push(`シーン合計 ${duration.toFixed(1)}秒が目標 ${plan.targetDuration.toFixed(1)}秒と一致しません`);
  }
  if (!plan.blendFile) errors.push('プロジェクト内の.blendファイルがありません');
  const sceneIds = new Set();
  for (const scene of plan.scenes) {
    if (sceneIds.has(scene.id)) errors.push(`${scene.id}: シーンIDが重複しています`);
    sceneIds.add(scene.id);
    if (!scene.setPrompt) errors.push(`${scene.id}: セット指示がありません`);
    if (!scene.blockingPrompt) errors.push(`${scene.id}: ブロッキング指示がありません`);
    if (!scene.preview.image && !scene.preview.playblast) errors.push(`${scene.id}: 承認用のviewport画像またはplayblastがありません`);
    if (new Set(scene.camera.keyframes.map((keyframe) => keyframe.frame)).size !== scene.camera.keyframes.length) {
      errors.push(`${scene.id}: カメラキーフレーム番号が重複しています`);
    }
  }
  return { ok: errors.length === 0, errors, plan, duration };
};

const vectorLabel = (value) => value.map((item) => Number(item).toFixed(2)).join(', ');

export const blenderCameraDirective = (scene) => {
  if (!scene) return '';
  const camera = normalizeCamera(scene.camera);
  const keyframes = camera.keyframes.length
    ? `camera keyframes: ${camera.keyframes.map((item) => `f${item.frame} pos-m(${vectorLabel(item.position)}) rot-${camera.rotationUnit}(${vectorLabel(item.rotation)}) ${item.focalLength}mm`).join(' -> ')}`
    : '';
  return [
    'Higgsfield for Blender previs lock',
    `editable scene scale ${Math.max(0.1, finite(scene.sceneScaleMeters, 10))}m`,
    `camera position meters (${vectorLabel(camera.position)}), rotation XYZ ${camera.rotationUnit} (${vectorLabel(camera.rotation)}), target meters (${vectorLabel(camera.target)})`,
    `${camera.focalLength}mm at f/${camera.aperture}, ${camera.movement}, motion intensity ${camera.motionIntensity}/100`,
    keyframes,
    scene.blockingPrompt ? `subject blocking: ${text(scene.blockingPrompt)}` : '',
    scene.setPrompt ? `set geometry: ${text(scene.setPrompt)}` : '',
    scene.lighting ? `lighting: ${text(scene.lighting, 1000)}` : '',
  ].filter(Boolean).join('. ');
};

export const blenderPlanToStoryboardMarkdown = (input, context = {}) => {
  const plan = normalizeBlenderPlan(input, context);
  const total = plan.scenes.reduce((sum, scene) => sum + scene.duration, 0);
  const cuts = plan.scenes.map((scene, index) => `## Cut ${String(index + 1).padStart(2, '0')}（${scene.id}）

| 項目 | 内容 |
|------|------|
| シーン / 場所 | ${scene.name} — ${scene.setPrompt.replaceAll('|', '\\|')} |
| 登場キャラ | ${scene.cast.join('、') || 'なし'} |
| カメラ | ${blenderCameraDirective(scene).replaceAll('|', '\\|')} |
| 芝居・アクション | ${scene.blockingPrompt.replaceAll('|', '\\|')} |
| セリフ / SE | ${scene.dialogue.replaceAll('|', '\\|')} |
| 秒数 | **${scene.duration}** |
| トランジション | ${scene.transition} |
| 画面メモ | Higgsfield for Blenderプレビズを正とする。${scene.preview.image || scene.preview.playblast || ''} |
`).join('\n');
  return `# Higgsfield for Blender プレビズ互換ショット表 — ${plan.title}

- 目標尺: ${plan.targetDuration} 秒 / カット合計: ${total} 秒
- アスペクト比: ${plan.aspectRatio}
- 正本: \`blender-plan.json\` / \`${plan.blendFile ?? 'assets/blender-previs/<project>.blend'}\`
- 互換性: 既存のPhase 4・生成・編集処理へ渡すため自動生成された表です。従来の画像絵コンテではありません。

${cuts}`;
};

export const blenderPlanToTimeline = (input, { slug = '', aspectRatio = '16:9' } = {}) => {
  const plan = normalizeBlenderPlan(input, { aspectRatio });
  let cursor = 0;
  const scenes = plan.scenes.map((scene, index) => {
    const start = cursor;
    cursor += scene.duration;
    return {
      id: scene.id,
      order: index,
      number: index + 1,
      name: scene.name,
      camera: blenderCameraDirective(scene),
      action: scene.blockingPrompt,
      dialogue: scene.dialogue,
      notes: `Higgsfield for Blender · ${scene.preview.image || scene.preview.playblast || 'preview pending'}`,
      transition: { type: scene.transition, duration: 0.35 },
      source: { asset: 'assets/clips/main.mp4', in: start, out: cursor },
      duration: scene.duration,
      sourceDuration: scene.duration,
      lengthStrategy: 'auto',
      transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 },
      crop: { l: 0, r: 0, t: 0, b: 0 },
      video: { enabled: true, stabilized: false, blendMode: 'normal' },
      audio: { enabled: true, detached: false, muted: false, volume: 1, pan: 0, fadeIn: 0, fadeOut: 0 },
      speed: 1,
      prompt: scene.videoPrompt || [scene.setPrompt, scene.blockingPrompt, scene.lighting].filter(Boolean).join('. '),
      references: { background: null, props: [], propAction: scene.props.join(', ') },
      takeId: null,
      approval: 'approved',
      blender: scene,
    };
  });
  return {
    version: 2,
    revision: 1,
    project: slug,
    fps: plan.fps,
    canvas: { width: 1920, height: 1080, aspect: plan.aspectRatio, background: '#000000' },
    settings: { magnetic: true, snapping: true, totalLock: false, zoom: 48 },
    scenes,
    markers: [],
    tracks: [
      { id: 'v1', type: 'video', name: 'Primary Storyline', locked: false, hidden: false },
      { id: 'a1', type: 'audio', name: 'Dialogue + Location', locked: false, muted: false, solo: false },
      { id: 'a2', type: 'audio', name: 'Music + SFX', locked: false, muted: false, solo: false },
    ],
    duration: cursor,
    visualPlanning: { mode: 'higgsfield-blender', feature: HIGGSFIELD_BLENDER_FEATURE.name, blendFile: plan.blendFile },
    updatedAt: new Date().toISOString(),
  };
};
