import { spawnSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import path from 'node:path';

const roots = ['platform', 'scripts', 'test', 'e2e', 'ui'];
const files = [];
const collect = async (directory) => {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('._')) continue;
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) await collect(target);
    else if (/\.(?:mjs|js)$/.test(entry.name)) files.push(target);
  }
};
for (const root of roots) await collect(root);
for (const file of files.sort()) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf-8' });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || result.stdout);
    process.exit(result.status || 1);
  }
}
const isGit = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { encoding: 'utf-8' }).status === 0;
const diff = isGit ? spawnSync('git', ['diff', '--check'], { encoding: 'utf-8' }) : { status: 0 };
if (diff.status !== 0) {
  process.stderr.write(diff.stdout || diff.stderr);
  process.exit(diff.status || 1);
}
console.log(`Syntax checks passed for ${files.length} JavaScript files. ${isGit ? 'Git whitespace check passed.' : 'No Git checkout; diff check is not applicable.'}`);
