import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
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
const output = { text: '', exited: false };
const studio = spawn(process.execPath, ['ui/server.mjs'], {
  cwd: fileURLToPath(new URL('..', import.meta.url)),
  env: {
    ...process.env,
    PORT: String(port),
    HIGSGEN_AUTH_MODE: 'trusted-proxy',
    HIGSGEN_PROXY_SHARED_SECRET: 'e2e-proxy-secret',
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
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    extraHTTPHeaders: {
      'x-higsgen-user-id': 'local-user',
      'x-higsgen-proxy-secret': 'e2e-proxy-secret',
    },
  });
  const apiResponse = page.waitForResponse((response) => response.url().endsWith('/api/projects'));
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  assert.equal((await apiResponse).status(), 200);
  await page.locator('.brand strong').waitFor();
  assert.equal(await page.title(), 'HIGSGEN Cinema Studio — AI Native Video Editor');
  assert.equal(await page.locator('.brand strong').textContent(), 'HIGSGEN');
  await page.getByRole('button', { name: '監督' }).click();
  await page.locator('body.mode-director').waitFor();
  await page.getByRole('button', { name: '編集', exact: true }).click();
  await page.locator('body.mode-editor').waitFor();
  await page.getByRole('button', { name: '＋ 新規' }).click();
  await page.locator('#modal:not([hidden])').waitFor();
  assert.match(await page.locator('#modal-title').textContent(), /新規プロジェクト/);
} finally {
  await browser?.close();
  studio.kill('SIGTERM');
  await new Promise((resolve) => {
    if (studio.exitCode !== null) return resolve();
    const timer = setTimeout(() => { studio.kill('SIGKILL'); resolve(); }, 5000);
    studio.once('exit', () => { clearTimeout(timer); resolve(); });
  });
}
