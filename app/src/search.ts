// Task search, shared by the app's search box, the CLI (goaal search) and the MCP server
// (search_tasks). Pure: it only reads the workspace it is given.
import { isShortId, matchesShortId } from './short-ids.ts';
import type { GoalNode, Workspace } from './types.ts';

export const SEARCH_LIMIT = 50;

// What matched, best first: the exact short ID, words in the title, words in the notes.
export type SearchMatch = 'id' | 'title' | 'notes';

export interface SearchResult {
  tabId: string;
  // The goal's title.
  goal: string;
  nodeId: string;
  shortId?: string;
  title: string;
  // Titles of the tasks above this one, from the top. The goal itself is left out.
  path: string[];
  completed: boolean;
  match: SearchMatch;
  // For a notes match: the line of the notes that matched, shortened.
  snippet?: string;
}

export interface SearchOptions {
  limit?: number;
  // Decides whether a task counts as done. Defaults to its completed flag.
  isDone?: (node: GoalNode) => boolean;
}

const RANK: Record<SearchMatch, number> = { id: 0, title: 1, notes: 2 };
const SNIPPET_LENGTH = 90;

// Lower case words of a query. Quotes are ignored.
export function searchWords(query: string): string[] {
  return query.toLowerCase().replace(/["']/g, ' ').split(/\s+/).filter(Boolean);
}

const hasAll = (text: string, words: string[]): boolean => words.every(word => text.includes(word));

// The first line of the notes holding a word, without Markdown list, checkbox and heading marks.
function snippetFor(notes: string, words: string[]): string | undefined {
  const lines = notes.split('\n').map(line => line.replace(/^\s*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+|#+\s+|>\s*)/, '').trim()).filter(Boolean);
  const line = lines.find(item => words.some(word => item.toLowerCase().includes(word)));
  if (!line) return undefined;
  if (line.length <= SNIPPET_LENGTH) return line;
  // Keep the first matching word in view.
  const at = Math.min(...words.map(word => line.toLowerCase().indexOf(word)).filter(index => index >= 0));
  const start = Math.max(0, Math.min(at - 30, line.length - SNIPPET_LENGTH));
  return `${start > 0 ? '…' : ''}${line.slice(start, start + SNIPPET_LENGTH).trim()}${start + SNIPPET_LENGTH < line.length ? '…' : ''}`;
}

// Finds tasks in every goal whose short ID, title or notes match the query, ignoring case.
// Every word of the query must appear (in the title, or in the title and notes together).
// Results are ranked by what matched, then kept in goal and map order.
export function searchTasks(workspace: Workspace | null | undefined, query: string, options: SearchOptions = {}): SearchResult[] {
  const words = searchWords(query);
  if (!words.length) return [];
  const wantedId = isShortId(query) ? query.trim().toLowerCase() : null;
  const isDone = options.isDone ?? ((node: GoalNode) => Boolean(node.completed));
  const found: SearchResult[] = [];
  for (const tab of workspace?.tabs || []) {
    const walk = (node: GoalNode | undefined, path: string[], depth: number): void => {
      if (!node || typeof node !== 'object' || depth > 200) return;
      const title = String(node.title ?? '');
      const notes = typeof node.notes === 'string' ? node.notes : '';
      const titleText = title.toLowerCase();
      let match: SearchMatch | null = null;
      if (wantedId && matchesShortId(node, wantedId)) match = 'id';
      else if (hasAll(titleText, words)) match = 'title';
      else if (notes && hasAll(`${titleText}\n${notes.toLowerCase()}`, words)) match = 'notes';
      if (match) {
        found.push({
          tabId: tab.id, goal: String(tab.tree?.title ?? ''), nodeId: node.id, shortId: node.shortId, title, path,
          completed: isDone(node), match,
          ...(match === 'notes' ? { snippet: snippetFor(notes, words) } : {}),
        });
      }
      const below = depth === 0 ? [] : [...path, title];
      for (const child of node.children || []) walk(child, below, depth + 1);
    };
    walk(tab.tree, [], 0);
  }
  // Array sort is stable, so goal and map order stay within each rank.
  found.sort((a, b) => RANK[a.match] - RANK[b.match]);
  return found.slice(0, Math.max(1, options.limit ?? SEARCH_LIMIT));
}
