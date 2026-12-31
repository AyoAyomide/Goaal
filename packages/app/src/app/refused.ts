// Changes that someone made in a workspace, and that the server does not take anymore: their access changed before the
// changes were saved. They stay in this browser until the person downloads or drops them (RefusedDialog.vue), also when
// the page opens another workspace. They go when the person signs out.
import { reactive } from 'vue';
import { person } from '../local-api.ts';
import type { Workspace } from '../../../server/src/shared/types.ts';
import { knownPlaces } from './access.ts';
import { copiesOf } from './session.ts';

export type RefusedReason = 'no-write' | 'no-read' | 'no-workspace';
export interface Refused {
  // The workspace where they were made.
  id: string;
  name: string;
  reason: RefusedReason;
  // Only the goals that were changed. None: something was only moved or deleted.
  goals: Workspace;
}

const KEY = person ? `${copiesOf(person.id)}refused` : '';

function stored(): Refused[] {
  try {
    const found = KEY ? JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown : [];
    return Array.isArray(found) ? found as Refused[] : [];
  } catch { return []; }
}

export const refused = reactive({ list: stored(), isStored: true });

function write(): void {
  if (!KEY) return;
  try {
    if (refused.list.length) localStorage.setItem(KEY, JSON.stringify(refused.list));
    else localStorage.removeItem(KEY);
    refused.isStored = true;
  } catch { refused.isStored = false; }
}

if (KEY) addEventListener('storage', event => { if (event.key === KEY) refused.list = stored(); });

export function keepRefused(goals: Workspace, reason: RefusedReason, id = person?.workspace ?? ''): void {
  const before = refused.list.find(item => item.id === id);
  // Two tabs can have the same changes. The newest of each goal stays.
  const tabs = [...(before?.goals.tabs ?? []).filter(tab => !goals.tabs.some(newer => newer.id === tab.id)), ...goals.tabs];
  const name = knownPlaces().find(place => place.id === id)?.name ?? before?.name ?? '';
  refused.list = [...refused.list.filter(item => item !== before), { id, name, reason, goals: { ...goals, tabs } }];
  write();
}

export function dropRefused({ id }: Pick<Refused, 'id'>): void {
  refused.list = refused.list.filter(item => item.id !== id);
  write();
}
