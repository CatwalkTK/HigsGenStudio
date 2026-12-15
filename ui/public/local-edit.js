const isLocalEdit = () => state.project?.meta?.projectType === 'local-edit';

const showStudioDialog = (title, content, submitLabel, submit) => {
  const dialog = $('#studio-dialog');
  $('#preview-video')?.pause();
  dialog.innerHTML = `<form><fieldset><h2 id="studio-heading">${title}</h2>${content}
    <p role="status"></p><footer><button class="btn" type="button">キャンセル</button>
    <button class="btn primary" type="submit">${submitLabel}</button></footer></fieldset></form>`;
  const form = $('form', dialog);
  const fields = $('fieldset', form);
  const status = $('[role=status]', form);
  $('footer button', form).onclick = () => dialog.close();
  dialog.oncancel = (event) => { if (fields.disabled) event.preventDefault(); };
  dialog.onclose = () => { dialog.replaceChildren(); dialog.oncancel = null; };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (fields.disabled) return;
    fields.disabled = true;
    try {
      if (state.saving || editPlanState.applying) throw new Error('変更を保存中です。少し待ってから再度お試しください。');
      await saveTimeline();
      if (state.dirty) throw new Error('変更が未保存です。保存状態をご確認ください。');
      await submit(form, status);
      dialog.close();
    } catch (error) {
      status.textContent = error.message;
      fields.disabled = false;
    }
  };
  dialog.showModal();
  return form;
};

const appendVideos = (assets) => {
  const clips = [];
  for (const asset of assets) {
    const duration = round3(asset.duration);
    if (!Number.isFinite(duration) || duration < 0.2) throw new Error(`${asset.name} の長さを確認してください（最短0.2秒）`);
    const parts = Math.ceil(duration / 120);
    if (scenes().length + clips.length + parts > 128) throw new Error('128カットを超えます。動画は120秒以内のカットに分けて配置されます。');
    for (let i = 0; i < parts; i++) {
      const start = round3(duration * i / parts);
      const end = round3(duration * (i + 1) / parts);
      const length = round3(end - start);
      clips.push({
        id: uid('scene'), name: asset.name, duration: length, sourceDuration: length,
        source: { asset: asset.path, in: start, out: end }, speed: 1, lengthStrategy: 'trim',
        transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, crop: { l: 0, r: 0, t: 0, b: 0 },
        audio: { enabled: true, muted: false, detached: false, volume: 1, pan: 0, fadeIn: 0, fadeOut: 0 },
        video: { enabled: true, stabilized: false, blendMode: 'normal' }, transition: { type: 'cut', duration: 0 },
        camera: '', action: '', dialogue: '', notes: '', prompt: '', references: { background: null, props: [], propAction: '' },
      });
    }
  }
  commit('動画を追加', (timeline) => {
    if (!timeline.scenes.length) {
      const { width, height } = assets[0];
      const aspect = width === height ? '1:1' : width < height ? '9:16' : '16:9';
      Object.assign(timeline.canvas, exportSize(aspect, 1080), { aspect });
    }
    state.playhead = timelineDuration();
    state.selectedSceneId = clips[0].id;
    state.selectedAsset = null;
    timeline.scenes.push(...clips);
  });
};

