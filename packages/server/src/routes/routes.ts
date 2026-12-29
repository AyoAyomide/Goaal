import { createRouter, onError } from './router.ts';
import type { Routes } from './router.ts';
import { routePath } from './path.ts';
import routeMD from './middleware/index.ts';
import errorHandler from '../errors/errorHandler.ts';
import Echo from '../helpers/@response.ts';
import type { ChatEnv, GoalEnv, ShareEnv } from '../types/_interface.ts';
import { MAX_WORKSPACE_BYTES } from '../shared/attachments.ts';
import { logger } from '../helpers/@logger.ts';
import { addChatRoutes } from './chatRoutes.ts';
import { addFileRoutes } from './fileRoutes.ts';
import { addGoalRoutes } from './goalRoutes.ts';
import { addShareRoutes } from './shareRoutes.ts';
import Info from './service/info.ts';

const failed = (message: string) => onError((error, route) => errorHandler(error, route, message));

// Goals, chats and images: what Vite's dev server also answers.
export function boardRoutes(): Routes {
  const route = createRouter();

  addGoalRoutes(route as unknown as Routes<GoalEnv>, { maxBodyBytes: MAX_WORKSPACE_BYTES, logger });
  addFileRoutes(route as unknown as Routes<GoalEnv>, { logger });

  addChatRoutes(route as unknown as Routes<ChatEnv>, { logger });

  return route;
}

// The whole local API.
export default (): Routes => {
  const route = boardRoutes();
  const unexpected = failed('Goaal could not answer.');

  route.all(routePath.info, unexpected, ...routeMD.infoMD, c => new Info(c).execute());

  addShareRoutes(route as unknown as Routes<ShareEnv>);

  return route;
};
