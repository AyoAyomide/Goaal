// Tells the Goaal server that a share changed, so that it does not have to keep asking. The codes are its own: each is
// random, and stands for one share of one of its users. Nothing else is sent.
import type { Env } from '../types/_interface.ts';

export const tellsServer = (env: Env): boolean => Boolean(env.SERVER || env.SERVER_URL);

// False: it did not arrive. `goals`: others saved these. `members`: people joined, left, or came online.
export async function tellServer(env: Env, said: { goals?: string[]; members?: string[] }): Promise<boolean> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (env.SERVER_SECRET) headers['X-Goaal-Relay-Secret'] = env.SERVER_SECRET;
  const init = { method: 'POST', headers, body: JSON.stringify(said) };
  try {
    const response = await (env.SERVER ? env.SERVER.fetch('https://goaal-server/api/shares/changed', init) : fetch(`${env.SERVER_URL!.replace(/\/$/, '')}/api/shares/changed`, init));
    await response.body?.cancel();
    if (!response.ok) console.error(`The server did not take news: ${response.status}`);
    return response.ok;
  } catch (error) { console.error('Could not reach the server:', (error as Error).name); return false; }
}
