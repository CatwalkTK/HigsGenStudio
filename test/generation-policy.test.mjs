import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));

test('Codex and Claude hooks block MCP image generation', async () => {
  for (const file of ['.codex/hooks.json', '.claude/settings.json']) {
    const config = await readJson(file);
    const matchers = config.hooks.PreToolUse.map((entry) => entry.matcher);
    assert.ok(matchers.includes('mcp__.*__generate_image.*'), `${file} must block generate_image`);
  }

  for (const script of [
    '.codex/hooks/block-higgsfield-image.sh',
    '.claude/hooks/block-higgsfield-image.sh',
  ]) {
    const result = spawnSync('bash', [script], { input: '{}', encoding: 'utf8' });
    assert.equal(result.status, 2, `${script} must reject the tool call`);
    assert.match(result.stderr, /generate_image.*使用禁止/);
  }
});

test('production instructions route still images through Codex gpt-image-2', async () => {
  for (const root of ['.agents/skills/higsgen', '.claude/skills/higsgen']) {
    const skill = await readFile(`${root}/SKILL.md`, 'utf8');
    const phases = await readFile(`${root}/references/phases.md`, 'utf8');
    const handoff = await readFile(`${root}/references/higgsfield-handoff.md`, 'utf8');
    const storyboard = await readFile(`${root}/templates/codex-storyboard-prompt.md`, 'utf8');

    assert.match(skill, /Higgsfield は動画生成のみ/);
    assert.match(phases, /Codex CLI \/ gpt-image-2/);
    assert.match(phases, /storyboard-sheet\.png/);
    assert.match(handoff, /generate_image.*禁止/);
    assert.match(storyboard, /gpt-image-2/);
    assert.doesNotMatch(storyboard, /storyboard-sheet\.svg/);
  }
});

test('character sheets use the approved three-panel composition', async () => {
  const templates = [];
  for (const root of ['.agents/skills/higsgen', '.claude/skills/higsgen']) {
    const skill = await readFile(`${root}/SKILL.md`, 'utf8');
    const phases = await readFile(`${root}/references/phases.md`, 'utf8');
    const delegation = await readFile(`${root}/references/codex-delegation.md`, 'utf8');
    const template = await readFile(`${root}/templates/codex-character-prompt.md`, 'utf8');
    templates.push(template);

    assert.match(skill, /16:9横長の均等3パネル/);
    assert.match(phases, /頭部と顔を意図的に出さない[\s\S]*正面衣装全身/);
    assert.match(delegation, /顔・頭部なし[\s\S]*背面全身[\s\S]*顔3\/4クローズアップ/);
    assert.match(template, /16:9の横長キャンバス[\s\S]*同じ幅の縦3パネル/);
    assert.match(template, /左パネル[\s\S]*頭部と顔は意図的に出さず[\s\S]*首の付け根から靴底/);
    assert.match(template, /中央パネル[\s\S]*背面の全身図/);
    assert.match(template, /右パネル[\s\S]*肩上の3\/4クローズアップ/);
  }
  assert.equal(templates[0], templates[1], 'Codex and Claude character-sheet prompts must stay identical');

  const server = await readFile('ui/server.mjs', 'utf8');
  assert.match(server, /シートは必ず16:9横長の均等3パネル/);
  assert.match(server, /左は頭部と顔を意図的に出さない[\s\S]*中央は[\s\S]*背面全身[\s\S]*右は[\s\S]*3\/4クローズアップ/);
});

test('headless character and storyboard workers can launch the required Codex CLI', async () => {
  const server = await readFile('ui/server.mjs', 'utf8');
  const workerArgs = server.slice(server.indexOf('const headlessClaudeArgs'), server.indexOf('const startHeadlessRun'));
  const spawnBlock = server.slice(server.indexOf('const startHeadlessRun'), server.indexOf("proc.on('close', async (code)"));

  assert.match(workerArgs, /new Set\(\['characters', 'storyboard'\]\)/);
  assert.match(workerArgs, /--allowedTools[\s\S]*Bash\(codex \*\)/);
  assert.match(spawnBlock, /headlessClaudeArgs\(workflowPrompt\(slug, target, feedback, executionId\), target\)/);
});

