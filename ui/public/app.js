const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const esc = (value = '') => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const clone = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const round3 = (value) => Math.round(Number(value) * 1000) / 1000;
const clamp = (value, min, max) => Math.min(max, Math.max(min, Number(value)));
const uid = (prefix = 'id') => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const fileUrl = (slug, relative) => `/files/${encodeURIComponent(slug)}/${relative.split('/').map(encodeURIComponent).join('/')}`;

const state = {
  projects: [], project: null, timeline: null, engines: {}, cinemaCapabilities: {}, balance: null,
  mode: localStorage.getItem('higsgen-mode') || 'editor', browserTab: 'media', rightTab: 'inspector',
  selectedSceneId: null, selectedAsset: null, activeTool: 'select', previewKind: 'video',
  directorPhase: 0,
  undo: [], redo: [], dirty: false, saving: false, saveTimer: null, playhead: 0, pollTimer: null,
};

const api = async (url, options = {}) => {
  const response = await fetch(url, { headers: { 'Content-Type': 'application/json', 'X-HIGSGEN-CSRF': '1', ...(options.headers ?? {}) }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
};

const toast = (message, tone = 'info') => {
  const node = document.createElement('div');
  node.className = `toast ${tone}`;
  node.textContent = message;
  $('#toast-region').append(node);
  setTimeout(() => node.remove(), 3600);
};

const formatTime = (seconds, fps = 24) => {
  const safe = Math.max(0, Number(seconds) || 0);
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = Math.floor(safe % 60);
  const f = Math.floor((safe - Math.floor(safe)) * fps);
  return [h, m, s, f].map((value) => String(value).padStart(2, '0')).join(':');
};

const inlineMd = (text) => esc(text).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
const renderMd = (text = '') => {
  const lines = text.split('\n');
  const out = [];
  let inCode = false;
  for (const line of lines) {
    if (line.trim().startsWith('```')) { inCode = !inCode; out.push(inCode ? '<pre><code>' : '</code></pre>'); continue; }
    if (inCode) { out.push(`${esc(line)}\n`); continue; }
    if (/^###\s/.test(line)) out.push(`<h3>${inlineMd(line.slice(4))}</h3>`);
    else if (/^##\s/.test(line)) out.push(`<h2>${inlineMd(line.slice(3))}</h2>`);
    else if (/^#\s/.test(line)) out.push(`<h1>${inlineMd(line.slice(2))}</h1>`);
    else if (/^[-*]\s/.test(line)) out.push(`<div class="md-li">• ${inlineMd(line.slice(2))}</div>`);
    else if (/^>\s?/.test(line)) out.push(`<blockquote>${inlineMd(line.replace(/^>\s?/, ''))}</blockquote>`);
    else if (line.trim()) out.push(`<p>${inlineMd(line)}</p>`);
  }
  return out.join('');
};

const scenes = () => state.timeline?.scenes ?? [];
const selectedScene = () => scenes().find((scene) => scene.id === state.selectedSceneId) ?? null;
const timelineDuration = () => round3(scenes().reduce((sum, scene) => sum + Number(scene.duration || 0), 0));
const sceneStarts = () => {
  let cursor = 0;
  return scenes().map((scene) => { const start = cursor; cursor += Number(scene.duration || 0); return round3(start); });
};
const sourceDuration = (scene) => round3(Number(scene.source?.out ?? 0) - Number(scene.source?.in ?? 0));
const outputSpeed = (scene) => round3(sourceDuration(scene) / Number(scene.duration || 0.001));
const sceneAtTime = (time) => {
  const starts = sceneStarts();
  const index = scenes().findIndex((scene, i) => time >= starts[i] && time < starts[i] + scene.duration);
  return index >= 0 ? scenes()[index] : scenes().at(-1) ?? null;
};

const recalcTimeline = () => {
  if (!state.timeline) return;
  state.timeline.duration = timelineDuration();
  state.timeline.updatedAt = new Date().toISOString();
};

const setDirty = (value) => {
  state.dirty = value;
  renderTopStatus();
};

const commit = (label, mutate, { render = true } = {}) => {
  if (!state.timeline) return;
  state.undo.push({ label, timeline: clone(state.timeline) });
  if (state.undo.length > 80) state.undo.shift();
  state.redo = [];
  mutate(state.timeline);
  recalcTimeline();
  setDirty(true);
  scheduleSave();
  if (render) renderStudio();
};

const undo = () => {
  const previous = state.undo.pop();
  if (!previous) return;
  state.redo.push({ label: previous.label, timeline: clone(state.timeline) });
  state.timeline = previous.timeline;
  setDirty(true); scheduleSave(); renderStudio(); toast(`元に戻しました: ${previous.label}`);
};

const redo = () => {
  const next = state.redo.pop();
  if (!next) return;
  state.undo.push({ label: next.label, timeline: clone(state.timeline) });
  state.timeline = next.timeline;
  setDirty(true); scheduleSave(); renderStudio(); toast(`やり直しました: ${next.label}`);
};

const scheduleSave = () => {
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(saveTimeline, 500);
};

const saveTimeline = async () => {
  if (!state.project || !state.timeline || state.saving || !state.dirty) return;
  state.saving = true; renderTopStatus();
  try {
    const result = await api(`/api/projects/${state.project.slug}/timeline`, { method: 'POST', body: JSON.stringify({ timeline: state.timeline }) });
    state.timeline = result.timeline;
    setDirty(false);
  } catch (error) {
    toast(`保存失敗: ${error.message}`, 'error');
  } finally {
    state.saving = false; renderTopStatus();
  }
};

const renderTopStatus = () => {
  const text = state.saving ? '保存中…' : state.dirty ? '未保存の変更' : state.project?.rendering ? '書き出し中…' : '保存済み';
  $('#top-status').textContent = text;
  $('#top-status').className = `top-status ${state.dirty ? 'dirty' : ''}`;
  $('#btn-undo').disabled = state.undo.length === 0;
  $('#btn-redo').disabled = state.redo.length === 0;
};

const renderBalance = () => {
  const credits = state.balance?.credits;
  $('#balance').innerHTML = credits == null ? '残高 —' : `<strong>${Number(credits).toFixed(2)}</strong> cr`;
};

const setMode = (mode) => {
  state.mode = mode;
  localStorage.setItem('higsgen-mode', mode);
  document.body.className = `mode-${mode}`;
  $$('.mode-btn').forEach((button) => button.classList.toggle('active', button.dataset.mode === mode));
  $('#director-stage').hidden = mode !== 'director';
  renderStudio();
};

const mediaGroups = (project) => [
  ['完成', project.assets.out ?? [], 'out', 'video', 'video'],
  ['生成クリップ', project.assets.clips ?? [], 'assets/clips', 'video', 'video'],
  ['読み込み動画', project.assets.videos ?? [], 'assets/videos', 'video', 'video'],
  ['背景', project.assets.backgrounds ?? [], 'assets/backgrounds', 'image', 'background'],
  ['アイテム', project.assets.props ?? [], 'assets/props', 'image', 'prop'],
  ['フレーム', project.assets.frames ?? [], 'assets/frames', 'image', 'frame'],
  ['音声', project.assets.audio ?? [], 'assets/audio', 'audio', 'audio'],
];

const assetRecord = (project, relative, fallback = {}) => ({
  ...fallback,
  ...((project?.assets?.library ?? []).find((asset) => asset.path === relative) ?? {}),
  path: relative,
});

const projectHasAsset = (project, relative) => {
  if (!project || !relative) return false;
  if ((project.assets?.library ?? []).some((asset) => asset.path === relative)) return true;
  const groups = [
    ['assets/clips', project.assets?.clips], ['assets/videos', project.assets?.videos],
    ['assets/backgrounds', project.assets?.backgrounds], ['assets/props', project.assets?.props],
    ['assets/frames', project.assets?.frames], ['assets/audio', project.assets?.audio], ['out', project.assets?.out],
  ];
  return groups.some(([dir, files]) => (files ?? []).some((file) => `${dir}/${file}` === relative));
};

const videoAssets = (project = state.project) => mediaGroups(project ?? { assets: {} })
  .filter((group) => group[4] === 'video')
  .flatMap(([, files, dir]) => files.map((file) => assetRecord(project, `${dir}/${file}`, { name: file, kind: 'video' })));

const referenceAssets = (role, project = state.project) => {
  const group = mediaGroups(project ?? { assets: {} }).find((item) => item[4] === role);
  if (!group) return [];
  const [, files, dir] = group;
  return files.map((file) => assetRecord(project, `${dir}/${file}`, { name: file, kind: role }));
};

const openAsset = (item) => {
  state.selectedAsset = item;
  state.previewKind = item.kind;
  renderPreview();
};

const pickAssetFiles = (kind) => {
  if (!state.project) return;
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = kind === 'video' ? 'video/mp4,video/quicktime,video/x-m4v,video/webm' : 'image/png,image/jpeg,image/webp';
  input.addEventListener('change', async () => {
    const files = [...input.files];
    if (!files.length) return;
    toast(`${files.length}件の素材を読み込んでいます…`);
    let uploaded = 0;
    for (const file of files) {
      try {
        const response = await fetch(`/api/projects/${state.project.slug}/assets?kind=${encodeURIComponent(kind)}`, {
          method: 'POST',
          headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name), 'X-HIGSGEN-CSRF': '1' },
          body: file,
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
        uploaded += 1;
      } catch (error) {
        toast(`${file.name}: ${error.message}`, 'error');
      }
    }
    if (uploaded) {
      await loadProject(state.project.slug, { preserve: true });
      state.browserTab = 'media';
      renderBrowser();
      toast(`${uploaded}件の素材を追加しました`, 'success');
    }
  }, { once: true });
  input.click();
};

const assignAssetToScene = (asset) => {
  const scene = selectedScene();
  if (!scene) return toast('割り当て先のシーンを選択してください', 'error');
  const role = asset.role;
  const relative = asset.path;
  state.selectedAsset = null;
  commit(`シーン${scene.number}へ${asset.name}を割り当て`, (timeline) => {
    const target = timeline.scenes.find((item) => item.id === scene.id);
    target.references = { background: null, props: [], propAction: '', ...(target.references ?? {}) };
    if (role === 'background') target.references.background = relative;
    if (role === 'prop' && !target.references.props.includes(relative)) target.references.props.push(relative);
    if (role === 'video') {
      const available = Number(asset.duration) || Number(state.project.meta?.duration) || target.duration;
      const useDuration = Math.max(0.2, Math.min(available, target.duration));
      target.source = { asset: relative, in: 0, out: round3(useDuration) };
      target.sourceDuration = round3(useDuration);
      if (available < target.duration) target.duration = round3(useDuration);
      target.lengthStrategy = 'trim';
    }
  });
  toast(`${asset.name}をシーン${scene.number}へ割り当てました`, 'success');
};

const renderBrowser = () => {
  const body = $('#browser-body');
  const p = state.project;
  if (!p) { body.innerHTML = '<div class="empty">プロジェクトを作成してください</div>'; return; }
  let html = '';
  if (state.browserTab === 'media') {
    html = `<div class="asset-upload-bar"><strong>素材を追加</strong><div><button class="btn sm" data-upload="background">＋ 背景</button><button class="btn sm" data-upload="prop">＋ アイテム</button><button class="btn sm" data-upload="video">＋ 既存動画</button></div><small>画像・動画はプロジェクト内へコピーされます</small></div>` + mediaGroups(p).map(([title, files, dir, kind, role]) => files.length ? `
      <section class="browser-section"><h3>${title}<span>${files.length}</span></h3><div class="media-grid">
      ${files.map((file) => { const relative = `${dir}/${file}`; const asset = assetRecord(p, relative, { name: file }); return `<article class="media-card" tabindex="0" data-kind="${kind}" data-role="${role}" data-path="${esc(relative)}" data-src="${fileUrl(p.slug, relative)}" data-name="${esc(asset.name || file)}" data-duration="${asset.duration || ''}">
        <span class="media-thumb ${kind}">${kind === 'video' ? '▶' : kind === 'audio' ? '≋' : `<img src="${fileUrl(p.slug, relative)}" alt="">`}</span><span class="media-name">${esc(asset.name || file)}</span>
        ${['background', 'prop', 'video'].includes(role) ? `<button class="assign-asset" type="button">${role === 'background' ? '背景に設定' : role === 'prop' ? 'シーンで使う' : '動画を配置'}</button>` : ''}
      </article>`; }).join('')}</div></section>` : '').join('');
  } else if (state.browserTab === 'scenes') {
    html = `<div class="scene-list">${scenes().map((scene, i) => `<button class="scene-row ${scene.id === state.selectedSceneId ? 'active' : ''}" data-scene="${scene.id}">
      <span class="scene-index">${String(i + 1).padStart(2, '0')}</span><span class="scene-copy"><strong>${esc(scene.name)}</strong><small>${scene.duration.toFixed(1)}秒 · ${esc(scene.camera || 'カメラ未設定')}</small></span><span class="scene-state ${scene.approval || ''}">${scene.approval === 'approved' ? '✓' : '•'}</span>
    </button>`).join('')}</div>`;
  } else if (state.browserTab === 'characters') {
    const entries = Object.entries(p.approvals?.characters ?? {});
    html = entries.length ? entries.map(([name, item]) => `<button class="character-card" data-kind="image" data-src="${fileUrl(p.slug, item.image)}" data-name="${esc(name)}">
      <img src="${fileUrl(p.slug, item.image)}" alt="${esc(name)}"><span><strong>${esc(name)}</strong><small class="status ${item.status}">${item.status}</small></span></button>`).join('') : '<div class="empty">キャラクター未生成</div>';
  } else {
    html = `<div class="history-list">${(p.ledger ?? []).map((item) => `<button class="history-row" data-ledger="${esc(item.id || item.job_id || item.ts)}"><span>${item.tool === 'higgsfield' ? '⚡' : item.tool === 'codex' ? '◇' : '✦'}</span><span><strong>${esc(item.label || item.kind)}</strong><small>${esc(item.model || item.tool || '')} ${item.credits ? `· ${item.credits}cr` : ''}</small></span></button>`).join('') || '<div class="empty">履歴はありません</div>'}</div>`;
  }
  body.innerHTML = html;
  $$('[data-upload]', body).forEach((button) => button.addEventListener('click', () => pickAssetFiles(button.dataset.upload)));
  $$('.media-card, .character-card', body).forEach((card) => card.addEventListener('click', (event) => {
    if (event.target.closest('.assign-asset')) return;
    openAsset({ kind: card.dataset.kind, role: card.dataset.role, path: card.dataset.path, src: card.dataset.src, name: card.dataset.name, duration: Number(card.dataset.duration) || null });
  }));
  $$('.assign-asset', body).forEach((button) => button.addEventListener('click', (event) => assignAssetToScene(event.currentTarget.closest('.media-card').dataset)));
  $$('.scene-row', body).forEach((button) => button.addEventListener('click', () => selectScene(button.dataset.scene, true)));
  $$('.history-row', body).forEach((button) => button.addEventListener('click', () => {
    const item = (p.ledger ?? []).find((entry) => String(entry.id || entry.job_id || entry.ts) === button.dataset.ledger);
    if (item) showLedger(item);
  }));
};

const renderPreview = () => {
  const body = $('#preview-body');
  const p = state.project;
  if (!p) { body.innerHTML = '<div class="empty hero">新しい物語を始めましょう</div>'; return; }
  const scene = selectedScene();
  const defaultVideo = p.assets.out.at(-1) ? fileUrl(p.slug, `out/${p.assets.out.at(-1)}`) : p.assets.clips[0] ? fileUrl(p.slug, `assets/clips/${p.assets.clips[0]}`) : null;
  const item = state.selectedAsset;
  const refs = { background: null, props: [], propAction: '', ...(scene?.references ?? {}) };
  const sceneVideo = projectHasAsset(p, scene?.source?.asset) ? fileUrl(p.slug, scene.source.asset) : defaultVideo;
  const previewVideo = item?.kind === 'video' ? item.src : sceneVideo;
  const backgroundUrl = refs.background ? fileUrl(p.slug, refs.background) : null;
  const propNames = refs.props.map((relative) => assetRecord(p, relative, { name: relative.split('/').at(-1) }).name);
  if (item?.kind === 'image') {
    body.innerHTML = `<div class="canvas"><img src="${item.src}" alt="${esc(item.name)}"></div>`;
  } else if (item?.kind === 'audio') {
    body.innerHTML = `<div class="audio-preview"><div class="audio-disc">♪</div><strong>${esc(item.name)}</strong><audio controls src="${item.src}"></audio></div>`;
  } else if (item?.kind === 'document') {
    body.innerHTML = `<article class="document-preview">${renderMd(item.text)}</article>`;
  } else if (previewVideo) {
    const t = scene?.transform ?? { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 };
    body.innerHTML = `<div class="canvas ${body.dataset.overlay || ''}"><video id="preview-video" src="${previewVideo}" playsinline style="transform:translate(${t.x}%,${t.y}%) scale(${t.scale}) rotate(${t.rotation}deg);opacity:${t.opacity}"></video><div class="safe-overlay"></div><div class="grid-overlay"></div>${scene && (backgroundUrl || propNames.length) ? `<div class="scene-reference-dock">${backgroundUrl ? `<span><img src="${backgroundUrl}" alt="">背景</span>` : ''}${propNames.map((name) => `<span>◆ ${esc(name)}</span>`).join('')}</div>` : ''}</div>`;
    const video = $('#preview-video');
    video.muted = Boolean(scene?.audio?.muted);
    video.volume = clamp(scene?.audio?.volume ?? 1, 0, 1);
    video.addEventListener('loadedmetadata', () => { if (!item && scene) video.currentTime = sourceTimeFromTimeline(state.playhead); updateTransport(); });
    video.addEventListener('timeupdate', syncFromVideo);
    video.addEventListener('play', () => { $('#transport-play').textContent = '❚❚'; });
    video.addEventListener('pause', () => { $('#transport-play').textContent = '▶'; });
  } else if (backgroundUrl) {
    body.innerHTML = `<div class="canvas"><img src="${backgroundUrl}" alt="シーン背景"><div class="scene-reference-dock"><span>背景参照</span>${propNames.map((name) => `<span>◆ ${esc(name)}</span>`).join('')}</div></div>`;
  } else {
    body.innerHTML = '<div class="empty hero"><strong>プレビュー素材がありません</strong><span>ストーリーとキャラクターを準備し、動画を生成してください</span></div>';
  }
  $('#preview-title').textContent = scene ? `${scene.number}. ${scene.name}` : item?.name || 'プロジェクトビューア';
  updateTransport();
};

const updateTransport = () => {
  $('#timecode').textContent = formatTime(state.playhead, state.timeline?.fps || 24);
  $('#viewer-info').textContent = state.project ? `${state.timeline?.canvas?.aspect ?? state.project.meta?.aspect ?? ''} · ${state.timeline?.fps ?? 24}fps · ${timelineDuration().toFixed(1)}s` : '';
};

const sourceTimeFromTimeline = (timelineTime) => {
  const scene = sceneAtTime(timelineTime);
  if (!scene) return timelineTime;
  const starts = sceneStarts();
  const index = scenes().indexOf(scene);
  const within = timelineTime - starts[index];
  return scene.source.in + within * outputSpeed(scene);
};

const timelineTimeFromSource = (sourceTime) => {
  const starts = sceneStarts();
  const selectedIndex = scenes().findIndex((scene) => scene.id === state.selectedSceneId);
  const index = selectedIndex >= 0 ? selectedIndex : scenes().findIndex((scene) => sourceTime >= scene.source.in && sourceTime <= scene.source.out + 0.02);
  if (index < 0) return sourceTime;
  return starts[index] + (sourceTime - scenes()[index].source.in) / outputSpeed(scenes()[index]);
};

const seekTimeline = (time, play = false) => {
  state.playhead = clamp(time, 0, timelineDuration());
  const video = $('#preview-video');
  if (video) {
    video.currentTime = sourceTimeFromTimeline(state.playhead);
    if (play) video.play().catch(() => {});
  }
  updateTransport(); updatePlayhead();
};

const syncFromVideo = (event) => {
  state.playhead = timelineTimeFromSource(event.target.currentTime);
  const current = sceneAtTime(state.playhead);
  if (current && current.id !== state.selectedSceneId) {
    state.selectedSceneId = current.id;
    renderInspector();
  }
  updateTransport(); updatePlayhead();
};

const showLedger = (item) => {
  state.selectedAsset = { kind: 'document', name: item.label || '生成履歴', text: `# ${item.label || item.kind}\n\n- model: ${item.model || '—'}\n- credits: ${item.credits ?? '—'}\n- job_id: ${item.job_id || '—'}\n\n## Prompt\n\n\`\`\`\n${item.prompt || '（記録なし）'}\n\`\`\`` };
  renderPreview();
};

const selectScene = (id, seek = false) => {
  state.selectedSceneId = id;
  state.selectedAsset = null;
  const scene = selectedScene();
  if (seek && scene) seekTimeline(sceneStarts()[scenes().indexOf(scene)]);
  renderBrowser(); renderPreview(); renderRightDock(); renderTimeline();
};

const WORKFLOW_KEYS = ['brief', 'story', 'characters', 'storyboard'];
const WORKFLOW_LABELS = { brief: '企画', story: 'ストーリー', characters: 'キャラクター', storyboard: '絵コンテ' };
const STORYBOARD_MODE_LABELS = { text: '文字のみ', image: '画像のみ', both: '文字＋画像' };
const storyboardMode = (project) => project.storyboard?.mode || project.meta?.storyboardMode || 'text';

const workflowStageStatus = (project, key) => {
  const explicit = project.approvals?.stages?.[key]?.status;
  if (explicit) return explicit;
  if (key === 'brief' || key === 'story') return project.phases.find((phase) => phase.key === key)?.status === 'done' ? 'approved' : 'pending';
  if (key === 'characters') {
    const characters = Object.values(project.approvals?.characters ?? {});
    return characters.length > 0 && characters.every((character) => character.status === 'approved') ? 'approved' : 'pending';
  }
  return project.approvals?.storyboard?.status === 'approved' ? 'approved' : 'pending';
};

const workflowStageReady = (project, key) => {
  const phaseReady = project.phases.find((phase) => phase.key === key)?.status === 'done';
  if (!phaseReady) return false;
  if (key === 'characters') return Object.keys(project.approvals?.characters ?? {}).length > 0;
  if (key === 'storyboard') return storyboardMode(project) === 'text' || project.storyboard?.imageReady === true;
  return true;
};

const approvalReady = (project) => WORKFLOW_KEYS.every((key) => workflowStageStatus(project, key) === 'approved');
const EXECUTION_ACTIVE = new Set(['quoting', 'needs-approval', 'queued', 'generating', 'rendering']);
const EXECUTION_LABELS = {
  quoting: '実測見積り中', 'needs-approval': '予算超過の承認待ち', queued: '生成待ち', generating: 'ショット生成中', rendering: 'Phase 6 統合中', succeeded: '完成', failed: '失敗', cancelled: 'キャンセル',
};
const latestExecution = (project = state.project) => project?.cinema?.executions?.[0] ?? null;
const executionStageStatus = (project) => {
  const status = latestExecution(project)?.status;
  if (status === 'succeeded') return 'approved';
  if (['quoting', 'queued', 'generating', 'rendering'].includes(status)) return 'running';
  if (status === 'failed') return 'failed';
  if (status === 'cancelled') return 'pending';
  return approvalReady(project) ? 'pending' : 'blocked';
};

const executionProgress = (progress = {}) => progress.total > 0 ? Math.round((Number(progress.completed || 0) / progress.total) * 100) : 0;

const renderExecutionDetails = (execution) => {
  const output = execution.renderTask?.result?.localPath;
  const projectPrefix = `projects/${state.project?.slug}/`;
  const outputRelative = output?.startsWith(projectPrefix) ? output.slice(projectPrefix.length) : null;
  return `<article class="execution-run ${execution.status}"><div class="execution-run-head"><div><span class="execution-status ${execution.status}">${esc(EXECUTION_LABELS[execution.status] ?? execution.status)}</span><strong>${new Date(execution.createdAt).toLocaleString('ja-JP')}</strong></div><span>${Number(execution.actualCredits || execution.quotedCredits || 0).toFixed(1)} / ${Number(execution.creditLimit || 0).toFixed(1)} cr</span></div>
    <div class="execution-meter"><span>実測見積り ${execution.quoteProgress?.completed ?? 0}/${execution.quoteProgress?.total ?? 0}</span><i><b style="width:${executionProgress(execution.quoteProgress)}%"></b></i></div>
    <div class="execution-meter"><span>動画生成 ${execution.generationProgress?.completed ?? 0}/${execution.generationProgress?.total ?? 0}</span><i><b style="width:${executionProgress(execution.generationProgress)}%"></b></i></div>
    ${execution.status === 'needs-approval' ? `<div class="execution-overage"><strong>上限を ${Math.max(0, Number(execution.quotedCredits) - Number(execution.creditLimit)).toFixed(1)} cr 超過</strong><span>明示承認するまで動画生成は開始されません。</span><button class="btn primary" data-exec-authorize="${esc(execution.id)}">超過を承認して生成</button></div>` : ''}
    ${outputRelative ? `<a class="execution-output" href="${fileUrl(state.project.slug, outputRelative)}" target="_blank">完成動画を開く ↗</a>` : ''}
    <div class="execution-tasks">${(execution.tasks ?? []).map((task) => `<details><summary><span>${task.order + 1}. ${esc(task.type)}</span><b class="task-state ${task.status}">${esc(task.status)}</b><em>${task.quote?.credits == null ? '—' : `${Number(task.quote.credits).toFixed(1)}cr`}</em></summary><div><code>${esc(task.payload?.model ?? 'local-ffmpeg')} · ${Number(task.payload?.duration ?? 0).toFixed(1)}s</code>${task.payload?.prompt ? `<pre>${esc(task.payload.prompt)}</pre>` : ''}${task.error ? `<p>${esc(task.error)}</p>` : ''}</div></details>`).join('')}</div>
    ${EXECUTION_ACTIVE.has(execution.status) ? `<button class="btn execution-cancel" data-exec-cancel="${esc(execution.id)}">実行をキャンセル</button>` : ''}</article>`;
};

const renderExecutionConsole = (project, compact = false) => {
  const executions = project?.cinema?.executions ?? [];
  const current = executions[0];
  const ready = approvalReady(project);
  if (!current) return `<section class="cinema-card execution-console ${compact ? 'compact' : ''}"><div class="cinema-card-head"><div><span class="eyebrow">DURABLE EXECUTION</span><h3>生成実行コンソール</h3></div><span class="execution-status idle">待機中</span></div><p class="execution-copy">全承認後、実測get_costを取得してから生成キューへ進みます。見積りだけではクレジットを消費しません。</p><button class="btn primary wide" data-exec-create ${ready ? '' : 'disabled'}>${ready ? '実測見積りを開始' : '4段階の承認が必要です'}</button></section>`;
  const history = compact ? [] : executions.slice(1, 6);
  return `<section class="cinema-card execution-console ${compact ? 'compact' : ''}"><div class="cinema-card-head"><div><span class="eyebrow">DURABLE EXECUTION</span><h3>生成実行コンソール</h3></div><span>${executions.length} runs</span></div>${renderExecutionDetails(current)}${!EXECUTION_ACTIVE.has(current.status) && current.status !== 'succeeded' ? `<button class="btn primary wide" data-exec-create ${ready ? '' : 'disabled'}>新しい実行を開始</button>` : ''}${history.length ? `<details class="execution-history"><summary>過去の実行 ${history.length}件</summary>${history.map(renderExecutionDetails).join('')}</details>` : ''}</section>`;
};

const createCinemaExecution = async () => {
  if (!state.project || !approvalReady(state.project)) return toast('企画・ストーリー・キャラクター・絵コンテの全承認が必要です', 'error');
  try {
    const result = await api(`/api/projects/${state.project.slug}/cinema-executions`, { method: 'POST', body: JSON.stringify({ creditLimit: Number(state.project.meta?.creditLimit ?? 100) }) });
    state.project.cinema.executions = [result.execution, ...(state.project.cinema.executions ?? [])];
    state.project.running = result.worker?.ok === true; state.project.runningTarget = 'video';
    renderStudio(); schedulePoll();
    toast('耐久実行を作成しました。AIが実測見積りを取得します', 'success');
  } catch (error) { toast(error.message, 'error'); }
};

const authorizeCinemaExecution = async (executionId) => {
  if (!window.confirm('実測見積りが設定上限を超えています。追加クレジット消費を承認して生成を続けますか？')) return;
  try {
    const result = await api(`/api/projects/${state.project.slug}/cinema-executions/${executionId}/authorize`, { method: 'POST', body: JSON.stringify({ confirm: true }) });
    state.project.cinema.executions = (state.project.cinema.executions ?? []).map((item) => item.id === executionId ? result.execution : item);
    renderStudio(); schedulePoll(); toast('超過を明示承認しました。生成キューを再開します', 'success');
  } catch (error) { toast(error.message, 'error'); }
};

const cancelCinemaExecution = async (executionId) => {
  if (!window.confirm('この生成実行をキャンセルしますか？完了済みの生成クレジットは戻りません。')) return;
  try {
    const result = await api(`/api/projects/${state.project.slug}/cinema-executions/${executionId}/cancel`, { method: 'POST', body: '{}' });
    state.project.cinema.executions = (state.project.cinema.executions ?? []).map((item) => item.id === executionId ? result.execution : item);
    renderStudio(); toast('生成実行をキャンセルしました');
  } catch (error) { toast(error.message, 'error'); }
};

const wireExecutionActions = (root) => {
  $$('[data-exec-create]', root).forEach((button) => button.addEventListener('click', createCinemaExecution));
  $$('[data-exec-authorize]', root).forEach((button) => button.addEventListener('click', () => authorizeCinemaExecution(button.dataset.execAuthorize)));
  $$('[data-exec-cancel]', root).forEach((button) => button.addEventListener('click', () => cancelCinemaExecution(button.dataset.execCancel)));
};

const renderWorkflowArtifact = (project, key) => {
  if (key === 'characters') {
    const characters = Object.entries(project.approvals?.characters ?? {});
    return `<div class="director-character-grid">${characters.map(([name, character]) => `<article><img src="${fileUrl(project.slug, character.image)}" alt="${esc(name)}"><div><span class="status ${character.status}">${character.status}</span><strong>${esc(name)}</strong></div></article>`).join('') || '<div class="empty">AIがキャラクターを準備すると、ここにシートが表示されます</div>'}</div>`;
  }
  const artifact = project.artifacts?.[key];
  if (!artifact || artifact.includes('{{')) return '<div class="empty">AIが成果物を準備中です</div>';
  if (key === 'storyboard') {
    const mode = storyboardMode(project);
    const image = project.storyboard?.image;
    const imagePanel = image
      ? `<section class="storyboard-sheet-panel"><div class="storyboard-format-head"><div><span class="eyebrow">CODEX VISUAL STORYBOARD</span><strong>全シーンを1枚で確認</strong></div><span class="storyboard-mode-chip">${STORYBOARD_MODE_LABELS[mode]}</span></div><button class="storyboard-sheet" data-open-storyboard-image aria-label="絵コンテ画像を拡大"><img src="${fileUrl(project.slug, image)}" alt="${esc(project.meta?.title || '')}の絵コンテ画像"><span>クリックして拡大</span></button></section>`
      : mode !== 'text' ? '<div class="empty">Codexが全シーンの絵コンテ画像を準備中です</div>' : '';
    const textPanel = mode !== 'image'
      ? `<section class="storyboard-text-panel"><div class="storyboard-format-head"><strong>カット構成・演出指示</strong><span class="storyboard-mode-chip">TEXT</span></div><article class="director-document">${renderMd(artifact)}</article></section>`
      : '';
    return `<div class="storyboard-artifact mode-${mode}">${imagePanel}${textPanel}</div>`;
  }
  return `<article class="director-document">${renderMd(artifact)}</article>`;
};

const openStoryboardImage = (project = state.project) => {
  const image = project?.storyboard?.image;
  if (!image) return toast('絵コンテ画像はまだ生成されていません', 'error');
  $('#modal-title').textContent = '絵コンテ画像 — 全シーン';
  $('#modal-body').innerHTML = `<div class="storyboard-lightbox"><img src="${fileUrl(project.slug, image)}" alt="${esc(project.meta?.title || '')}の絵コンテ画像"><div><span class="storyboard-mode-chip">${STORYBOARD_MODE_LABELS[storyboardMode(project)]}</span><small>Codexが各シーンを1枚にまとめた確認用絵コンテ</small></div></div>`;
  $('#modal').hidden = false;
};

const renderStageReviewActions = (project, key) => {
  const status = workflowStageStatus(project, key);
  const ready = workflowStageReady(project, key);
  const feedback = project.approvals?.stages?.[key]?.feedback || '';
  if (status === 'running') return '<div class="workflow-running"><span></span><strong>AIが作成しています</strong><small>完成すると自動で確認待ちになります</small></div>';
  if (status === 'blocked') return '<div class="workflow-locked">前のステップを承認すると自動で開始します</div>';
  if (!ready) return `<div class="workflow-locked">成果物がまだありません</div><button class="btn" data-retry-stage="${key}">AI作成を再実行</button>`;
  return `<div class="stage-decision"><div><span class="status ${status}">${status === 'approved' ? '承認済み' : status === 'failed' ? '作成失敗' : '確認待ち'}</span><strong>${WORKFLOW_LABELS[key]}はこれでOKですか？</strong></div><textarea id="stage-feedback-${key}" placeholder="差し戻す場合は、直してほしい内容を具体的に入力">${status === 'rejected' ? esc(feedback) : ''}</textarea><div class="button-row">${status !== 'approved' ? `<button class="btn primary" data-stage-action="approved" data-stage="${key}">これでOK・次へ</button>` : ''}<button class="btn" data-stage-action="rejected" data-stage="${key}">${status === 'approved' ? '承認を取り消して作り直す' : '差し戻して作り直す'}</button></div></div>`;
};

const renderDirectorStep = (project, index) => {
  if (index < 4) {
    const key = WORKFLOW_KEYS[index];
    return `<section class="director-main"><div class="director-section-head"><div><span class="eyebrow">STEP ${index + 1} REVIEW</span><h2>${WORKFLOW_LABELS[key]}を確認</h2></div><span class="workflow-status ${workflowStageStatus(project, key)}">${workflowStageStatus(project, key)}</span></div>${renderWorkflowArtifact(project, key)}</section><aside class="director-decision"><h2>ユーザー確認</h2>${renderStageReviewActions(project, key)}</aside>`;
  }
  if (index === 4) {
    const ready = approvalReady(project);
    return `<section class="director-main generation-ready"><span class="eyebrow">VIDEO GENERATION</span><h2>${ready ? 'すべての確認が完了しました' : '生成前の確認が残っています'}</h2><div class="approval-checklist">${WORKFLOW_KEYS.map((key) => `<div class="${workflowStageStatus(project, key) === 'approved' ? 'done' : ''}"><span>${workflowStageStatus(project, key) === 'approved' ? '✓' : '•'}</span><strong>${WORKFLOW_LABELS[key]}</strong><small>${workflowStageStatus(project, key)}</small></div>`).join('')}</div>${renderExecutionConsole(project, true)}</section><aside class="director-decision"><h2>安全ゲート</h2><p>承認 → 全タスクの実測見積り → 上限判定 → 生成 → Phase 6統合の順で進みます。</p>${renderAiSummary(project)}</aside>`;
  }
  return `<section class="director-main generation-ready"><span class="eyebrow">EDIT & DELIVERY</span><h2>編集画面で仕上げる</h2><p>生成済み素材をタイムラインで調整し、完成動画を書き出します。</p><button class="btn primary" id="open-editor">編集画面を開く</button></section><aside class="director-decision"><h2>現在の状態</h2>${renderAiSummary(project)}</aside>`;
};

const renderDirector = () => {
  const stage = $('#director-stage');
  const p = state.project;
  if (!p) { stage.innerHTML = '<div class="empty hero">新規プロジェクトから始めてください</div>'; return; }
  const phaseCards = [
    ['01', '企画', workflowStageStatus(p, 'brief'), '方向性・尺・予算'],
    ['02', 'ストーリー', workflowStageStatus(p, 'story'), '脚本と感情の流れ'],
    ['03', 'キャラクター', workflowStageStatus(p, 'characters'), '外見・一貫性'],
    ['04', '絵コンテ', workflowStageStatus(p, 'storyboard'), '構図・カット・尺'],
    ['05', '動画生成', executionStageStatus(p), '承認・実測見積り後に開始'],
    ['06', '編集・納品', latestExecution(p)?.status === 'succeeded' || p.assets.out.length ? 'approved' : latestExecution(p)?.status === 'rendering' ? 'running' : 'blocked', '自動統合後にタイムラインで仕上げ'],
  ];
  const active = clamp(state.directorPhase, 0, 5); state.directorPhase = active;
  stage.innerHTML = `<div class="director-hero"><div><span class="eyebrow">DIRECTOR WORKSPACE</span><h1>${esc(p.meta?.title || p.slug)}</h1><p>${esc(p.meta?.request || '')}</p></div><div class="director-hero-actions"><span>承認のたびに次工程をAIが自動作成します</span><button class="btn" id="director-back">← 編集画面に戻る</button></div></div>
  <div class="phase-board">${phaseCards.map(([num, title, status, desc], index) => `<button class="phase-card ${status === 'approved' ? 'done' : ''} ${status} ${index === active ? 'current' : ''}" data-phase="${index}"><span>${status === 'approved' ? '✓' : status === 'running' ? '…' : num}</span><div><strong>${title}</strong><small>${desc}</small></div></button>`).join('')}</div>
  <div class="director-workflow">${renderDirectorStep(p, active)}</div>`;
  $('#director-back').addEventListener('click', () => setMode('editor'));
  $('#open-editor')?.addEventListener('click', () => setMode('editor'));
  wireExecutionActions(stage);
  $$('.phase-card', stage).forEach((card) => card.addEventListener('click', () => { state.directorPhase = Number(card.dataset.phase); renderDirector(); }));
  $$('[data-open-storyboard-image]', stage).forEach((button) => button.addEventListener('click', () => openStoryboardImage(p)));
  $$('[data-stage-action]', stage).forEach((button) => button.addEventListener('click', () => reviewWorkflowStage(button.dataset.stage, button.dataset.stageAction)));
  $$('[data-retry-stage]', stage).forEach((button) => button.addEventListener('click', () => startWorkflowStep(button.dataset.retryStage)));
};

const startWorkflowStep = async (target, feedback = '') => {
  if (!state.project) return;
  try {
    await api(`/api/projects/${state.project.slug}/run`, { method: 'POST', body: JSON.stringify({ target, feedback }) });
    state.project.running = true; state.project.runningTarget = target;
    if (WORKFLOW_KEYS.includes(target) && state.project.approvals?.stages) {
      state.project.approvals.stages[target] = { ...(state.project.approvals.stages[target] ?? {}), status: 'running', feedback };
    }
    renderStudio(); schedulePoll();
    toast(target === 'video' ? '動画生成ワークフローを開始しました' : `${WORKFLOW_LABELS[target]}をAIが作成しています`, 'success');
  } catch (error) { toast(error.message, 'error'); }
};

const reviewWorkflowStage = async (key, status) => {
  const feedback = $(`#stage-feedback-${key}`)?.value.trim() || '';
  if (status === 'rejected' && !feedback) return toast('差し戻し理由を入力してください', 'error');
  try {
    const result = await api(`/api/projects/${state.project.slug}/approvals`, { method: 'POST', body: JSON.stringify({ type: 'stage', stage: key, status, feedback }) });
    state.project.approvals = result.approvals;
    const next = { brief: 'story', story: 'characters', characters: 'storyboard' }[key];
    if (status === 'rejected') {
      await startWorkflowStep(key, feedback);
    } else if (next) {
      state.directorPhase = WORKFLOW_KEYS.indexOf(next);
      await startWorkflowStep(next);
    } else {
      state.directorPhase = 4;
      renderStudio();
      toast('絵コンテまで承認されました。動画生成を開始できます', 'success');
    }
  } catch (error) { toast(error.message, 'error'); }
};

const renderInspector = () => {
  const body = $('#right-body');
  const scene = selectedScene();
  if (!scene) { body.innerHTML = '<div class="empty">タイムラインのシーンを選択してください</div>'; return; }
  const t = scene.transform; const c = scene.crop; const a = scene.audio; const tr = scene.transition;
  const refs = { background: null, props: [], propAction: '', ...(scene.references ?? {}) };
  const videos = videoAssets(); const backgrounds = referenceAssets('background'); const props = referenceAssets('prop');
  if (scene.source?.asset && !videos.some((asset) => asset.path === scene.source.asset)) videos.unshift(assetRecord(state.project, scene.source.asset, { name: scene.source.asset.split('/').at(-1) }));
  const actualSpeed = outputSpeed(scene);
  body.innerHTML = `<div class="inspector-head"><div><span>SCENE ${scene.number}</span><strong>${esc(scene.name)}</strong></div><span class="strategy ${scene.lengthStrategy}">${strategyLabel(scene)}</span></div>
    ${inspectorGroup('タイミング', `
      <div class="field-grid three"><label>長さ<input id="i-duration" type="number" min="0.2" max="120" step="0.1" value="${scene.duration}"><span>秒</span></label><label>Source IN<input id="i-in" type="number" step="0.1" value="${scene.source.in}"></label><label>Source OUT<input id="i-out" type="number" step="0.1" value="${scene.source.out}"></label></div>
      <div class="quick-row"><button data-nudge="-1">−1秒</button><button data-nudge="-0.1">−0.1</button><button data-nudge="0.1">＋0.1</button><button data-nudge="1">＋1秒</button></div>
      <label class="select-field">長さ調整方法<select id="i-strategy"><option value="auto">自動判定</option><option value="trim">トリム</option><option value="retime">リタイム (${actualSpeed}x)</option><option value="interpolate">モーション補間</option><option value="ai-extend">AI延長</option><option value="regenerate">再生成</option></select></label>
      <button id="apply-timing" class="btn primary wide">シーン長を適用</button>`)}
    ${inspectorGroup('シーン素材', `<label class="asset-select">動画素材<select id="i-source-asset">${videos.map((asset) => `<option value="${esc(asset.path)}">${esc(asset.name || asset.file || asset.path)}</option>`).join('')}</select></label><label class="asset-select">背景参照<select id="i-background"><option value="">なし</option>${backgrounds.map((asset) => `<option value="${esc(asset.path)}">${esc(asset.name || asset.file)}</option>`).join('')}</select></label><div class="asset-checks"><span>キャラクターが使うアイテム</span>${props.map((asset) => `<label><input type="checkbox" name="scene-prop" value="${esc(asset.path)}" ${refs.props.includes(asset.path) ? 'checked' : ''}><img src="${fileUrl(state.project.slug, asset.path)}" alt=""><span>${esc(asset.name || asset.file)}</span></label>`).join('') || '<small>「メディア」からアイテム画像を追加してください</small>'}</div><label class="asset-action">アイテムの使い方<textarea id="i-prop-action" rows="3" placeholder="例：ミオが右手で傘を持ち、開いて歩く">${esc(refs.propAction)}</textarea></label>`)}
    ${inspectorGroup('Transform', sliderField('位置 X', 'i-x', -100, 100, 1, t.x, '%') + sliderField('位置 Y', 'i-y', -100, 100, 1, t.y, '%') + sliderField('スケール', 'i-scale', 10, 500, 1, t.scale * 100, '%') + sliderField('回転', 'i-rotation', -180, 180, 1, t.rotation, '°') + sliderField('不透明度', 'i-opacity', 0, 100, 1, t.opacity * 100, '%'))}
    ${inspectorGroup('クロップ', `<div class="field-grid four">${['l:左', 'r:右', 't:上', 'b:下'].map((pair) => { const [key, label] = pair.split(':'); return `<label>${label}<input id="i-crop-${key}" type="number" min="0" max="45" value="${Math.round(c[key] * 100)}"><span>%</span></label>`; }).join('')}</div>`)}
    ${inspectorGroup('オーディオ', sliderField('音量', 'i-volume', 0, 200, 1, a.volume * 100, '%') + sliderField('パン', 'i-pan', -100, 100, 1, a.pan * 100, '') + `<div class="field-grid two"><label>Fade In<input id="i-fade-in" type="number" min="0" step="0.1" value="${a.fadeIn}"><span>秒</span></label><label>Fade Out<input id="i-fade-out" type="number" min="0" step="0.1" value="${a.fadeOut}"><span>秒</span></label></div><label class="toggle"><input id="i-muted" type="checkbox" ${a.muted ? 'checked' : ''}> このシーンをミュート</label><label class="toggle"><input id="i-detached" type="checkbox" ${a.detached ? 'checked' : ''}> 音声を独立トラックとして扱う</label>`)}
    ${inspectorGroup('トランジション', `<div class="field-grid two"><label>種類<select id="i-transition"><option>cut</option><option>dissolve</option><option>fade</option><option>wipe</option></select></label><label>長さ<input id="i-transition-duration" type="number" min="0" max="3" step="0.1" value="${tr.duration}"><span>秒</span></label></div>`)}
    ${inspectorGroup('生成プロンプト', `<textarea id="i-prompt" rows="5" placeholder="このシーン専用の生成指示">${esc(scene.prompt || '')}</textarea><div class="button-row"><button id="apply-inspector" class="btn primary">変更を適用</button><button id="request-regenerate" class="btn">AIで再生成</button></div>`)}
  `;
  $('#i-strategy').value = scene.lengthStrategy || 'auto'; $('#i-transition').value = tr.type || 'cut';
  $('#i-source-asset').value = scene.source?.asset || videos[0]?.path || '';
  $('#i-background').value = refs.background || '';
  $$('[data-nudge]', body).forEach((button) => button.addEventListener('click', () => { $('#i-duration').value = Math.max(0.2, Number($('#i-duration').value) + Number(button.dataset.nudge)).toFixed(1); }));
  $('#apply-timing').addEventListener('click', applyTimingFromInspector);
  $('#apply-inspector').addEventListener('click', applyInspector);
  $('#request-regenerate').addEventListener('click', () => queueAiRequest('regenerate', scene, { instruction: scene.prompt || `シーン${scene.number}を同じ構成で再生成` }));
  $('#i-muted').addEventListener('change', (event) => setSceneMuted(scene.id, event.currentTarget.checked));
  $$('input[type="range"]', body).forEach((input) => input.addEventListener('input', () => { input.nextElementSibling.textContent = `${input.value}${input.dataset.unit || ''}`; previewInspectorTransform(); }));
};

const inspectorGroup = (title, content) => `<details class="inspector-group" open><summary>${title}</summary><div>${content}</div></details>`;
const sliderField = (label, id, min, max, step, value, unit) => `<label class="range-field"><span>${label}</span><input id="${id}" type="range" min="${min}" max="${max}" step="${step}" value="${value}" data-unit="${unit}"><output>${Math.round(value * 100) / 100}${unit}</output></label>`;

const strategyFor = (scene, target) => {
  const delta = target - sourceDuration(scene);
  if (delta <= 0) return 'trim';
  if (delta <= 1) return 'interpolate';
  if (delta <= 3) return 'ai-extend';
  return 'regenerate';
};
const strategyLabel = (scene) => ({ auto: '自動', trim: 'トリム', retime: 'リタイム', interpolate: '補間', 'ai-extend': 'AI延長', regenerate: '再生成' }[scene.lengthStrategy] || '自動');

const adjustSceneDuration = (sceneId, target, strategy = 'auto') => {
  const index = scenes().findIndex((scene) => scene.id === sceneId);
  if (index < 0) return;
  const old = scenes()[index].duration;
  const nextTarget = clamp(target, 0.2, 120);
  const delta = nextTarget - old;
  commit(`シーン${index + 1}の長さ ${old.toFixed(1)}→${nextTarget.toFixed(1)}秒`, (timeline) => {
    const scene = timeline.scenes[index];
    scene.duration = round3(nextTarget);
    scene.lengthStrategy = strategy === 'auto' ? strategyFor(scene, nextTarget) : strategy;
    if (timeline.settings.totalLock && timeline.scenes[index + 1]) {
      timeline.scenes[index + 1].duration = round3(Math.max(0.2, timeline.scenes[index + 1].duration - delta));
      timeline.scenes[index + 1].lengthStrategy = 'retime';
    }
  });
};

const applyTimingFromInspector = () => {
  const scene = selectedScene(); if (!scene) return;
  const newIn = Number($('#i-in').value); const newOut = Number($('#i-out').value);
  if (!(newOut > newIn)) return toast('Source OUTはINより後にしてください', 'error');
  commit(`シーン${scene.number}のタイミング`, (timeline) => {
    const target = timeline.scenes.find((item) => item.id === scene.id);
    target.source.in = round3(newIn); target.source.out = round3(newOut); target.sourceDuration = round3(newOut - newIn);
  }, { render: false });
  adjustSceneDuration(scene.id, Number($('#i-duration').value), $('#i-strategy').value);
};

const previewInspectorTransform = () => {
  const video = $('#preview-video'); if (!video) return;
  video.style.transform = `translate(${$('#i-x')?.value || 0}%,${$('#i-y')?.value || 0}%) scale(${Number($('#i-scale')?.value || 100) / 100}) rotate(${$('#i-rotation')?.value || 0}deg)`;
  video.style.opacity = Number($('#i-opacity')?.value || 100) / 100;
};

const setSceneMuted = (sceneId, muted) => {
  const scene = scenes().find((item) => item.id === sceneId);
  if (!scene || scene.audio.muted === muted) return;
  commit(`シーン${scene.number}のミュート${muted ? 'を有効化' : 'を解除'}`, (timeline) => {
    timeline.scenes.find((item) => item.id === sceneId).audio.muted = muted;
  }, { render: false });
  const video = $('#preview-video');
  if (video) video.muted = muted;
  renderTimeline();
};

const applyInspector = () => {
  const scene = selectedScene(); if (!scene) return;
  commit(`シーン${scene.number}のInspector設定`, (timeline) => {
    const target = timeline.scenes.find((item) => item.id === scene.id);
    target.transform = { x: Number($('#i-x').value), y: Number($('#i-y').value), scale: Number($('#i-scale').value) / 100, rotation: Number($('#i-rotation').value), opacity: Number($('#i-opacity').value) / 100 };
    target.crop = { l: Number($('#i-crop-l').value) / 100, r: Number($('#i-crop-r').value) / 100, t: Number($('#i-crop-t').value) / 100, b: Number($('#i-crop-b').value) / 100 };
    target.audio = { ...target.audio, volume: Number($('#i-volume').value) / 100, pan: Number($('#i-pan').value) / 100, fadeIn: Number($('#i-fade-in').value), fadeOut: Number($('#i-fade-out').value), muted: $('#i-muted').checked, detached: $('#i-detached').checked };
    target.transition = { type: $('#i-transition').value, duration: Number($('#i-transition-duration').value) };
    target.prompt = $('#i-prompt').value.trim();
    const nextSource = $('#i-source-asset').value;
    if (nextSource && nextSource !== target.source.asset) {
      const asset = videoAssets().find((item) => item.path === nextSource);
      const available = Number(asset?.duration) || Number(state.project.meta?.duration) || target.duration;
      const useDuration = Math.max(0.2, Math.min(available, target.duration));
      target.source = { asset: nextSource, in: 0, out: round3(useDuration) };
      target.sourceDuration = round3(useDuration);
      if (available < target.duration) target.duration = round3(useDuration);
    }
    target.references = {
      background: $('#i-background').value || null,
      props: $$('input[name="scene-prop"]:checked', $('#right-body')).map((input) => input.value),
      propAction: $('#i-prop-action').value.trim(),
    };
  });
};

const AI_REQUEST_ACTIVE = new Set(['queued', 'running', 'needs-approval', 'pending']);
const AI_REQUEST_LABELS = { queued: '実行待ち', running: '自動実行中', 'needs-approval': 'クレジット承認待ち', completed: '完了', failed: '失敗', cancelled: 'キャンセル', pending: '移行待ち' };

const renderAiSummary = (p) => {
  const pending = (p.aiRequests ?? []).filter((request) => AI_REQUEST_ACTIVE.has(request.status));
  return `<div class="ai-summary"><strong>${pending.length ? `${pending.length}件のAI編集` : 'AIは待機中'}</strong><p>${approvalReady(p) ? '企画から絵コンテまで承認済みです。' : '生成前の承認が必要です。'}</p><div class="credit-row"><span>Seedance 2</span><b>67.5 cr</b></div><div class="credit-row"><span>MiniMax H3</span><b>60 cr</b></div></div>`;
};

const renderAiPanel = () => {
  const body = $('#right-body'); const p = state.project; const scene = selectedScene();
  const requests = p?.aiRequests ?? [];
  body.innerHTML = `<div class="ai-orb"><span>✦</span><div><strong>AI Director</strong><small>${requests.some((r) => r.status === 'running') ? '処理中' : '指示を待っています'}</small></div></div>
    ${scene ? `<section class="ai-card"><span class="eyebrow">選択中</span><h3>Scene ${scene.number} · ${esc(scene.name)}</h3><p>現在 ${scene.duration.toFixed(1)}秒 / 素材 ${sourceDuration(scene).toFixed(1)}秒</p><div class="strategy-callout"><strong>${strategyLabel(scene)}</strong><span>${scene.lengthStrategy === 'ai-extend' ? 'AI延長を実行すると追加クレジットが発生します。' : scene.lengthStrategy === 'regenerate' ? '新しい尺でシーンを再生成します。' : 'ローカル処理で変更できます。'}</span></div><div class="button-row"><button id="ai-extend-one" class="btn">＋1秒延長</button><button id="ai-regenerate" class="btn">再生成</button></div></section>` : ''}
    <section class="ai-card"><h3>AI編集ツール</h3><div class="ai-action-grid"><button data-ai="continuity">連続性チェック</button><button data-ai="stem-separate">AIステム分離</button><button data-ai="reframe">9:16へリフレーム</button><button data-ai="dialogue-rewrite">セリフを書き換え</button></div></section>
    <section class="ai-card"><h3>アクティビティ</h3><div class="request-list">${requests.map(renderAiRequest).join('') || '<div class="empty">まだ依頼はありません</div>'}</div></section>
    <section class="ai-card cost-card">${renderAiSummary(p)}</section>`;
  $('#ai-extend-one')?.addEventListener('click', () => queueAiRequest('extend', scene, { targetDuration: round3(scene.duration + 1), instruction: '動きと連続性を保ちながら1秒延長' }));
  $('#ai-regenerate')?.addEventListener('click', () => queueAiRequest('regenerate', scene, { targetDuration: scene.duration, instruction: scene.prompt || '現在の絵コンテとキャラクターを維持して再生成' }));
  $$('[data-ai]', body).forEach((button) => button.addEventListener('click', () => queueAiRequest(button.dataset.ai, scene, { instruction: aiDefaultInstruction(button.dataset.ai, scene) })));
  $$('[data-ai-authorize]', body).forEach((button) => button.addEventListener('click', () => authorizeAiRequest(button.dataset.aiAuthorize)));
  $$('[data-ai-cancel]', body).forEach((button) => button.addEventListener('click', () => cancelAiRequest(button.dataset.aiCancel)));
};

const optionList = (values, selected, labels = {}) => values.map((value) => `<option value="${esc(value)}" ${String(value) === String(selected) ? 'selected' : ''}>${esc(labels[value] ?? value)}</option>`).join('');

const cinemaSceneConfig = (scene, config) => ({
  modelAdapter: scene?.cinema?.modelAdapter ?? config.defaultModelAdapter ?? 'auto',
  camera: {
    body: scene?.cinema?.camera?.body ?? config.defaultCamera?.body ?? 'cinema-digital',
    shotSize: scene?.cinema?.camera?.shotSize ?? config.defaultCamera?.shotSize ?? 'MS',
    focalLength: scene?.cinema?.camera?.focalLength ?? config.defaultCamera?.focalLength ?? 35,
    aperture: scene?.cinema?.camera?.aperture ?? config.defaultCamera?.aperture ?? 2.8,
    movement: scene?.cinema?.camera?.movement ?? config.defaultCamera?.movement ?? 'locked',
    motionIntensity: scene?.cinema?.camera?.motionIntensity ?? config.defaultCamera?.motionIntensity ?? 25,
    screenDirection: scene?.cinema?.camera?.screenDirection ?? config.defaultCamera?.screenDirection ?? 'neutral',
  },
  castIds: scene?.cinema?.castIds ?? [],
  locationId: scene?.cinema?.locationId ?? null,
  continuityNote: scene?.cinema?.continuityNote ?? '',
});

const renderCinemaPanel = () => {
  const body = $('#right-body'); const p = state.project; const scene = selectedScene();
  const cinema = p.cinema ?? {}; const config = cinema.config ?? {}; const plan = cinema.plan ?? {};
  const capabilities = state.cinemaCapabilities ?? {}; const sceneConfig = cinemaSceneConfig(scene, config);
  const cast = cinema.library?.cast ?? []; const locations = cinema.library?.locations ?? [];
  const resolutionLabels = Object.fromEntries(Object.entries(capabilities.resolutions ?? {}).map(([id, value]) => [id, `${value.label} · ${value.width}×${value.height}`]));
  const pacingLabels = Object.fromEntries(Object.entries(capabilities.pacing ?? {}).map(([id, value]) => [id, `${value.label} — ${value.description}`]));
  const modelLabels = Object.fromEntries(Object.entries(state.engines).map(([id, value]) => [id, value.model])); modelLabels.auto = 'おまかせ';
  const selectedPlan = plan.shots?.find((shot) => shot.legacySceneId === scene?.id);
  const executionLabel = plan.mode === 'single-generation'
    ? `1 master generation · ${plan.shotCount ?? 0} storyboard shots`
    : `${plan.generationCount ?? plan.shotCount ?? 0} generations · ${plan.shotCount ?? 0} shots`;
  body.innerHTML = `<div class="cinema-head"><div><span class="eyebrow">CINEMA PRODUCTION MODE</span><strong>HIGSGEN Cinema Control</strong></div><span class="cinema-resolution">${esc(config.resolution ?? '4k')}</span></div>
    <section class="cinema-card"><h3>Production Format</h3><div class="cinema-grid two">
      <label>制作モード<select id="c-mode">${optionList(['cinema-production', 'single-generation'], config.mode, { 'cinema-production': 'Cinema Production', 'single-generation': 'Single Generation' })}</select></label>
      <label>出力解像度<select id="c-resolution">${optionList(Object.keys(capabilities.resolutions ?? { '1080p': {}, '4k': {} }), config.resolution, resolutionLabels)}</select></label>
      <label>目標尺<input id="c-duration" type="number" min="15" max="60" step="1" value="${config.targetDuration ?? 30}"><span>秒</span></label>
      <label>Montage Pacing<select id="c-pacing">${optionList(Object.keys(capabilities.pacing ?? {}), config.pacing, pacingLabels)}</select></label>
      <label>Default Model<select id="c-model">${optionList(capabilities.modelAdapters ?? Object.keys(state.engines), config.defaultModelAdapter, modelLabels)}</select></label>
      <label>Camera Body<select id="c-camera-body">${optionList(Object.keys(capabilities.cameraBodies ?? {}), config.defaultCamera?.body, capabilities.cameraBodies ?? {})}</select></label>
      <label>Default Lens<select id="c-focal">${optionList(capabilities.focalLengths ?? [35], config.defaultCamera?.focalLength, Object.fromEntries((capabilities.focalLengths ?? [35]).map((value) => [value, `${value}mm`])))}</select></label>
      <label>Default Move<select id="c-movement">${optionList(capabilities.movements ?? ['locked'], config.defaultCamera?.movement)}</select></label>
    </div><div class="continuity-locks"><strong>Continuity Locks</strong>${[['identityLock', '顔'], ['wardrobeLock', '衣装'], ['locationLock', 'ロケーション'], ['lightingLock', '照明'], ['axis180Lock', '180°軸']].map(([key, label]) => `<label><input id="c-${key}" type="checkbox" ${config.continuity?.[key] !== false ? 'checked' : ''}>${label}</label>`).join('')}</div></section>
    ${scene ? `<section class="cinema-card shot-control"><div class="cinema-card-head"><div><span class="eyebrow">SHOT CONTROL</span><h3>Scene ${scene.number}</h3></div><span>${scene.duration.toFixed(1)}s</span></div><div class="cinema-grid two">
      <label>Model Adapter<select id="cs-model">${optionList(capabilities.modelAdapters ?? Object.keys(state.engines), sceneConfig.modelAdapter, modelLabels)}</select></label>
      <label>Shot Size<select id="cs-shot-size">${optionList(capabilities.shotSizes ?? ['MS'], sceneConfig.camera.shotSize)}</select></label>
      <label>Lens<select id="cs-focal">${optionList(capabilities.focalLengths ?? [35], sceneConfig.camera.focalLength, Object.fromEntries((capabilities.focalLengths ?? [35]).map((value) => [value, `${value}mm`])))}</select></label>
      <label>Aperture<input id="cs-aperture" type="number" min="1.2" max="16" step="0.1" value="${sceneConfig.camera.aperture}"></label>
      <label>Camera Move<select id="cs-movement">${optionList(capabilities.movements ?? ['locked'], sceneConfig.camera.movement)}</select></label>
      <label>Screen Direction<select id="cs-direction">${optionList(capabilities.screenDirections ?? ['neutral'], sceneConfig.camera.screenDirection)}</select></label>
      <label>Motion<input id="cs-motion" type="range" min="0" max="100" value="${sceneConfig.camera.motionIntensity}"><output>${sceneConfig.camera.motionIntensity}</output></label>
      <label>Location<select id="cs-location"><option value="">未指定</option>${locations.map((item) => `<option value="${esc(item.id)}" ${item.id === sceneConfig.locationId ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}</select></label>
    </div><div class="cinema-cast"><strong>AI Cast</strong>${cast.map((item) => `<label><input type="checkbox" name="cinema-cast" value="${esc(item.id)}" ${sceneConfig.castIds.includes(item.id) ? 'checked' : ''}><span>${esc(item.name)}</span></label>`).join('') || '<small>共有Castはまだありません</small>'}</div><label class="cinema-note">Continuity Note<textarea id="cs-note" rows="3" placeholder="前ショットから維持する視線・姿勢・小道具">${esc(sceneConfig.continuityNote)}</textarea></label>
      ${selectedPlan ? `<div class="camera-directive"><span>${esc(selectedPlan.resolvedAdapterId)} · ${esc(selectedPlan.model)}</span><p>${esc(selectedPlan.cameraDirective)}</p>${selectedPlan.warnings.map((warning) => `<small>⚠ ${esc(warning)}</small>`).join('')}</div>` : ''}</section>` : ''}
    <button id="save-cinema" class="btn primary wide">Cinema設定を保存</button>
    <section class="cinema-card cinema-plan"><div class="cinema-card-head"><div><span class="eyebrow">GENERATION PLAN · ${esc(plan.mode ?? config.mode ?? '')}</span><h3>${esc(executionLabel)} · ${Number(plan.actualDuration ?? 0).toFixed(1)} / ${Number(plan.targetDuration ?? config.targetDuration ?? 0).toFixed(1)}s</h3></div><strong>~${Number(plan.totalEstimatedCredits ?? 0).toFixed(1)} cr</strong></div><div class="pacing-meter"><i style="width:${Math.min(100, ((plan.actualDuration ?? 0) / Math.max(1, plan.targetDuration ?? 1)) * 100)}%"></i></div>${(plan.warnings ?? []).slice(0, 4).map((warning) => `<p class="cinema-warning">⚠ ${esc(warning)}</p>`).join('') || '<p class="cinema-ok">Camera Grammar / Pacingチェック済み</p>'}</section>
    ${renderExecutionConsole(p)}
    <section class="cinema-card"><h3>Shared Elements</h3><div class="shared-elements"><div><span>AI Cast</span>${cast.map((item) => `<b>${esc(item.name)}</b>`).join('') || '<small>なし</small>'}</div><div><span>Cinematic Locations</span>${locations.map((item) => `<b>${esc(item.name)}</b>`).join('') || '<small>なし</small>'}</div></div><form id="cinema-library-form" class="cinema-library-form"><select name="kind"><option value="cast">Cast</option><option value="location">Location</option></select><input name="name" required placeholder="共有要素名"><textarea name="canonicalDescription" rows="2" placeholder="英語カノニカル記述"></textarea><button class="btn" type="submit">共有ライブラリへ追加</button></form></section>`;
  $('#save-cinema').addEventListener('click', saveCinemaSettings);
  $('#cinema-library-form').addEventListener('submit', createCinemaLibraryItem);
  wireExecutionActions(body);
  $('#cs-motion')?.addEventListener('input', (event) => { event.currentTarget.nextElementSibling.textContent = event.currentTarget.value; });
};

const saveCinemaSettings = async () => {
  if (!state.project) return;
  await saveTimeline();
  const current = state.project.cinema?.config ?? {}; const scene = selectedScene();
  const config = {
    mode: $('#c-mode').value,
    resolution: $('#c-resolution').value,
    targetDuration: Number($('#c-duration').value),
    pacing: $('#c-pacing').value,
    defaultModelAdapter: $('#c-model').value,
    defaultCamera: {
      ...(current.defaultCamera ?? {}),
      body: $('#c-camera-body').value,
      focalLength: Number($('#c-focal').value),
      movement: $('#c-movement').value,
    },
    continuity: Object.fromEntries(['identityLock', 'wardrobeLock', 'locationLock', 'lightingLock', 'axis180Lock'].map((key) => [key, $(`#c-${key}`).checked])),
  };
  const sceneConfig = scene ? {
    modelAdapter: $('#cs-model').value,
    camera: {
      body: $('#c-camera-body').value,
      shotSize: $('#cs-shot-size').value,
      focalLength: Number($('#cs-focal').value),
      aperture: Number($('#cs-aperture').value),
      movement: $('#cs-movement').value,
      motionIntensity: Number($('#cs-motion').value),
      screenDirection: $('#cs-direction').value,
    },
    castIds: $$('input[name="cinema-cast"]:checked', $('#right-body')).map((input) => input.value),
    locationId: $('#cs-location').value || null,
    continuityNote: $('#cs-note').value.trim(),
  } : null;
  const sceneInputs = Object.fromEntries(scenes().map((item) => [item.id, item.id === scene?.id ? sceneConfig : item.cinema ?? cinemaSceneConfig(item, current)]));
  try {
    const result = await api(`/api/projects/${state.project.slug}/cinema`, { method: 'POST', body: JSON.stringify({ config, scenes: sceneInputs }) });
    state.timeline = result.timeline; state.project.timeline = clone(result.timeline); state.project.cinema = result.cinema;
    setDirty(false); renderStudio(); state.rightTab = 'cinema'; renderRightDock();
    toast('Cinema設定とショット生成計画を保存しました', 'success');
  } catch (error) { toast(`Cinema設定の保存に失敗: ${error.message}`, 'error'); }
};

const createCinemaLibraryItem = async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(event.currentTarget));
  try {
    const result = await api(`/api/projects/${state.project.slug}/cinema-library`, { method: 'POST', body: JSON.stringify(values) });
    state.project.cinema.library = result.library; renderCinemaPanel();
    toast(`${values.kind === 'cast' ? 'Cast' : 'Location'}を共有ライブラリへ追加しました`, 'success');
  } catch (error) { toast(error.message, 'error'); }
};

const aiTypeLabel = (type) => ({ extend: 'AI延長', regenerate: '再生成', continuity: '連続性検査', 'stem-separate': 'ステム分離', 'dialogue-rewrite': 'セリフ再生成', reframe: 'AIリフレーム', 'object-remove': 'オブジェクト除去' }[type] || type);
const aiDefaultInstruction = (type, scene) => ({ continuity: '全シーンの顔、服装、視線、時間帯、画面方向を検査', 'stem-separate': 'セリフ、BGM、環境音、効果音を個別トラックへ分離', reframe: 'キャラクターを追尾して9:16へリフレーム', 'dialogue-rewrite': `シーン${scene?.number ?? ''}のセリフを編集し音声とリップシンクを更新` }[type] || 'AI編集を実行');

const sceneReferences = (scene) => {
  if (!scene || !state.project) return null;
  const refs = { background: null, props: [], propAction: '', ...(scene.references ?? {}) };
  return {
    sourceVideo: scene.source?.asset || null,
    background: refs.background,
    props: refs.props,
    propAction: refs.propAction,
    characters: Object.values(state.project.approvals?.characters ?? {}).map((character) => character.image).filter(Boolean),
  };
};

const referenceInstruction = (references) => {
  if (!references) return '';
  const lines = ['参照素材はプロジェクト内の次のファイルを使用し、外見と形状を維持すること。'];
  if (references.characters.length) lines.push(`キャラクターシート: ${references.characters.join(', ')}`);
  if (references.background) lines.push(`背景画像: ${references.background}`);
  if (references.props.length) lines.push(`使用アイテム: ${references.props.join(', ')}`);
  if (references.propAction) lines.push(`キャラクターとアイテムの動作: ${references.propAction}`);
  if (references.sourceVideo) lines.push(`編集元動画: ${references.sourceVideo}`);
  return lines.length > 1 ? lines.join('\n') : '';
};

const queueAiRequest = async (type, scene, extra = {}) => {
  if (!state.project) return;
  const engine = state.engines[state.project.meta?.engine];
  const estimatedCredits = ['extend', 'regenerate', 'reframe', 'object-remove'].includes(type) ? engine?.estCost ?? null : type === 'stem-separate' ? 0 : null;
  const references = sceneReferences(scene);
  const instruction = [extra.instruction || '', referenceInstruction(references)].filter(Boolean).join('\n\n');
  try {
    const result = await api(`/api/projects/${state.project.slug}/ai-requests`, { method: 'POST', body: JSON.stringify({ type, sceneId: scene?.id, engine: state.project.meta?.engine, estimatedCredits, ...extra, instruction, references }) });
    state.project.aiRequests = [result.request, ...(state.project.aiRequests ?? [])];
    state.rightTab = 'ai'; renderRightDock();
    schedulePoll();
    toast(result.worker?.ok ? `${aiTypeLabel(type)}の自動実行を開始しました` : `${aiTypeLabel(type)}を耐久キューに追加しました`, 'success');
  } catch (error) { toast(error.message, 'error'); }
};

const authorizeAiRequest = async (requestId) => {
  if (!window.confirm('実測見積りがプロジェクト上限を超えています。追加クレジット消費を承認してAI編集を続けますか？')) return;
  try {
    const result = await api(`/api/projects/${state.project.slug}/ai-requests/${requestId}/authorize`, { method: 'POST', body: JSON.stringify({ confirm: true }) });
    state.project.aiRequests = (state.project.aiRequests ?? []).map((request) => request.id === requestId ? result.request : request);
    renderRightDock(); schedulePoll(); toast('クレジット超過を承認し、AI編集を再開しました', 'success');
  } catch (error) { toast(error.message, 'error'); }
};

const cancelAiRequest = async (requestId) => {
  if (!window.confirm('このAI編集依頼をキャンセルしますか？完了済みの生成クレジットは戻りません。')) return;
  try {
    const result = await api(`/api/projects/${state.project.slug}/ai-requests/${requestId}/cancel`, { method: 'POST', body: '{}' });
    state.project.aiRequests = (state.project.aiRequests ?? []).map((request) => request.id === requestId ? result.request : request);
    renderRightDock(); toast('AI編集依頼をキャンセルしました');
  } catch (error) { toast(error.message, 'error'); }
};

const aiRequestResultLink = (request) => {
  const workspacePrefix = `projects/${state.project.slug}/`;
  const candidate = request.result?.projectPath || request.result?.localPath || request.result?.reportPath;
  const relative = candidate?.startsWith(workspacePrefix) ? candidate.slice(workspacePrefix.length) : candidate;
  return relative ? `<a class="request-result" href="${fileUrl(state.project.slug, relative)}" target="_blank">成果物を開く ↗</a>` : '';
};

const renderAiRequest = (request) => `<div class="request-row request-${request.status}"><span class="request-state ${request.status}"></span><div><strong>${aiTypeLabel(request.type)}${request.sceneId ? ` · ${esc(request.sceneId)}` : ''}</strong><small>${esc(AI_REQUEST_LABELS[request.status] ?? request.status)} · ${esc(request.instruction || '')}</small>${request.error ? `<small class="request-error">${esc(request.error)}</small>` : ''}${aiRequestResultLink(request)}${request.logPath ? `<a class="request-result" href="${fileUrl(state.project.slug, request.logPath)}" target="_blank">実行ログ ↗</a>` : ''}${request.status === 'needs-approval' ? `<button class="btn sm primary" data-ai-authorize="${esc(request.id)}">${Number(request.quote?.credits ?? 0).toFixed(1)}crを承認して再開</button>` : ''}${AI_REQUEST_ACTIVE.has(request.status) ? `<button class="btn sm" data-ai-cancel="${esc(request.id)}">キャンセル</button>` : ''}</div><span>${request.actualCredits != null ? `${Number(request.actualCredits).toFixed(1)}cr` : request.quote?.credits != null ? `${Number(request.quote.credits).toFixed(1)}cr` : request.estimatedCredits == null ? '—' : `~${request.estimatedCredits}cr`}</span></div>`;

const renderReviewContent = (p, compact = false) => {
  const characters = Object.entries(p.approvals?.characters ?? {});
  const storyboard = p.approvals?.storyboard ?? { status: 'pending' };
  const mode = storyboardMode(p);
  const image = p.storyboard?.image;
  const ready = workflowStageReady(p, 'storyboard');
  return `<div class="review-stack">${characters.map(([name, item]) => `<article class="review-card" data-review="character" data-name="${esc(name)}"><div class="review-media"><img src="${fileUrl(p.slug, item.image)}" alt="${esc(name)}"></div><div class="review-copy"><span class="status ${item.status}">${item.status}</span><h3>${esc(name)}</h3>${item.feedback ? `<p>${esc(item.feedback)}</p>` : ''}<div class="button-row"><button data-approve="approved" class="btn primary">承認</button><button data-approve="rejected" class="btn">差し戻し</button></div><textarea class="review-feedback" placeholder="修正内容を入力"></textarea></div></article>`).join('') || '<div class="empty">キャラクター未生成</div>'}
    <article class="review-card storyboard" data-review="storyboard">${image ? `<button class="review-media storyboard-review-image" data-open-storyboard-image><img src="${fileUrl(p.slug, image)}" alt="絵コンテ画像"><span>拡大して確認</span></button>` : ''}<div class="review-copy"><span class="status ${storyboard.status}">${storyboard.status}</span><span class="storyboard-mode-chip">${STORYBOARD_MODE_LABELS[mode]}</span><h3>絵コンテ</h3><p>${scenes().length}シーン・合計${timelineDuration().toFixed(1)}秒</p>${mode !== 'image' ? '<button class="link-btn" data-open-storyboard>文字絵コンテを確認</button>' : ''}${mode !== 'text' && !image ? '<p class="missing-storyboard-image">絵コンテ画像の生成待ち</p>' : ''}<div class="button-row"><button data-approve="approved" class="btn primary" ${ready ? '' : 'disabled'}>承認</button><button data-approve="rejected" class="btn">差し戻し</button></div><textarea class="review-feedback" placeholder="カット・尺・構図の修正内容"></textarea></div></article></div>`;
};

const wireApprovalActions = (root) => {
  $$('[data-open-storyboard]', root).forEach((button) => button.addEventListener('click', () => { state.selectedAsset = { kind: 'document', name: '絵コンテ', text: state.project.artifacts.storyboard }; setMode('editor'); renderPreview(); }));
  $$('[data-open-storyboard-image]', root).forEach((button) => button.addEventListener('click', () => openStoryboardImage()));
  $$('.review-card [data-approve]', root).forEach((button) => button.addEventListener('click', async () => {
    const card = button.closest('.review-card'); const status = button.dataset.approve; const feedback = $('.review-feedback', card)?.value.trim() || '';
    if (status === 'rejected' && !feedback) return toast('差し戻し理由を入力してください', 'error');
    const type = card.dataset.review;
    try {
      const result = await api(`/api/projects/${state.project.slug}/approvals`, { method: 'POST', body: JSON.stringify({ type, name: card.dataset.name, status, feedback }) });
      state.project.approvals = result.approvals; renderStudio(); toast(status === 'approved' ? '承認しました' : '差し戻しました', 'success');
    } catch (error) { toast(error.message, 'error'); }
  }));
};

const renderReview = () => {
  $('#right-body').innerHTML = renderReviewContent(state.project);
  wireApprovalActions($('#right-body'));
};

const renderRightDock = () => {
  $$('#right-tabs .panel-tab').forEach((button) => button.classList.toggle('active', button.dataset.tab === state.rightTab));
  if (!state.project) { $('#right-body').innerHTML = '<div class="empty">プロジェクト未選択</div>'; return; }
  if (state.rightTab === 'inspector') renderInspector();
  else if (state.rightTab === 'cinema') renderCinemaPanel();
  else if (state.rightTab === 'ai') renderAiPanel();
  else renderReview();
};

const renderTimeline = () => {
  const body = $('#timeline-body');
  if (!state.timeline || scenes().length === 0) { body.innerHTML = '<div class="empty">絵コンテが確定するとシーンタイムラインが作成されます</div>'; return; }
  const pps = Number(state.timeline.settings.zoom || 48); const duration = timelineDuration(); const width = Math.max(900, duration * pps + 120); const starts = sceneStarts();
  const ticks = Array.from({ length: Math.ceil(duration) + 1 }, (_, second) => `<span class="ruler-tick ${second % 5 === 0 ? 'major' : ''}" style="left:${second * pps}px"><b>${second % 5 === 0 ? formatTime(second).slice(3, 8) : ''}</b></span>`).join('');
  const clipHtml = scenes().map((scene, index) => `<div class="timeline-clip v${index % 6} ${scene.id === state.selectedSceneId ? 'selected' : ''}" data-scene="${scene.id}" style="left:${starts[index] * pps}px;width:${Math.max(36, scene.duration * pps - 2)}px">
      <span class="trim-handle left" data-edge="left"></span><div class="clip-head"><strong>${scene.number}. ${esc(scene.name)}</strong><span>${scene.duration.toFixed(1)}s</span></div><div class="clip-filmstrip">${Array.from({ length: Math.max(2, Math.ceil(scene.duration / 1.4)) }, () => '<i></i>').join('')}</div><div class="clip-badges"><span>${strategyLabel(scene)}</span>${scene.cinema?.modelAdapter ? `<span class="model-badge">${esc(scene.cinema.modelAdapter)}</span>` : ''}<span title="${esc(scene.source?.asset || 'assets/clips/main.mp4')}">🎞 ${esc((scene.source?.asset || 'main.mp4').split('/').at(-1))}</span>${scene.references?.background ? '<span>背景</span>' : ''}${scene.references?.props?.length ? `<span>小道具${scene.references.props.length}</span>` : ''}${scene.transition.type !== 'cut' ? `<span>${esc(scene.transition.type)}</span>` : ''}${scene.audio.muted ? '<span>Muted</span>' : ''}</div><span class="trim-handle right" data-edge="right"></span>
    </div>`).join('');
  const audioHtml = scenes().map((scene, index) => `<div class="audio-clip ${scene.audio.muted ? 'muted' : ''}" data-scene="${scene.id}" style="left:${starts[index] * pps}px;width:${Math.max(36, scene.duration * pps - 2)}px"><div class="waveform">${waveBars(scene, Math.max(8, Math.floor(scene.duration * 5)))}</div><span>${esc(scene.dialogue || '環境音')}</span></div>`).join('');
  const markerHtml = (state.timeline.markers ?? []).map((marker) => `<button class="timeline-marker" data-marker="${marker.id}" style="left:${marker.time * pps}px" title="${esc(marker.label)}">◆</button>`).join('');
  body.innerHTML = `<div class="timeline-scroll"><div class="timeline-canvas" style="width:${width}px"><div class="ruler" style="margin-left:96px;width:${width - 96}px">${ticks}</div><div class="track-row"><div class="track-header"><strong>V1</strong><span>Primary</span></div><div class="track-lane video-lane" style="width:${width - 96}px">${clipHtml}<div id="playhead" class="playhead" role="slider" aria-label="再生ヘッド" aria-valuemin="0" aria-valuemax="${duration}" aria-valuenow="${state.playhead}" title="ドラッグして再生位置を移動"></div>${markerHtml}</div></div><div class="track-row"><div class="track-header"><strong>A1</strong><span>Dialogue</span></div><div class="track-lane audio-lane" style="width:${width - 96}px">${audioHtml}</div></div><div class="track-row empty-track"><div class="track-header"><strong>A2</strong><span>Music/SFX</span></div><div class="track-lane" style="width:${width - 96}px"></div></div></div></div>`;
  $('#timeline-duration').textContent = `${duration.toFixed(1)}秒 · ${scenes().length} scenes`;
  $('#timeline-zoom').value = pps; $('#toggle-snap').checked = state.timeline.settings.snapping; $('#toggle-total').checked = state.timeline.settings.totalLock;
  $$('.timeline-clip', body).forEach(wireClip);
  $$('.audio-clip', body).forEach((clip) => clip.addEventListener('click', () => selectScene(clip.dataset.scene, true)));
  const videoLane = $('.video-lane', body);
  videoLane.addEventListener('pointerdown', (event) => {
    if (event.target !== event.currentTarget) return;
    const rect = event.currentTarget.getBoundingClientRect(); seekTimeline((event.clientX - rect.left) / pps, false);
  });
  $('#playhead', body).addEventListener('pointerdown', (event) => startPlayheadDrag(event, videoLane));
  updatePlayhead();
};

const waveBars = (scene, count) => Array.from({ length: count }, (_, i) => `<i style="height:${20 + ((i * 37 + scene.number * 13) % 75)}%"></i>`).join('');
const updatePlayhead = () => {
  const node = $('#playhead');
  if (!node || !state.timeline) return;
  node.style.left = `${state.playhead * Number(state.timeline.settings.zoom || 48)}px`;
  node.setAttribute('aria-valuenow', String(round3(state.playhead)));
};

const startPlayheadDrag = (event, lane) => {
  if (event.button !== 0 || !state.timeline) return;
  event.preventDefault(); event.stopPropagation();
  $('#preview-video')?.pause();
  document.body.classList.add('scrubbing');
  const pps = Number(state.timeline.settings.zoom || 48);
  const move = (pointerEvent) => {
    const rect = lane.getBoundingClientRect();
    seekTimeline((pointerEvent.clientX - rect.left) / pps, false);
  };
  const finish = () => {
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', finish);
    document.removeEventListener('pointercancel', finish);
    document.body.classList.remove('scrubbing');
  };
  move(event);
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', finish);
  document.addEventListener('pointercancel', finish);
};

const wireClip = (clip) => {
  clip.addEventListener('click', (event) => {
    if (event.target.classList.contains('trim-handle')) return;
    if (state.activeTool === 'blade') return bladeScene(clip.dataset.scene, event);
    selectScene(clip.dataset.scene, true);
  });
  $$('.trim-handle', clip).forEach((handle) => handle.addEventListener('pointerdown', (event) => startTrim(event, clip.dataset.scene, handle.dataset.edge)));
  if (state.activeTool === 'slip') clip.addEventListener('pointerdown', (event) => startSlip(event, clip.dataset.scene));
};

const startTrim = (event, sceneId, edge) => {
  event.preventDefault(); event.stopPropagation();
  const index = scenes().findIndex((scene) => scene.id === sceneId); if (index < 0) return;
  const original = clone(state.timeline); const startX = event.clientX; const pps = Number(state.timeline.settings.zoom || 48);
  const startDuration = scenes()[index].duration; const nextDuration = scenes()[index + 1]?.duration;
  document.body.classList.add('dragging');
  const move = (moveEvent) => {
    const delta = round3((moveEvent.clientX - startX) / pps * (edge === 'left' ? -1 : 1));
    state.timeline = clone(original);
    const current = state.timeline.scenes[index];
    const target = Math.max(0.2, startDuration + delta);
    current.duration = round3(target); current.lengthStrategy = strategyFor(current, target);
    if ((state.activeTool === 'roll' || state.timeline.settings.totalLock) && state.timeline.scenes[index + 1]) state.timeline.scenes[index + 1].duration = round3(Math.max(0.2, nextDuration - (target - startDuration)));
    recalcTimeline(); renderTimeline();
  };
  const up = () => {
    document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); document.body.classList.remove('dragging');
    state.undo.push({ label: `シーン${index + 1}の長さ調整`, timeline: original }); state.redo = []; setDirty(true); scheduleSave(); renderStudio();
  };
  document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
};

const startSlip = (event, sceneId) => {
  if (event.target.classList.contains('trim-handle')) return;
  const scene = scenes().find((item) => item.id === sceneId); if (!scene) return;
  const original = clone(state.timeline); const startX = event.clientX; const span = sourceDuration(scene); const pps = Number(state.timeline.settings.zoom || 48);
  const move = (moveEvent) => {
    const delta = (moveEvent.clientX - startX) / pps;
    state.timeline = clone(original); const target = state.timeline.scenes.find((item) => item.id === sceneId);
    const max = Math.max(0, Number(state.project.meta?.duration || timelineDuration()) - span);
    target.source.in = round3(clamp(scene.source.in + delta, 0, max)); target.source.out = round3(target.source.in + span); renderTimeline();
  };
  const up = () => { document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); state.undo.push({ label: `シーン${scene.number}をスリップ`, timeline: original }); state.redo = []; setDirty(true); scheduleSave(); renderStudio(); };
  document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
};

const bladeScene = (sceneId, event) => {
  const index = scenes().findIndex((scene) => scene.id === sceneId); const scene = scenes()[index]; if (!scene) return;
  const rect = event.currentTarget.getBoundingClientRect(); const at = clamp((event.clientX - rect.left) / rect.width * scene.duration, 0.3, scene.duration - 0.3);
  commit(`シーン${scene.number}を分割`, (timeline) => {
    const current = timeline.scenes[index]; const sourceAt = current.source.in + at * outputSpeed(current);
    const first = { ...clone(current), id: uid('scene'), duration: round3(at), source: { ...current.source, out: round3(sourceAt) }, sourceDuration: round3(sourceAt - current.source.in), name: `${current.name} A` };
    const second = { ...clone(current), id: uid('scene'), duration: round3(current.duration - at), source: { ...current.source, in: round3(sourceAt) }, sourceDuration: round3(current.source.out - sourceAt), name: `${current.name} B`, transition: { type: 'cut', duration: 0 } };
    timeline.scenes.splice(index, 1, first, second); timeline.scenes.forEach((item, i) => { item.order = i; }); state.selectedSceneId = second.id;
  });
};

const addMarker = () => commit('マーカーを追加', (timeline) => timeline.markers.push({ id: uid('marker'), time: round3(state.playhead), label: `Marker ${timeline.markers.length + 1}`, color: '#f5b14c' }));

const buildRenderSegments = () => scenes().map((scene) => ({
  asset: scene.source.asset, start: scene.source.in, end: scene.source.out, speed: outputSpeed(scene), crop: scene.crop, transform: scene.transform,
  audio: scene.audio, mute: scene.audio.muted || (scene.audio.detached && !scene.audio.asset && Object.keys(scene.audio.stems ?? {}).length === 0), transition: scene.transition,
}));

const exportTimeline = async () => {
  if (!state.project || scenes().length === 0) return;
  await saveTimeline();
  try {
    await api(`/api/projects/${state.project.slug}/render`, { method: 'POST', body: JSON.stringify({ segments: buildRenderSegments(), canvas: state.timeline.canvas }) });
    state.project.rendering = true; renderTopStatus(); renderRightDock(); toast('バックグラウンドで書き出しを開始しました', 'success'); schedulePoll();
  } catch (error) { toast(`書き出し失敗: ${error.message}`, 'error'); }
};

const renderStudio = () => {
  document.body.className = `mode-${state.mode}`;
  renderTopStatus(); renderBalance(); renderBrowser(); renderPreview(); renderRightDock(); renderTimeline(); renderDirector();
};

const appendCharacterDraft = (list, character = {}) => {
  if (list.children.length >= 8) return toast('キャラクターは最大8人まで設定できます', 'error');
  const row = document.createElement('div');
  row.className = 'character-create-row';
  row.innerHTML = `<label>名前<input data-character-name maxlength="80" placeholder="例：ミオ" value="${esc(character.name ?? '')}"></label><label>役割<input data-character-role maxlength="120" placeholder="例：主人公、相棒" value="${esc(character.role ?? '')}"></label><button type="button" class="character-remove" title="このキャラクターを削除" aria-label="キャラクターを削除">×</button><label class="character-description">人物像・外見・関係性<textarea data-character-description maxlength="1000" rows="2" placeholder="年齢、性格、服装、他キャラクターとの関係など">${esc(character.description ?? '')}</textarea></label>`;
  row.querySelector('.character-remove').addEventListener('click', () => {
    row.remove();
    $('#add-character').disabled = false;
  });
  list.append(row);
  $('#add-character').disabled = list.children.length >= 8;
};

const openNewProject = () => {
  $('#modal-title').textContent = '新規プロジェクト';
  $('#modal').hidden = false;
  $('#modal-body').innerHTML = `<form id="new-form" class="project-form">
    <label>タイトル<input name="title" required placeholder="短編タイトル"></label>
    <label class="wide">作りたい動画<textarea name="request" required rows="4" placeholder="登場人物、場所、出来事、雰囲気"></textarea></label>
    <label>スタイル<select name="style"><option value="anime">アニメ</option><option value="live">実写</option><option value="3d">3Dスタイライズド</option></select></label>
    <label>画面<select name="aspect"><option>16:9</option><option>9:16</option><option>1:1</option></select></label>
    <fieldset class="wide character-create-options"><legend>登場キャラクター（最大8人）</legend><p>指定した全員をCodexが設計し、1人ずつキャラクターシートと承認カードを作成します。空欄ならストーリーからAIが提案します。</p><div id="character-create-list"></div><button id="add-character" type="button" class="btn">＋ キャラクターを追加</button></fieldset>
    <fieldset class="wide cinema-create-options"><legend>制作方式</legend><label>モード<select name="productionMode"><option value="single-generation">Single Generation</option><option value="cinema-production">Cinema Production</option></select></label><label>目標尺<input name="cinemaDuration" type="number" min="15" max="60" step="1" value="30"><span>秒（Cinema時）</span></label><label>納品解像度<select name="resolution"><option value="1080p">Full HD</option><option value="4k" selected>4K Delivery</option></select></label><label>Montage Pacing<select name="pacing"><option value="single-shot">Single Shot</option><option value="calm">Calm</option><option value="dynamic" selected>Dynamic</option><option value="chaotic">Chaotic</option></select></label></fieldset>
    <fieldset class="wide"><legend>AI動画エンジン</legend>${Object.entries(state.engines).map(([id, engine]) => `<label class="engine-option"><input type="radio" name="engine" value="${id}" ${id === 'auto' ? 'checked' : ''}><span><strong>${id === 'auto' ? '✦ おまかせ' : engine.model}</strong><small>${esc(engine.label)}</small></span></label>`).join('')}</fieldset>
    <fieldset class="wide storyboard-options"><legend>絵コンテの確認形式</legend><label class="engine-option"><input type="radio" name="storyboardMode" value="text"><span><strong>文字のみ</strong><small>カット、カメラ、芝居、尺を文章で確認</small></span></label><label class="engine-option"><input type="radio" name="storyboardMode" value="image"><span><strong>画像のみ</strong><small>Codexが全シーンを1枚の絵コンテに作画</small></span></label><label class="engine-option"><input type="radio" name="storyboardMode" value="both" checked><span><strong>文字＋画像</strong><small>画と演出指示を並べて確認（おすすめ）</small></span></label><p>画像モードでも、動画生成に必要な構造化カットデータは内部で保持します。</p></fieldset>
    <div class="wide check-row"><label><input type="checkbox" name="dialogue" checked> セリフあり</label><label><input type="checkbox" name="narration"> ナレーション</label></div>
    <label>言語<input name="language" value="日本語"></label><label>クレジット上限<input name="creditLimit" type="number" value="100"></label>
    <button class="btn primary wide" type="submit">プロジェクトを作成</button>
  </form>`;
  const characterList = $('#character-create-list');
  appendCharacterDraft(characterList);
  $('#add-character').addEventListener('click', () => appendCharacterDraft(characterList));
  $('#new-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const characters = $$('.character-create-row', form).map((row) => ({
      name: $('[data-character-name]', row).value.trim(),
      role: $('[data-character-role]', row).value.trim(),
      description: $('[data-character-description]', row).value.trim(),
    })).filter((item) => item.name || item.role || item.description);
    if (characters.some((item) => !item.name)) return toast('役割や人物像を設定したキャラクターには名前を入力してください', 'error');
    const characterNames = characters.map((item) => item.name.normalize('NFKC').toLocaleLowerCase('ja-JP'));
    if (new Set(characterNames).size !== characterNames.length) return toast('キャラクター名は重複できません', 'error');
    const payload = Object.fromEntries(new FormData(form));
    payload.characters = characters; payload.dialogue = form.dialogue.checked; payload.narration = form.narration.checked; payload.nativeAudio = true; payload.cinemaDuration = Number(payload.cinemaDuration);
    try {
      const result = await api('/api/projects', { method: 'POST', body: JSON.stringify(payload) });
      $('#modal').hidden = true;
      await loadProjects();
      location.hash = `#/p/${result.slug}`;
      state.directorPhase = 0;
      state.mode = 'director';
      localStorage.setItem('higsgen-mode', 'director');
      await loadProject(result.slug);
      setMode('director');
      toast('企画案を確認してください。承認後は各工程を自動で進めます', 'success');
    } catch (error) { toast(error.message, 'error'); }
  });
};

