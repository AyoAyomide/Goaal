// The people in the open workspace (GET /api/workspaces/:id/people): their names for tasks, rules and chats, and what the
// People window does (PeopleDialog.vue). Goaal on a computer has none. The people of a goal that is shared by
// code are in sharing.ts.
import { reactive, watch } from 'vue';
import { mayKeepCopy, person } from '../local-api.ts';
import { access } from './access.ts';
import { askPlaces, openPlace, places } from './places.ts';
import { names } from './people-names.ts';
import { copiesOf } from './session.ts';

export interface WorkspacePerson { id: string; name: string; role: 'owner' | 'member'; read: boolean; write: boolean; joinedAt: string }
export interface OpenInvite { id: string; read: boolean; write: boolean; createdAt: string; expiresAt: string }
interface Answer { me: string; people: WorkspacePerson[]; invites: OpenInvite[] }

export const team = reactive({ me: '', people: [] as WorkspacePerson[], invites: [] as OpenInvite[], loaded: false });

const path = (rest = ''): string => `/api/workspaces/${encodeURIComponent(person!.workspace)}${rest}`;

function show({ me, people, invites }: Answer): void {
  Object.assign(team, { me, people, invites: invites ?? [], loaded: true });
  names.me = me;
  names.byId = Object.fromEntries(people.map(({ id, name }) => [id, name]));
}

// Counts the changes made here, and the questions. An answer from before a change, or older than what shows, would bring
// back what was there before.
let changes = 0;
let asked = 0;
let shown = 0;

export async function readTeam(): Promise<void> {
  const [change, number] = [changes, ++asked];
  const answer = await askPlaces<Answer>(path('/people'));
  if (change !== changes || number < shown) return;
  shown = number;
  show(answer);
}
async function change<T>(rest: string, options: { method: string; body?: object }): Promise<T> {
  changes++;
  try { return await askPlaces<T>(path(rest), options); } finally { changes++; }
}

export async function changePerson(id: string, body: { read?: boolean; write?: boolean; name?: string }): Promise<void> {
  show(await change<Answer>(`/people/${encodeURIComponent(id)}`, { method: 'PUT', body }));
  if (id === team.me && body.name) keepName(body.name);
}
export async function removePerson(id: string): Promise<void> {
  await change(`/people/${encodeURIComponent(id)}`, { method: 'DELETE' });
  await readTeam();
}
export async function makeInvite(invite: { read: boolean; write: boolean; name: string }): Promise<{ id: string; code: string; expiresAt: string }> {
  const made = await change<{ id: string; code: string; expiresAt: string }>('/invites', { method: 'POST', body: invite });
  keepName(invite.name);
  await readTeam().catch(() => {});
  return made;
}
export async function endInvite(id: string): Promise<void> {
  await change(`/invites/${encodeURIComponent(id)}`, { method: 'DELETE' });
  await readTeam();
}

// How this person was called last in a workspace, to fill in the next form. It goes when they sign out.
const NAME_KEY = person ? `${copiesOf(person.id)}name` : '';
export function lastName(): string {
  try { return (NAME_KEY && localStorage.getItem(NAME_KEY)) || ''; } catch { return ''; }
}
export function keepName(name: string): void {
  try { if (NAME_KEY && mayKeepCopy()) localStorage.setItem(NAME_KEY, name); } catch { /* They type it again. */ }
}

// After the first sync.
export function followTeam(): void {
  if (!person) return;
  // Most people are alone in their Drafts.
  const isAlone = (): boolean => places.isDrafts && openPlace.value.people < 2;
  const read = (): void => { if (!isAlone() && !access.gone && !document.hidden) void readTeam().catch(() => {}); };
  watch(isAlone, read, { immediate: true });
  setInterval(read, 60_000);
}

