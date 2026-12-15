import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const reservePort = async () => {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
};

const waitForHealth = async (base, processOutput) => {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return;
    } catch {}
    if (processOutput.exited) throw new Error(`Studio exited before becoming healthy\n${processOutput.text}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Studio did not become healthy\n${processOutput.text}`);
};

const contrastRatio = (foreground, background) => {
  const luminance = (rgb) => rgb
    .map((channel) => channel / 255)
    .map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
    .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((left, right) => right - left);
  return (lighter + 0.05) / (darker + 0.05);
};

const assertReadableText = async (locator, background, label) => {
  const color = await locator.evaluate((element) => getComputedStyle(element).color);
  const foreground = color.match(/[\d.]+/g).slice(0, 3).map(Number);
  const ratio = contrastRatio(foreground, background);
  assert.ok(ratio >= 4.5, `${label} contrast is too low: ${ratio.toFixed(2)}:1`);
};

const port = await reservePort();
const base = `http://127.0.0.1:${port}`;
const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const tempRoot = await mkdtemp(path.join(tmpdir(), 'higsgen-marketing-e2e-'));
const output = { text: '', exited: false };
let createdProjectSlug = null;
let storySlug = null;
let editSlug = null;
const studio = spawn(process.execPath, ['ui/server.mjs'], {
  cwd: repoRoot,
  env: {
    ...process.env,
    PORT: String(port),
    HIGSGEN_AUTH_MODE: 'trusted-proxy',
    HIGSGEN_PROXY_SHARED_SECRET: 'e2e-proxy-secret',
    HIGSGEN_PLATFORM_FILE: path.join(tempRoot, 'platform.json'),
    HIGSGEN_MARKETING_FILE: path.join(tempRoot, 'marketing.json'),
    HIGSGEN_MARKETING_ASSETS_DIR: path.join(tempRoot, 'assets'),
    HIGSGEN_CLAUDE_BIN: process.execPath,
    NODE_ENV: 'test',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
studio.stdout.on('data', (chunk) => { output.text += chunk; });
studio.stderr.on('data', (chunk) => { output.text += chunk; });
studio.on('exit', () => { output.exited = true; });

let browser;
try {
  await waitForHealth(base, output);
  browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || undefined });
  const authHeaders = {
    'x-higsgen-user-id': 'local-user',
    'x-higsgen-proxy-secret': 'e2e-proxy-secret',
  };
  const page = await browser.newPage({
    extraHTTPHeaders: authHeaders, acceptDownloads: true,
  });
  const platformStatusResponse = await fetch(`${base}/api/platform/status`, { headers: authHeaders });
  const platformStatus = await platformStatusResponse.json();
  const registeredAvatarResponse = await fetch(`${base}/api/platform/workspaces/${encodeURIComponent(platformStatus.defaults.workspaceId)}/cast`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json', 'X-HIGSGEN-CSRF': '1' },
    body: JSON.stringify({ name: 'E2E Registered Avatar', canonicalDescription: 'same adult presenter in a violet jacket' }),
  });
  assert.equal(registeredAvatarResponse.status, 201);
  const registeredAvatar = (await registeredAvatarResponse.json()).item;
  const apiResponse = page.waitForResponse((response) => response.url().endsWith('/api/projects'));
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  assert.equal((await apiResponse).status(), 200);
  await page.locator('.brand strong').waitFor();
  assert.equal(await page.title(), 'HIGSGEN Studio');
  assert.equal(await page.locator('.brand strong').textContent(), 'HIGSGEN');
  await page.locator('body.mode-home').waitFor();
  assert.equal(await page.locator('#home-stage .start-options button').count(), 3);
  assert.equal(await page.locator('[data-mode=editor]').isVisible(), false);
  await page.locator('#start-marketing').click();
  await page.locator('body.mode-marketing').waitFor();
  assert.equal(await page.locator('#marketing-stage').isVisible(), true);
  assert.match(await page.locator('#marketing-stage h1').textContent(), /商品から、売れるショート広告へ/);
  assert.equal(await page.locator('.format-card').count(), 6);
  const marketingDuration = page.locator('#marketing-campaign-form [name="duration"]');
  assert.equal(await marketingDuration.inputValue(), '15');
  await marketingDuration.fill('24');
  assert.match(await page.locator('.ms-phone-top').textContent(), /24 SEC/);
  assert.equal(await page.locator('.marketing-flow-steps li').count(), 4);
  assert.match(await page.locator('.marketing-flow-head').textContent(), /次にすること/);
  assert.match(await page.locator('.marketing-flow-stop').textContent(), /商品・素材で待機中/);
  const marketingLabelSize = Number.parseFloat(await page.locator('.marketing-builder label > span').first().evaluate((element) => getComputedStyle(element).fontSize));
  const formatTitleSize = Number.parseFloat(await page.locator('.format-card strong').first().evaluate((element) => getComputedStyle(element).fontSize));
  assert.ok(marketingLabelSize >= 12, `Marketing label text is too small: ${marketingLabelSize}px`);
  assert.ok(formatTitleSize >= 13, `Format title text is too small: ${formatTitleSize}px`);
  await assertReadableText(page.locator('.ms-section-head small').first(), [15, 18, 24], 'Marketing section description');
  await assertReadableText(page.locator('.format-card small').first(), [12, 15, 20], 'Format description');
  await assertReadableText(page.locator('.ms-credit-note'), [15, 18, 24], 'Credit note');
  await assertReadableText(page.locator('.ms-preview-specs span').first(), [13, 16, 22], 'Preview specification label');
  await assertReadableText(page.locator('.brand-kit > span'), [21, 24, 33], 'Brand kit label');
  await assertReadableText(page.locator('.campaign-library-head > span'), [14, 17, 22], 'Campaign library count');
  const productImageInput = page.locator('#marketing-product-image');
  const avatarImageInput = page.locator('#marketing-avatar-image');
  assert.equal(await productImageInput.count(), 1);
  assert.equal(await avatarImageInput.count(), 1);
  assert.equal(await page.locator('#btn-create-character-sheet').isDisabled(), true);
  const registeredAvatarSelect = page.locator('#marketing-campaign-form [name="registeredAvatarId"]');
  assert.ok(await registeredAvatarSelect.locator('option').count() >= 2);
  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  await productImageInput.setInputFiles({ name: 'product.png', mimeType: 'image/png', buffer: pixel });
  await page.locator('.ms-product-upload img').waitFor();
  assert.equal(await registeredAvatarSelect.isVisible(), false);
  await page.locator('.ms-options summary').click();
  await avatarImageInput.setInputFiles({ name: 'avatar.png', mimeType: 'image/png', buffer: pixel });
  await page.locator('.ms-avatar-upload img').waitFor();
  assert.match(await page.locator('.marketing-flow-stop').textContent(), /出演者で待機中/);
  await page.locator('[name="avatarName"]').fill('Mika');
  assert.equal(await page.locator('#btn-create-character-sheet').isEnabled(), true);
  await page.locator('#marketing-campaign-form [name="registeredAvatarId"]').selectOption(registeredAvatar.id);
  await page.locator('.ms-character-result.registered').waitFor();
  assert.equal(await page.locator('#marketing-campaign-form [name="avatarName"]').inputValue(), 'E2E Registered Avatar');
  assert.equal(await page.locator('#btn-create-character-sheet').isDisabled(), true);
  await page.locator('#marketing-campaign-form [name="productName"]').fill('E2E Coffee');
  await page.locator('#marketing-campaign-form [name="promise"]').fill('24秒で魅力が伝わる');
  await page.locator('#marketing-campaign-form button[type="submit"]').click();
  await page.locator('.campaign-card').first().waitFor();
  await page.locator('.campaign-card .btn').first().click();
  await page.locator('#modal:not([hidden])').waitFor();
  assert.equal(await page.locator('#new-form [name="cinemaDuration"]').inputValue(), '24');
  assert.equal(await page.locator('#new-form [name="productionMode"]').inputValue(), 'single-generation');
  assert.equal(await page.locator('#new-form [data-character-element]').inputValue(), registeredAvatar.id);
  const createProjectResponse = page.waitForResponse((response) => response.url().endsWith('/api/projects') && response.request().method() === 'POST');
  await page.locator('#new-form button[type="submit"]').click();
  const createdResponse = await createProjectResponse;
  assert.equal(createdResponse.status(), 201);
  const createdProject = await createdResponse.json();
  createdProjectSlug = createdProject.slug;
  await page.locator('body.mode-editor').waitFor();
  assert.match(await page.locator('.panel-tab[data-tab="review"]').getAttribute('class'), /active/);
  assert.match(await page.locator('#top-status').textContent(), /AI実行不可/);
  assert.match(await page.locator('.workflow-idle-pill').textContent(), /確認待ち/);
  assert.match(await page.locator('.workflow-runtime-warning').textContent(), /Claude Codeが未ログイン/);
  const productDetailResponse = await fetch(`${base}/api/projects/${createdProjectSlug}`, { headers: authHeaders });
  assert.equal(productDetailResponse.status, 200);
  const productProject = (await productDetailResponse.json()).project;
  assert.equal(productProject.meta.productImagePath, 'assets/character-references/product-reference.png');
  assert.deepEqual(
    await readFile(path.join(repoRoot, 'projects', createdProjectSlug, productProject.meta.productImagePath)),
    pixel,
  );
  const productReference = productProject.cinema.plan.masterReferenceInputs.find((item) => item.kind === 'product');
  assert.equal(productReference.role, 'image');
  assert.deepEqual(productReference.storageKeys, [`projects/${createdProjectSlug}/assets/character-references/product-reference.png`]);
  const productInspection = productProject.cinema.referenceInspection.items.find((item) => item.kind === 'product');
  const startInspection = productProject.cinema.referenceInspection.items.find((item) => item.kind === 'storyboard');
  assert.equal(productInspection.providerRole, 'image_references');
  assert.equal(productInspection.sourceStatus, 'local');
  assert.equal(startInspection.providerRole, 'start_image');
  assert.equal(startInspection.sourceStatus, 'missing');
  assert.equal(productProject.cinema.referenceInspection.summary.ready, false);
  await page.getByRole('button', { name: 'Cinema', exact: true }).click();
  await page.locator('.reference-inspector').waitFor();
  assert.match(await page.locator('.reference-inspector').textContent(), /商品画像[\s\S]*image_references/);
  assert.match(await page.locator('.reference-inspector').textContent(), /開始フレーム[\s\S]*start_image/);
  assert.match(await page.locator('.reference-alert').textContent(), /必須参照が不足/);
  await page.getByRole('button', { name: '広告作成', exact: true }).click();
  await page.locator('body.mode-marketing').waitFor();
  const newMarketingResponse = page.waitForResponse((response) => response.url().endsWith('/api/marketing/new') && response.request().method() === 'POST');
  await page.locator('#btn-new-marketing').click();
  assert.equal((await newMarketingResponse).status(), 200);
  await page.locator('.ms-product-upload img').waitFor({ state: 'detached' });
  await page.locator('#marketing-campaign-form [name="productName"]').waitFor();
  assert.equal(await page.locator('#marketing-campaign-form [name="productName"]').inputValue(), '');
  assert.equal(await page.locator('#marketing-campaign-form [name="duration"]').inputValue(), '15');
  assert.equal(await page.locator('.ms-product-upload img').count(), 0);
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('[data-delete-campaign]').first().click();
  await page.locator('.campaign-empty').waitFor();
  assert.equal(await page.getByRole('button', { name: '監督' }).count(), 0);
  assert.equal(await page.locator('#director-stage').count(), 0);
  await page.getByRole('button', { name: '投稿分析', exact: true }).click();
  await page.locator('body.mode-growth').waitFor();
  assert.equal(await page.locator('#growth-stage').isVisible(), true);
  assert.match(await page.locator('#growth-stage h1').textContent(), /TikTokとShortsを、伸びる仕組みに/);
  assert.equal(await page.locator('.growth-metric').count(), 5);
  const growthInsightSize = Number.parseFloat(await page.locator('.growth-insights li').first().evaluate((element) => getComputedStyle(element).fontSize));
  assert.ok(growthInsightSize >= 12, `Growth insight text is too small: ${growthInsightSize}px`);
  await page.getByRole('button', { name: '制作を開始' }).first().click();
  await page.locator('#modal:not([hidden])').waitFor();
  assert.equal(await page.locator('#new-form [name="aspect"]').inputValue(), '9:16');
  assert.match(await page.locator('#new-form [name="request"]').inputValue(), /TikTok向け9:16/);
  await page.locator('#modal-close').click();
  await page.getByRole('button', { name: '制作・編集', exact: true }).click();
  await page.locator('body.mode-editor').waitFor();
  await page.getByRole('button', { name: '制作フロー', exact: true }).click();
  assert.equal(await page.locator('.editor-flow-rail li').count(), 7);
  assert.equal(await page.locator('.editor-flow-step-body').count(), 1);
  assert.equal(await page.locator('.editor-flow-rail [aria-current=step] button').getAttribute('data-review-step'), 'brief');
  assert.equal(await page.locator('[data-review-step]:disabled').count(), 6);
  assert.equal(await page.locator('[data-stage-action=approved]').isDisabled(), true);
  assert.equal(await page.locator('.brief-overview').isVisible(), true);
  await page.getByRole('button', { name: '音声', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: '音声', exact: true }).getAttribute('class'), 'panel-tab active');
  assert.match(await page.locator('#right-body').textContent(), /キャラクター音声ロック|プロジェクト未選択/);
  const home = page.locator('[data-mode=home]');
  await home.click();
  await page.locator('#project-search').fill('E2E Coffee');
  await page.locator('.home-project').click();
  assert.equal(new URL(page.url()).hash, '#/p/' + createdProjectSlug);
  await page.goBack();
  await page.locator('body.mode-home').waitFor();
  await page.locator('#btn-new').click();
  await page.locator('[name=projectType][value=singing-mv]').check();
  assert.equal(await page.locator('[name=masterAudio]').isVisible(), true);
  assert.equal(await page.locator('[name=singerImage]').getAttribute('required'), '');
  await page.locator('[name=projectType][value=story-video]').check();
  assert.equal(await page.locator('[name=masterAudio]').isVisible(), false);
  await page.locator('#modal:not([hidden])').waitFor();
  assert.match(await page.locator('#modal-title').textContent(), /新しい動画を作成/);
  assert.equal(await page.locator('#new-form button[type="submit"]').textContent(), '企画を作成して確認へ →');
  await page.locator('#new-form .new-project-advanced > summary').click();
  const characterElementSelect = page.locator('#new-form [data-character-element]').first();
  await characterElementSelect.waitFor();
  assert.equal(await characterElementSelect.locator('option').first().textContent(), '登録済みElementを使用しない');

  await page.locator('#new-form .new-project-advanced > summary').click();
  await page.locator('#new-form [name=request]').fill('雨上がりの駅前で出会う二人。\n舞台は京都。');
  const storyCreated = page.waitForResponse((res) => res.url().endsWith('/api/projects') && res.request().method() === 'POST');
  await page.locator('#new-form [type=submit]').click();
  storySlug = (await (await storyCreated).json()).slug;
  await page.locator('body.reviewing .brief-overview').waitFor();
  assert.equal(await page.locator('.flow-overview h2').textContent(), '雨上がりの駅前で出会う二人。');
  await page.reload();
  await page.locator('body.reviewing .brief-overview').waitFor();
  assert.match(await page.locator('.brief-overview > p').textContent(), /舞台は京都/);
  await home.click();

  // Real local video editing, with the generator unavailable.
  const requests = [];
  page.on('request', (request) => { if (request.url().includes('/api/higgsfield/')) requests.push(request.url()); });
  const files = ['coral', 'blue'].map((color, index) => {
    const file = path.join(tempRoot, `${color}.mp4`);
    const audio = index ? [] : ['-f', 'lavfi', '-i', 'sine=duration=1'];
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=${color}:s=180x320:r=30:d=1`, ...audio, '-c:v', 'libx264', file]);
    return file;
  });
  await page.locator('#btn-import').click();
  const dialog = page.locator('#studio-dialog');
  await dialog.locator('input[type=file]').setInputFiles(files);
  const created = page.waitForResponse((res) => res.url().endsWith('/api/projects') && res.request().method() === 'POST');
  await dialog.locator('[type=submit]').click();
  editSlug = (await (await created).json()).slug;
  await dialog.waitFor({ state: 'hidden' });
  await page.locator('body.local-edit .timeline-clip').nth(1).waitFor();
  await page.reload();
  await page.locator('body.local-edit .timeline-clip').nth(1).waitFor();
  assert.match(await page.locator('#viewer-info').textContent(), /9:16/);
  await page.locator('#transport-play').click();
  await page.waitForFunction(() => document.querySelector('#preview-video')?.src.includes('blue'));
  await page.locator('#transport-start').click();
  assert.match(await page.locator('#preview-video').getAttribute('src'), /coral/);
  await page.locator('[data-shift="1"]').click();
  assert.match(await page.locator('.timeline-clip').first().textContent(), /blue/);
  await page.locator('#btn-undo').click();
  assert.match(await page.locator('.timeline-clip').first().textContent(), /coral/);
  await page.locator('#i-in').fill('0.2');
  await page.locator('#i-scale').fill('120');
  await page.locator('#apply-inspector').click();
  assert.match(await page.locator('#timeline-duration').textContent(), /1\.8秒/);
  await page.locator('#btn-export').click();
  await dialog.locator('[name="size"]').selectOption('720');
  await dialog.locator('[name="fps"]').selectOption('30');
  await dialog.locator('[name="quality"]').selectOption('master');
  await dialog.locator('[type=submit]').click();
  await page.locator('#render-download').waitFor();
  const outputFile = path.join(repoRoot, 'projects', editSlug, 'out', `${editSlug}_edit.mp4`);
  const media = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', outputFile]));
  const video = media.streams.find((stream) => stream.codec_type === 'video');
  assert.deepEqual([video.width, video.height, video.r_frame_rate], [720, 1280, '30/1']);
  assert.ok(media.streams.some((stream) => stream.codec_type === 'audio'));
  assert.ok(Math.abs(media.format.duration - 1.8) < 0.1);
  const download = page.waitForEvent('download');
  await page.locator('#render-download').click();
  assert.deepEqual(await readFile(await (await download).path()), await readFile(outputFile));
  assert.deepEqual(requests, []);
} finally {
  await browser?.close();
  studio.kill('SIGTERM');
  await new Promise((resolve) => {
    if (studio.exitCode !== null) return resolve();
    const timer = setTimeout(() => { studio.kill('SIGKILL'); resolve(); }, 5000);
    studio.once('exit', () => { clearTimeout(timer); resolve(); });
  });
  if (createdProjectSlug) await rm(path.join(repoRoot, 'projects', createdProjectSlug), { recursive: true, force: true });
  if (storySlug) await rm(path.join(repoRoot, 'projects', storySlug), { recursive: true, force: true });
  if (editSlug) await rm(path.join(repoRoot, 'projects', editSlug), { recursive: true, force: true });
  await rm(tempRoot, { recursive: true, force: true });
}
