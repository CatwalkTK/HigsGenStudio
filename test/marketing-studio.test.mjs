import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMarketingWorkflow,
  createMarketingCampaign,
  findMarketingProject,
  MARKETING_FORMATS,
  removeMarketingCampaign,
  startNewMarketingDraft,
} from '../platform/marketing-studio.mjs';

test('商品情報と設定尺からショート広告バリエーションを生成する', () => {
  const campaign = createMarketingCampaign({
    productName: 'HIGSGEN Coffee',
    productUrl: 'https://example.com/coffee',
    promise: '忙しい朝でも10秒で本格コーヒー',
    platform: 'both',
    format: 'ugc',
    hook: '朝の失敗を見せる',
    setting: '自然光のキッチン',
    presenter: '親しみやすい20代クリエイター',
    cta: 'プロフィールから試す',
    adReferenceName: 'reference-ad.mp4',
    productImagePath: 'product/coffee.png',
    avatarPath: 'avatar/mika.png',
    characterSheetPath: 'character-sheets/mika.png',
    characterStyle: 'photorealistic',
    duration: 24,
    variations: 5,
  }, { now: new Date('2026-08-23T00:00:00Z'), analytics: { engagementRate: 0.09, completionRate: 0.58 } });

  assert.equal(campaign.variants.length, 5);
  assert.equal(campaign.platform, 'both');
  assert.equal(campaign.duration, 24);
  assert.equal(campaign.variants[0].duration, 24);
  assert.match(campaign.variants[0].brief, /9:16・24秒/);
  assert.match(campaign.variants[0].brief, /1本の動画内/);
  assert.match(campaign.variants[0].brief, /TikTok/);
  assert.match(campaign.variants[0].brief, /YouTube Shorts/);
  assert.match(campaign.variants[0].brief, /reference-ad\.mp4/);
  assert.deepEqual(campaign.assetReferences, {
    productImagePath: 'product/coffee.png',
    avatarPath: 'avatar/mika.png',
    characterSheetPath: 'character-sheets/mika.png',
    characterStyle: 'photorealistic',
    registeredAvatar: null,
  });
  assert.match(campaign.variants[0].brief, /商品画像.*product\/coffee\.png/);
  assert.match(campaign.variants[0].brief, /キャラクターシート.*character-sheets\/mika\.png/);
  assert.match(campaign.variants[0].brief, /フォトリアル/);
  assert.ok(campaign.variants.every((variant) => variant.viralityScore >= 0 && variant.viralityScore <= 100));
});

test('登録済みアバターを広告案と制作引き継ぎ情報に固定する', () => {
  const campaign = createMarketingCampaign({
    productName: 'Coffee', promise: 'すぐ飲める', platform: 'tiktok', format: 'ugc', variations: 1,
    registeredAvatar: { id: 'cast-mika', name: '登録済みMika', canonicalDescription: 'Mika in a red jacket' },
  });
  assert.deepEqual(campaign.assetReferences.registeredAvatar, {
    id: 'cast-mika', name: '登録済みMika', canonicalDescription: 'Mika in a red jacket', referenceStorageKeys: [], higgsfieldElementId: '',
  });
  assert.match(campaign.variants[0].brief, /登録済みアバター.*登録済みMika/);
});

test('広告キャンペーンだけを削除して制作案件や素材の参照状態は変更しない', () => {
  const marketing = {
    campaigns: [{ id: 'campaign-a' }, { id: 'campaign-b' }],
    assets: { avatar: { id: 'avatar-1' } },
  };
  const next = removeMarketingCampaign(marketing, 'campaign-a');
  assert.deepEqual(next.campaigns, [{ id: 'campaign-b' }]);
  assert.deepEqual(next.assets, marketing.assets);
  assert.equal(marketing.campaigns.length, 2);
  assert.throws(() => removeMarketingCampaign(marketing, 'missing'), /見つかりません/);
});

test('Marketing新規作成は保存済みキャンペーンを残して編集中素材を解除する', () => {
  const marketing = {
    campaigns: [{ id: 'campaign-a' }],
    assets: { productImage: { id: 'product-1' }, avatar: { id: 'avatar-1' }, characterSheet: { id: 'sheet-1' } },
  };
  const next = startNewMarketingDraft(marketing);
  assert.deepEqual(next.campaigns, marketing.campaigns);
  assert.deepEqual(next.assets, { productImage: null, avatar: null, characterSheet: null });
  assert.equal(next.draftActive, true);
});

