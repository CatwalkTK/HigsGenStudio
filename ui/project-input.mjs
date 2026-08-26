export const normalizeRequestedCharacters = (value) => {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new Error('characters は配列で指定してください');
  if (value.length > 8) throw new Error('キャラクターは最大8人まで設定できます');
  const characters = value.map((item) => ({
    name: String(item?.name ?? '').trim(),
    role: String(item?.role ?? '').trim(),
    description: String(item?.description ?? '').trim(),
    referenceImagePath: String(item?.referenceImagePath ?? '').trim(),
    elementId: String(item?.elementId ?? '').trim(),
  })).filter((item) => item.name || item.role || item.description || item.referenceImagePath || item.elementId);
  if (characters.some((item) => !item.name)) throw new Error('設定するキャラクターには名前が必要です');
  if (characters.some((item) => item.name.length > 80 || item.role.length > 120 || item.description.length > 1000 || item.referenceImagePath.length > 500 || item.elementId.length > 200)) {
    throw new Error('キャラクター設定が長すぎます（名前80字・役割120字・人物像1000字・参照パス500字・Element ID 200字まで）');
  }
  const names = characters.map((item) => item.name.normalize('NFKC').toLocaleLowerCase('ja-JP'));
  if (new Set(names).size !== names.length) throw new Error('キャラクター名は重複できません');
  return characters;
};
