import Echo from '../helpers/@response.ts';
import { logger } from '../helpers/@logger.ts';
import { PasswordBusyError } from '../helpers/@password.ts';

// An error no middleware or service answered: log only its name, never its message,
// which could hold tokens, emails or secrets.
export default function errorHandler(error: unknown, route: string): Response {
  if (error instanceof PasswordBusyError) {
    const response = Echo.Error(503, 'too busy, try again shortly');
    response.headers.set('Retry-After', '5');
    return response;
  }
  logger.error({ route, error: (error as Error)?.name ?? 'Error' });
  return Echo.Error(500, 'try again');
}
