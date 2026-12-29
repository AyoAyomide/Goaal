import Echo from '../helpers/@response.ts';
import { logger } from '../helpers/@logger.ts';

// An error no middleware or service answered: log only its name, never its message,
// which could hold tokens, emails or secrets.
export default function errorHandler(error: unknown, route: string): Response {
  logger.error({ route, error: (error as Error)?.name ?? 'Error' });
  return Echo.Error(500, 'try again');
}
