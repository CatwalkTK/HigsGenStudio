export const MARKETING_FORMATS = {
  ugc: { label: 'UGC', direction: 'スマホ自撮りの自然な口コミ', proof: '使った直後の率直なリアクション' },
  tutorial: { label: 'Tutorial', direction: '手順を見せるテンポの速い実演', proof: '3ステップの使い方と結果' },
  unboxing: { label: 'Unboxing', direction: '開封から第一印象までの臨場感', proof: 'パッケージ、質感、最初の体験' },
  'product-review': { label: 'Product Review', direction: '手元と商品を主役にしたレビュー', proof: '機能の接写と具体的なベネフィット' },
  'hyper-motion': { label: 'Hyper Motion', direction: '商品を主役にした高速CGI広告', proof: 'マクロ、回転、物理VFXで商品価値を可視化' },
  'wild-card': { label: 'Wild Card', direction: '意外性のある実験的なショート広告', proof: 'スクロールを止める視覚的サプライズ' },
};

const PLATFORM_LABELS = {
  tiktok: 'TikTok',
  youtube: 'YouTube Shorts',
  both: 'TikTok・YouTube Shorts',
};

const CHARACTER_STYLE_LABELS = {
  photorealistic: 'フォトリアル',
  anime: 'アニメ',
  '3d': '3Dスタイライズド',
};

const VARIATION_HOOKS = [
  '結論を先に見せる',
  'よくある失敗から始める',
  'ビフォー／アフターを冒頭で比較する',
  'コメントへの回答として始める',
  '意外な数字を最初に見せる',
  '使う前の悩みを一言で代弁する',
  '商品を画面外から飛び込ませる',
  '結果だけを先に見せて理由を引っ張る',
  '3秒カウントダウンで変化を見せる',
  '視聴者への二択質問から始める',
];

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const text = (value) => String(value ?? '').trim();

export const createMarketingCampaign = (input = {}, { now = new Date(), analytics = {} } = {}) => {
  const productName = text(input.productName);
  const promise = text(input.promise);
  if (!productName) throw new Error('商品名が必要です');
  if (!promise) throw new Error('商品の訴求が必要です');
  if (!MARKETING_FORMATS[input.format]) throw new Error('広告フォーマットを選択してください');
  const format = MARKETING_FORMATS[input.format];
  const platform = PLATFORM_LABELS[input.platform] ? input.platform : 'tiktok';
  const duration = clamp(Number(input.duration) || 15, 4, 30);
  const variations = clamp(Number(input.variations) || 3, 1, 10);
  const createdAt = new Date(now).toISOString();
  const campaignId = `campaign-${Date.parse(createdAt).toString(36)}-${productName.normalize('NFKC').slice(0, 12).replace(/\s+/g, '-').toLocaleLowerCase('ja-JP')}`;
  const baseScore = 54 + Number(analytics.completionRate || 0) * 35 + Number(analytics.engagementRate || 0) * 75;
  const setting = text(input.setting) || '商品が自然に映える日常空間';
  const presenter = text(input.presenter) || (input.format === 'hyper-motion' ? '人物なし・商品が主役' : 'ブランドに合う自然なクリエイター');
  const cta = text(input.cta) || '詳しくはプロフィールから';
  const requestedHook = text(input.hook);
  const adReferenceName = text(input.adReferenceName);
  const characterStyle = CHARACTER_STYLE_LABELS[input.characterStyle] ? input.characterStyle : '';
  const registeredAvatar = input.registeredAvatar?.id ? {
    id: text(input.registeredAvatar.id),
    name: text(input.registeredAvatar.name),
    canonicalDescription: text(input.registeredAvatar.canonicalDescription),
    referenceStorageKeys: Array.isArray(input.registeredAvatar.referenceStorageKeys) ? input.registeredAvatar.referenceStorageKeys.map(text).filter(Boolean) : [],
    higgsfieldElementId: text(input.registeredAvatar.higgsfieldElementId),
  } : null;
  const assetReferences = {
    productImagePath: text(input.productImagePath),
    avatarPath: text(input.avatarPath),
    characterSheetPath: text(input.characterSheetPath),
    characterStyle,
    registeredAvatar,
  };
  const assetDirection = [
    assetReferences.productImagePath ? `商品画像「${assetReferences.productImagePath}」を商品の外観基準にする。` : '',
    registeredAvatar ? `登録済みアバター「${registeredAvatar.name}」を出演者として参照し、人物記述「${registeredAvatar.canonicalDescription}」を固定する。` : assetReferences.characterSheetPath ? `キャラクターシート「${assetReferences.characterSheetPath}」を出演者の本人・衣装基準にする。` : assetReferences.avatarPath ? `アバター画像「${assetReferences.avatarPath}」を出演者の本人基準にする。` : '',
    characterStyle ? `出演者の映像スタイルは「${CHARACTER_STYLE_LABELS[characterStyle]}」で固定する。` : '',
  ].filter(Boolean).join('');

  return {
    id: campaignId,
    createdAt,
    status: 'concept-ready',
    productName,
    productUrl: text(input.productUrl),
    promise,
    platform,
    platformLabel: PLATFORM_LABELS[platform],
    format: input.format,
    formatLabel: format.label,
    duration,
    setting,
    presenter,
    cta,
    adReferenceName,
    assetReferences,
    variants: Array.from({ length: variations }, (_, index) => {
      const hook = index === 0 && requestedHook ? requestedHook : VARIATION_HOOKS[index];
      const viralityScore = Math.round(clamp(baseScore + (index % 3) * 3 - Math.floor(index / 3) * 2, 0, 100));
      const script = `${hook}。${promise}。${format.proof}を短く見せる。最後に「${cta}」で締める。`;
      return {
        id: `${campaignId}-v${index + 1}`,
        name: `${format.label} ${String(index + 1).padStart(2, '0')}`,
        hook,
        duration,
        aspect: '9:16',
        viralityScore,
        script,
        brief: `${PLATFORM_LABELS[platform]}向け9:16・${duration}秒の${format.label}広告。商品は「${productName}」。訴求は「${promise}」。冒頭は「${hook}」。${assetDirection}${adReferenceName ? `広告リファレンス「${adReferenceName}」の構成・テンポ・ナレーションを参考にする。` : ''}${format.direction}として、${setting}で${presenter}が登場する。${format.proof}を画で証明し、「${cta}」で終える。1本の動画内で設定尺の範囲にカットを配置し、全カットを一括生成する。ネイティブ音声、リップシンク、常時読めるセーフゾーン字幕を使う。`,
      };
    }),
  };
};

