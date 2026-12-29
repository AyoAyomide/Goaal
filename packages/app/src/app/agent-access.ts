// Goals online: the access that AI agents and the goaal command have to them. They ask the server itself, with a key
// of their own: agents at /mcp, the command at /api/call.
// There is one key at a time, and the server only shows it when it is made.
import { reactive } from 'vue';
import { apiFetch, cloudUrl } from '../local-api.ts';

export const agentAccess = reactive({
  // Since when agents have access, or ''.
  since: '',
  // The key that was just made. Gone when the page reloads.
  key: '',
  loaded: false,
  busy: false,
  error: '',
});

export const agentAddress = `${cloudUrl}/mcp`;
export const claudeCommand = (key: string): string => `claude mcp add --scope user --transport http goaal ${agentAddress} --header "Authorization: Bearer ${key}"`;
// The command asks for the key itself, so that it is not in the history of the terminal.
export const loginCommand = `goaal auth login${cloudUrl === 'https://api.goaal.app' ? '' : ` --server ${cloudUrl}`}`;
export const agentSettings = (key: string): string => JSON.stringify({ mcpServers: { goaal: { type: 'http', url: agentAddress, headers: { Authorization: `Bearer ${key}` } } } }, null, 2);

async function ask<T>(method: string, done: (answer: T) => void): Promise<void> {
  if (agentAccess.busy) return;
  agentAccess.busy = true;
  agentAccess.error = '';
  try {
    const response = await apiFetch('/api/agents', { method, cache: 'no-store', signal: AbortSignal.timeout(15000) });
    const answer = await response.json().catch(() => ({})) as T & { error?: string };
    if (response.ok) done(answer);
    else agentAccess.error = answer.error || 'That did not work. Try again.';
  } catch {
    agentAccess.error = 'Could not reach Goaal. Check your connection, then try again.';
  } finally { agentAccess.busy = false; }
}

export const readAccess = (): Promise<void> => ask<{ since: string | null }>('GET', ({ since }) => { agentAccess.since = since ?? ''; agentAccess.loaded = true; });
export const makeAccess = (): Promise<void> => ask<{ token: string }>('POST', ({ token }) => { agentAccess.key = token; agentAccess.since = new Date().toISOString(); });
export const endAccess = (): Promise<void> => ask('DELETE', () => { agentAccess.key = ''; agentAccess.since = ''; });
