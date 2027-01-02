// The routes for agent chats and the work on tasks. They are the same with and without sign-in.
import type { Logger } from '../helpers/@logger.ts';
import type { ChatEnv } from '../types/_interface.ts';
import routeMD from './middleware/index.ts';
import { routePath } from './path.ts';
import { failWith, wrongMethod } from './router.ts';
import type { Routes } from './router.ts';
import ChatHistory from './service/chatHistory.ts';
import ChatPost from './service/chatPost.ts';
import SeenAgents from './service/seenAgents.ts';
import TaskSendBack from './service/taskSendBack.ts';
import TaskWork from './service/taskWork.ts';

export function addChatRoutes(route: Routes<ChatEnv>, { logger }: { logger: Logger }): void {
  const failed = failWith(logger);

  route.get(routePath.chats, failed('Could not read the chats.'), ...routeMD.chatHistoryMD, c => new ChatHistory(c).execute());

  route.post(routePath.chats, failed('Could not change the chat.'), ...routeMD.chatChangeMD, c => (c.var.post ? new ChatPost(c) : new TaskSendBack(c)).execute());

  route.all(routePath.chats, wrongMethod('Use GET or POST.'));

  route.get(routePath.work, failed('Could not read the work.'), ...routeMD.taskWorkMD, c => new TaskWork(c).execute());

  route.all(routePath.work, wrongMethod('Use GET.'));

  route.get(routePath.seenAgents, failed('Could not read the agents.'), ...routeMD.seenAgentsMD, c => new SeenAgents(c).execute());

  route.all(routePath.seenAgents, wrongMethod('Use GET.'));
}
