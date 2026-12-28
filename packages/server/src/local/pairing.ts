// Pairing lets the hosted Goaal site use this computer's Goaal. `goaal pair` (or
// `goaal start --hosted`) makes a one-time code that expires in 10 minutes; the hosted
// page trades it for a long-lived token, kept in that browser, and sends the token with
// every request. Only SHA-256 hashes are stored, in pairing.json in the data folder.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, open, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import lockfile from 'proper-lockfile';

export const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_CODES = 20;
const MAX_TOKENS = 50;
// No look-alike characters (0/O, 1/I/L), so a code can also be typed by hand.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

interface PairingFile {
  codes: { hash: string; expires: number }[];
  tokens: { hash: string; created: string; origin: string }[];
}

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
const sameHash = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
export const normalizeCode = (code: string): string => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

function newCode(): string {
  const bytes = randomBytes(8);
  return Array.from(bytes, byte => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('');
}

export function createPairing(directory: string, { now = Date.now }: { now?: () => number } = {}) {
  const file = join(directory, 'pairing.json');

  async function read(): Promise<PairingFile> {
    try {
      const data = JSON.parse(await readFile(file, 'utf8')) as Partial<PairingFile>;
      return { codes: Array.isArray(data.codes) ? data.codes : [], tokens: Array.isArray(data.tokens) ? data.tokens : [] };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return { codes: [], tokens: [] };
      throw error;
    }
  }

  async function update<T>(change: (data: PairingFile) => T): Promise<T> {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const release = await lockfile.lock(file, { realpath: false, retries: { retries: 40, minTimeout: 25, maxTimeout: 200 } });
    try {
      const data = await read();
      data.codes = data.codes.filter(code => code.expires > now());
      const result = change(data);
      const temporary = `${file}.${process.pid}.tmp`;
      const handle = await open(temporary, 'w', 0o600);
      try { await handle.writeFile(JSON.stringify(data, null, 2) + '\n'); }
      finally { await handle.close(); }
      await rename(temporary, file);
      return result;
    } finally { await release(); }
  }

  return {
    // A new one-time code, shown to the user once.
    async createCode(): Promise<{ code: string; expiresAt: string }> {
      const code = newCode();
      const expires = now() + CODE_TTL_MS;
      await update(data => { data.codes = [...data.codes, { hash: sha256(code), expires }].slice(-MAX_CODES); });
      return { code, expiresAt: new Date(expires).toISOString() };
    },
    // Trades a valid code (used once) for a new token; null when the code is wrong or old.
    async redeem(code: string, origin: string): Promise<string | null> {
      const hash = sha256(normalizeCode(code));
      return update(data => {
        const index = data.codes.findIndex(entry => sameHash(entry.hash, hash));
        if (index < 0) return null;
        data.codes.splice(index, 1);
        const token = randomBytes(32).toString('base64url');
        data.tokens = [...data.tokens, { hash: sha256(token), created: new Date(now()).toISOString(), origin }].slice(-MAX_TOKENS);
        return token;
      });
    },
    async verify(token: string | undefined): Promise<boolean> {
      if (!token) return false;
      const hash = sha256(token);
      return (await read()).tokens.some(entry => sameHash(entry.hash, hash));
    },
    async list(): Promise<{ created: string; origin: string }[]> {
      return (await read()).tokens.map(({ created, origin }) => ({ created, origin }));
    },
    // Unpairs every browser; they must pair again.
    async revokeAll(): Promise<number> {
      return update(data => { const count = data.tokens.length; data.tokens = []; data.codes = []; return count; });
    },
  };
}

export type Pairing = ReturnType<typeof createPairing>;