export const removeMarketingCampaign = (marketing = {}, campaignId) => {
  const campaigns = marketing.campaigns ?? [];
  if (!campaigns.some((campaign) => campaign.id === campaignId)) throw new Error('削除する広告キャンペーンが見つかりません');
  const remaining = campaigns.filter((campaign) => campaign.id !== campaignId);
  return { ...marketing, campaigns: remaining, activeCampaignId: marketing.activeCampaignId === campaignId ? remaining[0]?.id ?? null : marketing.activeCampaignId };
};

export const startNewMarketingDraft = (marketing = {}) => ({
  ...marketing,
  draftActive: true,
  activeCampaignId: null,
  assets: { productImage: null, avatar: null, characterSheet: null },
});

const WORKFLOW_STAGES = [
  ['brief', '企画確認'],
  ['story', 'ストーリー'],
  ['characters', 'キャラクター確認'],
  ['storyboard', '絵コンテ確認'],
];

const newestFirst = (left, right) => Date.parse(right?.meta?.createdAt || 0) - Date.parse(left?.meta?.createdAt || 0);

export const findMarketingProject = (marketing = {}, projects = []) => {
  const campaigns = marketing.campaigns ?? [];
  const variants = campaigns.flatMap((campaign) => (campaign.variants ?? []).map((variant) => ({ campaign, variant })));
  const linked = projects.filter((project) => variants.some(({ campaign, variant }) =>
    project.meta?.marketingCampaignId === campaign.id && project.meta?.marketingVariantId === variant.id,
  )).sort(newestFirst)[0];
  if (linked) return linked;
  return projects.filter((project) => variants.some(({ campaign, variant }) =>
    project.meta?.aspect === '9:16' &&
    project.meta?.title === `${campaign.productName}｜${variant.name}` &&
    project.meta?.request === variant.brief,
  )).sort(newestFirst)[0] ?? null;
};

const stageStatus = (project, key) => {
  const status = project.approvals?.stages?.[key]?.status;
  if (status === 'approved') return 'done';
  if (status === 'running') return 'running';
  if (['rejected', 'failed'].includes(status)) return 'failed';
  if (status === 'blocked') return 'blocked';
  return 'current';
};

const stageDetail = (project, key, label) => {
  const noun = key === 'brief' ? '企画' : key === 'characters' ? 'キャラクター' : key === 'storyboard' ? '絵コンテ' : label;
  const phaseReady = project.phases?.find((phase) => phase.key === key)?.status === 'done';
  const status = project.approvals?.stages?.[key]?.status;
  if (status === 'approved') return `${noun}は承認済みです`;
  if (status === 'running') return `${noun}をAIが作成しています`;
  if (['rejected', 'failed'].includes(status)) return `${noun}の作り直しが必要です`;
  if (status === 'blocked') return '前のステップを完了すると開始できます';
  return phaseReady ? `${noun}の確認待ちです` : `${noun}をAI作成する必要があります`;
};

const projectAction = (project, key, label) => ({
  kind: 'project-review',
  label: `${key === 'brief' ? '企画' : key === 'characters' ? 'キャラクター' : key === 'storyboard' ? '絵コンテ' : label}を${project.phases?.find((phase) => phase.key === key)?.status === 'done' ? '確認する' : '作成する'}`,
  projectSlug: project.slug,
  stepKey: key,
});

