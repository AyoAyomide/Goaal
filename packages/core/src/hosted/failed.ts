// Errors nobody expected. The log says where it went wrong, but not the message: it can hold goal text.
import Echo from '../helpers/@response.ts';
import type { OnError } from '../types/_interface.ts';

export function logError(where: string, error: unknown): void {
  const { name, stack = '' } = error instanceof Error ? error : new Error();
  console.error(`${where} failed: ${name}\n${stack.split('\n').filter(line => /^\s+at /.test(line)).join('\n')}`);
}

export const failed = (message: string): OnError => (error, route) => {
  logError(route, error);
  return Echo.Error(500, message);
};
