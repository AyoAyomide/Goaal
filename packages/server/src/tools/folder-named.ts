// Finds a folder by its ID or its exact name: people type the name, and someone who may only write can't look up an ID.
import RefusedError from '../errors/refusedError.ts';
import type { Folder } from '../shared/types.ts';

export function folderNamed(folders: Folder[] | undefined, wanted: string): Folder {
  if (!folders) throw new RefusedError(400, 'Drafts have no folders. Folders are for workspaces.', 'folder');
  const byId = folders.find(({ id }) => id === wanted);
  if (byId) return byId;
  const [found, ...more] = folders.filter(({ name }) => name === wanted);
  if (!found) throw new RefusedError(404, 'This folder does not exist (anymore).', 'folder');
  // Never the first of several: the goals would end up somewhere else than meant.
  if (more.length) throw new RefusedError(409, `Several folders have this name. Use an ID instead: ${[found, ...more].map(({ id }) => id).join(', ')}`, 'folder');
  return found;
}
