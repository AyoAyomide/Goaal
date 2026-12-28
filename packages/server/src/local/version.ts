import { readFileSync } from 'node:fs';
import { fromRoot } from './paths.ts';

// One source of truth for the version shown by the CLI and reported by the MCP server.
export const VERSION: string = JSON.parse(readFileSync(fromRoot('package.json'), 'utf8')).version;
