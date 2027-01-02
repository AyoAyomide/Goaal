import type { ChatEnv, RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { savePost } from '../../models/chat-post.ts';

// Saves what a person wrote in the chat of a goal.
export default class ChatPost {
  readonly c: RouteContext<ChatEnv>;
  constructor(c: RouteContext<ChatEnv>) { this.c = c; }

  async execute(): Promise<Response> {
    const { env: { chats, repository, messages }, var: { goalId, post } } = this.c;
    const goal = (await repository.read()).workspace?.tabs.find(tab => tab.id === goalId);
    if (!goal) return Echo.Error(404, 'This goal was deleted.');
    return Echo.Passed(await savePost(chats, goal, post!, messages));
  }
}
