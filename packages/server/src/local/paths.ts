import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The folder of the whole goaal package: the nearest one above this file with a package.json,
// other than those of the parts in packages/. Source runs from packages/server/src/local/, the npm
// package from build/server/src/local/, the .mcpb bundle from server/.
// The single-file binary unpacks its web app and data files to a cache folder and
// names it in GOAAL_BINARY_ROOT before loading this module (scripts/build-binary.ts).
function packageRoot(): string {
  let folder = dirname(fileURLToPath(import.meta.url));
  const isRoot = (): boolean => {
    const file = join(folder, 'package.json');
    return existsSync(file) && !JSON.parse(readFileSync(file, 'utf8')).name?.startsWith('@goaal/');
  };
  for (let depth = 0; depth < 5 && !isRoot(); depth++) folder = dirname(folder);
  return folder;
}
export const BINARY_ROOT = process.env.GOAAL_BINARY_ROOT || null;
export const PACKAGE_ROOT = BINARY_ROOT ?? packageRoot();

export const fromRoot = (...parts: string[]): string => join(PACKAGE_ROOT, ...parts);

// .ts when running the source, .js when running the compiled package.
export const SCRIPT_EXTENSION = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
