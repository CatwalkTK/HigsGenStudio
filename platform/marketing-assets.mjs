import { copyFile, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';

export const MARKETING_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
export const MARKETING_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
export const MARKETING_IMAGE_KINDS = new Set(['product', 'avatar']);
export const CHARACTER_SHEET_STYLES = {
  photorealistic: 'フォトリアルな実写人物。自然な肌質、現実的な布地と髪、均一なスタジオ照明',
  anime: '高品質なアニメキャラクター。クリーンな線画、セルシェーディング、設定資料向けの明瞭な形状',
  '3d': '洗練された3Dスタイライズド人物。自然な素材感、ソフトなグローバルイルミネーション',
};

const cleanText = (value) => String(value ?? '').trim();

export const normalizeMarketingImageUpload = ({ kind, fileName, contentType = '', size = 0 } = {}) => {
  const normalizedKind = cleanText(kind);
  if (!MARKETING_IMAGE_KINDS.has(normalizedKind)) throw new Error('アップロード種別が不正です');
  const normalizedName = path.basename(cleanText(fileName)).slice(0, 255);
  const extension = path.extname(normalizedName).toLowerCase();
  if (!normalizedName || !MARKETING_IMAGE_EXTENSIONS.has(extension)) throw new Error(`未対応の画像形式です: ${extension || '拡張子なし'}`);
  const normalizedSize = Number(size);
  if (!Number.isFinite(normalizedSize) || normalizedSize < 0) throw new Error('ファイルサイズが不正です');
  if (normalizedSize > MARKETING_IMAGE_MAX_BYTES) throw new Error('画像は20MB以下にしてください');
  return {
    kind: normalizedKind,
    fileName: normalizedName,
    extension,
    contentType: cleanText(contentType).toLowerCase() || 'application/octet-stream',
    size: normalizedSize,
  };
};

export const detectMarketingImageType = (buffer) => {
  if (!Buffer.isBuffer(buffer)) return null;
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return '.png';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return '.jpg';
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return '.webp';
  return null;
};

export const marketingImageTypesMatch = (extension, detected) => {
  const normalizedExtension = extension === '.jpeg' ? '.jpg' : extension;
  return normalizedExtension === detected;
};

export const materializeMarketingProductReference = async ({ campaign, marketingAssetsDir, projectDir } = {}) => {
  const configuredPath = cleanText(campaign?.assetReferences?.productImagePath);
  if (!configuredPath) return null;
  const marketingRoot = path.resolve(cleanText(marketingAssetsDir));
  const source = path.resolve(marketingRoot, configuredPath);
  if (!source.startsWith(`${marketingRoot}${path.sep}`)) throw new Error('商品画像参照がMarketing素材フォルダー外です');
  const extension = path.extname(source).toLowerCase();
  if (!MARKETING_IMAGE_EXTENSIONS.has(extension)) throw new Error('商品画像参照の形式が不正です');
  const info = await stat(source).catch(() => null);
  if (!info?.isFile() || info.size <= 0) throw new Error('キャンペーンの商品画像が見つかりません');
  const relative = `assets/character-references/product-reference${extension}`;
  const destination = path.resolve(cleanText(projectDir), relative);
  await mkdir(path.dirname(destination), { recursive: true });
  await copyFile(source, destination);
  return relative;
};

export const assertCharacterSheetPng = (buffer) => {
  if (detectMarketingImageType(buffer) !== '.png' || buffer.length < 24) throw new Error('キャラクターシートはPNGで保存してください');
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width < 1024 || height < 576 || Math.abs(width / height - 16 / 9) > 0.02) {
    throw new Error('キャラクターシートは1024×576以上の16:9で生成してください');
  }
  return { width, height };
};

export const assertStoryboardSheetPng = (buffer) => {
  if (detectMarketingImageType(buffer) !== '.png' || buffer.length < 24) throw new Error('絵コンテシートはPNGで保存してください');
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width < 1024 || height < 1024) throw new Error('絵コンテシートは1024px以上の画付きシートで生成してください');
  return { width, height };
};

