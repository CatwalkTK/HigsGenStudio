import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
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

const port = await reservePort();
const base = `http://127.0.0.1:${port}`;
const tempRoot = await mkdtemp(path.join(tmpdir(), 'higsgen-marketing-e2e-'));
const output = { text: '', exited: false };
const studio = spawn(process.execPath, ['ui/server.mjs'], {
  cwd: fileURLToPath(new URL('..', import.meta.url)),
  env: {
    ...process.env,
    PORT: String(port),
    HIGSGEN_AUTH_MODE: 'trusted-proxy',
    HIGSGEN_PROXY_SHARED_SECRET: 'e2e-proxy-secret',
    HIGSGEN_PLATFORM_FILE: path.join(tempRoot, 'platform.json'),
    HIGSGEN_MARKETING_FILE: path.join(tempRoot, 'marketing.json'),
    HIGSGEN_MARKETING_ASSETS_DIR: path.join(tempRoot, 'assets'),
    NODE_ENV: 'test',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
studio.stdout.on('data', (chunk) => { output.text += chunk; });
studio.stderr.on('data', (chunk) => { output.text += chunk; });
studio.on('exit', () => { output.exited = true; });

let browser;
let createdProjectDir;
try {
  await waitForHealth(base, output);
  browser = await chromium.launch({ headless: true });
  const authHeaders = {
    'x-higsgen-user-id': 'local-user',
    'x-higsgen-proxy-secret': 'e2e-proxy-secret',
  };
  const page = await browser.newPage({
    extraHTTPHeaders: authHeaders,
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
  assert.equal(await page.title(), 'HIGSGEN Marketing Studio — Shorts Growth & Editor');
  assert.equal(await page.locator('.brand strong').textContent(), 'HIGSGEN');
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
  await page.locator('#modal-close').click();
  const newMarketingResponse = page.waitForResponse((response) => response.url().endsWith('/api/marketing/new') && response.request().method() === 'POST');
  await page.locator('#btn-new-marketing').click();
  assert.equal((await newMarketingResponse).status(), 200);
  await page.locator('#marketing-campaign-form [name="productName"]').waitFor();
  assert.equal(await page.locator('#marketing-campaign-form [name="productName"]').inputValue(), '');
  assert.equal(await page.locator('#marketing-campaign-form [name="duration"]').inputValue(), '15');
  assert.equal(await page.locator('.ms-product-upload img').count(), 0);
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('[data-delete-campaign]').first().click();
  await page.locator('.campaign-empty').waitFor();
  assert.equal(await page.getByRole('button', { name: '監督' }).count(), 0);
  assert.equal(await page.locator('#director-stage').count(), 0);
  await page.getByRole('button', { name: 'Growth' }).click();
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
  await page.getByRole('button', { name: '編集', exact: true }).click();
  await page.locator('body.mode-editor').waitFor();
  await page.getByRole('button', { name: '制作フロー', exact: true }).click();
  await page.getByRole('button', { name: 'Voice', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: 'Voice', exact: true }).getAttribute('class'), 'panel-tab active');
  assert.match(await page.locator('#right-body').textContent(), /キャラクター音声ロック|プロジェクト未選択/);
  await page.getByRole('button', { name: '＋ 新規' }).click();
  await page.locator('#modal:not([hidden])').waitFor();
  assert.match(await page.locator('#modal-title').textContent(), /新規プロジェクト/);
  const visualPlanningOptions = page.locator('#new-form [name="visualPlanningMode"]');
  assert.equal(await visualPlanningOptions.count(), 3);
  assert.equal(await page.locator('#new-form [name="visualPlanningMode"]:checked').inputValue(), 'auto');
  assert.match(await page.locator('.visual-planning-options').textContent(), /Auto[\s\S]*Storyboard[\s\S]*Higgsfield for Blender/);
  const characterElementSelect = page.locator('[data-character-element]').first();
  await characterElementSelect.waitFor();
  assert.equal(await characterElementSelect.locator('option').first().textContent(), '登録済みElementを使用しない');
  await page.locator('#new-form [name="title"]').fill('E2E Blender planning');
  await page.locator('#new-form [name="request"]').fill('3D warehouse blockout with an orbit camera');
  await page.locator('#new-form [name="style"]').selectOption('3d');
  const projectCreated = page.waitForResponse((response) => response.url().endsWith('/api/projects') && response.request().method() === 'POST');
  await page.locator('#new-form button[type="submit"]').click();
  const projectResponse = await projectCreated;
  assert.equal(projectResponse.status(), 201);
  const { slug } = await projectResponse.json();
  assert.match(slug, /^prj-[a-z0-9]+$/);
  createdProjectDir = fileURLToPath(new URL(`../projects/${slug}`, import.meta.url));
  await page.getByText('動画案件を作成し、編集画面を開きました', { exact: true }).waitFor();
  assert.equal(await page.locator('#project-select').inputValue(), slug);
  await page.getByRole('button', { name: '制作フロー', exact: true }).click();
  await page.locator('.editor-flow-rail').waitFor();
  assert.equal(await page.locator('.editor-flow-rail li').count(), 7);
  assert.match(await page.locator('.editor-production-flow').textContent(), /上から順番に進めます/);
  assert.match(await page.locator('.editor-flow-rail').textContent(), /Higgsfield for Blender/);
  const detailResponse = await fetch(`${base}/api/projects/${slug}`, { headers: authHeaders });
  assert.equal(detailResponse.status, 200);
  const { project } = await detailResponse.json();
  assert.equal(project.meta.visualPlanningMode, 'auto');
  assert.equal(project.visualPlanning.resolvedMode, 'higgsfield-blender');
  assert.equal(project.storyboard.previewReady, false);
  assert.equal(project.approvals.stages.storyboard.status, 'blocked');
} finally {
  await browser?.close();
  studio.kill('SIGTERM');
  await new Promise((resolve) => {
    if (studio.exitCode !== null) return resolve();
    const timer = setTimeout(() => { studio.kill('SIGKILL'); resolve(); }, 5000);
    studio.once('exit', () => { clearTimeout(timer); resolve(); });
  });
  if (createdProjectDir) await rm(createdProjectDir, { recursive: true, force: true });
  await rm(tempRoot, { recursive: true, force: true });
}
