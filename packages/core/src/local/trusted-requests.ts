// Requests from the hosted Goaal site that app-server.ts has already checked (right origin,
// valid pairing token). The workspace and share APIs refuse every other cross-site write,
// including under Vite's dev server, which never marks a request.
import type { IncomingMessage } from 'node:http';

const trusted = new WeakSet<IncomingMessage>();
export const markPaired = (req: IncomingMessage): void => { trusted.add(req); };
export const isPaired = (req: IncomingMessage): boolean => trusted.has(req);
