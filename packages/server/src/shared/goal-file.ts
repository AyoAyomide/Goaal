// A file with one goal, and how it differs from a backup of the whole workspace. The web app and the tools use both.
import { isStoredFile } from './attachments.ts';
import type { GoalNode } from './types.ts';

// missingImages: the names of stored files that could not be read (or exceeded export size), and so are not in the file.
export type GoalFile = GoalNode & { version: number; exportedAt: string; missingImages?: string[] };
export type OpenedFile = { kind: 'workspace'; workspace: Record<string, unknown> & { tabs: unknown[] } } | { kind: 'goal'; tree: unknown };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

// Takes a copy of the goal with its files inline, and changes it. A file that is still only a record could not
// be read. It is left out: another Goaal refuses to save goals with a file that it does not have.
// The fields of the goal are at the top, because older versions of Goaal can import that too.
export function goalFile(tree: GoalNode): GoalFile {
  const missingImages: string[] = [];
  const walk = (node: GoalNode): void => {
    if (node.attachments?.some(isStoredFile)) {
      missingImages.push(...node.attachments.filter(isStoredFile).map(file => file.name));
      node.attachments = node.attachments.filter(attachment => !isStoredFile(attachment));
    }
    (node.children || []).forEach(walk);
  };
  walk(tree);
  return { version: 2, exportedAt: new Date().toISOString(), ...(missingImages.length ? { missingImages } : {}), ...tree };
}

// Also reads a goal.json file from a deleted goal folder or an older Goaal, which has the goal in `tree`.
// Null when it is neither. What is inside is not checked yet.
export function openGoalFile(data: unknown): OpenedFile | null {
  const found = isRecord(data) ? data.workspace || data : null;
  if (!isRecord(found)) return null;
  if (Array.isArray(found.tabs)) return found.tabs.length ? { kind: 'workspace', workspace: { ...found, tabs: found.tabs } } : null;
  if (found.tree) return { kind: 'goal', tree: found.tree };
  return found.title ? { kind: 'goal', tree: found } : null;
}
