const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const esc = (value = '') => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const clone = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const round3 = (value) => Math.round(Number(value) * 1000) / 1000;
const clamp = (value, min, max) => Math.min(max, Math.max(min, Number(value)));
const uid = (prefix = 'id') => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const fileUrl = (slug, relative) => `/files/${encodeURIComponent(slug)}/${relative.split('/').map(encodeURIComponent).join('/')}`;

const state = {
  projects: [], project: null, timeline: null, engines: {}, cinemaCapabilities: {}, checkingBalance: false, higgsfield: null, higgsfieldGenerations: [], workerRuntime: null,
  marketing: null,
  marketingWorkflow: null,
  characterElements: [],
  marketingReferenceFile: null,
  marketingDraft: null,
  marketingPollTimer: null,
  mode: 'home', ready: false, browserTab: 'media', rightTab: 'inspector',
  selectedSceneId: null, selectedAsset: null, activeTool: 'select', previewKind: 'video',
  directorPhase: 0,
  undo: [], redo: [], dirty: false, saving: false, saveTimer: null, playhead: 0, pollTimer: null, pollError: null,
  timelineBaseline: null,
  timelineEpoch: 0, projectLoadSequence: 0,
};

const mediaAnalysisState = { slug: null, analyses: [], loaded: false, loading: false, starting: false, error: null, timer: null, sequence: 0 };
const editPlanState = { creating: false, applying: false, mode: 'black', plan: null, selected: [], snapshot: null, slug: null, error: null };
const setTimelineBaseline = (timeline, digest) => { state.timelineBaseline = { revision: Number(timeline?.revision ?? 0), digest }; state.timelineEpoch++; };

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
  const index = scenes().findIndex((scene, i) => time >= starts[i] && time < round3(starts[i] + scene.duration));
  return index >= 0 ? scenes()[index] : scenes().at(-1) ?? null;
};

const recalcTimeline = () => {
  if (!state.timeline) return;
  if (isLocalEdit()) scenes().forEach((scene, i) => { scene.order = i; scene.number = i + 1; });
  state.timeline.duration = timelineDuration();
  state.timeline.updatedAt = new Date().toISOString();
};

const setDirty = (value) => {
  state.dirty = value;
  renderTopStatus();
};

const commit = (label, mutate, { render = true } = {}) => {
  if (!state.timeline || editPlanState.applying) return;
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
  if (editPlanState.applying) return;
  const previous = state.undo.pop();
  if (!previous) return;
  state.redo.push({ label: previous.label, timeline: clone(state.timeline) });
  state.timeline = previous.timeline;
  setDirty(true); scheduleSave(); renderStudio(); toast(`元に戻しました: ${previous.label}`);
};

const redo = () => {
  if (editPlanState.applying) return;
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

const saveTimeline = async ({ refreshCinema = true } = {}) => {
  if (!state.project || !state.timeline || state.saving || !state.dirty || editPlanState.applying) return;
  const slug = state.project.slug;
  const submitted = JSON.stringify(state.timeline);
  let saved = false;
  state.saving = true; renderTopStatus();
  try {
    const result = await api(`/api/projects/${slug}/timeline`, { method: 'POST', body: JSON.stringify({ timeline: state.timeline, baseRevision: state.timelineBaseline?.revision, baseDigest: state.timelineBaseline?.digest }) });
    saved = true;
    if (state.project?.slug !== slug) return;
    setTimelineBaseline(result.timeline, result.timelineDigest);
    state.project.timeline = clone(result.timeline);
    for (const warning of result.warnings ?? []) toast(warning, 'error');
    if (JSON.stringify(state.timeline) === submitted) {
      state.timeline = result.timeline;
      setDirty(false);
      if (result.cinema) {
        state.project.cinema = result.cinema;
        if (refreshCinema && state.rightTab === 'cinema' && !$('#right-body').contains(document.activeElement)) renderRightDock();
      }
    }
  } catch (error) {
    if (state.project?.slug === slug) toast(`保存失敗: ${error.message}`, 'error');
  } finally {
    state.saving = false; renderTopStatus();
    if (state.dirty && (saved || state.project?.slug !== slug)) scheduleSave();
  }
};

const renderTopStatus = () => {
  const projectActivity = projectActivityStatus(state.project);
  const download = $('#render-download');
  const lastFile = state.project?.assets.out?.find((name) => name === `${state.project.slug}_edit.mp4`);
  download.hidden = !lastFile || state.project.rendering;
  if (lastFile) download.href = fileUrl(state.project.slug, `out/${lastFile}`) + '?download=1';
  $('#btn-export').disabled = !scenes().length || state.project?.rendering || editPlanState.applying;
  $('#btn-resolve').disabled = !scenes().length;
  $$('.start-options button').forEach((button) => { button.disabled = !state.ready || editPlanState.applying; });
  const activity = state.pollError
    ? { tone: 'failed', text: '⚠ 状態確認を再試行中' }
    : !isLocalEdit() && state.workerRuntime?.ready === false && projectActivity.tone !== 'running'
      ? { tone: 'failed', text: `⚠ AI実行不可 · ${state.workerRuntime.installed ? 'Claude未ログイン' : 'Claude未インストール'}` }
      : projectActivity;
  const text = state.saving ? '保存中…'
    : state.dirty ? '未保存の変更'
      : activity.text;
  $('#top-status').textContent = text;
  $('#top-status').className = `top-status ${state.dirty ? 'dirty' : activity.tone}`;
  $('#btn-undo').disabled = state.undo.length === 0 || editPlanState.applying;
  $('#btn-redo').disabled = state.redo.length === 0 || editPlanState.applying;
  $$('[data-create-edit-plan]').forEach((button) => { button.disabled = state.saving || state.dirty || editPlanState.creating || editPlanState.applying; });
};

const renderBalance = () => {
  const button = $('#balance');
  const credits = state.higgsfield?.account?.credits;
  const at = state.higgsfield?.updatedAt;
  button.disabled = state.checkingBalance;
  button.title = `Higgsfield 残高を再確認${at ? '（' + new Date(at).toLocaleTimeString('ja-JP') + ' 時点）' : ''}`;
  button.innerHTML = state.checkingBalance ? '確認中…' : credits == null ? '残高を確認' : `<strong>${Number(credits).toFixed(2)}</strong> cr ↻`;
};

const renderHome = () => {
  const search = $('#project-search');
  const list = $('#home-projects');
  if (!state.ready) return;
  search.hidden = state.projects.length === 0;
  const query = search.value.trim().toLocaleLowerCase();
  const last = state.project?.slug || localStorage.getItem('higsgen-last-project');
  const projects = state.projects.filter((p) => (p.meta?.title || p.slug).toLocaleLowerCase().includes(query));
  projects.sort((a, b) => Number(b.slug === last) - Number(a.slug === last)
    || (b.meta?.createdAt || '').localeCompare(a.meta?.createdAt || ''));
  list.innerHTML = projects.map((p) => {
    const project = state.project?.slug === p.slug ? state.project : p;
    const kind = p.meta?.projectType === 'local-edit' ? '動画編集' : p.meta?.musicVideo ? '歌唱MV' : p.meta?.marketingCampaignId ? '広告' : '動画';
    const status = project.rendering ? '書き出し中' : project.running ? '処理中' : project.generation === 'done' ? '出力あり' : '';
    return `<button type="button" class="home-project" data-project="${esc(p.slug)}">
      <span class="project-kind">${kind}</span><strong>${esc(p.meta?.title || p.slug)}</strong>
      <small>${status || (p.slug === last ? '前回開いた作品' : '')}</small><span aria-hidden="true">→</span>
    </button>`;
  }).join('') || `<p>${query ? '該当するプロジェクトがありません。' : '作成したプロジェクトがここに並びます。'}</p>`;
};

const setMode = (mode) => {
  if (mode === 'editor' && !state.project) mode = 'home';
  const hash = mode === 'editor' ? `#/p/${state.project.slug}` : mode === 'home' ? '#/' : `#/${mode}`;
  if ((location.hash || '#/') !== hash) history.pushState(null, '', hash);
  if (mode === 'editor') localStorage.setItem('higsgen-last-project', state.project.slug);
  $('#preview-video')?.pause();
  state.mode = mode;
  $$('.mode-btn').forEach((button) => {
    const active = button.dataset.mode === mode;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
    button.hidden = button.dataset.mode === 'editor' && !state.project;
  });
  $('#home-stage').hidden = mode !== 'home';
  $('#marketing-stage').hidden = mode !== 'marketing';
  $('#growth-stage').hidden = mode !== 'growth';
  renderStudio();
  if (mode === 'marketing' && state.marketing) api('/api/marketing').then((result) => {
    state.marketing = result.marketing;
    state.marketingWorkflow = result.workflow;
    if (state.mode === 'marketing' && !$('#marketing-campaign-form')?.contains(document.activeElement)) renderMarketing();
  }).catch((error) => toast(`制作フローの更新に失敗しました: ${error.message}`, 'error'));
};

const openProject = async (slug, tab) => {
  if (!slug) return;
  if (slug !== state.project?.slug) {
    await saveTimeline();
    if (state.dirty || state.saving || editPlanState.applying) {
      toast('変更を保存してから切り替えてください。', 'error');
      return;
    }
    try { await loadProject(slug); }
    catch (error) { toast(error.message, 'error'); return; }
    if (state.project?.slug !== slug) return;
  }
  if (tab) state.rightTab = tab;
  setMode('editor');
  if (!isLocalEdit() && latestExecution()) refreshHiggsfield();
};

const openRoute = async () => {
  const slug = location.hash.match(/^#\/p\/([a-z0-9-]+)$/)?.[1];
  if (slug) {
    if (!state.projects.some((p) => p.slug === slug)) await loadProjects();
    if (state.projects.some((p) => p.slug === slug)) return openProject(slug);
    history.replaceState(null, '', '#/');
    toast('このプロジェクトは見つかりません。続きから開く作品を選んでください。');
  }
  setMode(({ '#/marketing': 'marketing', '#/growth': 'growth' })[location.hash] || 'home');
};

const compactNumber = (value) => new Intl.NumberFormat('ja-JP', { notation: 'compact', maximumFractionDigits: 1 }).format(Number(value || 0));
const percentValue = (value, digits = 1) => `${(Number(value || 0) * 100).toFixed(digits)}%`;
const marketingDate = (value) => new Date(value).toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric', weekday: 'short', timeZone: 'Asia/Tokyo' });
const marketingProductionStyle = (campaign) => ({ photorealistic: 'live', anime: 'anime', '3d': '3d' }[
  campaign?.assetReferences?.characterStyle || state.marketing?.assets?.characterSheet?.style
] || 'live');

const marketingProductionCharacters = (campaign) => {
  const avatar = campaign?.assetReferences?.registeredAvatar;
  return avatar?.id ? [{ elementId: avatar.id, name: avatar.name, role: '出演者', description: avatar.canonicalDescription }] : [];
};

const marketingWorkflowGroups = (workflow) => {
  const definitions = [
    { key: 'prepare', label: '素材を準備', keys: ['assets', 'character'] },
    { key: 'concept', label: '広告案を作成', keys: ['concept'] },
    { key: 'review', label: '内容を確認', keys: ['brief', 'story', 'characters', 'storyboard'] },
    { key: 'finish', label: '生成・仕上げ', keys: ['video', 'edit'] },
  ];
  return definitions.map((group) => {
    const steps = (workflow?.steps ?? []).filter((step) => group.keys.includes(step.key));
    const active = steps.find((step) => step.key === workflow?.current?.key);
    const status = steps.length && steps.every((step) => ['done', 'skipped'].includes(step.status)) ? 'done'
      : steps.some((step) => step.status === 'failed') ? 'failed'
        : active?.status ?? (steps.some((step) => step.status === 'running') ? 'running' : steps.some((step) => step.status === 'current') ? 'current' : 'blocked');
    return { ...group, status, detail: active?.detail ?? (status === 'done' ? '完了' : '前の段階が終わると開始できます') };
  });
};

const captureMarketingDraft = (form) => {
  state.marketingDraft = Object.fromEntries([...new FormData(form).entries()].filter(([, value]) => typeof value === 'string'));
  state.marketingReferenceFile = form.elements.adReference?.files?.[0] || state.marketingReferenceFile;
};

const restoreMarketingDraft = (form) => {
  for (const [name, value] of Object.entries(state.marketingDraft ?? {})) {
    const control = form.elements.namedItem(name);
    if (control && 'value' in control) control.value = value;
  }
};

const uploadMarketingImage = async (kind, input, form) => {
  const file = input.files[0];
  if (!file) return;
  captureMarketingDraft(form);
  input.closest('.ms-upload-card')?.classList.add('loading');
  try {
    const response = await fetch(`/api/marketing/assets?kind=${encodeURIComponent(kind)}`, {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'X-File-Name': encodeURIComponent(file.name),
        'X-HIGSGEN-CSRF': '1',
      },
      body: file,
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    state.marketing = result.marketing;
    state.marketingWorkflow = result.workflow ?? state.marketingWorkflow;
    renderMarketing();
    toast(`${kind === 'product' ? '商品' : 'アバター'}画像をアップロードしました`, 'success');
  } catch (error) {
    input.closest('.ms-upload-card')?.classList.remove('loading');
    input.value = '';
    toast(error.message, 'error');
  }
};

const scheduleMarketingCharacterSheetPoll = () => {
  clearTimeout(state.marketingPollTimer);
  const status = state.marketing?.assets?.characterSheet?.status;
  if (!['queued', 'running'].includes(status)) return;
  state.marketingPollTimer = setTimeout(async () => {
    const previous = state.marketing?.assets?.characterSheet;
    try {
      const result = await api('/api/marketing');
      state.marketing = result.marketing;
      state.marketingWorkflow = result.workflow;
      if (state.mode === 'marketing') renderMarketing();
      const current = state.marketing?.assets?.characterSheet;
      if (previous?.status !== current?.status && current?.status === 'ready') toast('キャラクターシートが完成しました', 'success');
      if (previous?.status !== current?.status && current?.status === 'failed') toast(`キャラクターシート生成に失敗しました: ${current.error}`, 'error');
    } catch (error) {
      toast(`キャラクターシートの状態確認に失敗しました: ${error.message}`, 'error');
    }
    scheduleMarketingCharacterSheetPoll();
  }, 3000);
};

const workflowStatusLabel = (status) => ({
  done: '完了', skipped: '任意', current: '現在地', running: '処理中', failed: '要確認', blocked: '未着手',
}[status] || status);

const renderMarketingWorkflow = (workflow) => {
  if (!workflow?.steps?.length) return '';
  const current = workflow.current;
  const groups = marketingWorkflowGroups(workflow);
  return `<section class="marketing-flow-map" aria-label="動画制作ワークフロー">
    <div class="marketing-flow-head"><div class="marketing-flow-stop ${esc(current.status)}"><h2>次にすること</h2><div><strong>${esc(current.label)}で待機中</strong><small>${esc(current.detail)}</small></div></div>${current.action ? `<button class="btn primary" id="marketing-workflow-action" type="button">${esc(current.action.label)} →</button>` : ''}</div>
    <ol class="marketing-flow-steps">${groups.map((group, index) => `<li class="${esc(group.status)}" ${group.keys.includes(current.key) ? 'aria-current="step"' : ''}><span>${group.status === 'done' ? '✓' : String(index + 1)}</span><div><strong>${esc(group.label)}</strong><small>${esc(workflowStatusLabel(group.status))}</small></div></li>`).join('')}</ol>

  </section>`;
};

const handleMarketingWorkflowAction = async () => {
  const action = state.marketingWorkflow?.current?.action;
  if (!action) return;
  if (action.kind === 'scroll') {
    const character = state.marketingWorkflow.current.key === 'character';
    if (character) $('.ms-options').open = true;
    const target = character ? $('.ms-character-builder') : document.getElementById(action.target);
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  if (action.kind === 'create-project') {
    const campaign = state.marketing?.campaigns?.find((item) => item.id === action.campaignId);
    const variant = campaign?.variants?.find((item) => item.id === action.variantId);
    if (!campaign || !variant) return toast('制作へ送る広告案が見つかりません', 'error');
    openNewProject({ title: `${campaign.productName}｜${variant.name}`, request: variant.brief, duration: variant.duration, marketing: true, style: marketingProductionStyle(campaign), characters: marketingProductionCharacters(campaign), campaignId: campaign.id, variantId: variant.id, referenceFile: campaign.adReferenceName === state.marketingReferenceFile?.name ? state.marketingReferenceFile : null });
    return;
  }
  if (!action.projectSlug) return;
  await openProject(action.projectSlug, action.kind === 'project-editor' ? 'inspector' : 'review');
};

const renderMarketing = () => {
  const stage = $('#marketing-stage');
  if (!stage) return;
  const marketing = state.marketing;
  if (!marketing) {
    stage.innerHTML = '<div class="growth-empty">Marketing Studioを読み込んでいます…</div>';
    return;
  }
  const formats = [
    ['ugc', 'UGC', '自然な口コミ', '◉'], ['tutorial', 'Tutorial', '使い方を実演', '01'], ['unboxing', 'Unboxing', '開封と第一印象', '□'],
    ['product-review', 'Product Review', '商品を徹底レビュー', '✦'], ['hyper-motion', 'Hyper Motion', '高速CGI広告', '↗'], ['wild-card', 'Wild Card', '意外性で止める', '⚡'],
  ];
  const campaigns = marketing.campaigns ?? [];
  const products = marketing.products ?? [];
  const variants = campaigns.flatMap((campaign) => campaign.variants ?? []);
  const averageScore = variants.length ? Math.round(variants.reduce((sum, variant) => sum + Number(variant.viralityScore || 0), 0) / variants.length) : '—';
  const productImage = marketing.assets?.productImage ?? null;
  const avatarImage = marketing.assets?.avatar ?? null;
  const characterSheet = avatarImage && marketing.assets?.characterSheet?.avatarAssetId === avatarImage?.id ? marketing.assets.characterSheet : null;
  const sheetActive = ['queued', 'running'].includes(characterSheet?.status);
  const registeredAvatars = registeredCharacterElements();
  const selectedRegisteredAvatar = registeredAvatars.find((item) => item.id === state.marketingDraft?.registeredAvatarId) ?? null;
  const selectedRegisteredAvatarUrl = elementReferenceUrl(selectedRegisteredAvatar);
  const optionsOpen = $('.ms-options', stage)?.open || sheetActive;
  stage.innerHTML = `<div class="marketing-shell">
    <header class="marketing-hero">
      <div><span class="eyebrow">MARKETING STUDIO</span><h1>商品から、売れるショート広告へ。</h1></div>
      <div class="marketing-hero-side"><button id="btn-library" class="btn" type="button">広告一覧　${campaigns.length}</button><button id="btn-new-marketing" class="btn" type="button">＋ 新しい広告</button></div>
    </header>
    ${renderMarketingWorkflow(state.marketingWorkflow)}
    <section class="marketing-workbench">
      <form id="marketing-campaign-form" class="marketing-builder">
        <div class="ms-section-head"><span>01</span><div><strong>商品を追加</strong><small>商品名と魅力を入力するとプレビューに反映されます</small></div></div>
        <div class="ms-field-grid"><label><span>商品名 <em>必須</em></span><input name="productName" required placeholder="例：HIGSGEN Coffee"></label><label><span>伝えたい魅力 <em>必須</em></span><input name="promise" required placeholder="例：忙しい朝でも10秒で本格コーヒー"></label></div>
        <label class="ms-upload-card ms-product-upload ${productImage ? 'has-image' : ''}"><input id="marketing-product-image" name="productImage" type="file" accept="image/png,image/jpeg,image/webp" hidden><span class="ms-upload-preview">${productImage ? `<img src="${esc(productImage.url)}" alt="アップロード済み商品画像">` : '<b>＋</b>'}</span><span><strong>商品画像</strong><small>${productImage ? esc(productImage.name) : 'PNG・JPEG・WebP／最大20MB'}</small></span><em>${productImage ? '変更' : 'アップロード'}</em></label>
        <div class="ms-section-head"><span>02</span><div><strong>配信先と内容</strong><small>動画の形式と長さを選んでください</small></div></div>
        <div class="platform-choice"><label><input type="radio" name="platform" value="tiktok" checked><span>♪ TikTok</span></label><label><input type="radio" name="platform" value="youtube"><span>▶ YouTube Shorts</span></label><label><input type="radio" name="platform" value="both"><span>＋ 両方</span></label></div>
        <div class="format-grid">${formats.map(([id, label, copy, icon], index) => `<label class="format-card"><input type="radio" name="format" value="${id}" ${index === 0 ? 'checked' : ''}><span class="format-icon">${icon}</span><strong>${label}</strong><small>${copy}</small></label>`).join('')}</div>
        <div class="ms-field-grid"><label><span>広告案の数</span><select name="variations"><option>3</option><option selected>5</option><option>10</option></select></label><label><span>長さ（秒）</span><input name="duration" type="number" min="4" max="30" step="1" value="15"></label></div>
        <details class="ms-options" ${optionsOpen ? 'open' : ''}>
          <summary>演出・出演者などの設定（任意）</summary>
          <div class="ms-field-grid">
            <label class="ms-url-field"><span>商品URL（任意）</span><div><input name="productUrl" type="url" placeholder="https://your-product.com"><b>↗</b></div></label>
            <label><span>作り方</span><select name="creativeSource"><option value="direction">演出を指定</option><option value="reference">参考動画を使う</option></select></label>
          </div>
        <label id="ad-reference-field" hidden><span>広告リファレンス</span><input name="adReference" type="file" accept="video/mp4,video/quicktime"><small>使用許諾のある広告を、構成・テンポ・ナレーションの参考にします</small></label>
        <div id="direction-fields" class="ms-field-grid"><label><span>冒頭3秒の見せ方</span><input name="hook" placeholder="例：朝の失敗を先に見せる"></label><label><span>撮影シーン</span><input name="setting" placeholder="例：自然光のキッチン"></label></div>
        <div class="ms-field-grid"><label><span>出演者</span><input name="presenter" placeholder="例：親しみやすい20代クリエイター"></label><label><span>最後の呼びかけ</span><input name="cta" placeholder="例：プロフィールから試す"></label></div>
        <section class="ms-character-builder">
          <div class="ms-character-source">
            <label class="ms-registered-avatar"><span>登録済みアバターを参照</span><select name="registeredAvatarId"><option value="">新しく画像をアップロードする／人物なし</option>${registeredAvatars.map((element) => `<option value="${esc(element.id)}" ${selectedRegisteredAvatar?.id === element.id ? 'selected' : ''}>${esc(element.name)}</option>`).join('')}</select><small>共有ライブラリの登録済みElementから本人情報と参照画像を引き継ぎます</small></label>
            <label class="ms-upload-card ms-avatar-upload ${avatarImage ? 'has-image' : ''}"><input id="marketing-avatar-image" name="avatarImage" type="file" accept="image/png,image/jpeg,image/webp" hidden><span class="ms-upload-preview avatar">${avatarImage ? `<img src="${esc(avatarImage.url)}" alt="アップロード済みアバター画像">` : '<b>＋</b>'}</span><span><strong>アバター画像</strong><small>${avatarImage ? esc(avatarImage.name) : '顔と衣装が分かる画像を追加'}</small></span><em>${avatarImage ? '変更' : 'アップロード'}</em></label>
            <div class="ms-character-fields"><label><span>キャラクター名</span><input name="avatarName" placeholder="例：Mika"></label><label><span>人物・衣装の固定指定</span><input name="avatarDescription" placeholder="例：赤いジャケット、黒髪ボブ"></label><label><span>シートのスタイル</span><select name="avatarStyle"><option value="photorealistic">フォトリアル</option><option value="anime">アニメ</option><option value="3d">3Dスタイライズド</option></select></label><button id="btn-create-character-sheet" class="btn primary" type="button" ${!avatarImage || selectedRegisteredAvatar || sheetActive ? 'disabled' : ''}>${selectedRegisteredAvatar ? '登録済みアバターを使用' : sheetActive ? 'シートを生成中…' : '✦ キャラクターシートを作成'}</button></div>
          </div>
          <div class="ms-character-result ${selectedRegisteredAvatar ? 'registered' : characterSheet?.status || 'empty'}">${selectedRegisteredAvatar ? `${selectedRegisteredAvatarUrl ? `<img src="${esc(selectedRegisteredAvatarUrl)}" alt="${esc(selectedRegisteredAvatar.name)}の登録済み参照画像">` : ''}<span class="ms-sheet-state"><b>ELEMENT</b><strong>${esc(selectedRegisteredAvatar.name)}</strong><small>${esc(selectedRegisteredAvatar.canonicalDescription || '共有ライブラリの登録済みアバター')}</small></span>` : characterSheet?.status === 'ready' ? `<img src="${esc(characterSheet.outputUrl)}" alt="${esc(characterSheet.characterName)}のキャラクターシート"><span><strong>${esc(characterSheet.characterName)}</strong><small>${characterSheet.width}×${characterSheet.height} · Codex Image2</small></span>` : characterSheet?.status === 'failed' ? `<span class="ms-sheet-state error"><strong>生成に失敗しました</strong><small>${esc(characterSheet.error)}</small></span>` : sheetActive ? '<span class="ms-sheet-state"><b class="ms-spinner"></b><strong>Codex Image2で作成中</strong><small>本人性を保った16:9三面シートを生成しています</small></span>' : '<span class="ms-sheet-state"><b>3 VIEW</b><strong>キャラクターシート</strong><small>正面衣装・背面全身・顔3/4クローズアップ</small></span>'}</div>
        </section>
        </details>
        <button class="btn primary wide ms-generate" type="submit"><span>✦</span> ${marketing.demo ? '最初の広告案を生成' : '広告バリエーションを生成'}</button>
        <p class="ms-credit-note">広告案の作成では動画クレジットを消費しません。</p>
      </form>
      <aside class="marketing-preview">
        <div class="preview-head"><div><span class="eyebrow">LIVE PREVIEW</span><strong>仕上がりイメージ</strong></div><span class="score-badge">${variants.length ? `平均スコア ${averageScore}` : productImage ? '商品画像' : 'サンプル'}</span></div>
        <div class="ms-phone"><div class="ms-phone-top"><span>9:16</span><span class="ms-phone-duration">15 SEC</span></div><div class="ms-phone-scene ${productImage ? 'has-product-image' : ''}"><span class="ms-phone-format">UGC</span>${productImage ? `<img class="ms-phone-product-image" src="${esc(productImage.url)}" alt="">` : '<div class="concept-can" aria-hidden="true"><b>LUMÉ</b><i>BOTANICAL<br>SPARKLING</i></div>'}<strong class="ms-phone-product">LUMÉ</strong><p class="ms-phone-hook">最初の3秒でスクロールを止める</p><div class="ms-caption">詳しく見る →</div></div><div class="ms-phone-controls"><span>◉ CONCEPT</span><span>CC</span></div></div>
        <div class="ms-preview-specs"><div><span>OUTPUT</span><strong>TikTok · 1080×1920</strong></div><div><span>ENGINE</span><strong>Seedance · Native Audio</strong></div><div><span>EDITABLE</span><strong>Script · Hook · CTA · Timing</strong></div></div>
        <div class="brand-kit"><span>BRAND KIT</span><div><i style="--swatch:${esc(marketing.brandKit?.colors?.[0] || '#25f4ee')}"></i><i style="--swatch:${esc(marketing.brandKit?.colors?.[1] || '#fe2c55')}"></i><strong>${esc(marketing.brandKit?.name || 'Default brand')}</strong></div></div>
      </aside>
    </section>
    <section class="campaign-library">
      <div class="campaign-library-head"><div><span class="eyebrow">CREATIVE LIBRARY</span><h2>広告キャンペーン</h2></div><span>${products.length} products · ${variants.length} variations</span></div>
      ${campaigns.length ? `<div class="campaign-grid">${campaigns.map((campaign) => `<article class="campaign-card"><div class="campaign-card-head"><span>${esc(campaign.platformLabel)}</span><div><b>${esc(campaign.formatLabel)}</b><button type="button" data-delete-campaign="${esc(campaign.id)}" aria-label="${esc(campaign.productName)}のキャンペーンを削除">削除</button></div></div><div class="campaign-product"><div>${esc(campaign.productName.slice(0, 1).toUpperCase())}</div><span><strong>${esc(campaign.productName)}</strong><small>${esc(campaign.promise)}</small></span></div><div class="variant-strip">${campaign.variants.slice(0, 3).map((variant) => `<button type="button" data-campaign="${esc(campaign.id)}" data-variant="${esc(variant.id)}"><span>${esc(variant.name)}</span><strong>${variant.viralityScore}</strong><small>${esc(variant.hook)}</small></button>`).join('')}</div><button class="btn wide" type="button" data-campaign="${esc(campaign.id)}" data-variant="${esc(campaign.variants[0]?.id)}">最有力案を制作フローへ →</button></article>`).join('')}</div>` : '<div class="campaign-empty"><span>✦</span><strong>商品情報を入れて、最初の広告バリエーションを作りましょう</strong><small>UGC、Tutorial、Unboxingなど6フォーマットに対応</small></div>'}
    </section>
  </div>`;

  const form = $('#marketing-campaign-form', stage);
  restoreMarketingDraft(form);
  $('#btn-library').onclick = () => $('.campaign-library', stage).scrollIntoView({ behavior: 'smooth' });
  $('#btn-new-marketing', stage).addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const result = await api('/api/marketing/new', { method: 'POST', body: '{}' });
      state.marketing = result.marketing;
      state.marketingWorkflow = result.workflow;
      state.marketingDraft = null;
      state.marketingReferenceFile = null;
      $('.ms-options', stage).open = false;
      renderMarketing();
      document.getElementById('marketing-campaign-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      toast('新しい広告を作成できます', 'success');
    } catch (error) {
      button.disabled = false;
      toast(error.message, 'error');
    }
  });
  const updatePreview = () => {
    const selectedFormat = formats.find(([id]) => id === form.elements.format.value) ?? formats[0];
    $('.ms-phone-format', stage).textContent = selectedFormat[1];
    $('.ms-phone-product', stage).textContent = form.elements.productName.value.trim() || (productImage ? '商品名' : 'LUMÉ');
    $('.ms-phone-hook', stage).textContent = form.elements.hook.value.trim() || form.elements.promise.value.trim() || (productImage ? '伝えたい魅力' : 'ひと口で、日常にきらめきを。');
    $('.ms-caption', stage).textContent = form.elements.cta.value.trim() || '詳しく見る →';
    $('.ms-phone-duration', stage).textContent = `${clamp(form.elements.duration.value || 15, 4, 30)} SEC`;
    const platform = form.elements.platform.value === 'youtube' ? 'YouTube Shorts' : form.elements.platform.value === 'both' ? 'TikTok · Shorts' : 'TikTok';
    $('.ms-preview-specs strong', stage).textContent = `${platform} · 1080×1920`;
  };
  const syncCreativeSource = () => {
    const reference = form.elements.creativeSource.value === 'reference';
    $('#ad-reference-field', form).hidden = !reference;
    $('#direction-fields', form).hidden = reference;
  };
  form.addEventListener('input', () => { captureMarketingDraft(form); updatePreview(); });
  form.elements.creativeSource.addEventListener('change', syncCreativeSource);
  form.elements.registeredAvatarId.addEventListener('change', () => {
    const avatar = registeredAvatars.find((item) => item.id === form.elements.registeredAvatarId.value);
    if (avatar) {
      form.elements.avatarName.value = avatar.name;
      form.elements.avatarDescription.value = avatar.canonicalDescription ?? '';
    }
    captureMarketingDraft(form);
    renderMarketing();
  });
  $('#marketing-product-image', form).addEventListener('change', (event) => uploadMarketingImage('product', event.currentTarget, form));
  $('#marketing-avatar-image', form).addEventListener('change', (event) => uploadMarketingImage('avatar', event.currentTarget, form));
  $('#btn-create-character-sheet', form).addEventListener('click', async (event) => {
    captureMarketingDraft(form);
    const button = event.currentTarget;
    button.disabled = true; button.textContent = 'シートを生成しています…';
    try {
      const result = await api('/api/marketing/character-sheets', {
        method: 'POST',
        body: JSON.stringify({
          characterName: form.elements.avatarName.value,
          description: form.elements.avatarDescription.value,
          style: form.elements.avatarStyle.value,
        }),
      });
      state.marketing = result.marketing;
      state.marketingWorkflow = result.workflow ?? state.marketingWorkflow;
      renderMarketing();
      scheduleMarketingCharacterSheetPoll();
      toast('Codex Image2でキャラクターシート生成を開始しました', 'success');
    } catch (error) {
      button.disabled = false; button.textContent = '✦ キャラクターシートを作成'; toast(error.message, 'error');
    }
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = $('button[type="submit"]', form);
    submit.disabled = true; submit.textContent = '広告案を設計しています…';
    try {
      state.marketingReferenceFile = form.elements.adReference.files[0] || state.marketingReferenceFile;
      const payload = {
        productUrl: form.elements.productUrl.value,
        productName: form.elements.productName.value,
        promise: form.elements.promise.value,
        platform: form.elements.platform.value,
        format: form.elements.format.value,
        hook: form.elements.hook.value,
        setting: form.elements.setting.value,
        presenter: form.elements.presenter.value,
        cta: form.elements.cta.value,
        characterStyle: form.elements.avatarStyle.value,
        registeredAvatarId: form.elements.registeredAvatarId.value,
        duration: Number(form.elements.duration.value),
        variations: Number(form.elements.variations.value),
        adReferenceName: state.marketingReferenceFile?.name || '',
      };
      const result = await api('/api/marketing/campaigns', { method: 'POST', body: JSON.stringify(payload) });
      state.marketing = result.marketing; state.marketingWorkflow = result.workflow; state.marketingDraft = null;
      renderMarketing();
      $('.campaign-library', stage).scrollIntoView({ behavior: 'smooth', block: 'start' });
      toast(`${result.campaign.variants.length}本の広告案を生成しました`, 'success');
    } catch (error) { toast(error.message, 'error'); submit.disabled = false; submit.innerHTML = '<span>✦</span> 広告バリエーションを生成'; }
  });
  $$('[data-campaign][data-variant]', stage).forEach((button) => button.addEventListener('click', () => {
    const campaign = campaigns.find((item) => item.id === button.dataset.campaign);
    const variant = campaign?.variants.find((item) => item.id === button.dataset.variant);
    if (campaign && variant) openNewProject({ title: `${campaign.productName}｜${variant.name}`, request: variant.brief, duration: variant.duration, marketing: true, style: marketingProductionStyle(campaign), characters: marketingProductionCharacters(campaign), campaignId: campaign.id, variantId: variant.id, referenceFile: campaign.adReferenceName === state.marketingReferenceFile?.name ? state.marketingReferenceFile : null });
  }));
  $$('[data-delete-campaign]', stage).forEach((button) => button.addEventListener('click', async () => {
    const campaign = campaigns.find((item) => item.id === button.dataset.deleteCampaign);
    if (!campaign || !window.confirm(`「${campaign.productName}」の広告キャンペーンを削除しますか？制作済みプロジェクトと過去ログは残ります。`)) return;
    button.disabled = true;
    try {
      const result = await api(`/api/marketing/campaigns/${encodeURIComponent(campaign.id)}`, { method: 'DELETE' });
      state.marketing = result.marketing;
      state.marketingWorkflow = result.workflow;
      renderMarketing();
      toast('広告キャンペーンを削除しました', 'success');
    } catch (error) {
      button.disabled = false;
      toast(error.message, 'error');
    }
  }));
  $('#marketing-workflow-action', stage)?.addEventListener('click', () => handleMarketingWorkflowAction().catch((error) => toast(error.message, 'error')));
  syncCreativeSource();
  updatePreview();
  if (sheetActive) scheduleMarketingCharacterSheetPoll();
};

const renderGrowth = () => {
  const stage = $('#growth-stage');
  if (!stage) return;
  const marketing = state.marketing;
  if (!marketing) {
    stage.innerHTML = '<div class="growth-empty">TikTok Growth OSを読み込んでいます…</div>';
    return;
  }
  const analytics = marketing.analytics ?? {};
  const strategy = marketing.strategy ?? { insights: [], experiments: [], plan: [] };
  const automation = marketing.automation ?? {};
  const platform = marketing.platform === 'youtube' ? 'youtube' : 'tiktok';
  const platformLabel = platform === 'youtube' ? 'YouTube Shorts' : 'TikTok';
  const audienceLabel = platform === 'youtube' ? 'Subscribers' : 'Followers';
  const topPosts = analytics.topPosts ?? [];
  const maxViews = Math.max(1, ...topPosts.map((post) => Number(post.views || 0)));
  const pipelineCurrent = marketing.pipeline?.current === 'strategize' ? 'strategy' : marketing.pipeline?.current ?? 'analyze';
  const pipeline = [
    ['analyze', 'LOGS'], ['strategy', 'STRATEGY'], ['create', 'CREATE'], ['approve', 'APPROVAL'], ['publish', 'PUBLISH'],
  ];
  const currentIndex = Math.max(0, pipeline.findIndex(([key]) => key === pipelineCurrent));
  stage.innerHTML = `<div class="growth-shell">
    <header class="growth-hero">
      <div><span class="eyebrow">SHORTS GROWTH OS</span><h1>TikTokとShortsを、伸びる仕組みに。</h1><p>TikTok／YouTube Shortsのログを勝ちパターンへ変換し、次の企画・縦型動画制作・検証をひとつのループで回します。</p></div>
      <div class="growth-hero-actions"><span class="growth-source">${platformLabel} · ${marketing.demo ? 'サンプル' : esc(marketing.sourceName || 'CSV')}</span><select id="growth-platform" aria-label="分析するプラットフォーム"><option value="tiktok" ${platform === 'tiktok' ? 'selected' : ''}>♪ TikTok</option><option value="youtube" ${platform === 'youtube' ? 'selected' : ''}>▶ YouTube Shorts</option></select><input id="shorts-csv-input" type="file" accept=".csv,text/csv" hidden><button id="btn-import-shorts" class="btn">ログを読み込む</button><button id="btn-regenerate-strategy" class="btn primary">戦略を再生成</button></div>
    </header>
    <section class="growth-metrics">
      <article class="growth-metric"><span>Total views</span><strong>${compactNumber(analytics.totals?.views)}</strong><small>${analytics.posts ?? 0}本を分析</small></article>
      <article class="growth-metric"><span>Avg. views</span><strong>${compactNumber(analytics.averageViews)}</strong><small class="metric-trend ${Number(analytics.trendPercent) < 0 ? 'down' : ''}">${Number(analytics.trendPercent) >= 0 ? '↗' : '↘'} 前半比 ${Math.abs(Number(analytics.trendPercent || 0)).toFixed(1)}%</small></article>
      <article class="growth-metric"><span>Engagement</span><strong>${percentValue(analytics.engagementRate)}</strong><small>いいね・コメント・共有・保存</small></article>
      <article class="growth-metric"><span>Completion</span><strong>${percentValue(analytics.completionRate)}</strong><small>完視聴率の平均</small></article>
      <article class="growth-metric"><span>${audienceLabel}</span><strong>+${compactNumber(analytics.totals?.followersGained)}</strong><small>転換率 ${percentValue(analytics.followerConversionRate, 2)}</small></article>
    </section>
    <section class="growth-grid">
      <article class="growth-card">
        <div class="growth-card-head"><div><span class="eyebrow">WINNING CONTENT</span><h2>再生数トップ3</h2></div><span>最適尺 ${esc(analytics.bestDuration?.label || '—')}</span></div>
        <div class="growth-chart">${topPosts.map((post) => `<div class="growth-bar"><div class="growth-bar-track"><div class="growth-bar-fill" style="--bar:${Math.max(8, Math.round((Number(post.views || 0) / maxViews) * 100))}%" data-value="${compactNumber(post.views)}"></div></div><div><strong>${esc(post.title)}</strong><small>完視聴 ${percentValue(post.completionRate)} · +${compactNumber(post.followersGained)} ${audienceLabel.toLowerCase()}</small></div></div>`).join('')}</div>
      </article>
      <article class="growth-card">
        <div class="growth-card-head"><div><span class="eyebrow">GROWTH STRATEGY</span><h2>今週の勝ち筋</h2></div><span>目標 +${compactNumber(strategy.weeklyTarget)}</span></div>
        <p class="growth-objective">${esc(strategy.objective)}</p>
        <ul class="growth-insights">${(strategy.insights ?? []).map((insight) => `<li>${esc(insight)}</li>`).join('')}</ul>
      </article>
    </section>
    <section class="growth-grid">
      <article class="growth-card">
        <div class="growth-card-head"><div><span class="eyebrow">EXPERIMENTS</span><h2>学習速度を上げる3つの検証</h2></div><small>1投稿につき1変数だけ変更</small></div>
        ${(strategy.experiments ?? []).map((experiment) => `<div class="experiment-row"><span>${esc(experiment.label)}</span><div><strong>${esc(experiment.hypothesis)}</strong><small>${esc(experiment.metric)}</small></div><b>${percentValue(experiment.target)}</b></div>`).join('')}
      </article>
      <article class="growth-card autopilot-card">
        <div class="growth-card-head"><div><span class="eyebrow">AUTOPILOT</span><h2>Growth Loop</h2></div><span class="autopilot-status ${automation.enabled ? 'on' : ''}">${automation.enabled ? '● 稼働中' : '○ 停止中'}</span></div>
        <div class="growth-pipeline">${pipeline.map(([key, label], index) => `<span class="${index < currentIndex ? 'done' : index === currentIndex ? 'current' : ''}">${index < currentIndex ? '✓ ' : ''}${label}</span>`).join('')}</div>
        <form id="marketing-automation" class="automation-form">
          <label>オートパイロット<span class="switch-control"><input name="enabled" type="checkbox" ${automation.enabled ? 'checked' : ''}><i></i></span></label>
          <label>週の投稿本数<select name="cadence">${[3, 5, 7, 14].map((value) => `<option value="${value}" ${Number(automation.cadence) === value ? 'selected' : ''}>週${value}本</option>`).join('')}</select></label>
          <label>投稿時間帯<select name="publishWindow">${['07:00–09:00', '12:00–14:00', '19:00–22:00'].map((value) => `<option ${automation.publishWindow === value ? 'selected' : ''}>${value}</option>`).join('')}</select></label>
          <label>公開前の人間承認<span class="switch-control"><input name="approvalRequired" type="checkbox" ${automation.approvalRequired !== false ? 'checked' : ''}><i></i></span></label>
          <div class="button-row"><button class="btn" type="submit">設定を保存</button><button id="run-growth-cycle" class="btn primary" type="button">今すぐ1サイクル実行</button></div>
          <p class="automation-note">${platformLabel}公開は未接続です。CSV分析から制作ブリーフ生成までは自動化され、生成課金と公開は承認後に進みます。</p>
        </form>
      </article>
    </section>
    <section class="growth-card content-plan">
      <div class="growth-card-head"><div><span class="eyebrow">7-DAY CONTENT PLAN</span><h2>戦略に沿った次の7本</h2></div><span>${(strategy.plan ?? []).filter((idea) => idea.status === 'brief-ready').length} briefs ready</span></div>
      <div class="plan-table-head"><span>Publish</span><span>Concept</span><span>First 3 seconds</span><span>Status</span><span>Action</span></div>
      ${(strategy.plan ?? []).map((idea) => `<article class="plan-row"><time>${marketingDate(idea.publishAt)}</time><div class="plan-copy"><strong>${esc(idea.title)}</strong><small>${esc(idea.format)} · ${idea.duration}秒 · ${esc(idea.cta)}</small></div><div class="plan-hook">“${esc(idea.hook)}”</div><span class="plan-state ${idea.status === 'brief-ready' ? 'ready' : ''}">${idea.status === 'brief-ready' ? 'BRIEF READY' : 'PLANNED'}</span><button class="btn sm ${idea.status === 'brief-ready' ? 'primary' : ''}" data-create-idea="${esc(idea.id)}">制作を開始</button></article>`).join('')}
    </section>
  </div>`;

  $('#btn-import-shorts', stage).addEventListener('click', () => $('#shorts-csv-input', stage).click());
  $('#shorts-csv-input', stage).addEventListener('change', async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) return toast('CSVは5MB以下にしてください', 'error');
    try {
      const result = await api('/api/marketing/import', { method: 'POST', body: JSON.stringify({ csv: await file.text(), sourceName: file.name, platform: $('#growth-platform', stage).value }) });
      state.marketing = result.marketing; renderGrowth(); toast(`${result.marketing.posts.length}本を分析し、成長戦略を更新しました`, 'success');
    } catch (error) { toast(`ショート動画ログの読込失敗: ${error.message}`, 'error'); }
  });
  $('#btn-regenerate-strategy', stage).addEventListener('click', async () => {
    try { const result = await api('/api/marketing/strategy', { method: 'POST', body: '{}' }); state.marketing = result.marketing; renderGrowth(); toast('最新ログから7日戦略を再生成しました', 'success'); }
    catch (error) { toast(error.message, 'error'); }
  });
  $('#marketing-automation', stage).addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      const result = await api('/api/marketing/automation', { method: 'POST', body: JSON.stringify({ enabled: form.enabled.checked, approvalRequired: form.approvalRequired.checked, cadence: Number(form.cadence.value), publishWindow: form.publishWindow.value }) });
      state.marketing = result.marketing; renderGrowth(); toast(result.marketing.automation.enabled ? 'オートパイロットを開始しました' : 'オートパイロット設定を保存しました', 'success');
    } catch (error) { toast(error.message, 'error'); }
  });
  $('#run-growth-cycle', stage).addEventListener('click', async () => {
    try {
      const result = await api('/api/marketing/automation/run', { method: 'POST', body: '{}' });
      state.marketing = result.marketing; renderGrowth(); toast(`「${result.idea.title}」の制作ブリーフを作成しました`, 'success');
    } catch (error) { toast(error.message, 'error'); }
  });
  $$('[data-create-idea]', stage).forEach((button) => button.addEventListener('click', () => {
    const idea = strategy.plan.find((item) => item.id === button.dataset.createIdea);
    if (idea) openNewProject({ title: idea.title, request: idea.brief, duration: idea.duration, marketing: true });
  }));
};

