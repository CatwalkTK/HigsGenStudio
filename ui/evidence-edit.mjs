import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { applyEvidenceEditPlan, buildEvidenceEditPlan, timelineDigest } from '../platform/evidence-edit.mjs';

const fail = (statusCode, message) => { throw Object.assign(new Error(message), { statusCode }); };
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = (value) => value ? timelineDigest(value) : null;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export const createEvidenceEditService = ({ projectsDir, analyses, validateTimeline, isBusy = () => false }) => {
  const queues = new Map();
  const exclusive = async (slug, operation) => {
    const previous = queues.get(slug) || Promise.resolve();
    const current = previous.catch(() => {}).then(operation);
    queues.set(slug, current);
    try { return await current; }
    finally { if (queues.get(slug) === current) queues.delete(slug); }
  };
  const rootFor = async (slug) => {
    if (typeof slug !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) fail(404, 'プロジェクトが見つかりません');
    const projects = await realpath(projectsDir);
    const root = path.join(projects, slug);
    if (await realpath(root) !== root || !(await lstat(root)).isDirectory()) fail(422, 'プロジェクトのパスが不正です');
    return root;
  };
  const fileInfo = async (file) => {
    const info = await lstat(file).catch((error) => { if (error.code === 'ENOENT') return null; throw error; });
    if (info && (info.isSymbolicLink() || !info.isFile() || info.size > 2 * 1024 * 1024)) fail(422, '保存ファイルの形式・サイズ・パスが不正です');
    return info;
  };
  const read = async (file) => {
    if (!await fileInfo(file)) return null;
    try { return JSON.parse(await readFile(file, 'utf8')); }
    catch (error) { if (error instanceof SyntaxError) fail(422, '保存済み JSON が壊れています'); throw error; }
  };
  const directory = async (root, create = false) => {
    let dir = root;
    for (const part of ['_ui', 'edit-plans']) {
      dir = path.join(dir, part);
      if (create) await mkdir(dir).catch((error) => { if (error.code !== 'EEXIST') throw error; });
      const info = await lstat(dir);
      if (info.isSymbolicLink() || !info.isDirectory() || await realpath(dir) !== dir) fail(422, '編集案の保存先に symlink は使用できません');
    }
    return dir;
  };
  const write = async (file, value) => {
    await fileInfo(file);
    const serialized = `${JSON.stringify(value, null, 2)}\n`;
    if (Buffer.byteLength(serialized) > 2 * 1024 * 1024) fail(422, '保存データがサイズ上限を超えています');
    const temporary = path.join(path.dirname(file), `.edit-${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, serialized, { flag: 'wx' });
      await fileInfo(file);
      await rename(temporary, file);
    } finally { await rm(temporary, { force: true }).catch(() => {}); }
  };
  const baseline = (current, expected = {}) => {
    if (expected.baseRevision !== undefined && (!Number.isSafeInteger(expected.baseRevision) || expected.baseRevision < 0)) fail(422, 'baseRevision は 0 以上の整数が必要です');
    if (expected.baseDigest !== undefined && (typeof expected.baseDigest !== 'string' || !/^[a-f0-9]{64}$/.test(expected.baseDigest))) fail(422, 'baseDigest が不正です');
    if ((expected.baseRevision !== undefined && expected.baseRevision !== Number(current?.revision ?? 0)) ||
        (expected.baseDigest !== undefined && expected.baseDigest !== digest(current))) fail(409, 'タイムラインが更新されています。最新状態を読み直してください');
  };
  const idle = (slug, allowBusy) => { if (!allowBusy && isBusy(slug)) fail(409, 'AI 処理の終了後にタイムラインを編集してください'); };
  const prepared = (slug, previous, next) => {
    if (!validateTimeline(next)) fail(422, 'timeline が不正です');
    return { ...next, project: slug, revision: Number(previous?.revision ?? 0) + 1,
      duration: Math.round(next.scenes.reduce((sum, scene) => sum + scene.duration, 0) * 1000) / 1000, updatedAt: new Date().toISOString() };
  };
  const commit = async (root, previous, timeline) => {
    const file = path.join(root, 'timeline.json');
    if (digest(await read(file)) !== digest(previous)) fail(409, '保存直前にタイムラインが変更されました');
    await write(file, timeline);
    return { timeline, previousTimeline: previous, timelineDigest: digest(timeline) };
  };
  const updateTimeline = (slug, transform, options = {}) => exclusive(slug, async () => {
    idle(slug, options.allowBusy);
    const root = await rootFor(slug);
    const previous = await read(path.join(root, 'timeline.json'));
    baseline(previous, options);
    const next = prepared(slug, previous, await transform(structuredClone(previous)));
    return commit(root, previous, next);
  });
  const create = (slug, input) => exclusive(slug, async () => {
    if (!object(input) || Object.keys(input).some((key) => !['mode', 'baseRevision', 'baseDigest'].includes(key))) fail(422, '編集案の作成条件が不正です');
    if (!Number.isSafeInteger(input.baseRevision) || input.baseRevision < 0) fail(422, 'baseRevision が必要です');
    idle(slug);
    const root = await rootFor(slug);
    const timeline = await read(path.join(root, 'timeline.json'));
    baseline(timeline, input);
    const plan = buildEvidenceEditPlan({ timeline, analyses: await analyses(slug), mode: input.mode, id: randomUUID() });
    if (digest(await read(path.join(root, 'timeline.json'))) !== digest(timeline)) fail(409, '編集案作成中にタイムラインが変更されました');
    const dir = await directory(root, true);
    await write(path.join(dir, `${plan.id}.json`), plan);
    return { plan };
  });
  const apply = (slug, id, input) => exclusive(slug, async () => {
    if (!uuid.test(id) || !object(input) || Object.keys(input).some((key) => key !== 'selectedChangeIds')) fail(422, '編集案の適用条件が不正です');
    idle(slug);
    const root = await rootFor(slug);
    const dir = await directory(root).catch((error) => { if (error.code === 'ENOENT') fail(404, '編集案が見つかりません'); throw error; });
    const file = path.join(dir, `${id}.json`);
    const plan = await read(file);
    if (!plan || plan.id !== id) fail(404, '編集案が見つかりません');
    const previous = await read(path.join(root, 'timeline.json'));
    if (plan.application?.status === 'applied' || (plan.application && digest(previous) === plan.application.afterDigest)) fail(409, 'この編集案は適用済みです');
    baseline(previous, { baseRevision: plan.baseRevision, baseDigest: plan.baseDigest });
    // Rebuild from server-side, freshness-checked analyses. Clients cannot supply
    // a replacement plan, and replaced sources cannot reuse the old evidence.
    const fresh = buildEvidenceEditPlan({ timeline: previous, analyses: await analyses(slug), mode: plan.mode, id: plan.id, createdAt: plan.createdAt });
    const selected = input.selectedChangeIds;
    const transformed = applyEvidenceEditPlan({ timeline: previous, plan, selectedChangeIds: selected });
    for (const changeId of selected) {
      const old = plan.changes.find((change) => change.id === changeId);
      const current = fresh.changes.find((change) => change.id === changeId);
      if (!current || JSON.stringify(old) !== JSON.stringify(current)) fail(409, '編集案の解析根拠または素材が変更されています。編集案を作り直してください');
    }
    const timeline = prepared(slug, previous, transformed);
    // A durable intent precedes the timeline rename. If the last receipt write
    // fails, the afterDigest still identifies an already committed application.
    const intent = { ...plan, application: { status: 'pending', beforeDigest: digest(previous), afterDigest: digest(timeline), selectedChangeIds: selected } };
    await write(file, intent);
    const result = await commit(root, previous, timeline);
    await write(file, { ...intent, application: { ...intent.application, status: 'applied', appliedAt: timeline.updatedAt } }).catch(() => {});
    return result;
  });
  return { create, apply, updateTimeline, exclusive };
};
