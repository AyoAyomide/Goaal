// Goals online: the access that AI agents and the goaal command have to them. They ask the server itself, with a key
// of their own: agents at /mcp, the command at /api/call.
// There is one key at a time, and the server only shows it when it is made.
// Apps such as ChatGPT and Claude need no key: they ask for access themselves (connect-app.ts), and each has its own.
import { computed, reactive } from 'vue';
import { apiFetch, cloudUrl, person, signInUrl } from '../local-api.ts';
import { guest } from './guest.ts';

export interface ConnectedApp { id: string; /** What its access belongs to. An older server leaves it out. */ connection?: string; name: string; host: string; since: string; usedAt: string; /** The only place that it can use. An older server leaves it out. */ workspace?: string }

export const agentAccess = reactive({
  // Since when agents have access, or ''.
  since: '',
  // The key that was just made. Gone when the page reloads.
  key: '',
  apps: [] as ConnectedApp[],
  loaded: false,
  busy: false,
  error: '',
});

export const agentAddress = computed(() => guest.mcp || `${cloudUrl}/mcp`);
export const claudeCommand = (key: string): string => `claude mcp add --scope user --transport http goaal ${agentAddress.value} --header "Authorization: Bearer ${key}"`;
// Someone who signed in needs no key: the command opens the browser, where they approve it (connect-computer.ts).
// For a guest it asks for the key itself, so that it is not in the history of the terminal. Without a sign-in service it
// always does that, and a goaal from before sign-in doesn't know --key.
export const loginCommand = `goaal auth login${signInUrl && !person ? ' --key' : ''}${cloudUrl === 'https://api.goaal.app' ? '' : ` --server ${cloudUrl}`}`;
export const agentSettings = (key: string): string => JSON.stringify({ mcpServers: { goaal: { type: 'http', url: agentAddress.value, headers: { Authorization: `Bearer ${key}` } } } }, null, 2);

async function ask<T>(method: string, done: (answer: T) => void, path = '/api/agents'): Promise<void> {
  if (agentAccess.busy) return;
  agentAccess.busy = true;
  agentAccess.error = '';
  try {
    const response = await apiFetch(path, { method, cache: 'no-store', signal: AbortSignal.timeout(15000) });
    const answer = await response.json().catch(() => ({})) as T & { error?: string };
    if (response.ok) done(answer);
    else agentAccess.error = answer.error || 'That did not work. Try again.';
  } catch {
    agentAccess.error = 'Could not reach Goaal. Check your connection, then try again.';
  } finally { agentAccess.busy = false; }
}

export async function readAccess(): Promise<void> {
  await ask<{ since: string | null }>('GET', ({ since }) => { agentAccess.since = since ?? ''; agentAccess.loaded = true; });
  if (guest.mcp && !agentAccess.error) await ask<{ apps: ConnectedApp[] }>('GET', ({ apps }) => { agentAccess.apps = apps; }, '/api/apps');
}
export const makeAccess = (): Promise<void> => ask<{ token: string }>('POST', ({ token }) => { agentAccess.key = token; agentAccess.since = new Date().toISOString(); });
export const endAccess = (): Promise<void> => ask('DELETE', () => { agentAccess.key = ''; agentAccess.since = ''; });
// Without an app: all of them.
export const removeApps = (app?: ConnectedApp): Promise<void> =>
  ask('DELETE', () => { agentAccess.apps = app ? agentAccess.apps.filter(({ id }) => id !== app.id) : []; }, app ? `/api/apps/${encodeURIComponent(app.id)}` : '/api/apps');