const schedulePoll = () => {
  clearTimeout(state.pollTimer);
  if (state.project?.running || state.project?.rendering || EXECUTION_ACTIVE.has(latestExecution()?.status) || (state.project?.aiRequests ?? []).some((request) => AI_REQUEST_ACTIVE.has(request.status) && request.status !== 'needs-approval')) state.pollTimer = setTimeout(async () => {
    const wasRunning = state.project?.running;
    const target = state.project?.runningTarget;
    await loadProject(state.project.slug, { preserve: true });
    if (wasRunning && !state.project.running && target === 'ai-edit') {
      const latest = state.project.aiRequests?.[0];
      if (latest?.status === 'completed') toast(`${aiTypeLabel(latest.type)}が完了し、タイムラインへ反映されました`, 'success');
      else if (latest?.status === 'needs-approval') toast('実測クレジットが上限を超えています。AI Directorで承認してください', 'error');
      else if (latest?.status === 'failed') toast(`${aiTypeLabel(latest.type)}に失敗しました: ${latest.error || 'ログを確認してください'}`, 'error');
    } else if (wasRunning && !state.project.running && target && target !== 'video') {
      const status = workflowStageStatus(state.project, target);
      toast(status === 'pending' ? `${WORKFLOW_LABELS[target]}が完成しました。内容を確認してください` : `${WORKFLOW_LABELS[target]}の作成に失敗しました`, status === 'pending' ? 'success' : 'error');
    }
  }, 3500);
};