test('Marketing動画の設定尺を生成エンジンの4〜30秒に制限する', () => {
  const base = { productName: 'Coffee', promise: 'すぐ飲める', platform: 'tiktok', format: 'ugc', variations: 1 };
  assert.equal(createMarketingCampaign({ ...base, duration: 2 }).variants[0].duration, 4);
  assert.equal(createMarketingCampaign({ ...base, duration: 45 }).variants[0].duration, 30);
});

test('Marketing Studioの主要広告フォーマットを公開する', () => {
  assert.deepEqual(Object.keys(MARKETING_FORMATS), ['ugc', 'tutorial', 'unboxing', 'product-review', 'hyper-motion', 'wild-card']);
});

test('商品名または訴求がないキャンペーンを拒否する', () => {
  assert.throws(() => createMarketingCampaign({ productName: '', promise: '', format: 'ugc' }), /商品名/);
});

test('動画が未生成の理由を企画承認待ちとして可視化する', () => {
  const marketing = {
    assets: {
      productImage: { id: 'product-1' },
      avatar: { id: 'avatar-1' },
      characterSheet: { status: 'ready', avatarAssetId: 'avatar-1' },
    },
    campaigns: [{
      id: 'campaign-1', productName: 'Luxion', variants: [{ id: 'variant-1', name: 'UGC 01', brief: '15秒広告' }],
    }],
  };
  const project = {
    slug: 'prj-luxion',
    meta: { marketingCampaignId: 'campaign-1', marketingVariantId: 'variant-1' },
    phases: [
      { key: 'brief', status: 'done' },
      { key: 'story', status: 'template' },
      { key: 'characters', status: 'template' },
      { key: 'storyboard', status: 'template' },
    ],
    approvals: { stages: {
      brief: { status: 'pending' }, story: { status: 'blocked' }, characters: { status: 'blocked' }, storyboard: { status: 'blocked' },
    } },
    generation: 'missing',
    cinema: { executions: [] },
    assets: { out: [] },
  };

  const workflow = buildMarketingWorkflow({ marketing, project });

  assert.deepEqual(workflow.steps.map((step) => step.key), [
    'assets', 'character', 'concept', 'brief', 'story', 'characters', 'storyboard', 'video', 'edit',
  ]);
  assert.equal(workflow.current.key, 'brief');
  assert.equal(workflow.current.label, '企画確認');
  assert.match(workflow.current.detail, /確認待ち/);
  assert.deepEqual(workflow.current.action, {
    kind: 'project-review', label: '企画を確認する', projectSlug: 'prj-luxion', stepKey: 'brief',
  });
});

test('広告案の次に制作案件の作成が必要だと示す', () => {
  const marketing = {
    assets: {},
    campaigns: [{
      id: 'campaign-1', productName: 'Coffee', variants: [{ id: 'variant-1', name: 'UGC 01', brief: '15秒広告' }],
    }],
  };

  const workflow = buildMarketingWorkflow({ marketing, project: null });

  assert.equal(workflow.current.key, 'brief');
  assert.match(workflow.current.detail, /制作案件/);
  assert.equal(workflow.current.action.kind, 'create-project');
  assert.equal(workflow.current.action.campaignId, 'campaign-1');
  assert.equal(workflow.current.action.variantId, 'variant-1');
});

test('キャンペーンとの明示リンクを優先し、旧案件はタイトルと本文で補完する', () => {
  const marketing = {
    campaigns: [{
      id: 'campaign-1', productName: 'Luxion', variants: [{ id: 'variant-1', name: 'UGC 01', brief: '15秒広告' }],
    }],
  };
  const projects = [
    { slug: 'legacy', meta: { title: 'Luxion｜UGC 01', request: '15秒広告', aspect: '9:16', createdAt: '2026-08-23T00:00:00Z' } },
    { slug: 'linked', meta: { marketingCampaignId: 'campaign-1', marketingVariantId: 'variant-1', createdAt: '2026-08-22T00:00:00Z' } },
  ];

  assert.equal(findMarketingProject(marketing, projects).slug, 'linked');
  assert.equal(findMarketingProject(marketing, projects.slice(0, 1)).slug, 'legacy');
});
