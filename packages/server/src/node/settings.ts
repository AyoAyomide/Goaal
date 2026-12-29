// Per-computer Goaal settings, in settings.json in the data folder:
//   name        default name for joined goals without a custom profile (encrypted on
//               the relay). Not set by default: then the host sees only a member ID.
// Goaal 2.0 and older also kept `open` and `hostedUrl` there. They do nothing now.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cleanName } from '../shared/member-profile.ts';

export { API_VERSION } from '../constants/index.ts';

export interface Settings { name?: string }

export function createSettings(directory: string) {
  const file = join(directory, 'settings.json');
  async function stored(): Promise<Partial<Settings>> {
    try { return JSON.parse(await readFile(file, 'utf8')) as Partial<Settings>; }
    catch { return {}; }
  }
  return {
    async read(): Promise<Settings> {
      const name = cleanName((await stored()).name);
      return name ? { name } : {};
    },
    async write(change: Partial<Settings>): Promise<Settings> {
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
  };
}

export type SettingsStore = ReturnType<typeof createSettings>;
