// Per-computer Goaal settings, in settings.json in the data folder:
//   open        which web app `goaal start` opens: the hosted site or this computer's copy
//   hostedUrl   the hosted site's address (the default can be changed for self-hosting)
//   name        default name for joined goals without a custom profile (encrypted on
//               the relay). Not set by default: then the host sees only a member ID.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cleanName } from './share-crypto.ts';

// The hosted web app. It holds no data: it talks to the goaal app on each user's computer.
// To serve it from your own domain, change this (and the site's deploy workflow), or set
// GOAAL_HOSTED_URL / `goaal config set hosted-url`.
export const DEFAULT_HOSTED_URL = 'https://goaal.app/';
// Bump when the local API changes in a way the hosted app must know about. The hosted
// app asks users to update goaal when their computer's version is older than it needs.
// 2: share codes ({ action: 'join', code }), member lists and removal in /api/shares.
// 3 (Goaal 2.0): gl_ task IDs. An older Goaal would number every task again when the hosted app saves.
export const API_VERSION = 3;

export type OpenPreference = 'local' | 'hosted';
export interface Settings { open: OpenPreference; hostedUrl: string; name?: string }

export function validHostedUrl(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(`Not a valid address: ${value}`); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.hostname.endsWith('.localhost');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw new Error('The hosted address must use https:// (http:// only for localhost).');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  url.hash = ''; url.search = '';
  return url.href;
}

export function createSettings(directory: string) {
  const file = join(directory, 'settings.json');
  async function stored(): Promise<Partial<Settings>> {
    try { return JSON.parse(await readFile(file, 'utf8')) as Partial<Settings>; }
    catch { return {}; }
  }
  return {
    async read(): Promise<Settings> {
      const saved = await stored();
      return {
        open: saved.open === 'hosted' ? 'hosted' : 'local',
        hostedUrl: process.env.GOAAL_HOSTED_URL ? validHostedUrl(process.env.GOAAL_HOSTED_URL) : saved.hostedUrl ? validHostedUrl(saved.hostedUrl) : DEFAULT_HOSTED_URL,
        ...(cleanName(saved.name) ? { name: cleanName(saved.name) } : {}),
      };
    },
    async write(change: Partial<Settings>): Promise<Settings> {
      if (change.open !== undefined && change.open !== 'local' && change.open !== 'hosted') throw new Error('open must be local or hosted.');
      if (change.hostedUrl !== undefined) change.hostedUrl = validHostedUrl(change.hostedUrl);
      const next = { ...await stored(), ...change };
      // An empty name removes it.
      if (change.name !== undefined) {
        if (typeof change.name !== 'string') throw new Error('name must be text.');
        next.name = cleanName(change.name);
        if (!next.name) delete next.name;
      }
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const temporary = `${file}.${process.pid}.tmp`;
      await writeFile(temporary, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
      await rename(temporary, file);
      return this.read();
    },
    // Your name for shared goals, or '' when none is set.
    async name(): Promise<string> {
      return cleanName((await stored()).name);
    },
    // Origins allowed to call this computer's API: only the hosted site's.
    async hostedOrigin(): Promise<string> {
      return new URL((await this.read()).hostedUrl).origin;
    },
  };
}

export type SettingsStore = ReturnType<typeof createSettings>;
