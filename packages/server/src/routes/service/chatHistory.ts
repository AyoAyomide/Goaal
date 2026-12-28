import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { readChatHistory } from '../../models/chat-history.ts';

export default class ChatHistory {
  readonly c: RouteContext;
  constructor(c: RouteContext) { this.c = c; }

  async execute(): Promise<Response> {
    const { env: { chats, repository }, locals: { goalId, historyPage } } = this.c;
    return Echo.Passed(await readChatHistory(chats, repository, goalId, historyPage));
  }
}
