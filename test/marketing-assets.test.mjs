import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  assertCharacterSheetPng,
  assertStoryboardSheetPng,
  buildCharacterSheetPrompt,
  characterSheetCodexInvocation,
  createCharacterSheetJob,
  detectMarketingImageType,
  materializeMarketingProductReference,
  normalizeMarketingImageUpload,
  storyboardSheetCodexInvocation,
} from '../platform/marketing-assets.mjs';

test('キャンペーンの商品原画像を制作案件の独立参照として完全コピーする', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'higsgen-product-reference-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const marketingAssetsDir = path.join(root, 'marketing-assets');
  const projectDir = path.join(root, 'projects', 'product-ad');
  const source = path.join(marketingAssetsDir, 'product', 'bottle.png');
  const bytes = Buffer.from('89504e470d0a1a0a0011223344556677', 'hex');
  await mkdir(path.dirname(source), { recursive: true });
  await mkdir(projectDir, { recursive: true });
  await writeFile(source, bytes);

  const relative = await materializeMarketingProductReference({
    campaign: { assetReferences: { productImagePath: source } },
    marketingAssetsDir,
    projectDir,
  });

  assert.equal(relative, 'assets/character-references/product-reference.png');
  assert.deepEqual(await readFile(path.join(projectDir, relative)), bytes);
});

test('Marketing画像アップロードを商品・アバターの安全な画像形式に限定する', () => {
  assert.deepEqual(normalizeMarketingImageUpload({
    kind: 'product',
    fileName: ' コーヒー 商品.png ',
    contentType: 'image/png',
    size: 2048,
  }), {
    kind: 'product',
    fileName: 'コーヒー 商品.png',
    extension: '.png',
    contentType: 'image/png',
    size: 2048,
  });

  assert.throws(() => normalizeMarketingImageUpload({ kind: 'avatar', fileName: 'avatar.svg', size: 10 }), /未対応/);
  assert.throws(() => normalizeMarketingImageUpload({ kind: 'background', fileName: 'image.png', size: 10 }), /種別/);
  assert.throws(() => normalizeMarketingImageUpload({ kind: 'product', fileName: 'image.png', size: 21 * 1024 * 1024 }), /20MB/);
});

test('拡張子ではなく画像シグネチャを検証する', () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const jpeg = Buffer.from('ffd8ffe000104a46494600', 'hex');
  const webp = Buffer.from('524946460000000057454250', 'hex');
  assert.equal(detectMarketingImageType(png), '.png');
  assert.equal(detectMarketingImageType(jpeg), '.jpg');
  assert.equal(detectMarketingImageType(webp), '.webp');
  assert.equal(detectMarketingImageType(Buffer.from('not-an-image')), null);
});

test('アバター参照を固定したCodex Image2キャラクターシートジョブを作る', () => {
  const avatar = { id: 'asset-avatar', path: 'avatar/avatar.png' };
  const job = createCharacterSheetJob({
    avatar,
    characterName: 'Mika',
    description: '赤いジャケットを着た親しみやすい20代クリエイター',
    style: 'photorealistic',
  }, { id: 'sheet-1', now: new Date('2026-08-23T00:00:00Z') });

  assert.equal(job.id, 'sheet-1');
  assert.equal(job.status, 'queued');
  assert.equal(job.avatarAssetId, 'asset-avatar');
  assert.equal(job.outputPath, 'character-sheets/sheet-1.png');
  assert.match(job.prompt, /gpt-image-2/);
  assert.match(job.prompt, /2048×1152/);
  assert.match(job.prompt, /左パネル/);
  assert.match(job.prompt, /中央パネル/);
  assert.match(job.prompt, /右パネル/);
  assert.match(job.prompt, /Mika/);
});

test('キャラクターシートのPNG寸法と16:9比率を検証する', () => {
  const valid = Buffer.alloc(24);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(valid);
  valid.writeUInt32BE(2048, 16);
  valid.writeUInt32BE(1152, 20);
  assert.deepEqual(assertCharacterSheetPng(valid), { width: 2048, height: 1152 });

  const square = Buffer.from(valid);
  square.writeUInt32BE(1024, 16);
  square.writeUInt32BE(1024, 20);
  assert.throws(() => assertCharacterSheetPng(square), /16:9/);
  assert.throws(() => buildCharacterSheetPrompt({ avatarPath: '', outputPath: 'sheet.png' }), /アバター/);
});

test('Codex CLIの可変長image引数にプロンプトを吸収させず標準入力へ渡す', () => {
  const invocation = characterSheetCodexInvocation({
    root: '/workspace/higsgen',
    avatarPath: '/workspace/higsgen/avatar.png',
    prompt: '三面キャラクターシートを作成する',
  });
  assert.equal(invocation.args.at(-1), '/workspace/higsgen/avatar.png');
  assert.equal(invocation.stdin, '三面キャラクターシートを作成する');
  assert.equal(invocation.args.includes(invocation.stdin), false);
  assert.deepEqual(invocation.args.slice(-2), ['-i', '/workspace/higsgen/avatar.png']);
});

test('絵コンテPNGと複数参照をCodex Image2 workerへ安全に渡す', () => {
  const valid = Buffer.alloc(24);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(valid);
  valid.writeUInt32BE(2304, 16);
  valid.writeUInt32BE(3072, 20);
  assert.deepEqual(assertStoryboardSheetPng(valid), { width: 2304, height: 3072 });

  const invocation = storyboardSheetCodexInvocation({
    root: '/workspace/higsgen',
    referenceImages: ['/workspace/higsgen/mina.png', '/workspace/higsgen/product.jpg'],
    prompt: '5カットの絵コンテシートを作成する',
  });
  assert.equal(invocation.stdin, '5カットの絵コンテシートを作成する');
  assert.deepEqual(invocation.args.slice(-4), [
    '-i', '/workspace/higsgen/mina.png', '-i', '/workspace/higsgen/product.jpg',
  ]);
});