const openVideoImport = (append = false) => {
  const files = [];
  const form = showStudioDialog(append ? 'タイムラインに追加' : '手持ちの動画を編集', `
    <p>この端末のサーバーで編集します。Higgsfieldへの送信や生成クレジットの消費はありません。</p>
    <input type="file" accept=".mp4,.mov,.m4v,.webm" multiple hidden>
    <button class="drop-video" type="button"><b>＋ 動画を選択 またはドロップ</b>
    <small>MP4 / MOV / M4V / WebM ・ 1本あたり最大2 GB</small></button>
    <ol class="video-list"></ol>
    ${append ? '' : '<label>プロジェクト名<input name="projectTitle" maxlength="120" placeholder="先頭の動画名を使用"></label>'}
    <small>選んだ順にコピーして配置します。元ファイルは変更しません。</small>`,
  append ? '末尾に追加' : '編集を始める', async (form, status) => {
    if (!files.length) throw new Error('動画を選んでください。');
    const title = form.elements.projectTitle?.value.trim() || files[0].name;
    const { slug } = append ? state.project : await api('/api/projects', {
      method: 'POST', body: JSON.stringify({ title, projectType: 'local-edit' }),
    });
    const assets = [];
    const failures = [];
    for (const [index, file] of files.entries()) {
      status.textContent = `読み込み中 ${index + 1} / ${files.length}　${file.name}`;
      try {
        const asset = await uploadProjectAsset(slug, 'video', file);
        if (!(asset.duration >= 0.2)) throw new Error('0.2秒以上の動画を選んでください');
        assets.push(asset);
      } catch (error) { failures.push(`${file.name}：${error.message}`); }
    }
    if (!append) await loadProjects();
    await loadProject(slug, { preserve: append });
    if (state.project?.slug !== slug) throw new Error('プロジェクトを切り替えました。読み込んだ動画は元のプロジェクトにあります。');
    state.browserTab = 'media';
    state.rightTab = 'inspector';
    setMode('editor');
    if (assets.length) {
      try {
        appendVideos(assets);
        clearTimeout(state.saveTimer);
        await saveTimeline();
      } catch (error) { failures.push(error.message); }
    }
    if (failures.length) toast(failures.join(' / '), 'error');
    else if (!state.dirty) toast(`${assets.length}本の動画を追加しました`, 'success');
  });
  const picker = $('input[type=file]', form);
  const drop = $('.drop-video', form);
  const list = $('.video-list', form);
  const update = () => {
    list.innerHTML = files.map((file, i) => `<li><span>${i + 1}.　${esc(file.name)}</span><button type="button" aria-label="${i + 1}本目を外す">×</button></li>`).join('');
    $$('button', list).forEach((button, i) => button.onclick = () => { files.splice(i, 1); update(); });
    $('button[type=submit]', form).disabled = !files.length;
    if (!append) form.elements.projectTitle.placeholder = files[0]?.name.replace(/\.[^.]+$/, '') || '先頭の動画名を使用';
  };
  const add = (items) => {
    if ($('fieldset', form).disabled) return;
    const message = $('[role=status]', form);
    message.textContent = '';
    for (const file of items) {
      if (!/\.(mp4|mov|m4v|webm)$/i.test(file.name) || !file.size || file.size > 2 * 1024 ** 3 || files.length >= 128) {
        message.textContent = `${file.name} を追加できません。形式・容量・本数（最大128本）を確認してください。`;
      } else files.push(file);
    }
    update();
  };
  drop.onclick = () => picker.click();
  picker.onchange = () => { add(picker.files); picker.value = ''; };
  drop.ondragover = (event) => { event.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (event) => { event.preventDefault(); drop.classList.remove('over'); add(event.dataTransfer.files); };
  update();
};

const localAudioLabel = (scene) => {
  if (assetRecord(state.project, scene.source.asset).hasAudio === false) return '音声なし';
  return scene.audio.muted ? 'ミュート' : `音量 ${Math.round(scene.audio.volume * 100)}%`;
};

const localTiming = (scene) => {
  const start = round3($('#i-in').value);
  const lengthStrategy = $('#i-strategy').value;
  let end = round3($('#i-out').value);
  let duration = round3($('#i-duration').value);
  if (lengthStrategy === 'trim') {
    if (start !== scene.source.in || end !== scene.source.out) duration = round3(end - start);
    else if (duration !== scene.duration) end = round3(start + duration);
  }
  const sourceLength = round3(end - start);
  const available = assetRecord(state.project, scene.source.asset).duration ?? scene.source.out;
  if (start < 0 || end > round3(available) || sourceLength <= 0) return toast(`素材の範囲内（0〜${round3(available)}秒）で開始・終了を指定してください`, 'error');
  if (duration < 0.2 || duration > 120) return toast('長さは0.2〜120秒で指定してください', 'error');
  const speed = round3(sourceLength / duration);
  if (speed < 0.5 || speed > 2) return toast('リタイムは0.5〜2倍の範囲で指定してください', 'error');
  return { source: { ...scene.source, in: start, out: end }, duration, lengthStrategy, speed, sourceDuration: sourceLength };
};

const changeClipOrder = (offset) => {
  const index = scenes().indexOf(selectedScene());
  const next = index + offset;
  if (index < 0 || next < 0 || next >= scenes().length) return;
  commit(offset ? 'カットの移動' : 'カットを外す', (timeline) => {
    const [clip] = timeline.scenes.splice(index, 1);
    if (offset) timeline.scenes.splice(next, 0, clip);
    const selected = Math.min(next, timeline.scenes.length - 1);
    state.selectedSceneId = timeline.scenes[selected]?.id ?? null;
    state.playhead = sceneStarts()[selected] ?? 0;
    state.selectedAsset = null;
  });
};

const exportSize = (aspect, height) => {
  const width = height * 16 / 9;
  if (aspect === '9:16') return { width: height, height: width };
  return { width: aspect === '1:1' ? height : width, height };
};

const exportTimeline = () => {
  if (!state.project || !scenes().length) return toast('先に動画を配置してください');
  const invalid = scenes().find((scene) => !projectHasAsset(state.project, scene.source.asset || 'assets/clips/main.mp4') || outputSpeed(scene) < 0.5 || outputSpeed(scene) > 2);
  if (invalid) return toast(`「${invalid.name}」の素材と速度（0.5〜2倍）を確認してください`, 'error');
  const { slug } = state.project;
  const form = showStudioDialog('MP4で書き出す', `
    <p>${scenes().length}カット ・ ${timelineDuration().toFixed(2)}秒 ・ H.264 / AAC</p>
    <div class="export-grid">
      <label>画面比率<select name="aspect"><option value="16:9">横 16:9</option><option value="9:16">縦 9:16</option><option value="1:1">正方形 1:1</option></select></label>
      <label>解像度<select name="size"><option value="720">HD</option><option value="1080" selected>フルHD</option><option value="2160">4K</option></select></label>
      <label>フレームレート<select name="fps">${[24,25,30,50,60].map((fps) => `<option value="${fps}">${fps} fps</option>`).join('')}</select></label>
      <label>画質<select name="quality"><option value="standard">標準・高速</option><option value="master">高画質・低圧縮</option></select></label>
    </div>
    <output></output>
    <small>素材の縦横比は維持し、余白は黒で埋めます。高解像度や高画質では処理時間と容量が増えます。完了すると前回の書き出しを置き換えます。</small>`,
  '書き出しを開始', async (form) => {
    if (state.project?.slug !== slug) throw new Error('プロジェクトが切り替わりました。再度お試しください。');
    const segments = buildRenderSegments();
    await api(`/api/projects/${slug}/render`, { method: 'POST', body: JSON.stringify({ segments, canvas: canvas(), quality: form.elements.quality.value }) });
    state.project.rendering = true;
    state.project.renderStatus = { state: 'running', total: segments.length, completed: 0 };
    renderTopStatus();
    schedulePoll();
  });
  const fields = form.elements;
  if (['9:16','1:1'].includes(state.timeline.canvas.aspect)) fields.aspect.value = state.timeline.canvas.aspect;
  if ([24,25,30,50,60].includes(state.timeline.fps)) fields.fps.value = state.timeline.fps;
  const canvas = () => ({ ...exportSize(fields.aspect.value, Number(fields.size.value)), fps: Number(fields.fps.value) });
  form.onchange = () => {
    const { width, height, fps } = canvas();
    $('output', form).textContent = `${width} × ${height} px　·　${fps} fps`;
  };
  form.onchange();
};
