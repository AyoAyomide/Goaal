// What this person may do in the open workspace. The server says it in a header of every answer about goals, and the
// owner can change it at any time, so the page follows each answer. In Drafts, as a guest, and in Goaal on a computer,
// everything belongs to the person.
import { computed, reactive } from 'vue';
import { inDrafts, mayKeepCopy, person, whenAnswered } from '../local-api.ts';
import { copiesOf } from './session.ts';

export interface Place {
  id: string;
  // Empty for Drafts.
  name: string;
  // Someone can be in the Drafts of others too. Their own ones have the role owner.
  kind: 'drafts' | 'workspace';
  role: 'owner' | 'member';
  // Whose Drafts these are, when they are of someone else.
  owner?: string;
  read: boolean;
  write: boolean;
  // How many people are in it.
  people: number;
  // Null: this person may not read it.
  goals: number | null;
}

// The list as the server gave it last, for a start without a connection. It goes when the person signs out.
const LIST_KEY = person ? `${copiesOf(person.id)}places` : '';
export function knownPlaces(): Place[] {
  try {
    const found = LIST_KEY ? JSON.parse(localStorage.getItem(LIST_KEY) ?? '[]') as unknown : [];
    return Array.isArray(found) ? found as Place[] : [];
  } catch { return []; }
}
export function keepPlaces(list: Place[]): void {
  try { if (LIST_KEY && mayKeepCopy()) localStorage.setItem(LIST_KEY, JSON.stringify(list)); } catch { /* The list comes again with the next start. */ }
}

const known = knownPlaces().find(({ id }) => id === person?.workspace);
export const access = reactive({
  owner: inDrafts() || known?.role === 'owner',
  read: known?.read !== false,
  write: known?.write !== false,
  // The workspace does not exist, or this person is not in it anymore.
  gone: false,
  // The server does not know these Drafts, such as after the account began again: see places.ts.
  draftsGone: false,
});

// A whole save needs both: whoever saves sees what others changed.
export const canEdit = computed(() => access.read && access.write && !access.gone);
export const canOnlyLook = computed(() => access.read && !access.write && !access.gone);
export const canOnlyAdd = computed(() => !access.read && !access.gone);
// Only the owner can delete goals and folders, move goals out, and share a goal by code.
export const isOwner = computed(() => access.owner);

whenAnswered((text, code, ok) => {
  // An older server does not say it. There, everyone only has their own workspaces.
  if (text === null) { if (ok) Object.assign(access, { owner: true, read: true, write: true }); } else {
    const words = text.split(/\s+/);
    const owner = words.includes('owner');
    Object.assign(access, { owner, read: owner || words.includes('read'), write: owner || words.includes('write') });
  }
  if (code === 'no-read') access.read = false;
  if (code === 'no-write') access.write = false;
  if (code === 'no-workspace') access[inDrafts() ? 'draftsGone' : 'gone'] = true;
});
