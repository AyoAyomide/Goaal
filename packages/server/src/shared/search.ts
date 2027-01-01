// Task search, shared by the app's search box, the CLI (goaal search) and the MCP server
// (search_tasks). Pure: it only reads the workspace it is given.
import { isPlaybook } from './playbooks.ts';
import { isShortId, shortIdMatch } from './short-ids.ts';
import { isAssignedTo, parsePerson, samePerson } from './task-people.ts';
import type { TaskState } from './task-state.ts';
import type { GoalNode, Workspace } from './types.ts';

export const SEARCH_LIMIT = 50;

// What matched, best first: the exact short ID, words in the title, only who it is assigned to or
// its state, words in the notes.
export type SearchMatch = 'id' | 'title' | 'assignee' | 'state' | 'notes';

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
  state: TaskState;
  match: SearchMatch;
  // Who the task is for, as task-people.ts writes it.
  assignee?: string;
  // For a notes match: the line of the notes that matched, shortened.
  snippet?: string;
}

export interface SearchOptions {
  limit?: number;
  // Only tasks assigned to this person or agent. Then the query may be empty.
  assignee?: string;
  // Only tasks in this state. Then the query may be empty.
  state?: TaskState;
  // The state of a task. Defaults to its completed flag.
  stateOf?: (node: GoalNode) => TaskState;
}

const RANK: Record<SearchMatch, number> = { id: 0, title: 1, assignee: 2, state: 2, notes: 3 };
const SNIPPET_LENGTH = 90;

// Lower case words of a query. Quotes are ignored.
export function searchWords(query: string): string[] {
  return query.toLowerCase().replace(/["']/g, ' ').split(/\s+/).filter(Boolean);
}

const hasAll = (text: string, words: string[]): boolean => words.every(word => text.includes(word));

// Whether "@max" (or its start) names the assignee: a word of the name, or an agent's provider.
function namesAssignee(node: GoalNode, word: string): boolean {
  const person = word.startsWith('@') && word.length > 1 ? parsePerson(node.assignee) : null;
  if (!person) return false;
  return [...person.name.toLowerCase().split(' '), person.provider ?? ''].some(part => part.startsWith(word.slice(1)));
}

// "is:review" names a state. "is:done" is what the app calls complete.
function namedState(word: string): TaskState | null {
  const name = /^is:(open|review|complete|done)$/.exec(word)?.[1];
  return name === 'done' ? 'complete' : name as TaskState | undefined ?? null;
}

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
// A word such as @max also matches tasks assigned to max, and is:review keeps only tasks in Review.
// Results are ranked by what matched, then kept in goal and map order.
export function searchTasks(workspace: Workspace | null | undefined, query: string, options: SearchOptions = {}): SearchResult[] {
  const all = searchWords(query);
  const words = all.filter(word => !namedState(word));
  const wantedStates = [...all.flatMap(word => namedState(word) ?? []), ...(options.state ? [options.state] : [])];
  if (!words.length && !options.assignee && !wantedStates.length) return [];
  const wanted = parsePerson(options.assignee);
  // An agent also finds the tasks that it may claim under its handle from before.
  const isWanted = (assignee: string | undefined): boolean => samePerson(assignee, options.assignee)
    || (wanted?.kind === 'agent' && !wanted.memberId && isAssignedTo(assignee, { provider: wanted.provider!, name: wanted.name }));
  const wantedId = isShortId(query) ? query.trim().toLowerCase() : null;
  const stateOf = options.stateOf ?? ((node: GoalNode): TaskState => node.completed ? 'complete' : 'open');
  const found: SearchResult[] = [];
  for (const tab of workspace?.tabs || []) {
    if (isPlaybook(tab.tree)) continue;
    const walk = (node: GoalNode | undefined, path: string[], depth: number): void => {
      if (!node || typeof node !== 'object' || depth > 200) return;
      const title = String(node.title ?? '');
      const notes = typeof node.notes === 'string' ? node.notes : '';
      const titleText = title.toLowerCase();
      let match: SearchMatch | null = null;
      const text = words.filter(word => !namesAssignee(node, word));
      if (options.assignee && !isWanted(node.assignee)) match = null;
      else if (!text.length) match = words.length || options.assignee ? 'assignee' : 'state';
      else if (wantedId && shortIdMatch(node, wantedId)) match = 'id';
      else if (hasAll(titleText, text)) match = 'title';
      else if (notes && hasAll(`${titleText}\n${notes.toLowerCase()}`, text)) match = 'notes';
      const state = match ? stateOf(node) : 'open';
      if (match && wantedStates.every(wanted => wanted === state)) {
        found.push({
          tabId: tab.id, goal: String(tab.tree?.title ?? ''), nodeId: node.id, shortId: node.shortId, title, path,
          completed: state === 'complete', state, match, ...(node.assignee ? { assignee: node.assignee } : {}),
          ...(match === 'notes' ? { snippet: snippetFor(notes, text) } : {}),
        });
      }
      const below = depth === 0 ? [] : [...path, title];
      for (const child of node.children || []) walk(child, below, depth + 1);
    };
    walk(tab.tree, [], 0);
  }
  // A task that has the ID now goes before one that had it earlier.
  const rank = (item: SearchResult): number => RANK[item.match] + (item.match === 'id' && item.shortId !== wantedId ? 0.5 : 0);
  // Array sort is stable, so goal and map order stay within each rank.
  found.sort((a, b) => rank(a) - rank(b));
  return found.slice(0, Math.max(1, options.limit ?? SEARCH_LIMIT));
}
