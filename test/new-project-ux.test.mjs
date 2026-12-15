import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('new video creation has a clear global entry point and guided empty state', async () => {
  const [html, app] = await Promise.all([
    readFile('ui/public/index.html', 'utf8'),
    readFile('ui/public/app.js', 'utf8'),
  ]);

  assert.match(html, /id="btn-new"[\s\S]*新しい動画/);
  assert.match(app, /id="empty-new-project"[\s\S]*新しい動画を作る/);
  assert.match(app, /#empty-new-project'[\s\S]*openNewProject\(\)/);
  assert.match(app, /既存プロジェクトを開く/);
});

test('new video form separates the required start from optional production settings', async () => {
  const app = await readFile('ui/public/app.js', 'utf8');
  const creation = app.slice(app.indexOf('const openNewProject'), app.indexOf('const schedulePoll'));

  assert.match(creation, /まず、作りたい動画を教えてください/);
  assert.match(creation, /1\. 動画の種類/);
  assert.match(creation, /2\. 作品の内容/);
  assert.match(creation, /<details class="wide new-project-advanced">/);
  assert.match(creation, /この操作だけでは動画生成クレジットを消費しません/);
  assert.match(creation, /企画を作成して確認へ/);
});
