import { stat } from 'node:fs/promises';
import path from 'node:path';

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif']);

export const providerMediaRole = (role) => ({
  image: 'image_references',
  video: 'video_references',
  audio: 'audio_references',
}[String(role ?? '')] ?? String(role || 'image_references'));

const storagePath = (root, storageKey) => {
  const key = String(storageKey ?? '');
  if (!key.startsWith('projects/')) return null;
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, key);
  return resolved.startsWith(`${resolvedRoot}${path.sep}`) ? resolved : null;
};

const previewUrl = (projectSlug, storageKey) => {
  const parts = String(storageKey ?? '').split('/');
  if (parts[0] !== 'projects' || parts[1] !== projectSlug || parts.length < 4) return null;
  const relative = parts.slice(2);
  if (!IMAGE_EXTENSIONS.has(path.extname(relative.at(-1)).toLowerCase())) return null;
  return `/files/${encodeURIComponent(projectSlug)}/${relative.map(encodeURIComponent).join('/')}`;
};

const registryEntryFor = (registry, file, info) => {
  const entry = registry?.entries?.[path.resolve(file)];
  if (!entry?.mediaId || Number(entry.size) !== Number(info.size) || Number(entry.mtimeMs) !== Number(info.mtimeMs)) return null;
  return entry;
};

export const inspectReferenceInputs = async ({ root, projectSlug, inputs = [], registry = {} }) => {
  const items = [];
  for (const input of inputs) {
    let local = null;
    for (const storageKey of input.storageKeys ?? []) {
      const file = storagePath(root, storageKey);
      if (!file) continue;
      const info = await stat(file).catch(() => null);
      if (info?.isFile() && info.size > 0) {
        local = { file, info, storageKey: String(storageKey) };
        break;
      }
    }
    const remoteElement = Boolean(String(input.higgsfieldElementId ?? '').trim());
    const uploaded = local ? registryEntryFor(registry, local.file, local.info) : null;
    const textOnly = !local && !remoteElement && input.required !== true && Boolean(String(input.canonicalDescription ?? '').trim());
    const ready = Boolean(local || remoteElement || textOnly);
    items.push({
      id: String(input.id ?? ''),
      kind: String(input.kind ?? 'reference'),
      label: String(input.label ?? input.name ?? input.id ?? 'reference'),
      required: input.required === true,
      ready,
      providerRole: providerMediaRole(input.role),
      sourceStatus: local ? 'local' : remoteElement ? 'remote' : textOnly ? 'text' : 'missing',
      deliveryStatus: uploaded ? 'uploaded' : remoteElement ? 'element' : local ? 'pending' : textOnly ? 'text' : 'missing',
      storageKey: local?.storageKey ?? String(input.storageKeys?.[0] ?? ''),
      previewUrl: local ? previewUrl(projectSlug, local.storageKey) : null,
      bytes: local?.info.size ?? 0,
      mediaId: uploaded?.mediaId ?? null,
      confirmedAt: uploaded?.confirmedAt ?? null,
    });
  }
  const required = items.filter((item) => item.required);
  return {
    summary: {
      ready: required.every((item) => item.ready),
      requiredReady: required.filter((item) => item.ready).length,
      requiredTotal: required.length,
      total: items.length,
    },
    items,
  };
};
