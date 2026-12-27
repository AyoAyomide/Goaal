import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { goalWork } from '../../models/chat-history.ts';

export default class TaskWork {
  readonly c: RouteContext;
  constructor(c: RouteContext) { this.c = c; }

  async execute(): Promise<Response> {
    const { env: { chats }, locals: { goalId } } = this.c;
    return Echo.Passed({ work: goalId ? await goalWork(chats, goalId) : [] });
  }
}
