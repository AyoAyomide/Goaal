// The goal versions of Goaal 1.4 or older, which were files. See goal-versions.ts for how they are made now.
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { isSafeId } from '../shared/short-ids.ts';
import { errorCode } from './files.ts';
import { describe, openVersion } from './goal-versions.ts';
import type { VersionEntry } from './goal-versions.ts';
import type { NewVersion } from './sqlite/version-tables.ts';

export const VERSIONS_FOLDER = 'versions';

// The versions in a goal folder of Goaal 1.4 or older, oldest first: versions/<id>.json.gz, with a list in
// index.json. A damaged version is left out. Without a usable list, the file times stand in for the
// save times.
export async function readOldVersions(folder: string, goalId: string): Promise<{ versions: NewVersion[]; damaged: string[] }> {
  const path = join(folder, VERSIONS_FOLDER);
  const names = await readdir(path).catch(error => { if (errorCode(error) === 'ENOENT') return []; throw error; });
  const listed = await readFile(join(path, 'index.json'), 'utf8').then(text => JSON.parse(text) as VersionEntry[]).catch(() => null);
  const times = new Map(Array.isArray(listed) ? listed.map(entry => [entry?.id, entry?.savedAt]) : []);
  const versions: NewVersion[] = [];
  const damaged: string[] = [];
  for (const name of names) {
    const id = name.replace(/\.json\.gz$/, '');
    if (id === name || !isSafeId(id)) continue;
    try {
      const goal = await readFile(join(path, name));
      const savedAt = times.get(id) ?? (await stat(join(path, name))).mtime.toISOString();
      versions.push({ goalId, ...describe(id, savedAt, (await openVersion(goal)).tree), goal });
    } catch { damaged.push(join(path, name)); }
  }
  // The list has the newest first, also for versions saved in the same moment.
  const place = [...times.keys()];
  return { damaged, versions: versions.sort((a, b) => Date.parse(a.savedAt) - Date.parse(b.savedAt) || place.indexOf(b.id) - place.indexOf(a.id)) };
}
