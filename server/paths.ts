import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The package folder. Source runs from server/; the npm package runs the compiled
// code from build/server/, one level deeper.
const here = dirname(fileURLToPath(import.meta.url));
export const PACKAGE_ROOT = existsSync(join(here, '..', 'package.json')) ? join(here, '..') : join(here, '..', '..');

export const fromRoot = (...parts: string[]): string => join(PACKAGE_ROOT, ...parts);

// .ts when running the source, .js when running the compiled package.
export const SCRIPT_EXTENSION = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
