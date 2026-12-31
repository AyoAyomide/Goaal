// Single-use, short-lived upload tickets so terminal agents can upload any file in one HTTP PUT.
import { randomBytes } from 'node:crypto';
import type { Who } from './sqlite/control-tables.ts';

export const UPLOAD_TTL_MS = 5 * 60 * 1000;
const MAX_TICKETS = 500;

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

export function createUploadTicketStore(now: () => number = Date.now): UploadTicketStore {
  const tickets = new Map<string, UploadTicket>();

  function prune(): void {
    const t = now();
    for (const [token, ticket] of tickets) {
      if (ticket.expiresAt <= t) tickets.delete(token);
    }
    while (tickets.size >= MAX_TICKETS) {
      const oldest = tickets.keys().next().value;
      if (oldest === undefined) break;
      tickets.delete(oldest);
    }
  }

  return {
    create(ticket, prefix) {
      prune();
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
