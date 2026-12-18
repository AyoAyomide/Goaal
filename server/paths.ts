import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The package folder. Source runs from server/; the npm package runs the compiled
// code from build/server/, one level deeper.
// The single-file binary unpacks its web app and data files to a cache folder and
// names it in GOAAL_BINARY_ROOT before loading this module (scripts/binary-entry).
const here = dirname(fileURLToPath(import.meta.url));
export const BINARY_ROOT = process.env.GOAAL_BINARY_ROOT || null;
export const PACKAGE_ROOT = BINARY_ROOT
  ?? (existsSync(join(here, '..', 'package.json')) ? join(here, '..') : join(here, '..', '..'));

export const fromRoot = (...parts: string[]): string => join(PACKAGE_ROOT, ...parts);

// .ts when running the source, .js when running the compiled package.
export const SCRIPT_EXTENSION = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