test('Codex delegation passes prompts through stdin without shell command substitution', async () => {
  for (const root of ['.agents/skills/higsgen', '.claude/skills/higsgen']) {
    const delegation = await readFile(`${root}/references/codex-delegation.md`, 'utf8');
    assert.match(delegation, /codex exec[\s\S]*- < projects\/<slug>\/_codex\/character-prompt\.md/);
    assert.doesNotMatch(delegation, /^\s*"\$\(cat /m);
  }
});

test('director character registration preserves a per-character base image for Codex Image2', async () => {
  const app = await readFile('ui/public/app.js', 'utf8');
  const server = await readFile('ui/server.mjs', 'utf8');

  assert.match(app, /data-character-reference[\s\S]*character-reference-preview/);
  assert.match(app, /uploadProjectAsset\(slug, 'character-reference'/);
  assert.match(app, /\/character-inputs/);
  assert.match(server, /'character-reference': \{ dir: 'character-references'/);
  assert.match(server, /characters\[\]\.referenceImagePath|characters\[\]/);
  assert.match(server, /referenceImagePath[\s\S]*最優先アイデンティティ参照/);
  assert.match(server, /approvals\.characters = \{\}[\s\S]*stages\.storyboard = \{ status: 'blocked'/);

  for (const root of ['.agents/skills/higsgen', '.claude/skills/higsgen']) {
    const skill = await readFile(`${root}/SKILL.md`, 'utf8');
    const phases = await readFile(`${root}/references/phases.md`, 'utf8');
    const template = await readFile(`${root}/templates/codex-character-prompt.md`, 'utf8');
    assert.match(skill, /assets\/character-references\/[\s\S]*referenceImagePath/);
    assert.match(phases, /referenceImagePath[\s\S]*最優先/);
    assert.match(template, /referenceImagePath[\s\S]*最優先edit参照/);
  }
});

test('missing character sheets never render as broken images or become approvable', async () => {
  const app = await readFile('ui/public/app.js', 'utf8');

  assert.match(app, /\['assets\/characters', project\.assets\?\.characters\]/);
  assert.match(app, /const characterImageReady[\s\S]*projectHasAsset\(project, character\.image\)/);
  assert.match(app, /key === 'characters'[\s\S]*characterImageReady\(project, character\)/);
  assert.match(app, /characterImageReady[\s\S]*character-sheet-missing/);
  assert.match(app, /キャラクター画像はまだ生成されていません/);
});

test('Marketing character style is preserved when an ad concept becomes a production project', async () => {
  const app = await readFile('ui/public/app.js', 'utf8');

  assert.match(app, /const marketingProductionStyle[\s\S]*photorealistic: 'live'/);
  assert.match(app, /openNewProject\(\{[\s\S]*style: marketingProductionStyle\(campaign\)/);
  assert.match(app, /form\.elements\.style\.value = seed\.style \?\? 'live'/);
});

test('Marketing duration produces one multi-cut video instead of separate four-second generations', async () => {
  const app = await readFile('ui/public/app.js', 'utf8');
  const server = await readFile('ui/server.mjs', 'utf8');

  assert.match(app, /name="duration" type="number" min="4" max="30"/);
  assert.match(app, /duration: Number\(form\.elements\.duration\.value\)/);
  assert.match(app, /duration: variant\.duration/);
  assert.match(app, /payload\.productionMode = 'single-generation'/);
  assert.match(server, /resolveAutoEngine[\s\S]*targetDuration[\s\S]*seedance-2\.5/);
});

test('Marketing video generation locks the first storyboard frame and product image separately', async () => {
  const server = await readFile('ui/server.mjs', 'utf8');
  for (const root of ['.agents/skills/higsgen', '.claude/skills/higsgen']) {
    const skill = await readFile(`${root}/SKILL.md`, 'utf8');
    const phases = await readFile(`${root}/references/phases.md`, 'utf8');
    const handoff = await readFile(`${root}/references/higgsfield-handoff.md`, 'utf8');
    const storyboard = await readFile(`${root}/templates/codex-storyboard-prompt.md`, 'utf8');
    assert.match(skill, /cut-01[\s\S]*start_image[\s\S]*productImagePath[\s\S]*image_references/);
    assert.match(phases, /cut-01[\s\S]*start_image[\s\S]*商品原画像[\s\S]*image_references/);
    assert.match(handoff, /storyboard-sheet[\s\S]*開始画像にしない/);
    assert.match(storyboard, /assets\/frames\/cut-NN\.png[\s\S]*cut-01\.png[\s\S]*start_image/);
  }
  assert.match(server, /storyboardArtifactsReady[\s\S]*marketingCampaignId[\s\S]*storyboardStartImageReady/);
  assert.match(server, /cut-01\.pngはPhase 5のstart_imageに使うため削除禁止/);
});

test('Marketing campaign management exposes new, delete, and registered avatar controls', async () => {
  const app = await readFile('ui/public/app.js', 'utf8');
  const server = await readFile('ui/server.mjs', 'utf8');

  assert.match(app, /id="btn-new-marketing"/);
  assert.match(app, /name="registeredAvatarId"/);
  assert.match(app, /data-delete-campaign/);
  assert.match(app, /marketingWorkflowGroups/);
  assert.match(server, /req\.method === 'DELETE'[\s\S]*api\/marketing\/campaigns/);
  assert.match(server, /api\/marketing\/new/);
  assert.match(server, /registeredAvatarId/);
});

test('storyboard image mode automatically runs the Codex Image2 worker before readiness is decided', async () => {
  const server = await readFile('ui/server.mjs', 'utf8');
  const app = await readFile('ui/public/app.js', 'utf8');
  const style = await readFile('ui/public/style.css', 'utf8');
  const finish = server.slice(server.indexOf("proc.on('close', async (code)"), server.indexOf("proc.on('error', async (err)"));

  assert.match(server, /const runProjectStoryboardSheet/);
  assert.match(server, /_codex['"], ['"]storyboard-prompt\.md/);
  assert.match(finish, /await runProjectStoryboardSheet[\s\S]*workflowStageReady\(dir, target\)/);
  assert.match(server, /assertStoryboardSheetPng/);
  assert.match(app, /絵コンテ本文は完成しています。画像シートを再生成してください/);
  assert.match(style, /\.editor-flow-step-body \.storyboard-artifact\.mode-both\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\);/);
});

test('active workflow jobs override transient approval files and show visible progress', async () => {
  const server = await readFile('ui/server.mjs', 'utf8');
  const app = await readFile('ui/public/app.js', 'utf8');
  const style = await readFile('ui/public/style.css', 'utf8');

  assert.ok(/runningStartedAt:\s*activeRun\?\.startedAt/.test(server), 'API must expose the active job start time');
  assert.ok(/project\.running\s*&&\s*project\.runningTarget\s*===\s*key[\s\S]*return 'running'/.test(app), 'active jobs must override transient approval status');
  assert.ok(/const renderWorkflowRunning[\s\S]*動作中[\s\S]*経過[\s\S]*自動更新/.test(app), 'running UI must explain progress and polling');
  assert.ok(/絵コンテ本文は完成しました。カット画像と画像シートを生成しています/.test(app), 'storyboard image generation must be described precisely');
  assert.ok(/state\.project\.runningStartedAt\s*=\s*new Date\(\)\.toISOString\(\)/.test(app), 'optimistic UI must remember the local start time');
  assert.ok(/AI動作中[\s\S]*workflowElapsedLabel/.test(app), 'the global header must show active AI work');
  assert.ok(/\.workflow-live-pill/.test(style), 'running banner must have a visible live style');
  assert.ok(/\.workflow-running-meta/.test(style), 'running metadata must be styled');
  assert.ok(/\.top-status\.running/.test(style), 'the global running status must be visually distinct');
});

test('generation UI exposes only the reference preflight and execution activity borrowed from editor UX', async () => {
  const app = await readFile('ui/public/app.js', 'utf8');
  const server = await readFile('ui/server.mjs', 'utf8');
  const style = await readFile('ui/public/style.css', 'utf8');

  assert.match(server, /referenceInspection/);
  assert.match(app, /const renderReferenceInspector/);
  assert.match(app, /Higgsfieldへ渡す参照/);
  assert.match(app, /start_image/);
  assert.match(app, /image_references/);
  assert.match(app, /referenceReady[\s\S]*必須参照素材を確認してください/);
  assert.match(server, /referenceInspection\.summary\.ready[\s\S]*必須参照素材が不足/);
  assert.match(app, /const renderExecutionActivity/);
  assert.match(app, /実行アクティビティ/);
  assert.match(style, /\.reference-inspector/);
  assert.match(style, /\.execution-activity/);
});

test('new projects visibly wait for approval and unavailable workers fail before job creation', async () => {
  const app = await readFile('ui/public/app.js', 'utf8');
  const server = await readFile('ui/server.mjs', 'utf8');
  const style = await readFile('ui/public/style.css', 'utf8');
  const creation = app.slice(app.indexOf("const openNewProject"), app.indexOf('const schedulePoll'));
  const polling = app.slice(app.indexOf('const schedulePoll'), app.indexOf('const loadProjects'));
  const headless = server.slice(server.indexOf('const startHeadlessRun'), server.indexOf("const startHiggsfieldRun"));

  assert.match(creation, /state\.rightTab = 'review'/);
  assert.match(app, /!preserve[\s\S]*WORKFLOW_KEYS\.some[\s\S]*state\.rightTab = 'review'/);
  assert.match(creation, /現在は企画の確認待ちです/);
  assert.match(app, /tone: 'waiting', text: `\$\{WORKFLOW_LABELS\[currentKey\]\}の確認待ち`/);
  assert.match(style, /\.top-status\.waiting/);
  assert.match(style, /\.workflow-idle-pill/);
  assert.match(polling, /catch \(error\)[\s\S]*自動で再試行します[\s\S]*schedulePoll\(\)/);
  assert.match(server, /const claudeRuntimeStatus[\s\S]*claude auth login/);
  assert.match(headless, /await assertClaudeRuntimeReady\(\)[\s\S]*createJob/);
});

test('editor crop controls update the preview and remain in the render contract', async () => {
  const app = await readFile('ui/public/app.js', 'utf8');
  const server = await readFile('ui/server.mjs', 'utf8');
  assert.match(app, /clip-path:inset\(\$\{c\.t \* 100\}% \$\{c\.r \* 100\}% \$\{c\.b \* 100\}% \$\{c\.l \* 100\}%\)/);
  assert.match(app, /\[id\^="i-crop-"\][\s\S]*previewInspectorTransform/);
  assert.match(app, /target\.crop = \{ l: Number\(\$\('#i-crop-l'\)\.value\) \/ 100/);
  assert.match(server, /vf\.push\(`crop=iw\*/);
  assert.match(server, /\['l', 'r', 't', 'b'\]\.every[\s\S]*0\.45/);
});

test('final storyboard approval completes the shotlist before durable video execution', async () => {
  const app = await readFile('ui/public/app.js', 'utf8');
  const server = await readFile('ui/server.mjs', 'utf8');
  const directorApproval = app.slice(app.indexOf('const reviewWorkflowStage'), app.indexOf('const renderInspector'));
  const legacyApproval = app.slice(app.indexOf('const wireApprovalActions'), app.indexOf('const renderReview ='));
  const polling = app.slice(app.indexOf('const schedulePoll'), app.indexOf('const loadProjects'));

  assert.match(server, /shotlist:\s*`承認済み storyboard\.md/);
  assert.match(server, /const ARTIFACT_STAGES = \[\.\.\.WORKFLOW_STAGES, 'shotlist'\]/);
  assert.match(directorApproval, /state\.directorPhase = 4;\s*await startWorkflowStep\('shotlist'\);/);
  assert.match(legacyApproval, /status === 'approved' && approvalReady\(state\.project\)[\s\S]*await startWorkflowStep\('shotlist'\);/);
  assert.match(polling, /target === 'shotlist'[\s\S]*await createCinemaExecution\(\);/);
});

test('singing music videos require dedicated lip sync and one final master-audio mux', async () => {
  for (const root of ['.agents/skills/higsgen', '.claude/skills/higsgen']) {
    const skill = await readFile(`${root}/SKILL.md`, 'utf8');
    const phases = await readFile(`${root}/references/phases.md`, 'utf8');
    const handoff = await readFile(`${root}/references/higgsfield-handoff.md`, 'utf8');
    const shotlist = await readFile(`${root}/templates/shotlist.md`, 'utf8');

    assert.match(skill, /Seedance の `audio_references` を最終リップシンク機能として[\s\S]*扱ってはならない/);
    assert.match(skill, /30秒以下・0秒から連続・隙間なし/);
    assert.match(skill, /完成音源を0秒から\*\*最後に1回だけ\*\*/);
    assert.match(phases, /ボーカルステムの各30秒以下区間を[\s\S]*専用リップシンクモデル/);
    assert.match(handoff, /区間音声の連結・クロスフェードは禁止/);
    assert.match(shotlist, /segment audio.*全破棄/);
  }

  const server = await readFile('ui/server.mjs', 'utf8');
  assert.match(server, /歌唱MVの場合[\s\S]*リップシンク済みと判定してはいけません/);
  assert.match(server, /masterAudioPathで元の完成音源を0秒から1回だけ合成/);
});

test('director creation UI exposes a distinct singing-MV workflow', async () => {
  const app = await readFile('ui/public/app.js', 'utf8');
  const server = await readFile('ui/server.mjs', 'utf8');

  assert.match(app, /name="projectType" value="story-video"/);
  assert.match(app, /name="projectType" value="singing-mv"/);
  assert.match(app, /name="masterAudio"[\s\S]*name="singerImage"[\s\S]*name="vocalStem"/);
  assert.match(app, /mvDurationSummary[\s\S]*Math\.ceil\(selected \/ 30\)/);
  assert.match(app, /id="convert-to-mv"/);
  assert.match(app, /music-video\/separate-vocals/);
  assert.match(app, /mvVocalReady[\s\S]*ボーカル分離が必要です/);
  assert.match(server, /parts\[3\] === 'music-video'/);
  assert.match(server, /--two-stems', 'vocals'[\s\S]*'-n', 'htdemucs'/);
  assert.match(server, /parts\[4\] === 'separate-vocals'/);
  assert.match(server, /MV-prep \| audio-separation \| demucs htdemucs/);
  assert.match(server, /musicVideoStatus: vocalStemPath \? 'ready-for-story-development' : 'awaiting-vocal-separation'/);
  assert.match(server, /歌唱MVの動画生成にはボーカルステムが必要です/);
});
