import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../', import.meta.url));
const slug = `resolve-browser-${randomUUID()}`;
const projectDir = path.join(root, 'projects', slug);
const temp = await mkdtemp(path.join(tmpdir(), 'higsgen-resolve-browser-'));
const timeline = {
  version: 2, project: slug, revision: 1, fps: 24, duration: 6,
  canvas: { width: 1920, height: 1080, aspect: '16:9', background: '#000000' },
  settings: { magnetic: true, snapping: true, totalLock: false, zoom: 48 }, markers: [],
  tracks: [{ id: 'v1', type: 'video', name: 'Video', locked: false }, { id: 'a1', type: 'audio', name: 'Audio', muted: false }],
  scenes: ['導入', '商品を見せる', '余韻'].map((name, index) => ({
    id: `scene-${index}`, number: index + 1, order: index, name, duration: 2,
    source: { asset: 'assets/clips/main.mp4', in: index, out: index + 2 }, sourceDuration: 2,
    transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, crop: { l: 0, r: 0, t: 0, b: 0 },
    audio: { enabled: true, muted: false, detached: false, volume: 1, pan: 0, fadeIn: 0, fadeOut: 0 },
    video: { enabled: true, stabilized: false, blendMode: 'normal' }, transition: { type: 'cut', duration: 0 },
    speed: 1, lengthStrategy: 'trim', prompt: '', references: { props: [] }, approval: 'approved',
  })),
};
let server, browser;
try {
  await mkdir(path.join(projectDir, 'assets', 'clips'), { recursive: true });
  const ffmpeg = process.env.FFMPEG_PATH || '/opt/homebrew/bin/ffmpeg';
  const fixture = spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '5', '-vf', "drawbox=color=black:t=fill:enable='gte(t,1)*lt(t,2)+gte(t,4)'", '-af', "volume=0:enable='gte(t,1)*lt(t,2)+gte(t,4)'", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', path.join(projectDir, 'assets', 'clips', 'main.mp4')], { encoding: 'utf8' });
  assert.equal(fixture.status, 0, fixture.stderr);
  await writeFile(path.join(projectDir, 'meta.json'), JSON.stringify({ title: 'Resolve 引き継ぎ検証', slug, duration: 6, targetDuration: 30, style: 'live', aspect: '16:9', engine: 'seedance-2', engineMode: 'manual' }));
  await writeFile(path.join(projectDir, 'timeline.json'), JSON.stringify(timeline));
  server = spawn(process.execPath, ['ui/server.mjs'], { cwd: root, env: { ...process.env, NODE_ENV: 'test', PORT: '0', DATABASE_URL: '', HIGSGEN_AUTH_MODE: 'local',
    HIGSGEN_PLATFORM_FILE: path.join(temp, 'platform.json'), HIGSGEN_MARKETING_FILE: path.join(temp, 'marketing.json'), HIGSGEN_MARKETING_ASSETS_DIR: path.join(temp, 'assets') }, stdio: ['ignore', 'pipe', 'pipe'] });
  const base = await new Promise((resolve, reject) => {
    let output = '';
    const timeout = setTimeout(() => reject(new Error(output || 'Server timeout')), 20000);
    server.on('error', (error) => { clearTimeout(timeout); reject(error); });
    server.stderr.on('data', (chunk) => { output += chunk; });
    server.stdout.on('data', (chunk) => {
      output += chunk;
      const match = output.match(/http:\/\/localhost:\d+/);
      if (match) { clearTimeout(timeout); resolve(match[0]); }
    });
  });
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/api/higgsfield/status', (route) => route.fulfill({ json: { configured: false, authenticated: false, connected: false } }));
  await page.addInitScript(() => localStorage.setItem('higsgen-mode', 'editor'));
  await page.goto(`${base}/#/p/${slug}`);
  await page.locator('.timeline-clip').first().waitFor({ state: 'visible', timeout: 20000 });
  await page.getByRole('button', { name: '素材解析', exact: true }).click();
  const startedResponse = page.waitForResponse((response) => response.url().endsWith('/media-analysis') && response.request().method() === 'POST');
  await page.getByRole('button', { name: '解析する', exact: true }).click();
  const started = await (await startedResponse).json();
  assert.equal(started.reused, false);
  await page.getByText('解析完了', { exact: true }).waitFor({ timeout: 30000 });
  assert.equal(await page.locator('.analysis-frame').count(), 6);
  assert.ok((await page.locator('.analysis-facts').innerText()).includes('24.000'));
  await page.waitForFunction(() => [...document.querySelectorAll('.analysis-frame img')].every((image) => image.complete && image.naturalWidth > 0));
  await mkdir(path.join(root, 'output', 'playwright'), { recursive: true });
  await page.screenshot({ path: path.join(root, 'output', 'playwright', 'media-analysis.png'), fullPage: true });
  const savedTimeline = await readFile(path.join(projectDir, 'timeline.json'), 'utf8');
  const blackCandidates = page.locator('[data-interval-kind="black"]');
  const silenceCandidates = page.locator('[data-interval-kind="silence"]');
  assert.equal(await blackCandidates.count(), 2);
  assert.equal(await silenceCandidates.count(), 2);
  assert.ok(await page.locator('[data-interval-kind="sceneChanges"]').count() >= 2);
  assert.match(await blackCandidates.last().innerText(), /4\.00 〜 5\.00秒/);
  await page.locator('.analysis-detections').evaluate((element) => element.scrollIntoView({ block: 'start' }));
  await page.screenshot({ path: path.join(root, 'output', 'playwright', 'media-intervals.png'), fullPage: true });
  await page.locator('[data-interval-kind="sceneChanges"]').first().click();
  await page.waitForFunction(() => { const video = document.querySelector('#analysis-source-video'); return video && !video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - 1) < 0.05; });
  assert.match(await page.locator('#modal-title').innerText(), /ショット境界候補/);
  await page.locator('#modal-close').click();
  await blackCandidates.first().click();
  await page.waitForFunction(() => { const video = document.querySelector('#analysis-source-video'); return video && !video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - 1) < 0.05; });
  const blackPixel = await page.locator('#analysis-source-video').evaluate((video) => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d'); context.drawImage(video, 0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
  });
  assert.ok(blackPixel.every((channel) => channel <= 16), `Expected a decoded black frame, received ${blackPixel}`);
  assert.match(await page.locator('#modal-title').innerText(), /黒画面の候補/);
  await page.locator('#modal-close').click();
  await silenceCandidates.last().click();
  await page.waitForFunction(() => { const video = document.querySelector('#analysis-source-video'); return video && !video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - 4) < 0.06; });
  assert.match(await page.locator('#modal-title').innerText(), /無音の候補（音声1）/);
  assert.equal(await readFile(path.join(projectDir, 'timeline.json'), 'utf8'), savedTimeline);
  await page.locator('#modal-close').click();
  await page.locator('#transport-play').click();
  await page.waitForFunction(() => document.querySelector('#preview-video')?.paused === false);
  await page.locator('.analysis-frame').last().click();
  await page.waitForFunction(() => document.querySelector('#analysis-source-video')?.currentTime > 4);
  assert.equal(await page.locator('#preview-video').evaluate((video) => video.paused), true);
  await page.locator('#analysis-source-video').focus();
  await page.keyboard.press('m');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await page.keyboard.press('Space');
  assert.equal(await page.locator('#preview-video').evaluate((video) => video.paused), true);
  assert.equal(await page.locator('#btn-undo').isDisabled(), true);
  assert.equal(await readFile(path.join(projectDir, 'timeline.json'), 'utf8'), savedTimeline);
  await page.locator('#modal-close').click();
  assert.equal(await page.locator('#analysis-source-video').evaluate((video) => video.paused), true);
  const cachedResponse = page.waitForResponse((response) => response.url().endsWith('/media-analysis') && response.request().method() === 'POST');
  await page.getByRole('button', { name: '保存結果を確認', exact: true }).click();
  const cached = await (await cachedResponse).json();
  assert.equal(cached.reused, true);
  assert.equal(cached.analysis.id, started.analysis.id);
  await page.locator('#refresh-analysis:not([disabled])').waitFor();
  // Render the API's legacy and partial states without modifying saved project data.
  const showAnalysisState = async (analysis) => {
    await page.route(`**/api/projects/${slug}/media-analysis`, (route) => route.fulfill({ json: { analyses: [analysis] } }), { times: 1 });
    await page.locator('#refresh-analysis:not([disabled])').click();
    await page.locator('#refresh-analysis:not([disabled])').waitFor();
  };
  await showAnalysisState({ ...cached.analysis, analysisVersion: undefined, intervals: null, upgradeRequired: true });
  await page.getByRole('button', { name: '区間解析を追加する', exact: true }).waitFor();
  assert.equal(await page.locator('.analysis-interval').count(), 0);
  assert.equal(await page.locator('.analysis-frame').count(), 6);
  await showAnalysisState({ ...cached.analysis, status: 'partial', verification: { ...cached.analysis.verification, intervals: 'partial' }, intervals: { ...cached.analysis.intervals,
    silence: { ...cached.analysis.intervals.silence, status: 'failed', coverage: null, items: [], error: '区間解析の制限時間を超えました' } } });
  await page.getByText('一部の解析が未完了', { exact: true }).waitFor();
  assert.match(await page.locator('[data-detection="silence"]').innerText(), /解析できませんでした/);
  assert.equal(await page.locator('[data-interval-kind="silence"]').count(), 0);
  assert.equal(await page.locator('[data-interval-kind="black"]').count(), 2);
  await showAnalysisState({ ...cached.analysis, media: { ...cached.analysis.media, audio: { present: false, streams: [] } },
    intervals: { ...cached.analysis.intervals, silence: { ...cached.analysis.intervals.silence, status: 'not-applicable', items: [], coverage: null } } });
  assert.match(await page.locator('[data-detection="silence"]').innerText(), /音声トラックなし/);
  await page.getByRole('button', { name: '更新', exact: true }).click();
  await page.locator('#refresh-analysis:not([disabled])').waitFor();
  await utimes(path.join(projectDir, 'assets', 'clips', 'main.mp4'), new Date(), new Date(Date.now() + 10000));
  await page.getByRole('button', { name: '更新', exact: true }).click();
  await page.getByText('素材が変更されています', { exact: true }).waitFor();
  assert.equal(await page.locator('.analysis-frame').count(), 0);
  await page.getByRole('button', { name: '再解析する', exact: true }).click();
  await page.getByText('解析完了', { exact: true }).waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: '解析から編集案を作る', exact: true }).click();
  let releasePlan;
  const delayedPlan = new Promise((resolve) => { releasePlan = resolve; });
  await page.route(`**/api/projects/${slug}/edit-plans`, async (route) => {
    const response = await route.fetch(); await delayedPlan; await route.fulfill({ response });
  }, { times: 1 });
  const planResponse = page.waitForResponse((response) => response.url().endsWith('/edit-plans') && response.request().method() === 'POST');
  await page.getByRole('button', { name: '編集案を作る', exact: true }).click();
  await page.locator('#btn-new').click();
  await page.getByText('新規プロジェクト', { exact: true }).waitFor();
  releasePlan();
  const proposal = await (await planResponse).json();
  assert.equal(proposal.plan.changes.length, 2);
  await page.getByRole('button', { name: '作成済みの編集案を確認', exact: true }).waitFor({ state: 'attached' });
  assert.equal(await page.locator('#modal-title').innerText(), '新規プロジェクト');
  await page.locator('#modal-close').click();
  await page.getByRole('button', { name: '作成済みの編集案を確認', exact: true }).click();
  await page.locator('.edit-plan-review').waitFor();
  assert.equal(await readFile(path.join(projectDir, 'timeline.json'), 'utf8'), savedTimeline);
  await page.screenshot({ path: path.join(root, 'output', 'playwright', 'evidence-edit-plan.png'), fullPage: true });
  await page.locator('[data-edit-preview="1"][data-range="after"]').click();
  await page.waitForFunction(() => { const video = document.querySelector('#edit-plan-source-video'); return video && !video.seeking && video.readyState >= 2 && video.currentTime > 1.8; });
  await page.locator('[data-edit-preview="0"][data-range="after"]').click();
  await page.waitForFunction(() => { const video = document.querySelector('#edit-plan-source-video'); return video && !video.seeking && video.readyState >= 2 && video.currentTime < 0.1; });
  await page.locator('#edit-plan-source-video').evaluate((video) => video.play());
  await page.waitForFunction((end) => { const video = document.querySelector('#edit-plan-source-video'); return video && video.paused && !video.seeking && video.currentTime > end - 0.05 && video.currentTime < end; }, proposal.plan.changes[0].after.out);
  await page.locator('#edit-plan-source-video').focus();
  await page.keyboard.press('m');
  assert.equal(await page.locator('#btn-undo').isDisabled(), true);
  await page.locator('[data-edit-change="1"]').uncheck();
  assert.match(await page.locator('#edit-plan-summary').innerText(), /^1件を選択/);
  const applyResponse = page.waitForResponse((response) => response.url().endsWith('/apply') && response.request().method() === 'POST');
  await page.getByRole('button', { name: '選択した変更を適用', exact: true }).click();
  const applied = await (await applyResponse).json();
  await page.locator('#modal').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#edit-plan-source-video').evaluate((video) => video.paused), true);
  const appliedTimeline = JSON.parse(await readFile(path.join(projectDir, 'timeline.json'), 'utf8'));
  assert.equal(appliedTimeline.scenes[0].source.out, proposal.plan.changes[0].after.out);
  assert.deepEqual(appliedTimeline.scenes.slice(1), timeline.scenes.slice(1));
  assert.equal(appliedTimeline.revision, timeline.revision + 1);
  assert.ok(applied.timelineDigest);
  // Undo/redo use the latest saved baseline, not the revision of the old snapshot.
  const savedMutation = async (button) => {
    const response = page.waitForResponse((item) => item.url().endsWith('/timeline') && item.request().method() === 'POST');
    await page.locator(button).click();
    const saved = await response; assert.equal(saved.status(), 200, await saved.text());
    return saved.json();
  };
  const undone = await savedMutation('#btn-undo');
  assert.deepEqual(undone.timeline.scenes, timeline.scenes);
  assert.equal(undone.timeline.revision, appliedTimeline.revision + 1);
  const redone = await savedMutation('#btn-redo');
  assert.deepEqual(redone.timeline.scenes, appliedTimeline.scenes);
  await savedMutation('#btn-undo');
  await page.locator('#edit-plan-mode').selectOption('silence');
  const silencePlanResponse = page.waitForResponse((response) => response.url().endsWith('/edit-plans'));
  await page.getByRole('button', { name: '編集案を作る', exact: true }).click();
  const silencePlan = await (await silencePlanResponse).json();
  assert.equal(silencePlan.plan.mode, 'silence');
  assert.ok(silencePlan.plan.changes.length > 0);
  await page.getByText('無音を短くする編集案', { exact: true }).waitFor();
  await page.locator('#modal-close').click();
  await page.locator('#edit-plan-mode').selectOption('black');
  await page.getByRole('button', { name: '編集案を作る', exact: true }).click();
  await page.locator('.edit-plan-review').waitFor();
  const external = JSON.parse(await readFile(path.join(projectDir, 'timeline.json'), 'utf8'));
  external.scenes[0].name = '別の編集で更新'; // Intentionally keep revision unchanged to exercise the digest.
  await writeFile(path.join(projectDir, 'timeline.json'), JSON.stringify(external));
  const conflictResponse = page.waitForResponse((response) => response.url().endsWith('/apply'));
  await page.getByRole('button', { name: '選択した変更を適用', exact: true }).click();
  assert.equal((await conflictResponse).status(), 409);
  await page.locator('#edit-plan-error').waitFor({ state: 'visible' });
  assert.deepEqual(JSON.parse(await readFile(path.join(projectDir, 'timeline.json'), 'utf8')), external);
  await page.locator('#modal-close').click();
  await writeFile(path.join(projectDir, 'timeline.json'), savedTimeline);
  await page.reload();
  await page.locator('.timeline-clip').first().waitFor({ state: 'visible', timeout: 20000 });
  const exported = page.waitForResponse((response) => response.url().endsWith('/resolve-export') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Resolveへ', exact: true }).click();
  const result = await (await exported).json();
  assert.deepEqual(result.manifest.blockers, []);
  await page.getByText('編集パッケージを作成しました', { exact: true }).waitFor();
  assert.equal(await page.locator('.resolve-clip-list tbody tr').count(), 3);
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('link', { name: '編集データを保存', exact: true }).click();
  const download = await downloadEvent;
  const downloaded = path.join(temp, 'manifest.json');
  await download.saveAs(downloaded);
  assert.deepEqual(JSON.parse(await readFile(downloaded, 'utf8')), result.manifest);
  const checked = spawnSync('python3', [path.join(root, 'scripts', 'resolve-import.py'), downloaded, '--check'], { encoding: 'utf8' });
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  const checkReport = JSON.parse(checked.stdout);
  assert.equal(checkReport.applied, false);
  assert.equal(checkReport.checks.readback, 'not-run');
  await mkdir(path.join(root, 'output', 'playwright'), { recursive: true });
  await page.screenshot({ path: path.join(root, 'output', 'playwright', 'resolve-review.png'), fullPage: true });
  await page.getByRole('button', { name: '✕', exact: true }).first().click();
  timeline.scenes[0].transform.scale = 1.5;
  await writeFile(path.join(projectDir, 'timeline.json'), JSON.stringify(timeline));
  await page.reload();
  await page.locator('.timeline-clip').first().waitFor({ state: 'visible', timeout: 20000 });
  await page.getByRole('button', { name: 'Resolveへ', exact: true }).click();
  await page.getByText('取り込み前に修正が必要です', { exact: true }).waitFor();
  assert.ok((await page.locator('.resolve-review').innerText()).includes('拡大縮小'));
  assert.deepEqual(errors, []);
  console.log('Editor browser flow passed: real media analysis, interval preview, evidence edit proposal, selective apply, persisted undo/redo, conflict rejection, Resolve package download and offline Python check. No Resolve connection was made.');
} finally {
  await browser?.close();
  if (server && server.exitCode === null && server.signalCode === null) {
    const stopped = new Promise((resolve) => server.once('close', resolve)); server.kill(); await stopped;
  }
  await rm(projectDir, { recursive: true, force: true });
  await rm(path.join(root, 'projects', `._${slug}`), { force: true });
  await rm(temp, { recursive: true, force: true });
}
