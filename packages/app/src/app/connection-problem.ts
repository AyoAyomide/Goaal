// Tells a lost or slow connection from other errors. A lost connection is shown as a small icon,
// because Goaal tries again on its own. Other errors keep their words: someone must act on them.
import { inCloud } from '../local-api.ts';

const RELAY_OFFLINE = 'The relay cannot be reached.';
export const TOO_SLOW = 'This took too long.';
export const APP_OFFLINE = inCloud ? 'Could not reach Goaal.' : 'Could not reach Goaal on this computer.';

export const isTimeout = (error: unknown): boolean => error instanceof DOMException && error.name === 'TimeoutError';

// `problem` is what was thrown, or the text of a sync error that the local app reports.
export function isConnectionProblem(problem: unknown): boolean {
  // fetch() throws a TypeError when there is no connection.
  if (isTimeout(problem) || problem instanceof TypeError) return true;
  const text = problem instanceof Error ? problem.message : String(problem ?? '');
  return [RELAY_OFFLINE, TOO_SLOW, APP_OFFLINE].some(start => text.startsWith(start));
}
