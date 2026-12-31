import type { ChatEnv, RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { goalWork } from '../../models/chat-history.ts';

export default class TaskWork {
  readonly c: RouteContext<ChatEnv>;
  constructor(c: RouteContext<ChatEnv>) { this.c = c; }

  async execute(): Promise<Response> {
    const { env: { chats }, var: { goalId } } = this.c;
    return Echo.Passed(goalId ? await goalWork(chats, goalId) : { work: [], lookAgainMs: null });
  }
}
