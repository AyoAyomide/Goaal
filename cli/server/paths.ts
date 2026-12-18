import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The package folder: the nearest folder above this file with a package.json. Source runs
// from cli/server/, the npm package from build/cli/server/, the .mcpb bundle from server/.
// The single-file binary unpacks its web app and data files to a cache folder and
// names it in GOAAL_BINARY_ROOT before loading this module (cli/scripts/build-binary.mjs).
function packageRoot(): string {
  let folder = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 4 && !existsSync(join(folder, 'package.json')); depth++) folder = dirname(folder);
  return folder;
}
export const BINARY_ROOT = process.env.GOAAL_BINARY_ROOT || null;
export const PACKAGE_ROOT = BINARY_ROOT ?? packageRoot();

export const fromRoot = (...parts: string[]): string => join(PACKAGE_ROOT, ...parts);

// .ts when running the source, .js when running the compiled package.
export const SCRIPT_EXTENSION = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