const mediaGroups = (project) => [
  ['完成', project.assets.out ?? [], 'out', 'video', 'video'],
  ['生成クリップ', project.assets.clips ?? [], 'assets/clips', 'video', 'video'],
  ['読み込み動画', project.assets.videos ?? [], 'assets/videos', 'video', 'video'],
  ['背景', project.assets.backgrounds ?? [], 'assets/backgrounds', 'image', 'background'],
  ['アイテム', project.assets.props ?? [], 'assets/props', 'image', 'prop'],
  ['歌手写真', project.assets.singers ?? [], 'assets/singers', 'image', 'singer'],
  ['キャラクター参照', project.assets.characterReferences ?? [], 'assets/character-references', 'image', 'character-reference'],
  ['フレーム', project.assets.frames ?? [], 'assets/frames', 'image', 'frame'],
  ['音声', project.assets.audio ?? [], 'assets/audio', 'audio', 'audio'],
  ['音声一貫性参照', project.assets.voiceReferences ?? [], 'assets/voice-references', 'audio', 'voice-reference'],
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
    ['assets/characters', project.assets?.characters],
    ['assets/character-references', project.assets?.characterReferences],
    ['assets/singers', project.assets?.singers],
    ['assets/frames', project.assets?.frames], ['assets/audio', project.assets?.audio],
    ['assets/voice-references', project.assets?.voiceReferences], ['out', project.assets?.out],
  ];
  return groups.some(([dir, files]) => (files ?? []).some((file) => `${dir}/${file}` === relative));
};

const characterImageReady = (project, character) => Boolean(character?.image && projectHasAsset(project, character.image));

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

const uploadProjectAsset = async (slug, kind, file) => {
  const response = await fetch(`/api/projects/${slug}/assets?kind=${encodeURIComponent(kind)}`, {
    method: 'POST',
    headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name), 'X-HIGSGEN-CSRF': '1' },
    body: file,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
  return result.asset;
};