const loadProjects = async () => {
  let health;
  try {
    health = await api('/api/health');
  } catch {
    throw new Error('UIとサーバーのバージョンが一致しません。HIGSGENサーバーを再起動してください');
  }
  if (health.apiVersion !== 10) throw new Error('UIとサーバーのバージョンが一致しません。HIGSGENサーバーを再起動してください');
  const [projects, engines, balance] = await Promise.all([api('/api/projects'), api('/api/engines'), api('/api/balance')]);
  state.projects = projects.projects; state.engines = engines.engines; state.cinemaCapabilities = engines.cinema ?? {}; state.balance = balance;
  const select = $('#project-select'); select.innerHTML = `<option value="">プロジェクトを選択</option>${state.projects.map((project) => `<option value="${project.slug}">${esc(project.meta?.title || project.slug)}</option>`).join('')}`;
  renderBalance();
};

const loadProject = async (slug, { preserve = false } = {}) => {
  const result = await api(`/api/projects/${slug}`);
  if (!result.project?.timeline || result.project.timeline.version !== 2) {
    throw new Error('タイムラインAPIが利用できません。HIGSGENサーバーを再起動してください');
  }
  state.project = result.project;
  if (!preserve || !state.dirty) state.timeline = clone(result.project.timeline);
  state.project.runPrompt = result.runPrompt;
  $('#project-select').value = slug;
  if (!state.selectedSceneId || !scenes().some((scene) => scene.id === state.selectedSceneId)) state.selectedSceneId = scenes()[0]?.id ?? null;
  if (!preserve) { state.undo = []; state.redo = []; state.selectedAsset = null; state.playhead = 0; setDirty(false); }
  renderStudio(); schedulePoll();
};

