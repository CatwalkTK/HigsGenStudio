import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildResolveEditPackage } from '../platform/resolve-edit.mjs';

// Each export is an immutable snapshot. It never connects to Resolve or changes the timeline.
export const exportResolvePackage = async ({ projectDir, projectName, timeline }) => {
  const { manifest, report } = await buildResolveEditPackage({ projectDir, projectName, timeline });
  const root = await realpath(projectDir);
  const parent = path.join(root, '_ui', 'resolve');
  for (const directory of [path.join(root, '_ui'), parent]) {
    await mkdir(directory, { recursive: true });
    if (!(await realpath(directory)).startsWith(`${root}${path.sep}`)) {
      throw Object.assign(new Error('Resolve書き出し先がプロジェクト外です'), { statusCode: 422 });
    }
  }
  const id = randomUUID();
  const relative = `_ui/resolve/${id}`;
  const directory = path.join(root, relative);
  const importer = await readFile(new URL('../scripts/resolve-import.py', import.meta.url), 'utf8');
  await mkdir(directory);
  await writeFile(path.join(directory, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
  await writeFile(path.join(directory, 'review.md'), report, { flag: 'wx' });
  await writeFile(path.join(directory, 'resolve-import.py'), importer, { flag: 'wx' });
  return {
    id, manifest, report,
    files: { manifest: `${relative}/manifest.json`, review: `${relative}/review.md`, importer: `${relative}/resolve-import.py` },
    verification: { package: 'checked', resolve: 'not-run', render: 'not-run' },
  };
};
