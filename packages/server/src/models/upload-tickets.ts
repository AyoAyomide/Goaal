// Single-use, short-lived upload tickets so terminal agents can upload any file in one HTTP PUT.
import { randomBytes } from 'node:crypto';
import type { Who } from './sqlite/control-tables.ts';

export const UPLOAD_TTL_MS = 5 * 60 * 1000;
export const UPLOAD_LINKS = 100;

export interface UploadTicket {
  workspaceId: string;
  // Who asked for it. What they may do is asked again when the file comes. Missing without sign-in.
  who?: Who;
  targetId: string;
  name: string;
  addedBy?: string;
  maxFileBytes: number;
  expiresAt: number;
}

export interface UploadTicketStore {
  create(ticket: Omit<UploadTicket, 'expiresAt'>, prefix?: string): { token: string; expiresAt: number };
  consume(token: string): UploadTicket | null;
  // The same, but it still works after.
  look(token: string): UploadTicket | null;
}

// `max`: for each person in each workspace. With more, their own oldest ones end.
export function createUploadTicketStore(max = UPLOAD_LINKS, now: () => number = Date.now): UploadTicketStore {
  const tickets = new Map<string, UploadTicket>();

  const ownerOf = ({ workspaceId, who }: Pick<UploadTicket, 'workspaceId' | 'who'>): string => JSON.stringify([workspaceId, who]);

  function prune(ticket: Pick<UploadTicket, 'workspaceId' | 'who'>): void {
    const t = now();
    const owner = ownerOf(ticket);
    const own: string[] = [];
    for (const [token, other] of tickets) {
      if (other.expiresAt <= t) tickets.delete(token);
      else if (ownerOf(other) === owner) own.push(token);
    }
    for (const token of own.slice(0, Math.max(0, own.length - max + 1))) tickets.delete(token);
  }

  return {
    create(ticket, prefix) {
      prune(ticket);
      const secret = randomBytes(32).toString('hex');
      const token = prefix ? `${prefix}.${secret}` : secret;
      const expiresAt = now() + UPLOAD_TTL_MS;
      tickets.set(token, { ...ticket, expiresAt });
      return { token, expiresAt };
    },
    look(token) {
      const ticket = tickets.get(token);
      return ticket && ticket.expiresAt > now() ? ticket : null;
    },
    consume(token) {
      const ticket = tickets.get(token);
      if (!ticket) return null;
      tickets.delete(token);
      if (ticket.expiresAt <= now()) return null;
      return ticket;
    },
  };
}