const bindGlobal = () => {
  $$('.mode-btn').forEach((button) => button.addEventListener('click', () => setMode(button.dataset.mode)));
  $('#project-select').addEventListener('change', (event) => { if (event.target.value) { location.hash = `#/p/${event.target.value}`; loadProject(event.target.value); } });
  $('#btn-new').addEventListener('click', openNewProject); $('#btn-export').addEventListener('click', exportTimeline); $('#modal-close').addEventListener('click', () => { $('#modal').hidden = true; });
  $('#btn-undo').addEventListener('click', undo); $('#btn-redo').addEventListener('click', redo);
  $$('#browser-tabs .panel-tab').forEach((button) => button.addEventListener('click', () => { state.browserTab = button.dataset.tab; $$('#browser-tabs .panel-tab').forEach((item) => item.classList.toggle('active', item === button)); renderBrowser(); }));
  $$('#right-tabs .panel-tab').forEach((button) => button.addEventListener('click', () => { state.rightTab = button.dataset.tab; renderRightDock(); }));
  $$('.tool-btn').forEach((button) => button.addEventListener('click', () => { state.activeTool = button.dataset.tool; $$('.tool-btn').forEach((item) => item.classList.toggle('active', item === button)); renderTimeline(); }));
  $('#timeline-zoom').addEventListener('input', (event) => { state.timeline.settings.zoom = Number(event.target.value); renderTimeline(); });
  $('#toggle-snap').addEventListener('change', (event) => commit('スナップ設定', (timeline) => { timeline.settings.snapping = event.target.checked; }));
  $('#toggle-total').addEventListener('change', (event) => commit('全体尺固定設定', (timeline) => { timeline.settings.totalLock = event.target.checked; }));
  $('#btn-marker').addEventListener('click', addMarker); $('#btn-detach').addEventListener('click', () => { const scene = selectedScene(); if (!scene) return; commit('音声をデタッチ', (timeline) => { timeline.scenes.find((item) => item.id === scene.id).audio.detached = true; }); });
  $('#transport-play').addEventListener('click', () => { const video = $('#preview-video'); if (!video) return; video.paused ? video.play() : video.pause(); });
  $('#transport-start').addEventListener('click', () => seekTimeline(0)); $('#transport-end').addEventListener('click', () => seekTimeline(timelineDuration())); $('#transport-back').addEventListener('click', () => seekTimeline(state.playhead - 1)); $('#transport-forward').addEventListener('click', () => seekTimeline(state.playhead + 1));
  $$('.viewer-tool').forEach((button) => button.addEventListener('click', () => { const canvas = $('.canvas'); if (canvas) { canvas.classList.remove('safe', 'grid'); if (button.dataset.overlay !== 'none') canvas.classList.add(button.dataset.overlay); } $$('.viewer-tool').forEach((item) => item.classList.toggle('active', item === button)); }));
  $('#btn-fullscreen').addEventListener('click', () => $('#workspace').requestFullscreen?.());
  $('#ai-command').addEventListener('submit', handleAiCommand);
  document.addEventListener('keydown', handleShortcut);
};

