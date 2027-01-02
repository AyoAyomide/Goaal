// What the computers, apps and agents that this person connected may do in the open place (/api/workspaces/:id/connections):
// read, write or both. Without a limit they may do what the person may, and never more. Each place has its own limits, and
// a change counts from the next request. ConnectedComputers.vue shows them.
import { reactive } from 'vue';
import { person } from '../local-api.ts';
import { access } from './access.ts';
import { askPlaces } from './places.ts';

interface May { read: boolean; write: boolean }
type Answer = { connections: (May & { id: string })[] };

// The key that someone made for agents has no ID of its own: there is one.
export const AGENT_KEY = 'agents';

export const connections = reactive({
  // Which place these are about. A guest's page does not know that before it asks.
  place: person?.workspace ?? '',
  limits: {} as Record<string, May>,
  loaded: false,
  // The one that is being changed.
  busy: '',
  problem: '',
});

export function accessOf(id: string): May {
  const { read, write } = connections.limits[id] ?? { read: true, write: true };
  return { read: read && access.read, write: write && access.write };
}

const path = (rest = ''): string => `/api/workspaces/${encodeURIComponent(connections.place)}/connections${rest}`;
// An answer from before a change must not bring back what was there.
let changes = 0;
function show({ connections: list }: Answer): void {
  connections.limits = Object.fromEntries(list.map(({ id, read, write }) => [id, { read, write }]));
  connections.loaded = true;
}

export async function readConnections(): Promise<void> {
  const before = changes;
  connections.problem = '';
  try {
    connections.place ||= (await askPlaces<{ workspaces: { id: string }[] }>('/api/account')).workspaces[0]?.id ?? '';
    const answer = await askPlaces<Answer>(path());
    if (before === changes) show(answer);
  } catch (error) { connections.problem = (error as Error).message; }
}

export async function changeConnection(id: string, may: May): Promise<void> {
  if (connections.busy) return;
  Object.assign(connections, { busy: id, problem: '' });
  changes++;
  try { show(await askPlaces<Answer>(path(`/${encodeURIComponent(id)}`), { method: 'PUT', body: may })); } catch (error) {
    connections.problem = (error as Error).message;
  } finally { changes++; connections.busy = ''; }
}
