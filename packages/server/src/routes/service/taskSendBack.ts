import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { usesReview } from '../../shared/task-state.ts';
import { reopenChat } from '../../tools/chat-tools.ts';

// The one chat change the app makes: the user sent a task back from Review, so the agent chat that
// finished it opens again. The app saves the task itself with the workspace.
export default class TaskSendBack {
  readonly c: RouteContext;
  constructor(c: RouteContext) { this.c = c; }

  async execute(): Promise<Response> {
    const { env: { chats, repository }, locals } = this.c;
    const { goalId, taskId } = locals as Required<typeof locals>;
    const goal = (await repository.read()).workspace?.tabs.find(tab => tab.id === goalId);
    if (!goal || !usesReview(goal.tree)) return Echo.Error(409, 'This goal has no review step.');
    return Echo.Passed({ reopened: await reopenChat(chats, goalId, taskId) });
  }
}