const handleAiCommand = (event) => {
  event.preventDefault(); const input = $('#ai-command-input'); const instruction = input.value.trim(); if (!instruction) return;
  const match = instruction.match(/シーン\s*(\d+)/i); const scene = match ? scenes()[Number(match[1]) - 1] : selectedScene();
  const seconds = Number(instruction.match(/([\d.]+)\s*秒/)?.[1] ?? 0);
  let type = /延長/.test(instruction) ? 'extend' : /分離/.test(instruction) ? 'stem-separate' : /連続|一貫/.test(instruction) ? 'continuity' : /縦|9:16|リフレーム/.test(instruction) ? 'reframe' : /セリフ/.test(instruction) ? 'dialogue-rewrite' : 'regenerate';
  const extra = { instruction };
  if (type === 'extend' && scene) extra.targetDuration = round3(scene.duration + (seconds || 1));
  queueAiRequest(type, scene, extra); input.value = '';
};

const handleShortcut = (event) => {
  if (/INPUT|TEXTAREA|SELECT/.test(event.target.tagName)) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); event.shiftKey ? redo() : undo(); return; }
  if (event.code === 'Space') { event.preventDefault(); $('#transport-play').click(); return; }
  const tools = { a: 'select', b: 'blade', t: 'ripple', r: 'roll', s: 'slip' };
  if (tools[event.key.toLowerCase()]) $(`.tool-btn[data-tool="${tools[event.key.toLowerCase()]}"]`)?.click();
  if (event.key === 'm') addMarker();
};

const boot = async () => {
  bindGlobal(); setMode(state.mode);
  try {
    await loadProjects();
    const slug = location.hash.match(/^#\/p\/([^/]+)/)?.[1] || state.projects[0]?.slug;
    if (slug) await loadProject(slug); else renderStudio();
  } catch (error) { toast(`起動失敗: ${error.message}`, 'error'); }
};

boot();
