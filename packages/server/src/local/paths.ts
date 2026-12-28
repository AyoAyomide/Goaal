import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The folder of the whole goaal package: the nearest one above this file with a package.json,
// other than those of the parts in packages/. Source runs from packages/server/src/local/, the
// compiled server from build/server/src/local/.
function packageRoot(): string {
  let folder = dirname(fileURLToPath(import.meta.url));
  const isRoot = (): boolean => {
    const file = join(folder, 'package.json');
    return existsSync(file) && !JSON.parse(readFileSync(file, 'utf8')).name?.startsWith('@goaal/');
  };
  for (let depth = 0; depth < 5 && !isRoot(); depth++) folder = dirname(folder);
  return folder;
}
export const PACKAGE_ROOT = packageRoot();

export const fromRoot = (...parts: string[]): string => join(PACKAGE_ROOT, ...parts);

// .ts when running the source, .js when running the compiled package.
export const SCRIPT_EXTENSION = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
