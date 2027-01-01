// Folders of goals in a workspace. A goal is in one folder at most, and a folder is never in another one.
// `Workspace.folders` is missing where there can be none: in Drafts, and in what an older Goaal sends.
// Which folder a goal is in is next to its tree and not in it, because a shared goal goes to others with its whole tree.
import { isPlaybookTab } from './playbooks.ts';
import { isSafeId } from './short-ids.ts';
import type { Folder, Tab, Workspace } from './types.ts';

export const MAX_FOLDER_NAME = 200;

export function validFolders(value: unknown): value is Folder[] {
  if (!Array.isArray(value)) return false;
  const ids = new Set(value.map((folder: Partial<Folder> | null) => folder?.id));
  return ids.size === value.length && value.every((folder: Partial<Folder> | null) =>
    isSafeId(folder?.id) && typeof folder!.name === 'string' && folder!.name.trim() !== '' && folder!.name.length <= MAX_FOLDER_NAME);
}

function putIn(tab: Tab, folderId: string | undefined): void {
  delete tab.folderId;
  if (folderId !== undefined) tab.folderId = folderId;
}

// For goals from an older Goaal, which does not know folders: they stay as they are saved.
export function keepFolders(workspace: Workspace, saved: Workspace | null): void {
  if (workspace.folders) return;
  const places = new Map(saved?.tabs.map(tab => [tab.id, tab.folderId]));
  for (const tab of workspace.tabs) putIn(tab, places.get(tab.id));
  if (saved?.folders) workspace.folders = structuredClone(saved.folders);
}

// A goal whose folder is gone is in no folder. So when someone deletes a folder while someone else puts a goal in it,
// that goal stays. A playbook is never in a folder: nobody would see it there, and it would go with the folder.
export function settleFolders(workspace: Workspace): void {
  const ids = new Set(workspace.folders?.map(folder => folder.id));
  for (const tab of workspace.tabs) putIn(tab, tab.folderId !== undefined && ids.has(tab.folderId) && !isPlaybookTab(tab) ? tab.folderId : undefined);
}

// The goals that someone sees in a folder, and that are deleted with it.
export const goalsIn = <T extends Tab>(tabs: T[], id: string): T[] => tabs.filter(tab => tab.folderId === id && !isPlaybookTab(tab));

// Deletes a folder with the goals in it.
export function deleteFolder(workspace: Workspace, id: string): void {
  const gone = new Set(goalsIn(workspace.tabs, id));
  workspace.folders = workspace.folders?.filter(folder => folder.id !== id);
  workspace.tabs = workspace.tabs.filter(tab => !gone.has(tab));
  settleFolders(workspace);
}