const pickAssetFiles = (kind) => {
  if (!state.project) return;
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = kind === 'video'
    ? 'video/mp4,video/quicktime,video/x-m4v,video/webm'
    : kind === 'audio'
      ? 'audio/wav,audio/mpeg,audio/mp4,audio/aac,audio/flac,.m4a,.flac'
      : 'image/png,image/jpeg,image/webp';
  input.addEventListener('change', async () => {
    const files = [...input.files];
    if (!files.length) return;
    toast(`${files.length}件の素材を読み込んでいます…`);
    let uploaded = 0;
    for (const file of files) {
      try {
        await uploadProjectAsset(state.project.slug, kind, file);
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

const assignBackgroundReference = (scene, relative) => {
  scene.references = { background: null, props: [], propAction: '', ...(scene.references ?? {}), background: relative || null };
  const storageKey = relative ? `projects/${state.project.slug}/${relative}` : null;
  const location = (state.project.cinema?.library?.locations ?? []).find((item) => storageKey && item.referenceStorageKeys?.includes(storageKey));
  scene.cinema = { ...(scene.cinema ?? {}), locationId: location?.id ?? null };
};

const assignAssetToScene = (asset) => {
  const scene = selectedScene();
  if (isLocalEdit() && asset.role === 'video') {
    try { appendVideos([assetRecord(state.project, asset.path, asset)]); }
    catch (error) { toast(error.message, 'error'); }
    return;
  }
  if (!scene) return toast('割り当て先のシーンを選択してください', 'error');
  const role = asset.role;
  const relative = asset.path;
  state.selectedAsset = null;
  commit(`シーン${scene.number}へ${asset.name}を割り当て`, (timeline) => {
    const target = timeline.scenes.find((item) => item.id === scene.id);
    target.references = { background: null, props: [], propAction: '', ...(target.references ?? {}) };
    if (role === 'background') assignBackgroundReference(target, relative);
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
    html = (isLocalEdit() ? '<button class="btn wide" data-append type="button">＋ 動画を追加</button>' : `<div class="asset-upload-bar"><strong>素材を追加</strong><div><button class="btn sm" data-upload="background">＋ 背景</button><button class="btn sm" data-upload="prop">＋ アイテム</button><button class="btn sm" data-upload="video">＋ 既存動画</button><button class="btn sm" data-upload="audio">＋ 音源</button><button class="btn sm" data-upload="singer">＋ 歌手写真</button></div><small>画像・動画・音源はプロジェクト内へコピーされます</small></div>`) + mediaGroups(p).map(([title, files, dir, kind, role]) => files.length ? `
      <section class="browser-section"><h3>${title}<span>${files.length}</span></h3><div class="media-grid">
      ${files.map((file) => { const relative = `${dir}/${file}`; const asset = assetRecord(p, relative, { name: file }); return `<article class="media-card" tabindex="0" data-kind="${kind}" data-role="${role}" data-path="${esc(relative)}" data-src="${fileUrl(p.slug, relative)}" data-name="${esc(asset.name || file)}" data-duration="${asset.duration || ''}">
        <span class="media-thumb ${kind}">${kind === 'video' ? (isLocalEdit() ? `<video src="${fileUrl(p.slug, relative)}#t=0.05" preload="metadata" muted playsinline></video>` : '▶') : kind === 'audio' ? '≋' : `<img src="${fileUrl(p.slug, relative)}" alt="">`}</span><span class="media-name">${esc(asset.name || file)}</span>
        ${['background', 'prop', 'video'].includes(role) ? `<button class="assign-asset" type="button">${role === 'background' ? '背景に設定' : role === 'prop' ? 'シーンで使う' : isLocalEdit() ? '末尾に追加' : '動画を配置'}</button>` : ''}
      </article>`; }).join('')}</div></section>` : '').join('');
  } else if (state.browserTab === 'scenes') {
    html = `<div class="scene-list">${scenes().map((scene, i) => `<button class="scene-row ${scene.id === state.selectedSceneId ? 'active' : ''}" data-scene="${scene.id}">
      <span class="scene-index">${String(i + 1).padStart(2, '0')}</span><span class="scene-copy"><strong>${esc(scene.name)}</strong><small>${scene.duration.toFixed(1)}秒 · ${esc(scene.camera || 'カメラ未設定')}</small></span><span class="scene-state ${scene.approval || ''}">${scene.approval === 'approved' ? '✓' : '•'}</span>
    </button>`).join('')}</div>`;
  } else if (state.browserTab === 'characters') {
    const entries = Object.entries(p.approvals?.characters ?? {});
    html = entries.length ? entries.map(([name, item]) => characterImageReady(p, item)
      ? `<button class="character-card" data-kind="image" data-src="${fileUrl(p.slug, item.image)}" data-name="${esc(name)}">
        <img src="${fileUrl(p.slug, item.image)}" alt="${esc(name)}"><span><strong>${esc(name)}</strong><small class="status ${item.status}">${item.status}</small></span></button>`
      : `<div class="character-card missing"><div class="character-sheet-missing"><span>画像未生成</span><small>キャラクター画像はまだ生成されていません</small></div><span><strong>${esc(name)}</strong><small class="status failed">未生成</small></span>${item.feedback ? `<p class="character-sheet-error">${esc(item.feedback)}</p>` : ''}</div>`).join('') : '<div class="empty">キャラクター未生成</div>';
  } else {
    html = `<div class="history-list">${(p.ledger ?? []).map((item) => `<button class="history-row" data-ledger="${esc(item.id || item.job_id || item.ts)}"><span>${item.tool === 'higgsfield' ? '⚡' : item.tool === 'codex' ? '◇' : '✦'}</span><span><strong>${esc(item.label || item.kind)}</strong><small>${esc(item.model || item.tool || '')} ${item.credits ? `· ${item.credits}cr` : ''}</small></span></button>`).join('') || '<div class="empty">履歴はありません</div>'}</div>`;
  }
  body.innerHTML = html;
  $('[data-append]', body)?.addEventListener('click', () => openVideoImport(true));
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
  $('#preview-video')?.pause();
  $('#transport-play').textContent = '▶';
  const p = state.project;
  if (!p) {
    body.innerHTML = `<section class="new-project-empty">
      <span class="eyebrow">START A NEW VIDEO</span>
      <h2>何を作るか、ここから始めます</h2>
      <p>動画の種類とイメージを入力すると、企画の確認画面へ進みます。</p>
      <button id="empty-new-project" class="btn primary" type="button">＋ 新しい動画を作る</button>
      <ol><li><span>1</span>種類を選ぶ</li><li><span>2</span>内容を書く</li><li><span>3</span>企画を確認</li></ol>
      <small>以前の作品を開く場合は、画面上部の「既存プロジェクトを開く」から選べます。</small>
    </section>`;
    $('#empty-new-project').addEventListener('click', () => openNewProject());
    return;
  }
  const scene = selectedScene();
  const defaultVideo = p.assets.out.at(-1) ? fileUrl(p.slug, `out/${p.assets.out.at(-1)}`) : p.assets.clips[0] ? fileUrl(p.slug, `assets/clips/${p.assets.clips[0]}`) : null;
  const item = state.selectedAsset;
  const refs = { background: null, props: [], propAction: '', ...(scene?.references ?? {}) };
  const sceneVideo = projectHasAsset(p, scene?.source?.asset) ? fileUrl(p.slug, scene.source.asset) : defaultVideo;
  const previewVideo = item?.kind === 'video' ? item.src : isLocalEdit() && !scene ? null : sceneVideo;
  const backgroundUrl = refs.background ? fileUrl(p.slug, refs.background) : null;
  const propNames = refs.props.map((relative) => assetRecord(p, relative, { name: relative.split('/').at(-1) }).name);
  if (item?.kind === 'image') {
    body.innerHTML = `<div class="canvas"><img src="${item.src}" alt="${esc(item.name)}"></div>`;
  } else if (item?.kind === 'audio') {
    body.innerHTML = `<div class="audio-preview"><div class="audio-disc">♪</div><strong>${esc(item.name)}</strong><audio controls src="${item.src}"></audio></div>`;
  } else if (item?.kind === 'document') {
    body.innerHTML = `<article class="document-preview">${renderMd(item.text)}</article>`;
  } else if (previewVideo) {
    const t = !item && scene?.transform || { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 };
    const c = !item && scene?.crop || { l: 0, r: 0, t: 0, b: 0 };
    body.innerHTML = `<div class="canvas ${body.dataset.overlay || ''}"><video id="preview-video" src="${previewVideo}" playsinline style="transform:translate(${t.x}%,${t.y}%) scale(${t.scale}) rotate(${t.rotation}deg);opacity:${t.opacity};clip-path:inset(${c.t * 100}% ${c.r * 100}% ${c.b * 100}% ${c.l * 100}%)"></video><div class="safe-overlay"></div><div class="grid-overlay"></div>${scene && (backgroundUrl || propNames.length) ? `<div class="scene-reference-dock">${backgroundUrl ? `<span><img src="${backgroundUrl}" alt="">背景</span>` : ''}${propNames.map((name) => `<span>◆ ${esc(name)}</span>`).join('')}</div>` : ''}</div>`;
    const video = $('#preview-video');
    const canvas = state.timeline?.canvas;
    if (canvas && !item) video.parentElement.style.setProperty('--ratio', canvas.width / canvas.height);
    video.controls = Boolean(item);
    video.muted = !item && Boolean(scene?.audio?.muted || (scene?.audio?.detached && !scene.audio.asset && !Object.keys(scene.audio.stems ?? {}).length));
    video.volume = item ? 1 : clamp(scene?.audio?.volume ?? 1, 0, 1);
    if (!item && scene) {
      video.playbackRate = clamp(outputSpeed(scene), 0.25, 4);
      video.currentTime = sourceTimeFromTimeline(state.playhead);
      video.addEventListener('ended', () => syncFromVideo(video));
    }
    video.addEventListener('play', () => {
      if (!video.isConnected) return;
      $('#transport-play').textContent = '❚❚';
      if (!item && scene) requestAnimationFrame(() => syncFromVideo(video));
    });
    video.addEventListener('pause', () => { if (video.isConnected) $('#transport-play').textContent = '▶'; });
    video.addEventListener('error', () => { if (video.isConnected) toast('このブラウザで動画を再生できません。H.264形式のMP4をお試しください。', 'error'); });
  } else if (backgroundUrl) {
    body.innerHTML = `<div class="canvas"><img src="${backgroundUrl}" alt="シーン背景"><div class="scene-reference-dock"><span>背景参照</span>${propNames.map((name) => `<span>◆ ${esc(name)}</span>`).join('')}</div></div>`;
  } else {
    body.innerHTML = isLocalEdit() ? '<div class="empty hero"><strong>動画を追加して編集を開始</strong></div>' : '<div class="empty hero"><strong>プレビュー素材がありません</strong><span>ストーリーとキャラクターを準備し、動画を生成してください</span></div>';
  }
  $('#preview-title').textContent = item ? item.name : scene ? `${scene.number}. ${scene.name}` : item?.name || 'プロジェクトビューア';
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

const playVideo = (video) => video.play().catch((error) => {
  if (video.isConnected && error.name !== 'AbortError') toast('動画を再生できません。形式をご確認ください。', 'error');
});

const seekTimeline = (time, play = false) => {
  state.playhead = clamp(time, 0, timelineDuration());
  const current = sceneAtTime(state.playhead);
  if (current && (state.selectedAsset || state.selectedSceneId !== current.id)) {
    state.selectedAsset = null;
    state.selectedSceneId = current.id;
    renderPreview();
    renderRightDock();
    $$('.timeline-clip').forEach((clip) => clip.classList.toggle('selected', clip.dataset.scene === current.id));
    if (state.browserTab === 'scenes') renderBrowser();
  }
  const video = $('#preview-video');
  if (video) {
    video.currentTime = sourceTimeFromTimeline(state.playhead);
    if (play) playVideo(video);
  }
  updateTransport(); updatePlayhead();
};

const syncFromVideo = (video) => {
  if (!video.isConnected || (video.paused && !video.ended)) return;
  const scene = selectedScene();
  if (!scene || state.selectedAsset) return;
  const index = scenes().indexOf(scene);
  if (video.ended || video.currentTime >= scene.source.out) {
    video.pause();
    const next = sceneStarts()[index + 1];
    if (next !== undefined) return seekTimeline(next, true);
    state.playhead = timelineDuration();
  } else {
    if (!video.seeking) state.playhead = clamp(timelineTimeFromSource(video.currentTime), 0, timelineDuration());
    requestAnimationFrame(() => syncFromVideo(video));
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
  if (seek && scene) state.playhead = sceneStarts()[scenes().indexOf(scene)];
  renderBrowser(); renderPreview(); renderRightDock(); renderTimeline();
};

const WORKFLOW_KEYS = ['brief', 'story', 'characters', 'storyboard'];
const WORKFLOW_LABELS = { brief: '企画', story: 'ストーリー', characters: 'キャラクター', storyboard: '絵コンテ', shotlist: '生成準備' };
const STORYBOARD_MODE_LABELS = { text: '文字のみ', image: '画像のみ', both: '文字＋画像' };
const storyboardMode = (project) => project.storyboard?.mode || project.meta?.storyboardMode || 'text';

const workflowElapsedLabel = (startedAt) => {
  const started = Date.parse(startedAt || '');
  if (!Number.isFinite(started)) return '計測中';
  const seconds = Math.max(0, Math.floor((Date.now() - started) / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours > 0) return `${hours}時間${String(minutes % 60).padStart(2, '0')}分`;
  if (minutes > 0) return `${minutes}分${String(seconds % 60).padStart(2, '0')}秒`;
  return `${seconds}秒`;
};

const workflowRunningDetail = (project, key) => {
  if (key === 'storyboard' && project.phases.find((phase) => phase.key === 'storyboard')?.status === 'done' && project.storyboard?.imageReady !== true) {
    return '絵コンテ本文は完成しました。カット画像と画像シートを生成しています';
  }
  return {
    brief: '企画条件、尺、予算、制作方針を整理しています',
    story: '構成、セリフ、感情の流れを作成しています',
    characters: 'キャラクター設計と参照シートを生成しています',
    storyboard: 'カット構成と確認用の絵コンテ画像を生成しています',
    shotlist: '絵コンテを動画生成用のショット指示へ変換しています',
  }[key] || 'AIワーカーが制作処理を続けています';
};

const renderWorkflowRunning = (project, key) => {
  const startedAt = project.runningStartedAt;
  const started = Number.isFinite(Date.parse(startedAt || ''))
    ? new Date(startedAt).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })
    : '確認中';
  return `<div class="workflow-running" role="status" aria-live="polite">
    <span class="workflow-spinner" aria-hidden="true"></span>
    <span class="workflow-live-pill">● 動作中</span>
    <strong>${esc(WORKFLOW_LABELS[key] || key)}をAIが作成しています</strong>
    <small class="workflow-running-detail">${esc(workflowRunningDetail(project, key))}</small>
    <div class="workflow-running-meta"><span>開始 ${esc(started)}</span><span>経過 ${esc(workflowElapsedLabel(startedAt))}</span>${project.runningJobId ? `<span>Job ${esc(String(project.runningJobId).slice(-8))}</span>` : ''}</div>
    <small class="workflow-running-note">3.5秒ごとに自動更新します。再実行や画面操作は不要です</small>
  </div>`;
};

const workflowStageStatus = (project, key) => {
  if (project.running && project.runningTarget === key) return 'running';
  const explicit = project.approvals?.stages?.[key]?.status;
  if (explicit === 'running') return 'failed';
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
  if (key === 'characters') {
    const characters = Object.values(project.approvals?.characters ?? {});
    return characters.length > 0 && characters.every((character) => characterImageReady(project, character));
  }
  if (key === 'storyboard') return storyboardMode(project) === 'text' || project.storyboard?.imageReady === true;
  return true;
};

const approvalReady = (project) => WORKFLOW_KEYS.every((key) => workflowStageStatus(project, key) === 'approved');
const shotlistStageStatus = (project) => {
  if (project.running && project.runningTarget === 'shotlist') return 'running';
  if (project.phases.find((phase) => phase.key === 'shotlist')?.status === 'done') return 'approved';
  return approvalReady(project) ? 'pending' : 'blocked';
};
const mvVocalReady = (project) => project?.meta?.musicVideo !== true || Boolean(project.meta?.vocalStemPath);
const EXECUTION_ACTIVE = new Set(['quoting', 'needs-approval', 'queued', 'generating', 'rendering']);
const EXECUTION_LABELS = {
  quoting: '実測見積り中', 'needs-credits': '残高確認待ち', 'needs-approval': '予算超過の承認待ち', queued: '生成待ち', generating: 'ショット生成中', rendering: 'Phase 6 統合中', succeeded: '完成', failed: '失敗', cancelled: 'キャンセル',
};
let creatingCinemaExecution = false;
const latestExecution = (project = state.project) => project?.cinema?.executions?.[0] ?? null;
const creditPauseLabel = (project) => {
  const current = latestExecution(project);
  if (current?.status !== 'needs-credits' && !(current?.status === 'failed' &&
    [...(current.events ?? []), ...(current.tasks ?? [])].some((item) => /Out of credits/i.test(item.error || item.message)))) return '';
  if (state.checkingBalance) return '残高確認中';
  const { available, blocked } = creditGate(project);
  if (available == null) return '残高未確認';
  return blocked ? '残高待ち' : '再見積り待ち';
};
const executionStageStatus = (project) => {
  const status = latestExecution(project)?.status;
  if (status === 'succeeded') return 'approved';
  if (['quoting', 'queued', 'generating', 'rendering'].includes(status)) return 'running';
  if (creditPauseLabel(project)) return 'pending';
  if (status === 'failed') return 'failed';
  if (status === 'cancelled') return 'pending';
  return approvalReady(project) ? 'pending' : 'blocked';
};

const projectActivityStatus = (project) => {
  if (!project) return { tone: 'idle', text: 'プロジェクト未選択' };
  const job = project.renderStatus;
  if (project.rendering) return { tone: 'running', text: job ? `書き出し中 ${job.completed}/${job.total}` : '書き出し中…' };
  if (job?.state === 'failed') return { tone: 'failed', text: '書き出し失敗' };
  if (project.meta?.projectType === 'local-edit') return { tone: 'idle', text: 'ローカル編集 · 保存済み' };
  if (project.separatingVocals) return { tone: 'running', text: '● AI動作中 · ボーカル分離' };
  if (project.running) {
    const label = WORKFLOW_LABELS[project.runningTarget] || (project.runningTarget === 'video' ? '動画生成' : '制作処理');
    return { tone: 'running', text: `● AI動作中 · ${label} · ${workflowElapsedLabel(project.runningStartedAt)}` };
  }
  const activeRequest = (project.aiRequests ?? []).find((request) => AI_REQUEST_ACTIVE.has(request.status) && request.status !== 'needs-approval');
  if (activeRequest) return { tone: 'running', text: `● AI動作中 · ${aiTypeLabel(activeRequest.type)}` };
  const execution = latestExecution(project);
  if (execution && ['quoting', 'queued', 'generating', 'rendering'].includes(execution.status)) {
    return { tone: 'running', text: `● AI動作中 · ${EXECUTION_LABELS[execution.status]}` };
  }
  const pause = creditPauseLabel(project);
  if (pause) return { tone: 'waiting', text: pause };
  if (execution?.status === 'needs-approval') return { tone: 'waiting', text: execution.reuseChanged ? '再生成の承認待ち' : '予算超過の承認待ち' };
  if (execution?.status === 'failed') return { tone: 'failed', text: '動画生成に失敗' };
  const currentKey = WORKFLOW_KEYS.find((key) => workflowStageStatus(project, key) !== 'approved');
  if (currentKey) {
    const status = workflowStageStatus(project, currentKey);
    if (status === 'failed' || status === 'rejected') return { tone: 'failed', text: `${WORKFLOW_LABELS[currentKey]}の再実行待ち` };
    return { tone: 'waiting', text: `${WORKFLOW_LABELS[currentKey]}の確認待ち` };
  }
  if (shotlistStageStatus(project) !== 'approved') return { tone: 'waiting', text: '生成準備待ち' };
  if (execution?.status === 'succeeded') return { tone: 'idle', text: '✓ AI生成完了 · 編集・書き出し待ち' };
  return { tone: 'waiting', text: '見積り開始待ち' };
};

const executionProgress = (progress = {}) => progress.total > 0 ? Math.round((Number(progress.completed || 0) / progress.total) * 100) : 0;
const REFERENCE_KIND_LABELS = { storyboard: '開始フレーム', product: '商品画像', cast: 'キャラクター', location: 'ロケーション', voice: '音声' };
const REFERENCE_ROLE_LABELS = {
  start_image: 'start_image · 動画の開始画像',
  end_image: 'end_image · 動画の終了画像',
  image_references: 'image_references · 外観参照',
  video_references: 'video_references · 動画参照',
  audio_references: 'audio_references · 音声参照',
};
const REFERENCE_DELIVERY_LABELS = {
  uploaded: 'Higgsfield準備済み',
  element: 'Element準備済み',
  pending: '実行時にアップロード',
  text: 'テキスト指示',
  missing: '参照素材なし',
};
const referenceSize = (bytes) => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : bytes > 0 ? `${Math.ceil(bytes / 1024)} KB` : '';
const renderReferenceInspector = (project) => {
  const inspection = project?.cinema?.referenceInspection;
  const items = inspection?.items ?? [];
  const summary = inspection?.summary ?? { ready: true, requiredReady: 0, requiredTotal: 0, total: 0 };
  const stateClass = summary.ready ? 'ready' : 'missing';
  const stateLabel = summary.requiredTotal ? `必須 ${summary.requiredReady}/${summary.requiredTotal}` : '必須参照なし';
  return `<section class="cinema-card reference-inspector ${stateClass}"><div class="cinema-card-head"><div><span class="eyebrow">REFERENCE PREFLIGHT</span><h3>Higgsfieldへ渡す参照</h3></div><span class="reference-summary ${stateClass}">${stateLabel}</span></div>
    <p class="reference-copy">見積り・生成で実際に使用する素材と役割です。商品画像は開始画像とは別の外観参照として渡します。</p>
    ${items.length ? `<div class="reference-list">${items.map((item) => `<article class="reference-item ${item.ready ? 'ready' : 'missing'}">${item.previewUrl ? `<img src="${esc(item.previewUrl)}" alt="${esc(item.label)}">` : `<span class="reference-placeholder">${item.kind === 'voice' ? '♫' : item.kind === 'location' ? '⌖' : '◇'}</span>`}<div class="reference-item-copy"><strong>${esc(REFERENCE_KIND_LABELS[item.kind] ?? item.kind)} · ${esc(item.label)}</strong><code>${esc(REFERENCE_ROLE_LABELS[item.providerRole] ?? item.providerRole)}</code><small>${esc(item.storageKey || (item.sourceStatus === 'remote' ? 'Higgsfield Element' : '説明文のみ'))}${item.bytes ? ` · ${referenceSize(item.bytes)}` : ''}</small></div><span class="reference-delivery ${esc(item.deliveryStatus)}">${esc(REFERENCE_DELIVERY_LABELS[item.deliveryStatus] ?? item.deliveryStatus)}</span></article>`).join('')}</div>` : '<div class="reference-empty">ショットリスト完成後に、ここへ実際の参照素材が表示されます。</div>'}
    ${summary.ready ? '<small class="reference-note">✓ 必須素材は揃っています。未アップロード素材は実測見積り時にHiggsfieldへ送信されます。</small>' : '<div class="reference-alert" role="alert">必須参照が不足しています。元画像を用意してから生成してください。</div>'}</section>`;
};
const executionMessage = (event = {}, failureReason) => {
  const message = executionError(event.message, failureReason);
  if (event.status === 'failed') return message;
  if (/Live quotes are required/.test(message)) return '実測見積りを開始';
  if (/All live quotes accepted/.test(message)) return '実測見積り完了・生成待ち';
  if (/Credit limit exceeded/.test(message)) return 'クレジット上限超過・承認待ち';
  if (/claimed by/.test(message) && /render-final/.test(message)) return '最終動画の統合を開始';
  if (/claimed by/.test(message)) return '動画生成タスクを開始';
  if (/All generation tasks completed/.test(message)) return '動画生成完了・最終統合を待機';
  if (/Final render completed/.test(message)) return '完成動画の書き出し完了';
  if (/Cancelled by/.test(message)) return 'ユーザーが実行をキャンセル';
  return message || EXECUTION_LABELS[event.status] || event.status || '状態を更新';
};
const executionError = (message, failureReason) => {
  const shortage = 'クレジット残高不足で生成できませんでした。';
  const text = String(message ?? '').trim().replace(/(?:Out of credits(?: on [^\n]*? plan in [^\n]*? workspace)?\.?\s*)+/gi, shortage);
  if (text === failureReason) return '';
  return failureReason?.includes(shortage) ? text.replaceAll(shortage, '停止理由を参照') : text;
};
const renderExecutionActivity = (execution, failureReason) => {
  const events = [...(execution?.events ?? [])].reverse().slice(0, 10);
  if (!events.length) return '';
  const items = events.map((event) => {
    const message = executionMessage(event, failureReason);
    return `<li class="${esc(event.status || 'idle')}"><i></i><div><strong>${esc(EXECUTION_LABELS[event.status] ?? event.status ?? '更新')}</strong><span>${esc(message)}</span><time>${event.at ? new Date(event.at).toLocaleString('ja-JP') : ''}</time></div></li>`;
  });
  return `<details class="execution-activity" ${EXECUTION_ACTIVE.has(execution.status) || execution.status === 'failed' ? 'open' : ''}><summary>実行アクティビティ <span>${events.length}件</span></summary><ol>${items.join('')}</ol></details>`;
};
const remoteGenerationDate = (value) => {
  const timestamp = Number(value);
  if (!Number.isFinite(timestamp)) return '';
  return new Date(timestamp < 1_000_000_000_000 ? timestamp * 1000 : timestamp).toLocaleString('ja-JP');
};

const executionCredits = (value) => value == null ? '—' : `${Number(value).toFixed(1)} cr`;
const executionTaskName = (task) => task.type === 'generate-shot' ? `カット${task.order + 1}` : `${task.order + 1}. ${task.type}`;
const renderExecutionTask = (task, failureReason) => {
  const error = executionError(task.error, failureReason);
  const status = task.type === 'generate-shot' && task.status === 'succeeded'
    ? (task.result?.reusedFromTaskId ? '再利用' : '生成済み')
    : EXECUTION_LABELS[task.status] ?? task.status;
  const actual = task.result?.credits;
  const quote = task.quote?.credits;
  const cost = actual != null ? `実績 ${executionCredits(actual)}` : quote != null ? `見積り ${executionCredits(quote)}` : '—';
  return `<details><summary><span>${esc(executionTaskName(task))}</span><b class="task-state ${esc(task.status)}">${esc(status)}</b><em>${cost}</em></summary>
    <div><code>${esc(task.payload?.model ?? 'local-ffmpeg')} · ${Number(task.payload?.duration ?? 0).toFixed(1)}s${actual != null && quote != null ? ` · 見積り ${executionCredits(quote)}` : ''}</code>${task.payload?.prompt ? `<pre>${esc(task.payload.prompt)}</pre>` : ''}${error ? `<p>${esc(error)}</p>` : ''}</div></details>`;
};
const renderExecutionDetails = (execution, blocked = false) => {
  const output = execution.renderTask?.result?.localPath;
  const projectPrefix = `projects/${state.project?.slug}/`;
  const outputRelative = output?.startsWith(projectPrefix) ? output.slice(projectPrefix.length) : null;
  const tasks = execution.tasks ?? [];
  const failedTask = tasks.find((task) => task.status === 'failed') ?? tasks.find((task) => task.error);
  const failureReason = execution.status === 'failed'
    ? executionError(failedTask?.error || execution.events?.findLast((event) => event.status === 'failed')?.message)
    : '';
  const reused = execution.reusedCount ?? 0;
  const approvalReason = execution.reuseChanged
    ? `再利用予定の${Number(execution.expectedReuseCount) - reused}カットは条件が変わったため、再生成が必要です。`
    : `上限を ${Math.max(0, Number(execution.quotedCredits) - Number(execution.creditLimit)).toFixed(1)} cr 超過`;
  return `<article class="execution-run ${execution.status}"><div class="execution-run-head"><div><span class="execution-status ${execution.status}">${esc(EXECUTION_LABELS[execution.status] ?? execution.status)}</span><strong>${new Date(execution.createdAt).toLocaleString('ja-JP')}</strong></div></div>
    <div class="execution-credits"><span>見積り <b>${executionCredits(execution.quotedCredits)}</b></span><span>実績 <b>${executionCredits(execution.actualCredits)}</b></span><span>上限 <b>${executionCredits(execution.creditLimit)}</b></span></div>
    <div class="execution-meter"><span>${reused ? '新規分の' : ''}実測見積り ${execution.quoteProgress?.completed ?? 0}/${execution.quoteProgress?.total ?? 0}</span><i><b style="width:${executionProgress(execution.quoteProgress)}%"></b></i></div>
    <div class="execution-meter"><span>動画生成 ${execution.generationProgress?.completed ?? 0}/${execution.generationProgress?.total ?? 0}${reused ? `（再利用 ${esc(reused)}件含む）` : ''}</span><i><b style="width:${executionProgress(execution.generationProgress)}%"></b></i></div>
    ${failureReason ? `<div class="execution-failure"><strong>停止理由</strong><span>${failedTask ? `${esc(executionTaskName(failedTask))}：` : ''}${esc(failureReason)}</span></div>` : ''}
    ${execution.status === 'needs-approval' ? `<div class="execution-overage"><strong>${approvalReason}</strong><span>明示承認するまで動画生成は開始されません。</span><button class="btn primary" data-exec-authorize="${esc(execution.id)}"${blocked === true ? ' disabled' : ''}>${execution.reuseChanged ? '再生成を含む見積りを承認' : '超過を承認して生成'}</button></div>` : ''}
    ${outputRelative ? `<a class="execution-output" href="${fileUrl(state.project.slug, outputRelative)}" target="_blank">完成動画を開く ↗</a>` : ''}
    ${renderExecutionActivity(execution, failureReason)}
    <div class="execution-tasks">${tasks.map((task) => renderExecutionTask(task, failureReason)).join('')}</div>
    ${['quoting', 'queued', 'generating'].includes(execution.status) && !state.project?.running ? `<button class="btn primary" data-exec-resume="${esc(execution.id)}">MCP実行を再開</button>` : ''}
    ${EXECUTION_ACTIVE.has(execution.status) ? `<button class="btn execution-cancel" data-exec-cancel="${esc(execution.id)}">実行をキャンセル</button>` : ''}</article>`;
};

const generationNotice = (project) => `<p class="generation-notice">見積りが上限（${Number(project.meta?.creditLimit ?? 100)} cr）以内なら、クレジットを使って自動で動画を生成します。上限を超える場合は、追加の承認を待ちます。</p>`;

const creditGate = (project) => {
  const current = latestExecution(project);
  const retry = EXECUTION_ACTIVE.has(current?.status) ? null : project.cinema?.retry;
  const available = state.higgsfield?.account?.credits ?? null;
  const required = current?.status === 'needs-approval' ? current.quotedCredits : retry?.estimatedCredits ?? null;
  const shortage = available != null && required != null ? round3(Math.max(0, required - available)) : null;
  return { retry, available, required, shortage, blocked: available == null || shortage > 0 || (available === 0 && required !== 0) };
};

const renderCreditPanel = ({ retry, available, required, shortage, blocked }) => {
  const amount = (credits) => credits == null ? '未確認' : `${credits.toLocaleString('ja-JP', { maximumFractionDigits: 3 })} cr`;
  const title = retry ? `残り${retry.remainingCount}カット${retry.reusedCount ? ' · ' + retry.reusedCount + 'カット再利用予定' : ''}` : 'Higgsfield クレジット';
  const hint = available == null ? '残高を確認できるまで生成を停止しています。'
    : blocked ? 'Higgsfieldの残高が増えたら、再確認してください。'
      : retry ? '再開時に生成条件を照合し、未生成分だけを再見積りします。' : '';
  return `<div class="credit-panel ${blocked ? 'short' : ''}" role="status">
    <strong>${title}</strong>
    <div class="credit-figures">
      ${required != null ? `<span>${retry ? '前回見積り' : '実測見積り'} <b>${amount(required)}</b></span>` : ''}
      <span>現在の残高 <b>${amount(available)}</b></span>
      ${shortage > 0 ? `<span class="credit-gap">あと <b>${amount(shortage)}</b> 必要</span>` : ''}
    </div>
    ${hint ? `<p>${hint}</p>` : ''}
    <button class="btn" type="button" data-higgsfield-refresh>残高を再確認</button>
  </div>`;
};

const renderExecutionConsole = (project, compact = false) => {
  const executions = project?.cinema?.executions ?? [];
  const current = executions[0];
  const ready = approvalReady(project);
  const referenceReady = project?.cinema?.referenceInspection?.summary?.ready !== false;
  const mcpReady = state.higgsfield?.authenticated === true && state.higgsfield?.connected === true;
  const gate = creditGate(project);
  const canStart = ready && referenceReady && mvVocalReady(project) && mcpReady && !gate.blocked;
  const startLabel = !ready ? '4段階の承認が必要です' : !referenceReady ? '必須参照素材を確認してください' : !mvVocalReady(project) ? 'ボーカル分離が必要です' : !state.higgsfield?.authenticated ? 'Higgsfieldログインが必要です' : !mcpReady ? '接続を確認してください' : '見積り・動画生成を開始';
  const authAction = state.checkingBalance ? '<div class="execution-auth" role="status">Higgsfieldの残高を確認中…</div>'
    : !state.higgsfield
    ? '<div class="execution-auth"><span>動画生成にはHiggsfieldへの接続が必要です</span><button class="btn" data-higgsfield-refresh>接続を確認</button></div>'
    : !state.higgsfield.authenticated
    ? `<div class="execution-auth"><span>Higgsfield MCPが未認証です</span><button class="btn" data-higgsfield-login>Higgsfieldにログイン</button></div>`
    : !mcpReady ? `<div class="execution-auth failed"><span>${esc(state.higgsfield?.error || 'Higgsfield MCPへ接続できません')}</span><button class="btn" data-higgsfield-refresh>MCPを再確認</button></div>` : '';
  const workspaces = state.higgsfield?.workspaces ?? [];
  const workspaceAction = mcpReady && workspaces.length ? `<label class="higgsfield-workspace"><span>請求先</span>
    <select data-higgsfield-workspace ${workspaces.length === 1 && workspaces[0].type === 'private' ? 'disabled' : ''}>
    ${!workspaces.some((workspace) => workspace.type === 'private') ? '<option value="">個人（既定）</option>' : ''}
    ${workspaces.map((workspace) => `<option value="${esc(workspace.id)}" ${workspace.isSelected || (!state.higgsfield.selectedWorkspaceId && workspace.type === 'private') ? 'selected' : ''}>${esc(workspace.name || (workspace.type === 'private' ? 'Private（個人）' : workspace.type))} · ${esc(workspace.planType || workspace.type)}</option>`).join('')}
    </select></label>` : '';
  const remoteHistory = !compact && mcpReady ? `<div class="higgsfield-history"><button class="btn" data-higgsfield-history>Higgsfield生成履歴を読込</button>${state.higgsfieldGenerations.length ? `<details open><summary>リモート動画 ${state.higgsfieldGenerations.length}件</summary>${state.higgsfieldGenerations.map((item) => `<a href="${esc(item.results?.rawUrl || item.results?.minUrl || '#')}" target="_blank" rel="noreferrer"><strong>${esc(item.model || 'video')}</strong><span>${esc(item.status || '')} · ${remoteGenerationDate(item.createdAt)}</span></a>`).join('')}</details>` : ''}</div>` : '';
  const canRetry = current && !EXECUTION_ACTIVE.has(current.status) && current.status !== 'succeeded';
  const history = compact ? [] : executions.slice(1, 6);
  const retryLabel = gate.retry?.reusedCount
    ? gate.retry.remainingCount ? `残り${gate.retry.remainingCount}カットを再見積り・生成` : '完成済みのカットで再編集'
    : '再見積り・動画生成';
  const showCredit = !current || canRetry || current.status === 'needs-approval';
  const details = current ? renderExecutionDetails(current, gate.blocked) : '';
  return `<section class="cinema-card execution-console ${compact ? 'compact' : ''}">
    <div class="cinema-card-head"><h3>Higgsfield</h3><span>${executions.length ? `実行履歴 ${executions.length}件` : ''}</span></div>
    ${authAction}${workspaceAction}
    ${mcpReady && showCredit ? renderCreditPanel(gate) : ''}
    ${!current || canRetry ? `${generationNotice(project)}
      <button class="btn primary wide" data-exec-create ${canStart ? '' : 'disabled'}>${canRetry && mcpReady ? retryLabel : startLabel}</button>` : ''}
    ${canRetry && (creditPauseLabel(project) || current.status === 'cancelled') ? `<details class="execution-history"><summary>前回の実行結果 · ${esc(EXECUTION_LABELS[current.status])}</summary>${details}</details>` : details}
    ${history.length ? `<details class="execution-history"><summary>過去の実行 ${history.length}件</summary>${history.map((item) => renderExecutionDetails(item)).join('')}</details>` : ''}
    ${remoteHistory}
  </section>${renderReferenceInspector(project)}`;
};

const createCinemaExecution = async () => {
  if (!state.project || !approvalReady(state.project)) return toast('企画・ストーリー・キャラクター・絵コンテの全承認が必要です', 'error');
  if (state.project.cinema?.referenceInspection?.summary?.ready === false) return toast('必須参照素材を確認してください', 'error');
  if (!mvVocalReady(state.project)) return toast('歌唱MVはボーカル分離またはボーカルステムの登録が必要です', 'error');
  if (state.higgsfield?.authenticated !== true || state.higgsfield?.connected !== true) return toast('Higgsfield MCPのログインと接続を確認してください', 'error');
  if (creditGate(state.project).blocked) return toast('生成前にHiggsfieldの残高を確認してください', 'error');
  if (creatingCinemaExecution) return;
  const slug = state.project.slug;
  creatingCinemaExecution = true;
  try {
    const result = await api(`/api/projects/${slug}/cinema-executions`, { method: 'POST', body: JSON.stringify({ creditLimit: Number(state.project.meta?.creditLimit ?? 100), expectedReuseCount: state.project.cinema?.retry?.reusedCount ?? 0 }) });
    if (state.project?.slug !== slug) return;
    state.project.cinema.executions = [result.execution, ...(state.project.cinema.executions ?? [])];
    state.project.running = result.worker?.ok === true; state.project.runningTarget = 'video';
    renderStudio(); schedulePoll();
    toast('動画生成の見積りを開始しました', 'success');
  } catch (error) { toast(error.message, 'error'); }
  finally { creatingCinemaExecution = false; }
};

const authorizeCinemaExecution = async (executionId) => {
  const current = latestExecution();
  if (current?.id !== executionId || creditGate(state.project).blocked) return;
  const reason = current.reuseChanged ? '再利用できないカットの再生成を含みます。' : '実測見積りが設定上限を超えています。';
  if (!window.confirm(`${reason}見積り ${current.quotedCredits} cr（上限 ${current.creditLimit} cr）を承認して生成しますか？`)) return;
  try {
    const result = await api(`/api/projects/${state.project.slug}/cinema-executions/${executionId}/authorize`, { method: 'POST', body: JSON.stringify({ confirm: true }) });
    state.project.cinema.executions = (state.project.cinema.executions ?? []).map((item) => item.id === executionId ? result.execution : item);
    renderStudio(); schedulePoll(); toast('見積りを承認しました。生成を再開します', 'success');
  } catch (error) { toast(error.message, 'error'); }
};

const resumeCinemaExecution = async (executionId) => {
  try {
    const result = await api(`/api/projects/${state.project.slug}/cinema-executions/${executionId}/resume`, { method: 'POST', body: '{}' });
    state.project.running = result.worker?.ok === true; state.project.runningTarget = 'video';
    renderStudio(); schedulePoll(); toast('Higgsfield MCP実行を再開しました', 'success');
  } catch (error) { toast(error.message, 'error'); }
};

const loginHiggsfield = async () => {
  try {
    await api('/api/higgsfield/login', { method: 'POST', body: '{}' });
    toast('ブラウザでHiggsfieldへのログインを完了してください');
    let attempts = 0;
    const refresh = async () => {
      attempts += 1;
      await refreshHiggsfield(false);
      if (state.higgsfield?.connected) {
        return toast('Higgsfield MCPへ接続しました', 'success');
      }
      if (attempts < 30 && state.higgsfield?.loginRunning !== false) setTimeout(refresh, 2000);
    };
    setTimeout(refresh, 2000);
  } catch (error) { toast(error.message, 'error'); }
};

// A balance check is read-only: it must not opt a project into automatic generation.
const refreshHiggsfield = async (passive = true) => {
  if (state.checkingBalance) return;
  const redraw = () => {
    renderBalance();
    renderTopStatus();
    if (state.mode === 'editor' && $('#right-body .execution-console')) renderRightDock();
  };
  state.checkingBalance = true;
  state.higgsfield = null;
  redraw();
  try {
    state.higgsfield = { ...await api('/api/higgsfield/status'), passive };
  } catch (error) {
    toast(`残高を確認できません：${error.message}`, 'error');
  } finally {
    state.checkingBalance = false;
    redraw();
  }
};

const selectHiggsfieldWorkspace = async (workspaceId) => {
  try {
    await api('/api/higgsfield/workspace', { method: 'POST', body: JSON.stringify({ workspaceId: workspaceId || null }) });
    state.higgsfieldGenerations = [];
    await refreshHiggsfield(false);
    if (state.higgsfield?.connected) toast('Higgsfieldの請求ワークスペースを切り替えました', 'success');
  } catch (error) { toast(error.message, 'error'); }
};

const loadHiggsfieldHistory = async () => {
  try {
    const result = await api('/api/higgsfield/generations?type=video&size=25');
    state.higgsfieldGenerations = result.items ?? [];
    renderStudio();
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
  $$('[data-exec-resume]', root).forEach((button) => button.addEventListener('click', () => resumeCinemaExecution(button.dataset.execResume)));
  $$('[data-exec-cancel]', root).forEach((button) => button.addEventListener('click', () => cancelCinemaExecution(button.dataset.execCancel)));
  $$('[data-higgsfield-login]', root).forEach((button) => button.addEventListener('click', loginHiggsfield));
  $$('[data-higgsfield-refresh]', root).forEach((button) => button.addEventListener('click', () => refreshHiggsfield(false)));
  $$('[data-higgsfield-workspace]', root).forEach((select) => select.addEventListener('change', () => selectHiggsfieldWorkspace(select.value)));
  $$('[data-higgsfield-history]', root).forEach((button) => button.addEventListener('click', loadHiggsfieldHistory));
};

const renderWorkflowArtifact = (project, key) => {
  if (key === 'characters') {
    const characters = Object.entries(project.approvals?.characters ?? {});
    return `<div class="director-character-grid">${characters.map(([name, character]) => {
      const ready = characterImageReady(project, character);
      const media = ready
        ? `<img src="${fileUrl(project.slug, character.image)}" alt="${esc(name)}">`
        : '<div class="character-sheet-missing"><span>画像未生成</span><small>キャラクター画像はまだ生成されていません</small></div>';
      return `<article>${media}<div><span class="status ${ready ? character.status : 'failed'}">${ready ? character.status : '未生成'}</span><strong>${esc(name)}</strong></div>${!ready && character.feedback ? `<p class="character-sheet-error">${esc(character.feedback)}</p>` : ''}</article>`;
    }).join('') || '<div class="empty">AIがキャラクターを準備すると、ここにシートが表示されます</div>'}</div>`;
  }
  const artifact = project.artifacts?.[key];
  if (!artifact || artifact.includes('{{')) return '<div class="empty">AIが成果物を準備中です</div>';
  if (key === 'brief' && artifact.startsWith('# 企画ブリーフ') && project.meta?.request) {
    const meta = project.meta;
    const duration = meta.musicVideo ? meta.musicDuration || meta.targetDuration : meta.targetDuration || meta.duration;
    const specs = [
      ['長さ', duration ? `${duration}秒` : '未設定'],
      ['画面比率', meta.aspect],
      ['スタイル', ({ anime: 'アニメ', live: '実写', '3d': '3D' })[meta.style] || meta.style],
      ['クレジット上限', `${meta.creditLimit ?? 100} cr`],
    ];
    return `<article class="brief-overview"><p>${esc(meta.request)}</p>
      <dl>${specs.map(([label,value]) => `<div><dt>${label}</dt><dd>${esc(value || '未設定')}</dd></div>`).join('')}</dl>
      <details><summary>企画書の全文を確認</summary><div class="director-document">${renderMd(artifact)}</div></details>
    </article>`;
  }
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
  const workerUnavailable = state.workerRuntime?.ready === false;
  const feedback = project.approvals?.stages?.[key]?.feedback || '';
  if (status === 'running') return renderWorkflowRunning(project, key);
  if (status === 'blocked') return '<div class="workflow-locked">前のステップを承認すると自動で開始します</div>';
  if (!ready) {
    const missing = key === 'storyboard' && project.artifacts?.storyboard && storyboardMode(project) !== 'text'
      ? '絵コンテ本文は完成しています。画像シートを再生成してください'
      : '成果物がまだありません';
    return `<div class="workflow-locked">${missing}</div><button class="btn" data-retry-stage="${key}" ${workerUnavailable ? 'disabled' : ''}>${workerUnavailable ? 'Claudeログイン後に再実行' : 'AI作成を再実行'}</button>`;
  }
  const next = { brief: 'ストーリー', story: 'キャラクター', characters: '絵コンテ', storyboard: '生成準備' }[key];
  const disabled = workerUnavailable || project.running;
  return `<div class="stage-decision">
    ${key === 'storyboard' && status !== 'approved' ? generationNotice(project) : ''}
    ${status !== 'approved' ? `<button class="btn primary" data-stage-action="approved" data-stage="${key}" ${disabled ? 'disabled' : ''}>承認して${next}へ →</button>` : ''}
    <details ${status === 'rejected' ? 'open' : ''}><summary>${status === 'approved' ? '承認を取り消して修正' : '修正を依頼する'}</summary>
      <textarea id="stage-feedback-${key}" aria-label="修正内容" placeholder="直してほしい箇所と変更内容を入力">${status === 'rejected' ? esc(feedback) : ''}</textarea>
      <button class="btn" data-stage-action="rejected" data-stage="${key}" ${disabled ? 'disabled' : ''}>この内容で作り直す</button>
    </details>
  </div>`;
};

const renderDirectorStep = (project, index) => {
  if (index < 4) {
    const key = WORKFLOW_KEYS[index];
    return `<section class="director-main"><div class="director-section-head"><div><span class="eyebrow">STEP ${index + 1} REVIEW</span><h2>${WORKFLOW_LABELS[key]}を確認</h2></div><div class="director-section-actions">${key === 'characters' ? '<button class="btn" id="open-character-inputs">キャラクター設定</button>' : ''}<span class="workflow-status ${workflowStageStatus(project, key)}">${workflowStageStatus(project, key)}</span></div></div>${renderWorkflowArtifact(project, key)}</section><aside class="director-decision"><h2>ユーザー確認</h2>${renderStageReviewActions(project, key)}</aside>`;
  }
  if (index === 4) {
    const ready = approvalReady(project);
    return `<section class="director-main generation-ready"><span class="eyebrow">VIDEO GENERATION</span><h2>${ready ? 'すべての確認が完了しました' : '生成前の確認が残っています'}</h2><div class="approval-checklist">${WORKFLOW_KEYS.map((key) => `<div class="${workflowStageStatus(project, key) === 'approved' ? 'done' : ''}"><span>${workflowStageStatus(project, key) === 'approved' ? '✓' : '•'}</span><strong>${WORKFLOW_LABELS[key]}</strong><small>${workflowStageStatus(project, key)}</small></div>`).join('')}</div>${renderExecutionConsole(project, true)}</section><aside class="director-decision"><h2>安全ゲート</h2><p>承認 → 全タスクの実測見積り → 上限判定 → 生成 → Phase 6統合の順で進みます。</p>${renderAiSummary(project)}</aside>`;
  }
  return `<section class="director-main generation-ready"><span class="eyebrow">EDIT & DELIVERY</span><h2>編集画面で仕上げる</h2><p>生成済み素材をタイムラインで調整し、完成動画を書き出します。</p><button class="btn primary" id="open-editor">編集画面を開く</button></section><aside class="director-decision"><h2>現在の状態</h2>${renderAiSummary(project)}</aside>`;
};

let requestingVocalSeparation = false;
const requestVocalSeparation = async () => {
  if (!state.project?.meta?.musicVideo || state.project.meta.vocalStemPath || requestingVocalSeparation || state.project.separatingVocals) return false;
  requestingVocalSeparation = true;
  try {
    await api(`/api/projects/${state.project.slug}/music-video/separate-vocals`, { method: 'POST', body: '{}' });
    state.project.separatingVocals = true;
    state.project.meta.musicVideoStatus = 'separating-vocals';
    renderStudio(); schedulePoll();
    toast('ローカルでボーカル分離を開始しました。動画クレジットは消費しません', 'success');
    return true;
  } catch (error) {
    toast(error.message, 'error');
    return false;
  } finally {
    requestingVocalSeparation = false;
  }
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
  const mvPlan = p.musicVideoPlan;
  const hasVocalStem = Boolean(p.meta?.vocalStemPath);
  const separatingVocals = p.separatingVocals === true;
  const separationStatus = hasVocalStem
    ? 'ボーカル準備完了'
    : separatingVocals
      ? 'ローカルでボーカル分離中…'
      : p.meta?.musicVideoStatus === 'vocal-separation-failed'
        ? `ボーカル分離失敗：${esc(p.meta?.vocalSeparationError || '再実行してください')}`
        : p.meta?.musicVideoStatus === 'separating-vocals'
          ? '分離処理が中断されました。再実行してください'
          : '次工程：ローカルでボーカル分離';
  const mvSummary = p.meta?.musicVideo ? `<div class="director-mv-banner"><div><span class="eyebrow">SINGING MV MODE</span><strong>${Number(mvPlan?.duration || p.meta?.musicDuration || 0).toFixed(1)}秒 · ${mvPlan?.segments?.length || Math.ceil(Number(p.meta?.musicDuration || 0) / 30)}区間</strong><small>${separationStatus} · 最終音声はマスターを1回だけ合成</small></div><div class="director-mv-actions">${hasVocalStem ? '' : `<button class="btn primary" id="separate-mv-vocals" ${separatingVocals ? 'disabled' : ''}>${separatingVocals ? '分離中…' : 'ボーカル分離を開始'}</button>`}<button class="btn" id="edit-mv-settings">MV設定を編集</button></div></div>` : `<div class="director-mv-banner convert"><div><span class="eyebrow">MUSIC VIDEO</span><strong>この案件を歌唱MVとして制作しますか？</strong><small>音源・歌手写真・衣装・舞台を追加し、30秒以下の専用リップシンク工程へ切り替えます。</small></div><button class="btn" id="convert-to-mv">歌唱MVへ設定</button></div>`;
  stage.innerHTML = `<div class="director-hero"><div><span class="eyebrow">DIRECTOR WORKSPACE</span><h1>${esc(p.meta?.title || p.slug)}</h1><p>${esc(p.meta?.request || '')}</p></div><div class="director-hero-actions"><span>承認のたびに次工程をAIが自動作成します</span><button class="btn" id="director-back">← 編集画面に戻る</button></div></div>
  ${mvSummary}
  <div class="phase-board">${phaseCards.map(([num, title, status, desc], index) => `<button class="phase-card ${status === 'approved' ? 'done' : ''} ${status} ${index === active ? 'current' : ''}" data-phase="${index}"><span>${status === 'approved' ? '✓' : status === 'running' ? '…' : num}</span><div><strong>${title}</strong><small>${desc}</small></div></button>`).join('')}</div>
  <div class="director-workflow">${renderDirectorStep(p, active)}</div>`;
  $('#director-back').addEventListener('click', () => setMode('editor'));
  $('#convert-to-mv')?.addEventListener('click', () => openMusicVideoSetup(p));
  $('#edit-mv-settings')?.addEventListener('click', () => openMusicVideoSetup(p));
  $('#separate-mv-vocals')?.addEventListener('click', requestVocalSeparation);
  $('#open-character-inputs')?.addEventListener('click', () => openCharacterInputs(p));
  $('#open-editor')?.addEventListener('click', () => setMode('editor'));
  wireExecutionActions(stage);
  $$('.phase-card', stage).forEach((card) => card.addEventListener('click', () => { state.directorPhase = Number(card.dataset.phase); renderDirector(); }));
  $$('[data-open-storyboard-image]', stage).forEach((button) => button.addEventListener('click', () => openStoryboardImage(p)));
  $$('[data-stage-action]', stage).forEach((button) => button.addEventListener('click', () => reviewWorkflowStage(button.dataset.stage, button.dataset.stageAction)));
  $$('[data-retry-stage]', stage).forEach((button) => button.addEventListener('click', () => startWorkflowStep(button.dataset.retryStage)));
};

const startWorkflowStep = async (target, feedback = '') => {
  if (!state.project) return;
  if (state.workerRuntime?.ready === false) return toast(state.workerRuntime.error || 'Claude Codeへのログインが必要です', 'error');
  try {
    const slug = state.project.slug;
    const result = await api(`/api/projects/${slug}/run`, { method: 'POST', body: JSON.stringify({ target, feedback }) });
    if (state.project?.slug !== slug) return;
    state.project.running = true; state.project.runningTarget = target;
    state.project.runningJobId = result.jobId ?? null;
    state.project.runningStartedAt = new Date().toISOString();
    if (WORKFLOW_KEYS.includes(target) && state.project.approvals?.stages) {
      state.project.approvals.stages[target] = { ...(state.project.approvals.stages[target] ?? {}), status: 'running', feedback };
    }
    renderStudio(); schedulePoll();
    toast(target === 'video' ? '動画生成ワークフローを開始しました' : `${WORKFLOW_LABELS[target]}をAIが作成しています`, 'success');
  } catch (error) { toast(error.message, 'error'); }
};

const reviewWorkflowStage = async (key, status) => {
  if (state.workerRuntime?.ready === false) return toast(state.workerRuntime.error || 'Claude Codeへのログインが必要です', 'error');
  const feedback = $(`#stage-feedback-${key}`)?.value.trim() || '';
  if (status === 'rejected' && !feedback) return toast('差し戻し理由を入力してください', 'error');
  try {
    const slug = state.project.slug;
    const result = await api(`/api/projects/${slug}/approvals`, { method: 'POST', body: JSON.stringify({ type: 'stage', stage: key, status, feedback }) });
    if (state.project?.slug !== slug) return;
    state.project.approvals = result.approvals;
    const next = { brief: 'story', story: 'characters', characters: 'storyboard' }[key];
    if (status === 'rejected') {
      await startWorkflowStep(key, feedback);
    } else if (next) {
      state.directorPhase = WORKFLOW_KEYS.indexOf(next);
      await startWorkflowStep(next);
    } else {
      state.directorPhase = 4;
      await startWorkflowStep('shotlist');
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
  const index = scenes().indexOf(scene);
  body.innerHTML = `<div class="inspector-head"><div><span>SCENE ${scene.number}</span><strong>${esc(scene.name)}</strong></div><span class="strategy ${scene.lengthStrategy}">${strategyLabel(scene)}</span></div>
    ${isLocalEdit() ? `<div class="clip-order"><button class="btn sm" data-shift="-1" ${index ? '' : 'disabled'}>← 前へ</button><button class="btn sm" data-shift="1" ${index === scenes().length - 1 ? 'disabled' : ''}>後ろへ →</button><button class="btn sm" data-shift="0">外す</button></div>` : ''}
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
    ${inspectorGroup('生成プロンプト', `<textarea id="i-prompt" rows="5" placeholder="このシーン専用の生成指示">${esc(scene.prompt || '')}</textarea><button id="request-regenerate" class="btn">AIで再生成</button>`)}
    <div class="apply-bar"><button id="apply-inspector" class="btn primary wide">変更を適用</button></div>
  `;
  $$('[data-shift]', body).forEach((button) => button.onclick = () => changeClipOrder(Number(button.dataset.shift)));
  if (isLocalEdit()) {
    $('#apply-timing').hidden = true;
    $('#i-detached').closest('label').hidden = true;
    $$('#i-strategy option, #i-transition option').forEach((option) => {
      if (!['trim', 'retime', 'cut', 'fade'].includes(option.value)) option.remove();
    });
    $('#i-prompt').closest('details').hidden = true;
    $('#i-source-asset').closest('details').hidden = true;
  }
  $('#i-strategy').value = scene.lengthStrategy || 'auto'; $('#i-transition').value = tr.type || 'cut';
  $('#i-source-asset').value = scene.source?.asset || videos[0]?.path || '';
  $('#i-background').value = refs.background || '';
  $$('[data-nudge]', body).forEach((button) => button.addEventListener('click', () => { $('#i-duration').value = Math.max(0.2, Number($('#i-duration').value) + Number(button.dataset.nudge)).toFixed(1); }));
  $('#apply-timing').addEventListener('click', applyTimingFromInspector);
  $('#apply-inspector').addEventListener('click', applyInspector);
  $('#request-regenerate').addEventListener('click', () => queueAiRequest('regenerate', scene, { instruction: scene.prompt || `シーン${scene.number}を同じ構成で再生成` }));
  $('#i-muted').addEventListener('change', (event) => setSceneMuted(scene.id, event.currentTarget.checked));
  $$('input[type="range"]', body).forEach((input) => input.addEventListener('input', () => { input.nextElementSibling.textContent = `${input.value}${input.dataset.unit || ''}`; previewInspectorTransform(); }));
  $$('[id^="i-crop-"]', body).forEach((input) => input.addEventListener('input', previewInspectorTransform));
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
  video.style.clipPath = `inset(${$('#i-crop-t')?.value || 0}% ${$('#i-crop-r')?.value || 0}% ${$('#i-crop-b')?.value || 0}% ${$('#i-crop-l')?.value || 0}%)`;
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
  const timing = isLocalEdit() ? localTiming(scene) : null;
  if (isLocalEdit() && !timing) return;
  commit(`シーン${scene.number}のInspector設定`, (timeline) => {
    const target = timeline.scenes.find((item) => item.id === scene.id);
    if (timing) Object.assign(target, timing);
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
    const nextBackground = $('#i-background').value || null;
    if (nextBackground !== target.references?.background) assignBackgroundReference(target, nextBackground);
    target.references = {
      background: nextBackground,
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
  body.innerHTML = `<div class="ai-orb"><span>✦</span><div><strong>AI編集</strong><small>${requests.some((r) => r.status === 'running') ? '処理中' : '指示を待っています'}</small></div></div>
    <section class="ai-card evidence-plan-card"><h3>解析から編集案を作る</h3><p>保存済みの素材解析を使い、シーンの先頭・末尾を短くする案を作ります。変更を選んでから適用できます。</p><label>提案の対象<select id="edit-plan-mode"><option value="black" ${editPlanState.mode === 'black' ? 'selected' : ''}>黒画面</option><option value="silence" ${editPlanState.mode === 'silence' ? 'selected' : ''}>無音（音声1）</option></select></label><button class="btn primary" data-create-edit-plan ${state.dirty || state.saving || editPlanState.creating ? 'disabled' : ''}>${editPlanState.creating ? '編集案を作成中…' : '編集案を作る'}</button>${editPlanState.plan && editPlanState.slug === p.slug ? '<button id="reopen-edit-plan" class="btn">作成済みの編集案を確認</button>' : ''}<p>まず「素材解析」で使用素材を解析してください。内容や演技の評価は行いません。</p>${editPlanState.error ? `<p class="analysis-error" role="alert">${esc(editPlanState.error)}</p>` : ''}</section>
    ${scene ? `<section class="ai-card"><span class="eyebrow">選択中</span><h3>Scene ${scene.number} · ${esc(scene.name)}</h3><p>現在 ${scene.duration.toFixed(1)}秒 / 素材 ${sourceDuration(scene).toFixed(1)}秒</p><div class="strategy-callout"><strong>${strategyLabel(scene)}</strong><span>${scene.lengthStrategy === 'ai-extend' ? 'AI延長を実行すると追加クレジットが発生します。' : scene.lengthStrategy === 'regenerate' ? '新しい尺でシーンを再生成します。' : 'ローカル処理で変更できます。'}</span></div><div class="button-row"><button id="ai-extend-one" class="btn">＋1秒延長</button><button id="ai-regenerate" class="btn">再生成</button></div></section>` : ''}
    <section class="ai-card"><h3>AI編集ツール</h3><div class="ai-action-grid"><button data-ai="continuity">連続性チェック</button><button data-ai="stem-separate">AIステム分離</button><button data-ai="reframe">9:16へリフレーム</button><button data-ai="dialogue-rewrite">セリフを書き換え</button></div></section>
    <section class="ai-card"><h3>アクティビティ</h3><div class="request-list">${requests.map(renderAiRequest).join('') || '<div class="empty">まだ依頼はありません</div>'}</div></section>
    <section class="ai-card cost-card">${renderAiSummary(p)}</section>`;
  if (isLocalEdit()) body.replaceChildren($('.evidence-plan-card', body));
  $('#ai-extend-one')?.addEventListener('click', () => queueAiRequest('extend', scene, { targetDuration: round3(scene.duration + 1), instruction: '動きと連続性を保ちながら1秒延長' }));
  $('#ai-regenerate')?.addEventListener('click', () => queueAiRequest('regenerate', scene, { targetDuration: scene.duration, instruction: scene.prompt || '現在の絵コンテとキャラクターを維持して再生成' }));
  $$('[data-ai]', body).forEach((button) => button.addEventListener('click', () => queueAiRequest(button.dataset.ai, scene, { instruction: aiDefaultInstruction(button.dataset.ai, scene) })));
  $$('[data-ai-authorize]', body).forEach((button) => button.addEventListener('click', () => authorizeAiRequest(button.dataset.aiAuthorize)));
  $$('[data-ai-cancel]', body).forEach((button) => button.addEventListener('click', () => cancelAiRequest(button.dataset.aiCancel)));
  $('#edit-plan-mode')?.addEventListener('change', (event) => { editPlanState.mode = event.target.value; });
  $('[data-create-edit-plan]', body)?.addEventListener('click', createEvidenceEditPlan);
  $('#reopen-edit-plan')?.addEventListener('click', showEvidenceEditPlan);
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
    <section class="cinema-card"><div class="cinema-card-head"><h3>Shared Elements</h3><button id="sync-higgsfield-elements" class="btn" type="button" ${state.higgsfield?.authenticated ? '' : 'disabled'}>Higgsfield Elementsを同期</button></div><div class="shared-elements"><div><span>AI Cast</span>${cast.map((item) => `<b>${item.metadata?.provider === 'higgsfield' ? '⚡ ' : ''}${esc(item.name)}</b>`).join('') || '<small>なし</small>'}</div><div><span>Cinematic Locations</span>${locations.map((item) => `<b>${item.metadata?.provider === 'higgsfield' ? '⚡ ' : ''}${esc(item.name)}</b>`).join('') || '<small>なし</small>'}</div></div><form id="cinema-library-form" class="cinema-library-form"><select name="kind"><option value="cast">Cast</option><option value="location">Location</option></select><input name="name" required placeholder="共有要素名"><textarea name="canonicalDescription" rows="2" placeholder="英語カノニカル記述"></textarea><button class="btn" type="submit">共有ライブラリへ追加</button></form></section>`;
  $('#save-cinema').addEventListener('click', saveCinemaSettings);
  $('#cinema-library-form').addEventListener('submit', createCinemaLibraryItem);
  $('#sync-higgsfield-elements').addEventListener('click', syncHiggsfieldElements);
  wireExecutionActions(body);
  $('#cs-motion')?.addEventListener('input', (event) => { event.currentTarget.nextElementSibling.textContent = event.currentTarget.value; });
};

const saveCinemaSettings = async () => {
  if (!state.project) return;
  await saveTimeline({ refreshCinema: false });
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
    state.timeline = result.timeline; state.project.timeline = clone(result.timeline);
    if (result.cinema) state.project.cinema = result.cinema;
    setTimelineBaseline(result.timeline, result.timelineDigest);
    setDirty(false); renderStudio(); state.rightTab = 'cinema'; renderRightDock();
    toast('Cinema設定とショット生成計画を保存しました', 'success');
    for (const warning of result.warnings ?? []) toast(warning, 'error');
  } catch (error) { toast(`Cinema設定の保存に失敗: ${error.message}`, 'error'); }
};

const createCinemaLibraryItem = async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(event.currentTarget));
  try {
    const result = await api(`/api/projects/${state.project.slug}/cinema-library`, { method: 'POST', body: JSON.stringify(values) });
    state.project.cinema.library = result.library; state.characterElements = result.library.cast ?? []; renderCinemaPanel();
    toast(`${values.kind === 'cast' ? 'Cast' : 'Location'}を共有ライブラリへ追加しました`, 'success');
  } catch (error) { toast(error.message, 'error'); }
};

const syncHiggsfieldElements = async () => {
  try {
    const result = await api(`/api/projects/${state.project.slug}/cinema-library/higgsfield-sync`, { method: 'POST', body: '{}' });
    state.project.cinema.library = result.library; state.characterElements = result.library.cast ?? [];
    renderCinemaPanel();
    toast(`Higgsfield Elementsを${result.synced}件同期しました`, 'success');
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
    voiceConsistency: state.project.voiceConsistency ?? null,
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
  const voiceProfiles = references.voiceConsistency?.enabled
    ? (references.voiceConsistency.profiles ?? []).filter((profile) => profile.enabled)
    : [];
  if (voiceProfiles.length) lines.push(`音声一貫性: ${voiceProfiles.map((profile) => profile.canonicalDescription).join(' / ')}`);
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

const renderReviewContent = (p, selectedKey) => {
  const productionSteps = [
    ...WORKFLOW_KEYS.map((key) => ({ key, label: WORKFLOW_LABELS[key], status: workflowStageStatus(p, key) })),
    { key: 'shotlist', label: '生成準備', status: shotlistStageStatus(p) },
    { key: 'video', label: '見積り・動画生成', status: executionStageStatus(p) },
    { key: 'edit', label: '編集・書き出し', status: p.assets?.out?.length ? 'approved' : p.generation === 'done' ? 'pending' : 'blocked' },
  ];
  const current = productionSteps.find((step) => step.status !== 'approved') ?? productionSteps.at(-1);
  const selected = productionSteps.find((step) => step.key === selectedKey && step.status === 'approved') ?? current;
  const running = current.status === 'running';
  const complete = current.status === 'approved';
  const runtimeWarning = state.workerRuntime?.ready === false
    ? `<div class="workflow-runtime-warning" role="alert"><strong>AI制作を開始できません</strong><span>${esc(state.workerRuntime.error || 'Claude Codeを利用できません')}</span>${state.workerRuntime.installed ? '<code>claude auth login</code><small>ログイン後、このページを再読み込みしてください。</small>' : '<small>Claude Codeをインストールしてからサーバーを再起動してください。</small>'}</div>`
    : '';
  const statusLabel = (status) => ({ approved: '完了', pending: '確認待ち', running: '処理中', blocked: '未着手', failed: '失敗', rejected: '作り直し' }[status] || status);
  const currentLabel = (current.key === 'video' && creditPauseLabel(p)) || statusLabel(current.status);
  const stepContent = (step) => {
    if (WORKFLOW_KEYS.includes(step.key)) {
      const showArtifact = step.status !== 'running' && step.status !== 'blocked' && p.phases.some((phase) => phase.key === step.key && phase.status === 'done');
      return `${showArtifact ? renderWorkflowArtifact(p, step.key) : ''}${renderStageReviewActions(p, step.key)}`;
    }
    if (step.key === 'shotlist') {
      if (step.status === 'approved') return renderWorkflowArtifact(p, 'shotlist');
      if (step.status === 'running') return renderWorkflowRunning(p, 'shotlist');
      return `<div class="workflow-locked">承認した絵コンテから、動画生成の指示を作ります。</div>${generationNotice(p)}<button class="btn primary" data-retry-stage="shotlist" ${runtimeWarning ? 'disabled' : ''}>生成準備を開始</button>`;
    }
    if (step.key === 'video') return renderExecutionConsole(p, true);
    const file = p.assets?.out?.at(-1);
    return `<div class="workflow-edit-ready">
      <strong>${file ? '動画が完成しました' : 'カットや音声を調整して書き出せます'}</strong>
      ${file ? `<a class="btn" href="${fileUrl(p.slug, `out/${file}`)}" download>完成動画を保存</a>` : ''}
      <button class="btn primary" data-edit-video>編集画面を開く →</button>
    </div>`;
  };
  const title = selected.key === 'edit' ? '編集・書き出し'
    : WORKFLOW_KEYS.includes(selected.key) && workflowStageReady(p, selected.key) ? `${selected.label}を確認` : selected.label;
  return `<section class="editor-production-flow">
    <div class="flow-overview">
      <h2>${esc(p.meta?.title || p.slug)}</h2>
      <ol class="editor-flow-rail">${productionSteps.map((step, index) => `
        <li class="${esc(step.status)} ${step === selected ? 'current' : ''}" ${step === current ? 'aria-current="step"' : ''}>
          <button type="button" data-review-step="${step.key}" aria-label="${esc(step.label)}" aria-pressed="${step === selected}" ${step !== current && step.status !== 'approved' ? 'disabled' : ''}>
            <span>${step.status === 'approved' ? '✓' : index + 1}</span>
            <strong>${esc(step.label)}</strong><b aria-hidden="true">${['企画','物語','人物','絵コンテ','準備','生成','編集'][index]}</b><small>${step === current ? currentLabel : step.status === 'approved' ? '完了' : ''}</small>
          </button>
        </li>`).join('')}</ol>
    </div>
    <section class="flow-active">
      <header><h2>${esc(title)}</h2>
      ${selected !== current ? `<button type="button" class="btn" data-review-step="">${esc(current.label)}へ戻る</button>`
        : running ? '<span class="workflow-live-pill">● AI動作中</span>'
          : `<span class="workflow-idle-pill">${complete ? '完了' : currentLabel}</span>`}
      </header>
      ${selected === current && !running && !complete && current.key !== 'edit' && current.key !== 'video' ? runtimeWarning : ''}
      <div class="editor-flow-step-body">${stepContent(selected)}</div>
    </section>
  </section>`;
};

const wireApprovalActions = (root) => {
  $$('[data-open-storyboard]', root).forEach((button) => button.addEventListener('click', () => { state.selectedAsset = { kind: 'document', name: '絵コンテ', text: state.project.artifacts.storyboard }; setMode('editor'); renderPreview(); }));
  $$('[data-open-storyboard-image]', root).forEach((button) => button.addEventListener('click', () => openStoryboardImage()));
  $$('.review-card [data-approve]', root).forEach((button) => button.addEventListener('click', async () => {
    const card = button.closest('.review-card'); const status = button.dataset.approve; const feedback = $('.review-feedback', card)?.value.trim() || '';
    if (status === 'rejected' && !feedback) return toast('差し戻し理由を入力してください', 'error');
    const type = card.dataset.review;
    try {
      const slug = state.project.slug;
      const result = await api(`/api/projects/${slug}/approvals`, { method: 'POST', body: JSON.stringify({ type, name: card.dataset.name, status, feedback }) });
      if (state.project?.slug !== slug) return;
      state.project.approvals = result.approvals;
      if (status === 'approved' && approvalReady(state.project)) {
        state.directorPhase = 4;
        renderStudio();
        await startWorkflowStep('shotlist');
      } else {
        renderStudio();
        toast(status === 'approved' ? '承認しました' : '差し戻しました', 'success');
      }
    } catch (error) { toast(error.message, 'error'); }
  }));
  $$('[data-stage-action]', root).forEach((button) => button.addEventListener('click', () => reviewWorkflowStage(button.dataset.stage, button.dataset.stageAction)));
  $$('[data-retry-stage]', root).forEach((button) => button.addEventListener('click', () => startWorkflowStep(button.dataset.retryStage)));
  wireExecutionActions(root);
};

const renderReview = (selectedKey) => {
  const body = $('#right-body');
  body.innerHTML = renderReviewContent(state.project, selectedKey);
  $$('[data-review-step]', body).forEach((button) => {
    button.onclick = () => renderReview(button.dataset.reviewStep);
  });
  $('[data-edit-video]', body)?.addEventListener('click', () => $('#right-tabs [data-tab=inspector]').click());
  wireApprovalActions(body);
};

const voiceFormValue = () => ({
  version: 1,
  enabled: $('#voice-consistency-enabled')?.checked !== false,
  profiles: $$('[data-voice-profile]', $('#right-body')).map((card) => ({
    id: card.dataset.voiceProfile,
    characterName: $('[data-voice-field="characterName"]', card)?.value || '',
    castId: $('[data-voice-field="castId"]', card)?.value || null,
    enabled: $('[data-voice-field="enabled"]', card)?.checked !== false,
    language: $('[data-voice-field="language"]', card)?.value || 'ja-JP',
    age: $('[data-voice-field="age"]', card)?.value || 'adult',
    pitch: $('[data-voice-field="pitch"]', card)?.value || 'medium',
    pace: $('[data-voice-field="pace"]', card)?.value || 'natural',
    tone: $('[data-voice-field="tone"]', card)?.value || 'clear and natural',
    accent: $('[data-voice-field="accent"]', card)?.value || 'neutral',
    emotion: $('[data-voice-field="emotion"]', card)?.value || 'neutral',
    referenceAudioPath: $('[data-voice-field="referenceAudioPath"]', card)?.value || null,
  })),
});

const persistVoiceConsistency = async (config, { silent = false } = {}) => {
  const result = await api(`/api/projects/${state.project.slug}/voice-consistency`, {
    method: 'POST', body: JSON.stringify(config),
  });
  state.project.voiceConsistency = result.voiceConsistency;
  renderVoicePanel();
  if (!silent) toast('音声一貫性プロファイルを保存しました', 'success');
  return result.voiceConsistency;
};

const uploadVoiceReference = (profileId) => {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'audio/wav,audio/mpeg,audio/mp4,audio/aac,audio/flac,.m4a,.flac';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const config = voiceFormValue();
      const asset = await uploadProjectAsset(state.project.slug, 'voice-reference', file);
      const profile = config.profiles.find((item) => item.id === profileId);
      if (profile) profile.referenceAudioPath = asset.path;
      state.project.assets.voiceReferences = [...new Set([asset.file, ...(state.project.assets.voiceReferences ?? [])])];
      state.project.assets.library = [asset, ...(state.project.assets.library ?? [])];
      await persistVoiceConsistency(config, { silent: true });
      toast(`${profile?.characterName || '話者'}の参照音声を保存しました`, 'success');
    } catch (error) { toast(error.message, 'error'); }
  }, { once: true });
  input.click();
};

const renderVoicePanel = () => {
  const body = $('#right-body');
  const config = state.project.voiceConsistency ?? { enabled: true, profiles: [] };
  const casts = state.project.cinema?.library?.cast ?? [];
  const references = state.project.assets?.voiceReferences ?? [];
  const cards = (config.profiles ?? []).map((profile) => {
    const currentReference = profile.referenceAudioPath || '';
    const referenceFiles = [...new Set([
      ...(currentReference ? [currentReference.split('/').at(-1)] : []),
      ...references,
    ])];
    return `<article class="voice-profile" data-voice-profile="${esc(profile.id)}">
      <div class="voice-profile-head"><strong>${esc(profile.characterName || '話者')}</strong><label><input type="checkbox" data-voice-field="enabled" ${profile.enabled !== false ? 'checked' : ''}> 使用</label></div>
      <div class="field-grid two">
        <label>キャラクター名<input data-voice-field="characterName" value="${esc(profile.characterName || '')}" maxlength="160"></label>
        <label>Cast / Element<select data-voice-field="castId"><option value="">名前で照合</option>${casts.map((cast) => `<option value="${esc(cast.id)}" ${cast.id === profile.castId ? 'selected' : ''}>${esc(cast.name)}</option>`).join('')}</select></label>
        <label>言語<input data-voice-field="language" value="${esc(profile.language || 'ja-JP')}"></label>
        <label>年齢感<input data-voice-field="age" value="${esc(profile.age || 'adult')}" placeholder="adult / 20s"></label>
        <label>ピッチ<select data-voice-field="pitch">${['low','medium','high'].map((value) => `<option ${value === profile.pitch ? 'selected' : ''}>${value}</option>`).join('')}</select></label>
        <label>速度<select data-voice-field="pace">${['slow','natural','fast'].map((value) => `<option ${value === profile.pace ? 'selected' : ''}>${value}</option>`).join('')}</select></label>
        <label>声質<input data-voice-field="tone" value="${esc(profile.tone || 'clear and natural')}" placeholder="warm, breathy…"></label>
        <label>アクセント<input data-voice-field="accent" value="${esc(profile.accent || 'neutral')}"></label>
        <label class="voice-wide">基準感情<input data-voice-field="emotion" value="${esc(profile.emotion || 'neutral')}"></label>
        <label class="voice-wide">参照音声<select data-voice-field="referenceAudioPath"><option value="">属性固定のみ</option>${referenceFiles.map((file) => { const relative = `assets/voice-references/${file}`; return `<option value="${esc(relative)}" ${relative === currentReference ? 'selected' : ''}>${esc(file)}</option>`; }).join('')}</select></label>
      </div>
      ${currentReference ? `<audio controls preload="metadata" src="${fileUrl(state.project.slug, currentReference)}"></audio>` : '<small>参照音声がなくても声質属性を全ショットへ固定します</small>'}
      <div class="button-row"><button class="btn sm" data-voice-upload="${esc(profile.id)}">参照音声をアップロード</button><button class="btn sm" data-voice-remove="${esc(profile.id)}">話者を削除</button></div>
    </article>`;
  }).join('');
  body.innerHTML = `<div class="voice-head"><div><span class="eyebrow">VOICE CONSISTENCY</span><strong>キャラクター音声ロック</strong></div><label class="toggle"><input id="voice-consistency-enabled" type="checkbox" ${config.enabled !== false ? 'checked' : ''}> 有効</label></div>
    <p class="voice-copy">キャラクターごとの参照音声と声質を保存し、セリフのある生成ショットとセリフ再生成へ同じロックを渡します。</p>
    <div class="voice-profile-list">${cards || '<div class="empty">話者を追加して音声プロファイルを設定してください</div>'}</div>
    <div class="button-row"><button class="btn" data-voice-add>＋ 話者を追加</button><button class="btn primary" data-voice-save>保存</button></div>`;
  $('[data-voice-save]', body)?.addEventListener('click', () => persistVoiceConsistency(voiceFormValue()).catch((error) => toast(error.message, 'error')));
  $('[data-voice-add]', body)?.addEventListener('click', () => {
    const next = voiceFormValue();
    next.profiles.push({ id: `voice-${Date.now().toString(36)}`, characterName: `Speaker ${next.profiles.length + 1}`, enabled: true, language: 'ja-JP', age: 'adult', pitch: 'medium', pace: 'natural', tone: 'clear and natural', accent: 'neutral', emotion: 'neutral', referenceAudioPath: null });
    state.project.voiceConsistency = next; renderVoicePanel();
  });
  $$('[data-voice-upload]', body).forEach((button) => button.addEventListener('click', () => uploadVoiceReference(button.dataset.voiceUpload)));
  $$('[data-voice-remove]', body).forEach((button) => button.addEventListener('click', () => {
    const next = voiceFormValue();
    next.profiles = next.profiles.filter((profile) => profile.id !== button.dataset.voiceRemove);
    state.project.voiceConsistency = next; renderVoicePanel();
  }));
};

const refreshMediaAnalyses = async () => {
  const slug = state.project?.slug;
  if (!slug) return;
  clearTimeout(mediaAnalysisState.timer);
  const sequence = ++mediaAnalysisState.sequence;
  Object.assign(mediaAnalysisState, { slug, loading: true, error: null });
  if (state.rightTab === 'analysis') renderMediaAnalysisPanel();
  try {
    const result = await api(`/api/projects/${slug}/media-analysis`);
    if (state.project?.slug !== slug || sequence !== mediaAnalysisState.sequence) return;
    mediaAnalysisState.analyses = result.analyses;
  } catch (error) {
    if (state.project?.slug === slug && sequence === mediaAnalysisState.sequence) mediaAnalysisState.error = error.message;
  } finally {
    if (state.project?.slug === slug && sequence === mediaAnalysisState.sequence) {
      Object.assign(mediaAnalysisState, { loading: false, loaded: true });
      if (state.rightTab === 'analysis') {
        renderMediaAnalysisPanel();
        if (mediaAnalysisState.analyses.some((analysis) => analysis.status === 'running')) {
          mediaAnalysisState.timer = setTimeout(refreshMediaAnalyses, 1500);
        }
      }
    }
  }
};

const startMediaAnalysis = async () => {
  const slug = state.project?.slug;
  const asset = selectedScene()?.source?.asset;
  if (!slug || !asset || mediaAnalysisState.starting) return;
  mediaAnalysisState.starting = true;
  mediaAnalysisState.error = null;
  renderMediaAnalysisPanel();
  try {
    const result = await api(`/api/projects/${slug}/media-analysis`, { method: 'POST', body: JSON.stringify({ asset }) });
    if (state.project?.slug !== slug) return;
    mediaAnalysisState.analyses = [result.analysis, ...mediaAnalysisState.analyses.filter((analysis) => analysis.id !== result.analysis.id)];
  } catch (error) {
    if (state.project?.slug === slug) mediaAnalysisState.error = error.message;
  } finally {
    if (state.project?.slug === slug) {
      mediaAnalysisState.starting = false;
      if (state.rightTab === 'analysis') renderMediaAnalysisPanel();
      if (!mediaAnalysisState.error) await refreshMediaAnalyses();
    }
  }
};

const showAnalysisFrame = (analysis, frame) => {
  const slug = state.project?.slug;
  if (!slug || analysis.stale) return;
  $('#preview-video')?.pause();
  $('#modal-title').textContent = `${frame.label || '素材を確認'} · ${frame.time.toFixed(2)}秒`;
  $('#modal-body').innerHTML = `<div class="analysis-preview"><video id="analysis-source-video" controls playsinline ${frame.path ? `poster="${fileUrl(slug, frame.path)}"` : ''} src="${fileUrl(slug, analysis.asset)}"></video><p>${esc(analysis.asset)} · 素材の ${frame.time.toFixed(2)} 秒${Number.isFinite(frame.end) ? ` 〜 ${frame.end.toFixed(2)} 秒` : '付近'}</p><p>素材全体を確認できます。タイムラインの編集内容は変わりません。</p></div>`;
  const video = $('#analysis-source-video');
  video.addEventListener('loadedmetadata', () => { video.currentTime = Math.min(frame.time, Math.max(0, video.duration - 0.001)); }, { once: true });
  $('#modal').hidden = false;
};

const editPlanIsStale = () => editPlanState.slug !== state.project?.slug || state.dirty || state.saving ||
  editPlanState.plan?.baseDigest !== state.timelineBaseline?.digest || editPlanState.snapshot !== JSON.stringify(state.timeline);

const createEvidenceEditPlan = async () => {
  if (!state.project || state.dirty || state.saving || editPlanState.creating) return;
  const slug = state.project.slug;
  const snapshot = JSON.stringify(state.timeline);
  const modalContent = $('#modal-body').firstElementChild;
  Object.assign(editPlanState, { creating: true, error: null, slug });
  renderAiPanel();
  try {
    const result = await api(`/api/projects/${slug}/edit-plans`, { method: 'POST', body: JSON.stringify({ mode: editPlanState.mode, baseRevision: state.timelineBaseline?.revision, baseDigest: state.timelineBaseline?.digest }) });
    if (state.project?.slug !== slug) return;
    Object.assign(editPlanState, { plan: result.plan, selected: result.plan.changes.map((change) => change.id), snapshot });
    if ($('#modal').hidden && $('#modal-body').firstElementChild === modalContent && state.rightTab === 'ai') showEvidenceEditPlan();
  } catch (error) {
    if (state.project?.slug === slug) editPlanState.error = error.message;
  } finally {
    editPlanState.creating = false;
    if (state.project?.slug === slug && state.rightTab === 'ai') renderAiPanel();
  }
};

const updateEditPlanSelection = () => {
  const plan = editPlanState.plan;
  const selected = plan.changes.filter((change) => editPlanState.selected.includes(change.id));
  const removed = selected.reduce((sum, change) => sum + change.removedDuration, 0);
  $('#edit-plan-summary').textContent = `${selected.length}件を選択 · ${plan.beforeDuration.toFixed(3)}秒 → ${(plan.beforeDuration - removed).toFixed(3)}秒（${removed.toFixed(3)}秒短縮）`;
  $('#apply-edit-plan').disabled = !selected.length || editPlanState.applying || editPlanIsStale();
};

const showEditPlanRange = (change, range) => {
  const slug = editPlanState.slug;
  if (slug !== state.project?.slug || editPlanState.applying) return;
  $('#edit-plan-source-video')?.pause();
  const value = change[range];
  $('#edit-plan-preview').innerHTML = `<p>${esc(change.sceneName)} · ${range === 'before' ? '変更前' : '変更後'}の使用範囲 ${value.in.toFixed(3)} 〜 ${value.out.toFixed(3)}秒</p><video id="edit-plan-source-video" controls playsinline src="${fileUrl(slug, change.asset)}"></video>`;
  const video = $('#edit-plan-source-video');
  video.addEventListener('loadedmetadata', () => { video.currentTime = Math.min(value.in, Math.max(0, video.duration - 0.001)); }, { once: true });
  const stopAtEnd = () => {
    if (video.currentTime >= value.out) { video.pause(); video.currentTime = Math.max(value.in, value.out - 0.001); }
  };
  let frameCallback;
  const checkFrame = () => {
    stopAtEnd();
    if (!video.paused && video.isConnected && video.requestVideoFrameCallback) frameCallback = video.requestVideoFrameCallback(checkFrame);
  };
  video.addEventListener('play', () => {
    if (video.currentTime < value.in || video.currentTime >= value.out - 0.002) video.currentTime = value.in;
    if (video.requestVideoFrameCallback) frameCallback = video.requestVideoFrameCallback(checkFrame);
  });
  video.addEventListener('pause', () => { if (frameCallback !== undefined) video.cancelVideoFrameCallback?.(frameCallback); });
  video.addEventListener('timeupdate', stopAtEnd);
  video.addEventListener('seeked', () => { if (video.currentTime < value.in) video.currentTime = value.in; stopAtEnd(); });
  $('#edit-plan-preview').scrollIntoView({ block: 'nearest' });
};

const showEvidenceEditPlan = () => {
  const plan = editPlanState.plan;
  $('#preview-video')?.pause();
  $('#analysis-source-video')?.pause();
  $('#edit-plan-source-video')?.pause();
  $('#modal-title').textContent = `${plan.mode === 'black' ? '黒画面' : '無音'}を短くする編集案`;
  $('#modal-body').innerHTML = `<section class="edit-plan-review"><p>シーンの先頭・末尾に接する検出区間を短縮し、境界に0.1秒以上の余白を残します。適用する変更を選んでください。</p>
    ${plan.changes.map((change, index) => `<article class="edit-plan-change"><label><input type="checkbox" data-edit-change="${index}" ${editPlanState.selected.includes(change.id) ? 'checked' : ''}><strong>${esc(change.sceneName)}</strong><span>−${change.removedDuration.toFixed(3)}秒</span></label><p>${esc(change.reason)}</p><dl><div><dt>変更前</dt><dd>${change.before.in.toFixed(3)} 〜 ${change.before.out.toFixed(3)}秒 · ${change.before.duration.toFixed(3)}秒間</dd></div><div><dt>変更後</dt><dd>${change.after.in.toFixed(3)} 〜 ${change.after.out.toFixed(3)}秒 · ${change.after.duration.toFixed(3)}秒間</dd></div></dl><p class="edit-plan-evidence">根拠: ${change.evidence.map((item) => `${item.kind === 'black' ? '黒画面' : '無音'} ${item.start.toFixed(3)} 〜 ${item.end.toFixed(3)}秒`).join(' / ')}</p><div class="button-row"><button class="btn sm" data-edit-preview="${index}" data-range="before">変更前を確認</button><button class="btn sm" data-edit-preview="${index}" data-range="after">変更後を確認</button></div></article>`).join('') || '<p class="empty">この条件で適用できる変更はありません。</p>'}
    ${plan.skipped.length ? `<details><summary>提案しなかったシーン（${plan.skipped.length}件）</summary><ul>${plan.skipped.map((item) => `<li>${esc(state.timeline.scenes.find((scene) => scene.id === item.sceneId)?.name || item.sceneId || '全体')}: ${esc(item.reason)}</li>`).join('')}</ul></details>` : ''}
    ${plan.warnings.length ? `<ul class="analysis-issues">${plan.warnings.map((warning) => `<li>${esc(warning)}</li>`).join('')}</ul>` : ''}
    <div id="edit-plan-preview" class="analysis-preview"></div><p id="edit-plan-error" class="analysis-error" role="alert" ${editPlanIsStale() ? '' : 'hidden'}>${editPlanIsStale() ? '編集案の作成後にタイムラインが変わりました。閉じて編集案を作り直してください。' : ''}</p>
    <footer class="edit-plan-footer"><strong id="edit-plan-summary"></strong><button id="apply-edit-plan" class="btn primary">選択した変更を適用</button><small>適用後は「元に戻す」で取り消せます。</small></footer></section>`;
  $$('[data-edit-change]').forEach((input) => input.addEventListener('change', () => {
    editPlanState.selected = $$('[data-edit-change]:checked').map((item) => plan.changes[Number(item.dataset.editChange)].id);
    updateEditPlanSelection();
  }));
  $$('[data-edit-preview]').forEach((button) => button.addEventListener('click', () => showEditPlanRange(plan.changes[Number(button.dataset.editPreview)], button.dataset.range)));
  $('#apply-edit-plan').addEventListener('click', applyEvidenceEditPlan);
  updateEditPlanSelection();
  $('#modal').hidden = false;
};

const applyEvidenceEditPlan = async () => {
  if (editPlanState.applying || !editPlanState.selected.length) return;
  if (editPlanIsStale()) {
    $('#edit-plan-error').hidden = false;
    $('#edit-plan-error').textContent = 'タイムラインが変わりました。閉じて編集案を作り直してください。';
    updateEditPlanSelection(); return;
  }
  const slug = editPlanState.slug;
  editPlanState.applying = true;
  clearTimeout(state.saveTimer);
  $('#edit-plan-source-video')?.pause();
  $('#modal-close').disabled = true;
  $('#apply-edit-plan').textContent = '適用中…';
  $$('[data-edit-change], [data-edit-preview]').forEach((element) => { element.disabled = true; });
  updateEditPlanSelection(); renderTopStatus();
  try {
    const result = await api(`/api/projects/${slug}/edit-plans/${editPlanState.plan.id}/apply`, { method: 'POST', body: JSON.stringify({ selectedChangeIds: editPlanState.selected }) });
    if (state.project?.slug !== slug) return;
    state.undo.push({ label: '解析に基づく編集案', timeline: clone(result.previousTimeline) });
    if (state.undo.length > 80) state.undo.shift();
    state.redo = [];
    state.timeline = result.timeline; state.project.timeline = clone(result.timeline);
    setTimelineBaseline(result.timeline, result.timelineDigest);
    if (result.cinema) state.project.cinema = result.cinema;
    state.playhead = Math.min(state.playhead, timelineDuration());
    setDirty(false);
    $('#modal').hidden = true;
    editPlanState.plan = null;
    toast('選択した編集案を適用しました', 'success');
    for (const warning of result.warnings ?? []) toast(warning, 'error');
  } catch (error) {
    if (state.project?.slug === slug) {
      $('#edit-plan-error').hidden = false; $('#edit-plan-error').textContent = error.message;
    }
  } finally {
    editPlanState.applying = false;
    $('#modal-close').disabled = false;
    if (state.project?.slug === slug) {
      if (editPlanState.plan) {
        $('#apply-edit-plan').textContent = '選択した変更を適用';
        $$('[data-edit-change], [data-edit-preview]').forEach((element) => { element.disabled = false; });
        updateEditPlanSelection();
      }
      renderStudio();
    }
  }
};

const analysisIntervalGroups = [
  { key: 'sceneChanges', label: 'ショット境界候補' },
  { key: 'black', label: '黒画面の候補' },
  { key: 'silence', label: '無音の候補（音声1）' },
];

const renderAnalysisIntervals = (analysis) => {
  if (!analysis?.intervals || analysis.upgradeRequired) return '';
  return `<div class="analysis-detections"><h4>区間を確認</h4><p class="analysis-note">素材内の時刻です。候補を押して映像・音声を確認できます。</p>${analysisIntervalGroups.map(({ key, label }) => {
    const detection = analysis.intervals[key];
    if (!detection) return '';
    const complete = detection.status === 'complete';
    const items = complete ? detection.items : [];
    const status = complete ? `${items.length}件` : detection.status === 'not-applicable' ? '音声トラックなし' : '解析できませんでした';
    return `<details class="analysis-interval-group" data-detection="${key}" open><summary>${label}<span>${status}</span></summary>
      ${complete ? `<p class="analysis-note">確認範囲 ${detection.coverage.start.toFixed(2)} 〜 ${detection.coverage.end.toFixed(2)}秒</p>${items.length ? `<div class="analysis-interval-list">${items.map((item, index) => `<button class="analysis-interval" data-interval-kind="${key}" data-interval-index="${index}" aria-label="${label} ${Number(item.time ?? item.start).toFixed(2)}秒を確認"><span>${key === 'sceneChanges' ? `${item.time.toFixed(2)}秒` : `${item.start.toFixed(2)} 〜 ${item.end.toFixed(2)}秒`}</span><small>${key === 'sceneChanges' ? `変化スコア ${item.score.toFixed(1)}` : `${item.duration.toFixed(2)}秒間`}</small></button>`).join('')}</div>` : '<p class="analysis-note">この条件での候補はありません。</p>'}` : detection.error ? `<p class="analysis-error">${esc(detection.error)}</p>` : ''}
    </details>`;
  }).join('')}<p class="analysis-note">明るさや音量の変化から検出した候補です。演出上必要な暗転や間も含まれます。</p></div>`;
};

const renderMediaAnalysisPanel = () => {
  const body = $('#right-body');
  const scene = selectedScene();
  if (!scene?.source?.asset) { body.innerHTML = '<div class="empty">動画素材を配置したシーンを選んでください。</div>'; return; }
  if (!mediaAnalysisState.loaded && !mediaAnalysisState.loading) { refreshMediaAnalyses(); return; }
  const analysis = mediaAnalysisState.analyses.find((item) => item.asset === scene.source.asset);
  const running = analysis?.status === 'running';
  const usable = analysis && !analysis.stale && ['completed', 'partial'].includes(analysis.status);
  const media = usable ? analysis.media : null;
  const status = analysis?.stale ? '素材が変更されています' : analysis?.upgradeRequired ? '区間解析を追加できます' : ({ running: '解析中', completed: '解析完了', partial: '一部の解析が未完了', failed: '解析失敗', interrupted: '解析が中断されました' }[analysis?.status] || '未解析');
  const issues = [];
  if (analysis?.stale) issues.push('素材または解析画像が変わっています。再解析して現在の素材を確認してください。');
  if (media && scene.source.out > media.duration + 0.05) issues.push('このシーンの使用範囲が素材の尺を超えています。Inspectorで範囲を調整してください。');
  if (media && Math.abs(media.video.frameRate.value - state.timeline.fps) > 0.01) issues.push(`素材は ${media.video.frameRate.value.toFixed(3)} fps、タイムラインは ${state.timeline.fps} fps です。`);
  const error = mediaAnalysisState.error || analysis?.error;
  const frames = usable ? analysis.frames : [];
  body.innerHTML = `<section class="analysis-panel">
    <div class="analysis-heading"><span class="eyebrow">MEDIA ANALYSIS</span><h3>${esc(scene.name)}</h3><p class="analysis-asset">${esc(scene.source.asset)}</p></div>
    <div class="analysis-status ${analysis?.stale || ['partial', 'failed', 'interrupted'].includes(analysis?.status) ? 'attention' : ''}" role="status">${esc(status)}</div>
    <div class="button-row"><button id="analyse-media" class="btn primary" ${running || mediaAnalysisState.starting || mediaAnalysisState.loading ? 'disabled' : ''}>${mediaAnalysisState.starting ? '開始中…' : running ? '解析しています…' : analysis?.stale || ['partial', 'failed', 'interrupted'].includes(analysis?.status) ? '再解析する' : analysis?.upgradeRequired ? '区間解析を追加する' : usable ? '保存結果を確認' : '解析する'}</button><button id="refresh-analysis" class="btn" ${mediaAnalysisState.loading ? 'disabled' : ''}>更新</button></div>
    ${error ? `<p class="analysis-error" role="alert">${esc(error)}</p>` : ''}
    ${issues.length ? `<ul class="analysis-issues">${issues.map((message) => `<li>${esc(message)}</li>`).join('')}</ul>` : ''}
    ${media ? `<dl class="analysis-facts"><div><dt>素材の尺</dt><dd>${media.duration.toFixed(3)} 秒</dd></div><div><dt>解像度</dt><dd>${media.video.width} × ${media.video.height}</dd></div><div><dt>フレームレート</dt><dd>${media.video.frameRate.value.toFixed(3)} fps <small>(${media.video.frameRate.numerator}/${media.video.frameRate.denominator})</small></dd></div><div><dt>映像形式</dt><dd>${esc(media.video.codec)}${media.video.rotation ? ` · ${media.video.rotation}°回転` : ''}</dd></div><div><dt>音声</dt><dd>${media.audio.present ? media.audio.streams.map((stream) => `${stream.channels}ch · ${stream.sampleRate}Hz`).join(' / ') : '音声トラックなし'}</dd></div></dl>` : ''}
    ${usable ? renderAnalysisIntervals(analysis) : ''}
    ${frames.length ? `<h4>代表フレーム <span>${frames.length}枚</span></h4><div class="analysis-frames">${frames.map((frame, index) => `<button class="analysis-frame" data-frame-index="${index}" aria-label="素材の${frame.time.toFixed(2)}秒を確認"><img src="${fileUrl(state.project.slug, frame.path)}" alt="${frame.time.toFixed(2)}秒の代表フレーム"><span>${frame.time.toFixed(2)}秒</span></button>`).join('')}</div>` : ''}
    ${usable && analysis.warnings?.length ? `<details><summary>解析の確認事項</summary><ul>${analysis.warnings.map((message) => `<li>${esc(message)}</li>`).join('')}</ul></details>` : ''}
    ${usable && !analysis.upgradeRequired ? '<button id="open-evidence-editor" class="btn">解析から編集案を作る</button>' : ''}
    <p class="analysis-note">ローカルで技術情報・代表画像・区間を調べます。人物・演技・ベストカットのAI評価は未実施です。</p>
  </section>`;
  $('#analyse-media')?.addEventListener('click', startMediaAnalysis);
  $('#refresh-analysis')?.addEventListener('click', refreshMediaAnalyses);
  $('#open-evidence-editor')?.addEventListener('click', () => { state.rightTab = 'ai'; renderRightDock(); });
  $$('[data-frame-index]', body).forEach((button) => button.addEventListener('click', () => showAnalysisFrame(analysis, frames[Number(button.dataset.frameIndex)])));
  $$('[data-interval-kind]', body).forEach((button) => button.addEventListener('click', () => {
    const key = button.dataset.intervalKind;
    const item = analysis.intervals[key].items[Number(button.dataset.intervalIndex)];
    showAnalysisFrame(analysis, { time: item.time ?? item.start, end: item.end, label: analysisIntervalGroups.find((group) => group.key === key).label });
  }));
};

const renderRightDock = () => {
  const reviewing = state.mode === 'editor' && state.rightTab === 'review' && !isLocalEdit();
  document.body.classList.toggle('reviewing', reviewing);
  if (reviewing) $('#preview-video')?.pause();
  $('#right-tabs [data-tab=inspector]').textContent = reviewing ? '編集画面へ' : 'カット編集';
  $('#right-tabs [data-tab=ai]').textContent = isLocalEdit() ? 'カット提案' : 'AI編集';
  $$('#right-tabs .panel-tab').forEach((button) => button.classList.toggle('active', button.dataset.tab === state.rightTab));
  if (!state.project) { $('#right-body').innerHTML = '<div class="empty">プロジェクト未選択</div>'; return; }
  if (state.rightTab === 'inspector') renderInspector();
  else if (state.rightTab === 'analysis') renderMediaAnalysisPanel();
  else if (state.rightTab === 'cinema') renderCinemaPanel();
  else if (state.rightTab === 'ai') renderAiPanel();
  else if (state.rightTab === 'voice') renderVoicePanel();
  else renderReview();
};

const renderTimeline = () => {
  const body = $('#timeline-body');
  if (!state.timeline || scenes().length === 0) {
    $('#timeline-duration').textContent = '—';
    body.innerHTML = isLocalEdit() ? '<div class="empty">「動画を追加」またはメディアの「末尾に追加」で開始</div>' : '<div class="empty">絵コンテが確定するとシーンタイムラインが作成されます</div>';
    return;
  }
  const pps = Number(state.timeline.settings.zoom || 48); const duration = timelineDuration(); const width = Math.max(body.clientWidth, duration * pps + 120); const starts = sceneStarts();
  const step = Math.max(1, Math.ceil(14 / pps));
  const ticks = Array.from({ length: Math.floor(duration / step) + 1 }, (_, i) => i * step).map((second) => `<span class="ruler-tick ${second % (5 * step) === 0 ? 'major' : ''}" style="left:${second * pps}px"><b>${second % (5 * step) === 0 ? formatTime(second).slice(duration >= 3600 ? 0 : 3, 8) : ''}</b></span>`).join('');
  const clipHtml = scenes().map((scene, index) => `<div class="timeline-clip v${index % 6} ${scene.id === state.selectedSceneId ? 'selected' : ''}" data-scene="${scene.id}" style="left:${starts[index] * pps}px;width:${Math.max(2, scene.duration * pps - 2)}px">
      <span class="trim-handle left" data-edge="left"></span><div class="clip-head"><strong>${scene.number}. ${esc(scene.name)}</strong><span>${scene.duration.toFixed(1)}s</span></div><div class="clip-filmstrip">${Array.from({ length: Math.max(2, Math.ceil(scene.duration / 1.4)) }, () => '<i></i>').join('')}</div><div class="clip-badges"><span>${strategyLabel(scene)}</span>${scene.cinema?.modelAdapter ? `<span class="model-badge">${esc(scene.cinema.modelAdapter)}</span>` : ''}<span title="${esc(scene.source?.asset || 'assets/clips/main.mp4')}">🎞 ${esc((scene.source?.asset || 'main.mp4').split('/').at(-1))}</span>${scene.references?.background ? '<span>背景</span>' : ''}${scene.references?.props?.length ? `<span>小道具${scene.references.props.length}</span>` : ''}${scene.transition.type !== 'cut' ? `<span>${esc(scene.transition.type)}</span>` : ''}${scene.audio.muted ? '<span>Muted</span>' : ''}</div><span class="trim-handle right" data-edge="right"></span>
    </div>`).join('');
  const audioHtml = scenes().map((scene, index) => `<div class="audio-clip ${scene.audio.muted ? 'muted' : ''}" data-scene="${scene.id}" style="left:${starts[index] * pps}px;width:${Math.max(2, scene.duration * pps - 2)}px"><div class="waveform">${isLocalEdit() ? esc(localAudioLabel(scene)) : waveBars(scene, Math.max(8, Math.floor(scene.duration * 5)))}</div><span>${isLocalEdit() ? '' : esc(scene.dialogue || '環境音')}</span></div>`).join('');
  const markerHtml = (state.timeline.markers ?? []).map((marker) => `<button class="timeline-marker" data-marker="${marker.id}" style="left:${marker.time * pps}px" title="${esc(marker.label)}">◆</button>`).join('');
  body.innerHTML = `<div class="timeline-scroll"><div class="timeline-canvas" style="width:${width}px"><div class="ruler" style="margin-left:96px;width:${width - 96}px">${ticks}</div><div class="track-row"><div class="track-header"><strong>V1</strong><span>Primary</span></div><div class="track-lane video-lane" style="width:${width - 96}px">${clipHtml}<div id="playhead" class="playhead" role="slider" aria-label="再生ヘッド" aria-valuemin="0" aria-valuemax="${duration}" aria-valuenow="${state.playhead}" title="ドラッグして再生位置を移動"></div>${markerHtml}</div></div><div class="track-row"><div class="track-header"><strong>A1</strong><span>Dialogue</span></div><div class="track-lane audio-lane" style="width:${width - 96}px">${audioHtml}</div></div><div class="track-row empty-track"><div class="track-header"><strong>A2</strong><span>Music/SFX</span></div><div class="track-lane" style="width:${width - 96}px"></div></div></div></div>`;
  $('#timeline-duration').textContent = `${duration.toFixed(1)}秒 · ${scenes().length} scenes`;
  $('#timeline-zoom').value = pps; $('#toggle-snap').checked = state.timeline.settings.snapping; $('#toggle-total').checked = state.timeline.settings.totalLock;
  $$('.timeline-clip', body).forEach(wireClip);
  $$('.audio-clip', body).forEach((clip) => clip.addEventListener('click', () => selectScene(clip.dataset.scene, true)));
  $('.ruler', body).onclick = (event) => seekTimeline((event.clientX - event.currentTarget.getBoundingClientRect().left) / pps);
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
    if (isLocalEdit()) {
      const speed = outputSpeed(current);
      const limit = assetRecord(state.project, current.source.asset).duration ?? current.source.out;
      const available = edge === 'left' ? current.source.out : limit - current.source.in;
      const length = clamp(startDuration + delta, 0.2, Math.min(120, available / speed));
      if (edge === 'left') current.source.in = round3(current.source.out - length * speed);
      else current.source.out = round3(current.source.in + length * speed);
      current.duration = round3(length);
      current.sourceDuration = sourceDuration(current);
      recalcTimeline(); renderTimeline();
      return;
    }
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
    const limit = assetRecord(state.project, target.source.asset).duration ?? (state.project.meta?.duration || timelineDuration());
    const max = Math.max(0, Number(limit) - span);
    target.source.in = round3(clamp(scene.source.in + delta, 0, max)); target.source.out = round3(target.source.in + span); renderTimeline();
  };
  const up = () => { document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); state.undo.push({ label: `シーン${scene.number}をスリップ`, timeline: original }); state.redo = []; setDirty(true); scheduleSave(); renderStudio(); };
  document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
};

const bladeScene = (sceneId, event) => {
  const index = scenes().findIndex((scene) => scene.id === sceneId); const scene = scenes()[index]; if (!scene) return;
  if (scene.duration < 0.4 || scenes().length >= 128) return toast('分割には0.4秒以上の長さと空きカットが必要です', 'error');
  const rect = event.currentTarget.getBoundingClientRect(); const at = clamp((event.clientX - rect.left) / rect.width * scene.duration, 0.2, scene.duration - 0.2);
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


const exportToResolve = async () => {
  if (!state.project || scenes().length === 0) { toast('素材を配置したタイムラインを開いてください'); return; }
  const slug = state.project.slug;
  const timeline = clone(state.timeline);
  const button = $('#btn-resolve');
  button.disabled = true;
  try {
    const result = await api(`/api/projects/${slug}/resolve-export`, { method: 'POST', body: JSON.stringify({ timeline }) });
    if (state.project?.slug !== slug) { toast('Resolve用パッケージを元のプロジェクトに保存しました'); return; }
    const { manifest, files } = result;
    const blocked = manifest.blockers.length > 0;
    $('#modal-title').textContent = 'Resolveへ引き継ぐ';
    $('#modal-body').innerHTML = `<section class="resolve-review">
      <p class="resolve-status ${blocked ? 'blocked' : ''}">${blocked ? '取り込み前に修正が必要です' : '編集パッケージを作成しました'}</p>
      <p>${manifest.clips.length}カット · ${esc(manifest.fps)} fps · ${esc(manifest.totalFrames)}フレーム</p>
      <p class="note">現在の編集内容を保存しました。Resolveでの取り込みと映像の確認は未実施です。</p>
      ${blocked ? `<h3>修正が必要な項目</h3><ul>${manifest.blockers.map((item) => `<li>${esc(item.sceneId ? `${item.sceneId}: ` : '')}${esc(item.message)}</li>`).join('')}</ul>` : ''}
      <details ${blocked ? '' : 'open'}><summary>確認事項（${manifest.warnings.length}件）</summary><ul>${manifest.warnings.map((item) => `<li>${esc(item.sceneId ? `${item.sceneId}: ` : '')}${esc(item.message)}</li>`).join('')}</ul></details>
      <div class="resolve-clip-list"><table><thead><tr><th>カット</th><th>素材の使用範囲</th><th>配置フレーム</th></tr></thead><tbody>${manifest.clips.map((clip) => `<tr><td>${esc(clip.name)}</td><td>${esc(clip.sourceInSeconds)}〜${esc(clip.sourceOutSeconds)}秒</td><td>${esc(clip.recordFrame)}〜${esc(clip.recordFrame + clip.durationFrames)}</td></tr>`).join('')}</tbody></table></div>
      <div class="button-row"><a class="btn" download="manifest.json" href="${fileUrl(slug, files.manifest)}">編集データを保存</a><a class="btn" download="review.md" href="${fileUrl(slug, files.review)}">確認レポート</a><a class="btn" download="resolve-import.py" href="${fileUrl(slug, files.importer)}">取り込みスクリプト</a></div>
      <p class="note">編集データとスクリプトを同じフォルダに保存してください。素材はこのMac上の元ファイルを参照します。</p>
      <details><summary>Resolveへの取り込み手順</summary><p>まずターミナルで次を実行し、データを確認します。</p><pre><code>python3 resolve-import.py manifest.json --check</code></pre><p>修正項目を解消し、Resolve Studioの外部スクリプトをLocalに設定して起動した後、次を実行します。新しい専用プロジェクトに取り込みます。</p><pre><code>python3 resolve-import.py manifest.json --apply</code></pre><p>初期対応は同じfps・解像度のカット編集と素材内音声です。カラー、タイトル、音楽ミックスなどは今後の拡張対象です。</p></details>
    </section>`;
    $('#modal').hidden = false;
  } catch (error) { toast(`Resolve用パッケージを作れませんでした: ${error.message}`, 'error'); }
  finally { button.disabled = false; }
};

const renderStudio = () => {
  document.body.className = `mode-${state.mode}`;
  renderTopStatus(); renderBalance();
  if (state.mode === 'home') return renderHome();
  if (state.mode === 'marketing') return renderMarketing();
  if (state.mode === 'growth') return renderGrowth();
  document.body.classList.toggle('local-edit', isLocalEdit());
  if (isLocalEdit() && !selectedScene()) state.selectedSceneId = sceneAtTime(state.playhead)?.id ?? null;
  if (isLocalEdit() && selectedScene()) {
    const start = sceneStarts()[scenes().indexOf(selectedScene())];
    state.playhead = clamp(state.playhead, start, start + selectedScene().duration);
  }
  $$('#browser-tabs .panel-tab').forEach((button) => button.classList.toggle('active', button.dataset.tab === state.browserTab));
  renderBrowser(); renderPreview(); renderRightDock(); renderTimeline();
};

const registeredCharacterElements = () => state.characterElements ?? [];

const elementReferenceUrl = (element) => {
  const storageKey = (element?.referenceStorageKeys ?? []).find((key) => /^projects\/[a-z0-9]+(?:-[a-z0-9]+)*\/.+/.test(String(key)));
  if (!storageKey) return '';
  const [, slug, ...relative] = String(storageKey).split('/');
  return fileUrl(slug, relative.join('/'));
};

const appendCharacterDraft = (list, character = {}, elements = registeredCharacterElements()) => {
  if (list.children.length >= 8) return toast('キャラクターは最大8人まで設定できます', 'error');
  const row = document.createElement('div');
  row.className = 'character-create-row';
  row.dataset.referencePath = character.referenceImagePath ?? '';
  row.dataset.manualReferencePath = character.elementId ? '' : character.referenceImagePath ?? '';
  row.dataset.elementId = character.elementId ?? '';
  const elementOptions = elements.map((element) => `<option value="${esc(element.id)}" ${element.id === character.elementId ? 'selected' : ''}>${esc(element.name)}</option>`).join('');
  row.innerHTML = `<label class="character-element-select">登録済みElement<select data-character-element><option value="">登録済みElementを使用しない</option>${elementOptions}</select><small>共有ライブラリのCastを選ぶと、名前・カノニカル記述・参照画像を再利用します</small></label><label>名前<input data-character-name maxlength="80" placeholder="例：ミオ" value="${esc(character.name ?? '')}"></label><label>役割<input data-character-role maxlength="120" placeholder="例：主人公、相棒" value="${esc(character.role ?? '')}"></label><button type="button" class="character-remove" title="このキャラクターを削除" aria-label="キャラクターを削除">×</button><label class="character-description">人物像・外見・関係性<textarea data-character-description maxlength="1000" rows="2" placeholder="年齢、性格、服装、他キャラクターとの関係など">${esc(character.description ?? '')}</textarea></label><label class="character-reference-input">ベース画像（任意）<input data-character-reference type="file" accept="image/png,image/jpeg,image/webp"><small>Elementの参照画像を使う場合は追加アップロード不要です</small></label><div class="character-reference-preview" hidden><img alt="ベース画像プレビュー"><span>この画像をCodex Image2の最優先参照にします</span></div>`;
  const elementSelect = row.querySelector('[data-character-element]');
  const nameInput = row.querySelector('[data-character-name]');
  const descriptionInput = row.querySelector('[data-character-description]');
  const referenceInput = row.querySelector('[data-character-reference]');
  const preview = row.querySelector('.character-reference-preview');
  const previewImage = row.querySelector('.character-reference-preview img');
  const previewLabel = row.querySelector('.character-reference-preview span');
  const showPreview = (source, label = 'この画像をCodex Image2の最優先参照にします') => {
    previewImage.src = source;
    previewLabel.textContent = label;
    preview.hidden = false;
  };
  const selectedElement = elements.find((element) => element.id === character.elementId);
  const selectedElementImage = elementReferenceUrl(selectedElement);
  if (selectedElementImage) showPreview(selectedElementImage, `登録済みElement「${selectedElement.name}」の参照画像`);
  else if (character.referenceImageUrl) showPreview(character.referenceImageUrl);
  elementSelect.addEventListener('change', () => {
    const element = elements.find((item) => item.id === elementSelect.value);
    row.dataset.elementId = element?.id ?? '';
    if (row.referenceObjectUrl) URL.revokeObjectURL(row.referenceObjectUrl);
    row.referenceObjectUrl = null;
    referenceInput.value = '';
    if (element) {
      nameInput.value = element.name;
      descriptionInput.value = element.canonicalDescription || '';
      row.dataset.referencePath = '';
      const source = elementReferenceUrl(element);
      if (source) showPreview(source, `登録済みElement「${element.name}」の参照画像`);
      else preview.hidden = true;
    } else {
      row.dataset.referencePath = row.dataset.manualReferencePath || '';
      if (character.referenceImageUrl && row.dataset.manualReferencePath) showPreview(character.referenceImageUrl);
      else preview.hidden = true;
    }
  });
  referenceInput.addEventListener('change', () => {
    if (row.referenceObjectUrl) URL.revokeObjectURL(row.referenceObjectUrl);
    row.referenceObjectUrl = referenceInput.files[0] ? URL.createObjectURL(referenceInput.files[0]) : null;
    const element = elements.find((item) => item.id === row.dataset.elementId);
    const elementImage = elementReferenceUrl(element);
    if (row.referenceObjectUrl) showPreview(row.referenceObjectUrl);
    else if (elementImage) showPreview(elementImage, `登録済みElement「${element.name}」の参照画像`);
    else if (character.referenceImageUrl && row.dataset.manualReferencePath) showPreview(character.referenceImageUrl);
    else preview.hidden = true;
  });
  row.querySelector('.character-remove').addEventListener('click', () => {
    if (row.referenceObjectUrl) URL.revokeObjectURL(row.referenceObjectUrl);
    row.remove();
    $('#add-character').disabled = false;
  });
  list.append(row);
  $('#add-character').disabled = list.children.length >= 8;
};

const characterDraftsFrom = (root) => $$('.character-create-row', root).map((row) => ({
  name: $('[data-character-name]', row).value.trim(),
  role: $('[data-character-role]', row).value.trim(),
  description: $('[data-character-description]', row).value.trim(),
  referenceImagePath: row.dataset.referencePath || '',
  elementId: row.dataset.elementId || '',
  referenceFile: $('[data-character-reference]', row).files[0] || null,
})).filter((item) => item.name || item.role || item.description || item.referenceImagePath || item.elementId || item.referenceFile);

const validateCharacterDrafts = (drafts) => {
  if (drafts.some((item) => !item.name)) throw new Error('役割・人物像・ベース画像を設定したキャラクターには名前が必要です');
  const names = drafts.map((item) => item.name.normalize('NFKC').toLocaleLowerCase('ja-JP'));
  if (new Set(names).size !== names.length) throw new Error('キャラクター名は重複できません');
};

const saveCharacterInputs = async (slug, drafts) => {
  const characters = [];
  for (const draft of drafts) {
    const reference = draft.referenceFile
      ? await uploadProjectAsset(slug, 'character-reference', draft.referenceFile)
      : null;
    characters.push({
      name: draft.name,
      role: draft.role,
      description: draft.description,
      referenceImagePath: reference?.path || draft.referenceImagePath || '',
      elementId: draft.elementId || '',
    });
  }
  return api(`/api/projects/${slug}/character-inputs`, { method: 'POST', body: JSON.stringify({ characters }) });
};

const openCharacterInputs = (project = state.project) => {
  if (!project) return;
  if (project.running) return toast('AI処理中はキャラクター設定を変更できません', 'error');
  $('#modal-title').textContent = 'キャラクター設定';
  $('#modal-body').innerHTML = `<form id="character-input-form" class="project-form"><div class="wide mv-setup-intro"><span class="eyebrow">CODEX CHARACTER DESIGN</span><strong>登録済みElementまたはベース画像を使用できます</strong><p>共有ライブラリのCastを再利用するか、人物ごとに画像を登録できます。参照画像は元のまま保存し、Codex Image2が同一人物を維持した標準3パネルのキャラクターシートを作成します。</p></div><fieldset class="wide character-create-options"><legend>登場キャラクター（最大8人）</legend><div id="character-create-list"></div><button id="add-character" type="button" class="btn">＋ キャラクターを追加</button></fieldset><button class="btn primary wide" type="submit">保存してキャラクターシートを作成</button></form>`;
  $('#modal').hidden = false;
  const form = $('#character-input-form');
  const list = $('#character-create-list');
  const characters = project.meta?.characters ?? [];
  const elements = registeredCharacterElements();
  for (const character of characters) appendCharacterDraft(list, {
    ...character,
    referenceImageUrl: character.referenceImagePath ? fileUrl(project.slug, character.referenceImagePath) : '',
  }, elements);
  if (!characters.length) appendCharacterDraft(list, {}, elements);
  $('#add-character').addEventListener('click', () => appendCharacterDraft(list, {}, elements));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const drafts = characterDraftsFrom(form);
    try { validateCharacterDrafts(drafts); }
    catch (error) { return toast(error.message, 'error'); }
    if (Object.keys(project.approvals?.characters ?? {}).length && !window.confirm('ベース画像またはキャラクター設定を変更すると、現在のキャラクター承認と絵コンテ承認は解除されます。続けますか？')) return;
    const submit = $('button[type="submit"]', form);
    submit.disabled = true; submit.textContent = '画像を保存しています…';
    try {
      const result = await saveCharacterInputs(project.slug, drafts);
      $('#modal').hidden = true;
      await loadProject(project.slug, { preserve: true });
      state.directorPhase = 2;
      if (!result.changed) return toast('キャラクター設定に変更はありません');
      if (workflowStageStatus(state.project, 'story') === 'approved') {
        toast('設定を保存しました。Codexがキャラクターシートを作成します', 'success');
        await startWorkflowStep('characters');
      } else {
        toast('設定を保存しました。ストーリー承認後にキャラクターシートを作成します', 'success');
      }
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      submit.disabled = false; submit.textContent = '保存してキャラクターシートを作成';
    }
  });
};

const inspectAudioFile = (file) => new Promise((resolve, reject) => {
  const url = URL.createObjectURL(file);
  const audio = document.createElement('audio');
  const finish = () => URL.revokeObjectURL(url);
  audio.preload = 'metadata';
  audio.addEventListener('loadedmetadata', () => {
    const duration = Number(audio.duration);
    finish();
    if (duration > 0) resolve(duration);
    else reject(new Error('音源の長さを取得できません'));
  }, { once: true });
  audio.addEventListener('error', () => { finish(); reject(new Error('音源を読み込めません')); }, { once: true });
  audio.src = url;
});

const mvDurationSummary = (duration, scope = 'full', testDuration = 20) => {
  const selected = scope === 'test' ? Math.min(30, Number(testDuration) || 20, duration) : duration;
  return `${selected.toFixed(1)}秒 · 専用リップシンク ${Math.ceil(selected / 30)}区間（各30秒以下）`;
};

const openMusicVideoSetup = (project = state.project) => {
  if (!project) return;
  const audioPaths = (project.assets?.audio ?? []).map((file) => `assets/audio/${file}`);
  const singerPaths = [
    ...(project.assets?.singers ?? []).map((file) => `assets/singers/${file}`),
    ...(project.assets?.characters ?? []).map((file) => `assets/characters/${file}`),
    ...Object.values(project.approvals?.characters ?? {}).map((item) => item.image).filter(Boolean),
  ].filter((value, index, all) => all.indexOf(value) === index);
  const currentMaster = project.meta?.sourceMasterAudioPath || project.meta?.masterAudioPath || '';
  const currentVocal = project.meta?.vocalStemPath || '';
  const currentSinger = project.meta?.singerImagePath || '';
  $('#modal-title').textContent = project.meta?.musicVideo ? '歌唱MV設定を編集' : 'この案件を歌唱MVへ設定';
  $('#modal-body').innerHTML = `<form id="mv-setup-form" class="project-form">
    <div class="wide mv-setup-intro"><span class="eyebrow">SINGING MUSIC VIDEO</span><strong>音源を基準に制作工程を組み直します</strong><p>ボーカル分離と30秒区間計画はローカル処理です。見積り承認前に動画生成は開始しません。</p></div>
    <label>既存のマスター音源<select name="masterExisting"><option value="">新しくアップロードする</option>${audioPaths.map((relative) => `<option value="${esc(relative)}" ${relative === currentMaster ? 'selected' : ''}>${esc(relative.split('/').at(-1))}</option>`).join('')}</select></label>
    <label>新しいマスター音源<input name="masterAudio" type="file" accept="audio/wav,audio/mpeg,audio/mp4,audio/aac,audio/flac,.m4a,.flac"></label>
    <label>ボーカルステム（任意）<select name="vocalExisting"><option value="">未登録・後で分離</option>${audioPaths.map((relative) => `<option value="${esc(relative)}" ${relative === currentVocal ? 'selected' : ''}>${esc(relative.split('/').at(-1))}</option>`).join('')}</select></label>
    <label>ボーカル音源を追加<input name="vocalStem" type="file" accept="audio/wav,audio/mpeg,audio/mp4,audio/aac,audio/flac,.m4a,.flac"><small>歌声だけの音源があれば登録。ない場合は生成前にローカル分離が必要です。</small></label>
    <label>既存の歌手写真<select name="singerExisting"><option value="">新しくアップロードする</option>${singerPaths.map((relative) => `<option value="${esc(relative)}" ${relative === currentSinger ? 'selected' : ''}>${esc(relative.split('/').at(-1))}</option>`).join('')}</select></label>
    <label>新しい歌手写真<input name="singerImage" type="file" accept="image/png,image/jpeg,image/webp"></label>
    <label>制作範囲<select name="scope"><option value="full" ${project.meta?.mvScope !== 'test' ? 'selected' : ''}>フルMV</option><option value="test" ${project.meta?.mvScope === 'test' ? 'selected' : ''}>テスト区間（最大30秒）</option></select></label>
    <div class="mv-test-fields"><label>開始位置（秒）<input name="testStart" type="number" min="0" step="0.1" value="${Number(project.meta?.mvTestStart || 0)}"></label><label>テスト尺（秒）<input name="testDuration" type="number" min="1" max="30" step="0.1" value="${Number(project.meta?.mvTestDuration || 20)}"></label></div>
    <label>衣装<input name="costume" maxlength="500" value="${esc(project.meta?.mvCostume || '')}" placeholder="例：赤と黒のステージ衣装"></label>
    <label>舞台・ロケーション<input name="stage" maxlength="500" value="${esc(project.meta?.mvStage || '')}" placeholder="例：夜のライブステージ"></label>
    <label class="wide">映像イメージ<textarea name="direction" rows="3" maxlength="2000" placeholder="カメラ、照明、振付、物語など">${esc(project.meta?.mvDirection || project.meta?.request || '')}</textarea></label>
    <button class="btn primary wide" type="submit">歌唱MVとして設定</button>
  </form>`;
  $('#modal').hidden = false;
  const form = $('#mv-setup-form');
  const testFields = $('.mv-test-fields', form);
  const updateScope = () => { testFields.hidden = form.scope.value !== 'test'; };
  form.scope.addEventListener('change', updateScope); updateScope();
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = $('button[type="submit"]', form);
    submit.disabled = true; submit.textContent = '音源を解析しています…';
    try {
      let masterAudioPath = form.masterExisting.value;
      let singerImagePath = form.singerExisting.value;
      let vocalStemPath = form.vocalExisting.value;
      if (form.masterAudio.files[0]) masterAudioPath = (await uploadProjectAsset(project.slug, 'audio', form.masterAudio.files[0])).path;
      if (form.vocalStem.files[0]) vocalStemPath = (await uploadProjectAsset(project.slug, 'audio', form.vocalStem.files[0])).path;
      if (form.singerImage.files[0]) singerImagePath = (await uploadProjectAsset(project.slug, 'singer', form.singerImage.files[0])).path;
      if (!masterAudioPath) throw new Error('マスター音源を選択またはアップロードしてください');
      if (!singerImagePath) throw new Error('歌手写真を選択またはアップロードしてください');
      const result = await api(`/api/projects/${project.slug}/music-video`, {
        method: 'POST',
        body: JSON.stringify({
          masterAudioPath,
          vocalStemPath,
          singerImagePath,
          scope: form.scope.value,
          testStart: Number(form.testStart.value),
          testDuration: Number(form.testDuration.value),
          costume: form.costume.value.trim(),
          stage: form.stage.value.trim(),
          direction: form.direction.value.trim(),
        }),
      });
      $('#modal').hidden = true;
      await loadProject(project.slug, { preserve: true });
      renderStudio();
      toast(`歌唱MVを設定しました：${result.summary.duration.toFixed(1)}秒・${result.summary.segmentCount}区間`, 'success');
      if (result.summary.status === 'awaiting-vocal-separation') await requestVocalSeparation();
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      submit.disabled = false; submit.textContent = '歌唱MVとして設定';
    }
  });
};

const openNewProject = (seed = {}) => {
  $('#modal-title').textContent = '新しい動画を作成';
  $('#modal').hidden = false;
  $('#modal-body').innerHTML = `<form id="new-form" class="project-form">
    <section class="wide new-project-intro"><h3>まず、作りたい動画を教えてください</h3></section>
    <fieldset class="wide project-type-options"><legend>1. 動画の種類</legend><label class="engine-option project-type-card"><input type="radio" name="projectType" value="story-video" checked><span><strong>ストーリー動画</strong><small>物語・セリフ・演出を中心に制作</small></span></label><label class="engine-option project-type-card"><input type="radio" name="projectType" value="singing-mv"><span><strong>歌唱MV</strong><small>音源を基準に歌手・衣装・舞台・リップシンクを制作</small></span></label></fieldset>
    <fieldset class="wide basic-create-options"><legend>2. 作品の内容</legend><label>タイトル（任意）<input name="title" placeholder="空欄なら内容から自動設定"></label><label class="wide">作りたい動画<textarea name="request" required rows="4" placeholder="例：20代の女性が夕暮れの海辺を歩く、静かで映画のような30秒の物語"></textarea><small>登場人物・場所・出来事・雰囲気を書くと、企画が具体的になります。</small></label></fieldset>
    <fieldset id="mv-create-options" class="wide mv-create-options" hidden><legend>3. 歌唱MVの素材と演出</legend><div class="mv-flow"><span>1 音源</span><span>2 歌手</span><span>3 衣装・舞台</span><span>4 30秒区間</span><span>5 見積り承認</span></div><label>マスター音源<input name="masterAudio" type="file" accept="audio/wav,audio/mpeg,audio/mp4,audio/aac,audio/flac,.m4a,.flac"></label><label>歌手写真<input name="singerImage" type="file" accept="image/png,image/jpeg,image/webp"></label><label>ボーカルステム（任意）<input name="vocalStem" type="file" accept="audio/wav,audio/mpeg,audio/mp4,audio/aac,audio/flac,.m4a,.flac"><small>歌声だけの音源。未指定時は生成前にローカル分離が必要です。</small></label><label>制作範囲<select name="mvScope"><option value="full">フルMV</option><option value="test">テスト区間（最大30秒）</option></select></label><div class="mv-test-fields"><label>開始位置（秒）<input name="mvTestStart" type="number" min="0" step="0.1" value="0"></label><label>テスト尺（秒）<input name="mvTestDuration" type="number" min="1" max="30" step="0.1" value="20"></label></div><label>衣装<input name="mvCostume" maxlength="500" placeholder="例：赤と黒のステージ衣装"></label><label>舞台・ロケーション<input name="mvStage" maxlength="500" placeholder="例：夜のライブステージ"></label><label class="wide">映像イメージ<textarea name="mvDirection" rows="3" maxlength="2000" placeholder="カメラ、照明、振付、物語など"></textarea></label><div id="mv-duration-preview" class="wide mv-duration-preview">音源を選ぶと尺と必要区間数を表示します</div></fieldset>
    <details class="wide new-project-advanced"><summary><span>詳細設定</span><small>スタイル、画面比率、キャラクター、制作方式、AIエンジン</small></summary><div class="project-advanced-grid">
      <label>スタイル<select name="style"><option value="anime">アニメ</option><option value="live">実写</option><option value="3d">3Dスタイライズド</option></select></label>
      <label>画面<select name="aspect"><option>16:9</option><option>9:16</option><option>1:1</option></select></label>
      <fieldset class="wide character-create-options"><legend>登場キャラクター（最大8人）</legend><p>共有ライブラリの登録済みElementを再利用するか、名前・人物像・ベース画像を設定できます。参照画像からCodex Image2が同一人物を維持した3パネルのキャラクターシートを作成します。</p><div id="character-create-list"></div><button id="add-character" type="button" class="btn">＋ キャラクターを追加</button></fieldset>
      <fieldset class="wide cinema-create-options"><legend>制作方式</legend><label>モード<select name="productionMode"><option value="single-generation">Single Generation</option><option value="cinema-production">Cinema Production</option></select></label><label>目標尺<input name="cinemaDuration" type="number" min="15" max="60" step="1" value="30"><span>秒（Cinema時）</span></label><label>納品解像度<select name="resolution"><option value="1080p">Full HD</option><option value="4k" selected>4K Delivery</option></select></label><label>Montage Pacing<select name="pacing"><option value="single-shot">Single Shot</option><option value="calm">Calm</option><option value="dynamic" selected>Dynamic</option><option value="chaotic">Chaotic</option></select></label></fieldset>
      <fieldset class="wide"><legend>AI動画エンジン</legend>${Object.entries(state.engines).map(([id, engine]) => `<label class="engine-option"><input type="radio" name="engine" value="${id}" ${id === 'auto' ? 'checked' : ''}><span><strong>${id === 'auto' ? '✦ おまかせ' : engine.model}</strong><small>${esc(engine.label)}</small></span></label>`).join('')}</fieldset>
      <fieldset class="wide storyboard-options"><legend>絵コンテの確認形式</legend><label class="engine-option"><input type="radio" name="storyboardMode" value="text"><span><strong>文字のみ</strong><small>カット、カメラ、芝居、尺を文章で確認</small></span></label><label class="engine-option"><input type="radio" name="storyboardMode" value="image"><span><strong>画像のみ</strong><small>Codexが全シーンを1枚の絵コンテに作画</small></span></label><label class="engine-option"><input type="radio" name="storyboardMode" value="both" checked><span><strong>文字＋画像</strong><small>画と演出指示を並べて確認（おすすめ）</small></span></label><p>画像モードでも、動画生成に必要な構造化カットデータは内部で保持します。</p></fieldset>
      <div class="wide check-row"><label><input type="checkbox" name="dialogue" checked> セリフあり</label><label><input type="checkbox" name="narration"> ナレーション</label></div>
      <label>言語<input name="language" value="日本語"></label><label>クレジット上限<input name="creditLimit" type="number" value="100"></label>
    </div></details>
    <footer class="wide new-project-footer"><p>作成後は「企画の確認」から始まります。この操作だけでは動画生成クレジットを消費しません。</p><button class="btn primary" type="submit">企画を作成して確認へ →</button></footer>
  </form>`;
  const characterList = $('#character-create-list');
  const elements = registeredCharacterElements();
  const seededCharacters = Array.isArray(seed.characters) ? seed.characters : [];
  if (seededCharacters.length) seededCharacters.forEach((character) => appendCharacterDraft(characterList, character, elements));
  else appendCharacterDraft(characterList, {}, elements);
  $('#add-character').addEventListener('click', () => appendCharacterDraft(characterList, {}, elements));
  const form = $('#new-form');
  form.elements.title.value = seed.title ?? '';
  form.elements.request.value = seed.request ?? '';
  if (seed.marketing) {
    const marketingDuration = clamp(seed.duration || 15, 4, 30);
    $('#modal-title').textContent = 'ショート広告の制作を開始';
    form.classList.add('marketing-project-form');
    $('.basic-create-options legend', form).textContent = '広告の内容';
    form.insertAdjacentHTML('afterbegin', `<div class="wide mv-setup-intro"><strong>縦型 9:16 ・ ${marketingDuration}秒</strong><p>広告案の内容を確認してください。文章はここで変更できます。</p></div>`);
    form.elements.aspect.value = '9:16';
    form.elements.style.value = seed.style ?? 'live';
    form.elements.productionMode.value = 'single-generation';
    form.elements.cinemaDuration.min = '4';
    form.elements.cinemaDuration.max = '30';
    form.elements.cinemaDuration.value = marketingDuration;
    form.elements.pacing.value = 'dynamic';
    form.elements.creditLimit.value = 100;
    $('button[type="submit"]', form).textContent = '制作案件を作成して確認へ →';
  }
  const mvOptions = $('#mv-create-options');
  const cinemaOptions = $('.cinema-create-options', form);
  const dialogueOptions = $('.check-row', form);
  const durationPreview = $('#mv-duration-preview');
  let selectedAudioDuration = 0;
  const updateMvPreview = () => {
    if (!selectedAudioDuration) return;
    durationPreview.textContent = mvDurationSummary(selectedAudioDuration, form.mvScope.value, form.mvTestDuration.value);
  };
  const updateProjectType = () => {
    const musicVideo = form.projectType.value === 'singing-mv';
    mvOptions.hidden = !musicVideo;
    cinemaOptions.hidden = musicVideo;
    dialogueOptions.hidden = musicVideo;
    form.masterAudio.required = musicVideo;
    form.singerImage.required = musicVideo;
    form.request.placeholder = musicVideo ? '楽曲の世界観、歌手の演技、カメラ、照明、物語' : '登場人物、場所、出来事、雰囲気';
  };
  $$('input[name="projectType"]', form).forEach((input) => input.addEventListener('change', updateProjectType));
  form.mvScope.addEventListener('change', () => { $('.mv-test-fields', mvOptions).hidden = form.mvScope.value !== 'test'; updateMvPreview(); });
  form.mvTestDuration.addEventListener('input', updateMvPreview);
  form.masterAudio.addEventListener('change', async () => {
    if (!form.masterAudio.files[0]) return;
    try { selectedAudioDuration = await inspectAudioFile(form.masterAudio.files[0]); updateMvPreview(); }
    catch (error) { durationPreview.textContent = error.message; }
  });
  updateProjectType(); $('.mv-test-fields', mvOptions).hidden = true;
  $('.modal-card').scrollTop = 0;
  $('#new-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const musicVideo = form.projectType.value === 'singing-mv';
    const characterDrafts = characterDraftsFrom(form);
    const characters = characterDrafts.map(({ referenceFile, ...character }) => character);
    try { validateCharacterDrafts(characterDrafts); }
    catch (error) { return toast(error.message, 'error'); }
    const payload = Object.fromEntries(new FormData(form));
    payload.request = payload.request.trim();
    if (!payload.request) return toast('作りたい動画の内容を入力してください', 'error');
    payload.title = payload.title.trim() || Array.from(payload.request.split('\n')[0]).slice(0, 32).join('');
    payload.characters = characters; payload.dialogue = musicVideo ? true : form.dialogue.checked; payload.narration = musicVideo ? false : form.narration.checked; payload.nativeAudio = !musicVideo; payload.cinemaDuration = Number(payload.cinemaDuration);
    if (seed.marketing) {
      payload.marketingCampaignId = seed.campaignId ?? '';
      payload.marketingVariantId = seed.variantId ?? '';
      payload.productionMode = 'single-generation';
      payload.cinemaDuration = clamp(seed.duration || payload.cinemaDuration, 4, 30);
    }
    if (musicVideo) {
      if (!form.masterAudio.files[0] || !form.singerImage.files[0]) return toast('歌唱MVにはマスター音源と歌手写真が必要です', 'error');
      payload.masterAudioName = form.masterAudio.files[0].name;
      payload.singerImageName = form.singerImage.files[0].name;
      payload.mvTestStart = Number(form.mvTestStart.value);
      payload.mvTestDuration = Number(form.mvTestDuration.value);
      payload.productionMode = 'cinema-production';
      payload.cinemaDuration = Math.min(60, selectedAudioDuration || 30);
    }
    const submit = $('button[type="submit"]', form);
    if (submit.disabled) return;
    submit.disabled = true;
    submit.textContent = '企画を作成中…';
    try {
      const result = await api('/api/projects', { method: 'POST', body: JSON.stringify(payload) });
      if (seed.referenceFile) await uploadProjectAsset(result.slug, 'video', seed.referenceFile);
      if (characterDrafts.some((character) => character.referenceFile || character.elementId)) await saveCharacterInputs(result.slug, characterDrafts);
      if (musicVideo) {
        const master = await uploadProjectAsset(result.slug, 'audio', form.masterAudio.files[0]);
        const singer = await uploadProjectAsset(result.slug, 'singer', form.singerImage.files[0]);
        const vocal = form.vocalStem.files[0] ? await uploadProjectAsset(result.slug, 'audio', form.vocalStem.files[0]) : null;
        await api(`/api/projects/${result.slug}/music-video`, {
          method: 'POST',
          body: JSON.stringify({
            masterAudioPath: master.path,
            vocalStemPath: vocal?.path || null,
            singerImagePath: singer.path,
            scope: form.mvScope.value,
            testStart: Number(form.mvTestStart.value),
            testDuration: Number(form.mvTestDuration.value),
            costume: form.mvCostume.value.trim(),
            stage: form.mvStage.value.trim(),
            direction: form.mvDirection.value.trim(),
          }),
        });
      }
      $('#modal').hidden = true;
      await loadProjects();
      state.rightTab = 'review';
      await openProject(result.slug, 'review');
      toast(musicVideo ? '歌唱MV案件を作成しました。制作フローの企画確認から進めてください' : seed.marketing ? 'ショート広告案件を作成しました。制作フローの企画確認から進めてください' : '動画案件を作成しました。現在は企画の確認待ちです。承認するとストーリーを作成します', 'success');
      if (musicVideo && !state.project.meta?.vocalStemPath) await requestVocalSeparation();
    } catch (error) {
      submit.disabled = false;
      submit.textContent = '企画を作成して確認へ →';
      toast(error.message, 'error');
    }
  });
};

const schedulePoll = () => {
  clearTimeout(state.pollTimer);
  if (state.project?.running || state.project?.rendering || state.project?.separatingVocals || EXECUTION_ACTIVE.has(latestExecution()?.status) || (state.project?.aiRequests ?? []).some((request) => AI_REQUEST_ACTIVE.has(request.status) && request.status !== 'needs-approval')) state.pollTimer = setTimeout(async () => {
    const slug = state.project.slug;
    const renderSlug = state.project.rendering && slug;
    const wasRunning = state.project?.running;
    const wasSeparatingVocals = state.project?.separatingVocals;
    const target = state.project?.runningTarget;
    try {
      await loadProject(slug, { preserve: true });
      if (state.project?.slug !== slug) return;
      state.pollError = null;
      renderTopStatus();
    } catch (error) {
      if (state.project?.slug !== slug) return;
      if (!state.pollError) toast('状態更新に一時的に失敗しました。自動で再試行します', 'error');
      state.pollError = error.message;
      renderTopStatus();
      schedulePoll();
      return;
    }
    if (renderSlug === state.project.slug && !state.project.rendering) {
      const job = state.project.renderStatus;
      if (job?.state === 'done') toast('書き出し完了。「MP4を保存」からダウンロードできます。', 'success');
      if (job?.state === 'failed') toast(`書き出し失敗：${job.error}`, 'error');
    }
    if (wasSeparatingVocals && !state.project.separatingVocals) {
      if (state.project.meta?.vocalStemPath) toast('ボーカル分離が完了しました。歌唱区間の準備ができました', 'success');
      else toast(`ボーカル分離に失敗しました：${state.project.meta?.vocalSeparationError || 'ログを確認して再実行してください'}`, 'error');
    }
    if (wasRunning && !state.project.running && target === 'video') {
      refreshHiggsfield();
    } else if (wasRunning && !state.project.running && target === 'ai-edit') {
      const latest = state.project.aiRequests?.[0];
      if (latest?.status === 'completed') toast(`${aiTypeLabel(latest.type)}が完了し、タイムラインへ反映されました`, 'success');
      else if (latest?.status === 'needs-approval') toast('実測クレジットが上限を超えています。AI編集で承認してください', 'error');
      else if (latest?.status === 'failed') toast(`${aiTypeLabel(latest.type)}に失敗しました: ${latest.error || 'ログを確認してください'}`, 'error');
    } else if (wasRunning && !state.project.running && target === 'shotlist') {
      const ready = state.project.phases.find((phase) => phase.key === 'shotlist')?.status === 'done';
      if (ready && state.higgsfield?.authenticated && state.higgsfield.connected && !state.higgsfield.passive && state.mode === 'editor') {
        toast('生成準備が完了しました。実測見積りへ進みます', 'success');
        await createCinemaExecution();
      } else if (ready) {
        toast('生成準備が完了しました。「見積り・動画生成」で接続を確認してください', 'success');
      } else {
        toast('生成準備に失敗しました。ショットリストを確認して再実行してください', 'error');
      }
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
  if (health.apiVersion !== 22) throw new Error('UIとサーバーのバージョンが一致しません。HIGSGENサーバーを再起動してください');
  const [projects, engines, platformStatus, marketing] = await Promise.all([api('/api/projects'), api('/api/engines'), api('/api/platform/status'), api('/api/marketing')]);
  const castLibrary = await api(`/api/platform/workspaces/${encodeURIComponent(platformStatus.defaults.workspaceId)}/cast`);
  state.projects = projects.projects; state.engines = engines.engines; state.cinemaCapabilities = engines.cinema ?? {}; state.workerRuntime = health.worker ?? null;
  state.marketing = marketing.marketing;
  state.marketingWorkflow = marketing.workflow;

  state.characterElements = castLibrary.items ?? [];
  const select = $('#project-select'); select.innerHTML = `<option value="">既存プロジェクトを開く</option>${state.projects.map((project) => `<option value="${project.slug}">${esc(project.meta?.title || project.slug)}</option>`).join('')}`;
  renderBalance();
};

const loadProject = async (slug, { preserve = false } = {}) => {
  const sequence = ++state.projectLoadSequence;
  const epoch = state.timelineEpoch;
  const currentSlug = state.project?.slug;
  const result = await api(`/api/projects/${slug}`);
  if (sequence !== state.projectLoadSequence || (preserve && state.project?.slug !== currentSlug) ||
      (epoch !== state.timelineEpoch && (preserve || slug === state.project?.slug))) return;
  if (editPlanState.applying && preserve) return;
  if (!result.project?.timeline || result.project.timeline.version !== 2) {
    throw new Error('タイムラインAPIが利用できません。HIGSGENサーバーを再起動してください');
  }
  if (mediaAnalysisState.slug !== slug) {
    clearTimeout(mediaAnalysisState.timer);
    Object.assign(mediaAnalysisState, { slug, analyses: [], loaded: false, loading: false, starting: false, error: null, sequence: mediaAnalysisState.sequence + 1 });
  }
  state.project = result.project;
  if (!preserve && state.project.meta?.projectType === 'local-edit') state.rightTab = 'inspector';
  else if (!preserve && (WORKFLOW_KEYS.some((key) => workflowStageStatus(state.project, key) !== 'approved') || state.project.generation !== 'done')) state.rightTab = 'review';
  else if (!preserve) state.rightTab = 'inspector';
  state.characterElements = result.project.cinema?.library?.cast ?? state.characterElements;
  if (!preserve || (!state.dirty && !state.saving)) {
    state.timeline = clone(result.project.timeline);
    setTimelineBaseline(result.project.timeline, result.project.timelineDigest);
  }
  state.project.runPrompt = result.runPrompt;
  $('#project-select').value = slug;
  if (!state.selectedSceneId || !scenes().some((scene) => scene.id === state.selectedSceneId)) state.selectedSceneId = scenes()[0]?.id ?? null;
  if (!preserve) { state.undo = []; state.redo = []; state.selectedAsset = null; state.playhead = 0; setDirty(false); }
  renderStudio(); schedulePoll();
};

const bindGlobal = () => {
  $('#balance').addEventListener('click', () => refreshHiggsfield());
  $$('.mode-btn').forEach((button) => button.addEventListener('click', () => setMode(button.dataset.mode)));
  $('.brand').addEventListener('click', (event) => { event.preventDefault(); setMode('home'); });
  $('#start-marketing').addEventListener('click', () => setMode('marketing'));
  $('#project-search').addEventListener('input', renderHome);
  $('#home-projects').addEventListener('click', (event) => openProject(event.target.closest('[data-project]')?.dataset.project));
  $('#project-select').addEventListener('change', (event) => {
    const slug = event.target.value;
    event.target.value = state.project?.slug || '';
    openProject(slug);
  });
  $('#btn-import').addEventListener('click', () => openVideoImport());
  $('#btn-new').addEventListener('click', () => openNewProject()); $('#btn-export').addEventListener('click', exportTimeline); $('#btn-resolve').addEventListener('click', exportToResolve); $('#modal-close').addEventListener('click', () => { $('#analysis-source-video')?.pause(); $('#edit-plan-source-video')?.pause(); $('#modal').hidden = true; });
  $('#btn-undo').addEventListener('click', undo); $('#btn-redo').addEventListener('click', redo);
  $$('#browser-tabs .panel-tab').forEach((button) => button.addEventListener('click', () => { state.browserTab = button.dataset.tab; $$('#browser-tabs .panel-tab').forEach((item) => item.classList.toggle('active', item === button)); renderBrowser(); }));
  $$('#right-tabs .panel-tab').forEach((button) => button.addEventListener('click', () => {
    clearTimeout(mediaAnalysisState.timer);
    state.rightTab = button.dataset.tab;
    if (state.rightTab === 'analysis') refreshMediaAnalyses();
    renderRightDock();
  }));
  $$('.tool-btn').forEach((button) => button.addEventListener('click', () => { state.activeTool = button.dataset.tool; $$('.tool-btn').forEach((item) => item.classList.toggle('active', item === button)); renderTimeline(); }));
  $('#timeline-fit').onclick = () => {
    if (!scenes().length) return;
    state.timeline.settings.zoom = clamp(Math.floor(($('#timeline-body').clientWidth - 120) / timelineDuration()), 1, 160);
    renderTimeline();
  };
  $('#timeline-zoom').addEventListener('input', (event) => { if (!state.timeline) return; state.timeline.settings.zoom = Number(event.target.value); renderTimeline(); });
  $('#toggle-snap').addEventListener('change', (event) => commit('スナップ設定', (timeline) => { timeline.settings.snapping = event.target.checked; }));
  $('#toggle-total').addEventListener('change', (event) => commit('全体尺固定設定', (timeline) => { timeline.settings.totalLock = event.target.checked; }));
  $('#btn-marker').addEventListener('click', addMarker); $('#btn-detach').addEventListener('click', () => { const scene = selectedScene(); if (!scene) return; commit('音声をデタッチ', (timeline) => { timeline.scenes.find((item) => item.id === scene.id).audio.detached = true; }); });
  $('#transport-play').addEventListener('click', () => {
    const video = $('#preview-video');
    if (!video) return;
    if (!video.paused) video.pause();
    else if (!state.selectedAsset && scenes().length && state.playhead >= timelineDuration()) seekTimeline(0, true);
    else playVideo(video);
  });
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
  if (!event.isComposing && event.key === 'Escape' && !$('#modal').hidden && !$('dialog[open]')) {
    $('#modal-close').click();
    return;
  }
  if (state.mode !== 'editor' || document.body.classList.contains('reviewing') || $('dialog[open]') || !$('#modal').hidden || event.isComposing) return;
  if (event.code === 'Space' && event.target.closest('button, a, video, audio')) return;
  if (event.altKey || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() !== 'z')) return;
  if (/INPUT|TEXTAREA|SELECT/.test(event.target.tagName)) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); event.shiftKey ? redo() : undo(); return; }
  if (event.code === 'Space') { event.preventDefault(); $('#transport-play').click(); return; }
  const tools = { a: 'select', b: 'blade', t: 'ripple', r: 'roll', s: 'slip' };
  if (tools[event.key.toLowerCase()]) $(`.tool-btn[data-tool="${tools[event.key.toLowerCase()]}"]`)?.click();
  if (event.key === 'm') addMarker();
};

const boot = async () => {
  bindGlobal();
  try {
    await loadProjects();
    state.ready = true;
    window.addEventListener('popstate', openRoute);
    await openRoute();
  } catch (error) {
    $('#home-projects').textContent = `読み込めませんでした。${error.message}`;
  }
};

boot();