export const buildMarketingWorkflow = ({ marketing = {}, project = null } = {}) => {
  const campaigns = marketing.draftActive ? [] : marketing.campaigns ?? [];
  const latestCampaign = campaigns[0] ?? null;
  const latestVariant = latestCampaign?.variants?.[0] ?? null;
  const avatar = marketing.assets?.avatar;
  const sheet = marketing.assets?.characterSheet;
  const productReady = Boolean(marketing.assets?.productImage || campaigns.length);
  const characterStatus = !avatar ? 'skipped'
    : sheet?.avatarAssetId === avatar.id && sheet?.status === 'ready' ? 'done'
      : ['queued', 'running'].includes(sheet?.status) ? 'running'
        : sheet?.status === 'failed' ? 'failed' : 'current';
  const steps = [
    {
      key: 'assets', label: '商品・素材', status: productReady ? 'done' : 'current',
      detail: productReady ? '商品情報または商品画像を登録済みです' : '商品情報と素材を追加してください',
      action: productReady ? null : { kind: 'scroll', label: '素材を追加する', target: 'marketing-campaign-form' },
    },
    {
      key: 'character', label: '出演者', status: characterStatus,
      detail: characterStatus === 'skipped' ? '人物を使わない広告ではスキップできます'
        : characterStatus === 'done' ? 'キャラクターシートは完成済みです'
          : characterStatus === 'running' ? 'キャラクターシートを生成中です'
            : characterStatus === 'failed' ? 'キャラクターシートの再生成が必要です' : 'アバターからキャラクターシートを作成してください',
      action: ['current', 'failed'].includes(characterStatus) ? { kind: 'scroll', label: '出演者を準備する', target: 'marketing-campaign-form' } : null,
    },
    {
      key: 'concept', label: '広告案', status: campaigns.length ? 'done' : 'blocked',
      detail: campaigns.length ? `${latestCampaign.variants?.length ?? 0}本の広告案があります` : '素材を設定して広告案を作成してください',
      action: campaigns.length ? null : { kind: 'scroll', label: '広告案を作る', target: 'marketing-campaign-form' },
    },
  ];

  if (!project) {
    steps.push({
      key: 'brief', label: '企画確認', status: campaigns.length ? 'current' : 'blocked',
      detail: campaigns.length ? '広告案を制作案件へ変換する必要があります' : '広告案を選ぶと開始できます',
      action: campaigns.length ? {
        kind: 'create-project', label: '最有力案を制作へ送る', campaignId: latestCampaign.id, variantId: latestVariant?.id,
      } : null,
    });
    for (const [key, label] of WORKFLOW_STAGES.slice(1)) steps.push({ key, label, status: 'blocked', detail: '前のステップを完了すると開始できます', action: null });
  } else {
    for (const [key, label] of WORKFLOW_STAGES) {
      const status = stageStatus(project, key);
      steps.push({ key, label, status, detail: stageDetail(project, key, label), action: ['done', 'blocked', 'running'].includes(status) ? null : projectAction(project, key, label) });
    }
  }

  const execution = project?.cinema?.executions?.[0];
  const generated = project?.generation === 'done' || execution?.status === 'succeeded';
  const activeExecution = ['quoting', 'queued', 'generating', 'rendering'].includes(execution?.status);
  const videoStatus = generated ? 'done' : activeExecution ? 'running' : execution?.status === 'failed' ? 'failed'
    : project && WORKFLOW_STAGES.every(([key]) => stageStatus(project, key) === 'done') ? 'current' : 'blocked';
  const videoDetail = generated ? '動画生成は完了済みです'
    : activeExecution ? `動画を処理中です（${execution.status}）`
      : execution?.status === 'needs-approval' ? '実測見積りの超過承認待ちです'
        : execution?.status === 'needs-credits' ? 'Higgsfieldの残高を確認してから未生成分を再開してください'
        : execution?.status === 'failed' ? '動画生成が失敗しています。ログを確認して再開してください'
          : videoStatus === 'current' ? '実測見積りを確認して動画生成を開始できます' : '4段階の制作確認後に開始できます';
  steps.push({
    key: 'video', label: '見積り・動画生成', status: execution?.status === 'needs-approval' ? 'current' : videoStatus, detail: videoDetail,
    action: project && !generated && !activeExecution ? { kind: 'project-generation', label: execution?.status === 'failed' ? '生成を再開する' : '見積り・生成を開く', projectSlug: project.slug } : null,
  });

  const delivered = Boolean(project?.assets?.out?.length);
  steps.push({
    key: 'edit', label: '編集・書き出し', status: delivered ? 'done' : generated ? 'current' : 'blocked',
    detail: delivered ? '完成動画を書き出し済みです' : generated ? '生成素材を編集して書き出してください' : '動画生成が完了すると編集できます',
    action: generated && !delivered ? { kind: 'project-editor', label: '編集を開く', projectSlug: project.slug } : null,
  });

  const current = steps.find((step) => !['done', 'skipped'].includes(step.status)) ?? steps.at(-1);
  return { projectSlug: project?.slug ?? null, current, steps };
};
