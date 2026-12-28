import Echo from '../helpers/@response.ts';
import { logger } from '../helpers/@logger.ts';

// An error no middleware or service answered. The details go to the log only.
export default function errorHandler(error: unknown, route: string, message = 'Goaal could not answer.'): Response {
  logger.error(route, error);
  return Echo.Error(500, message);
}