export const buildCharacterSheetPrompt = ({
  avatarPath,
  outputPath,
  characterName = 'Marketing Avatar',
  description = '',
  style = 'photorealistic',
} = {}) => {
  if (!cleanText(avatarPath)) throw new Error('参照アバターが必要です');
  if (!cleanText(outputPath)) throw new Error('キャラクターシートの保存先が必要です');
  const normalizedStyle = CHARACTER_SHEET_STYLES[style] ? style : 'photorealistic';
  return `最初にview_imageで参照アバターを目視確認してください。その後、画像生成スキルを使い、gpt-image-2のbuilt-in image_genで参照画像をidentity-preserve編集してください。
参照アバター: ${avatarPath}
保存先: ${outputPath}
キャラクター名: ${cleanText(characterName) || 'Marketing Avatar'}
人物・衣装の追加指定: ${cleanText(description) || '参照画像の人物、髪型、体格、衣装、配色を忠実に維持する'}
スタイル: ${CHARACTER_SHEET_STYLES[normalizedStyle]}

2048×1152の16:9横長ラスタPNGを、同じ幅の縦3パネルで作成する。
- 左パネル: 頭部と顔を意図的に画面外にした、首の付け根から靴底までの正面衣装全身。直立、腕は自然に下ろす。
- 中央パネル: 後頭部、髪、背面衣装から靴底までの背面全身。左と同じ縮尺・直立姿勢。
- 右パネル: 顔全体、髪型、目、耳、顔周りの装飾が読める肩上3/4クローズアップ。
3パネルで同一人物・同一衣装・同一色・同一素材を維持する。シームレスな中間グレー背景、均一なソフト照明。文字、ロゴ、透かし、罫線、追加人物、追加ポーズ、小道具だけの別カットは禁止。
生成後に画像を目視し、本人性、3パネル順、16:9寸法を確認する。出力寸法が異なる場合は人物を歪めず、クロップまたは余白調整で正確な2048×1152 PNGにする。built-in出力を指定の保存先へコピーし、既存ファイルを上書きしない。Higgsfield generate_imageとSVGは使用しない。`;
};

export const createCharacterSheetJob = (input = {}, { id, now = new Date() } = {}) => {
  const avatar = input.avatar;
  if (!avatar?.id || !avatar?.path) throw new Error('キャラクターシートにはアップロード済みアバターが必要です');
  const jobId = cleanText(id) || `sheet-${Date.now().toString(36)}`;
  const outputPath = `character-sheets/${jobId}.png`;
  const characterName = cleanText(input.characterName) || 'Marketing Avatar';
  const description = cleanText(input.description);
  const style = CHARACTER_SHEET_STYLES[input.style] ? input.style : 'photorealistic';
  return {
    id: jobId,
    status: 'queued',
    avatarAssetId: avatar.id,
    characterName,
    description,
    style,
    outputPath,
    outputUrl: null,
    width: null,
    height: null,
    error: null,
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
    prompt: buildCharacterSheetPrompt({
      avatarPath: avatar.path,
      outputPath,
      characterName,
      description,
      style,
    }),
  };
};

export const characterSheetCodexInvocation = ({ root, avatarPath, prompt } = {}) => {
  const workingRoot = cleanText(root);
  const referenceImage = cleanText(avatarPath);
  const stdin = cleanText(prompt);
  if (!workingRoot || !referenceImage || !stdin) throw new Error('Codex Image2 workerの起動情報が不足しています');
  return {
    args: [
      'exec', '--ephemeral', '--skip-git-repo-check', '-C', workingRoot, '-s', 'workspace-write',
      '-i', referenceImage,
    ],
    stdin,
  };
};

export const storyboardSheetCodexInvocation = ({ root, referenceImages = [], prompt } = {}) => {
  const workingRoot = cleanText(root);
  const references = referenceImages.map(cleanText).filter(Boolean);
  const stdin = cleanText(prompt);
  if (!workingRoot || !stdin) throw new Error('絵コンテCodex Image2 workerの起動情報が不足しています');
  return {
    args: [
      'exec', '--ephemeral', '--skip-git-repo-check', '-C', workingRoot, '-s', 'workspace-write',
      ...references.flatMap((reference) => ['-i', reference]),
    ],
    stdin,
  };
};
