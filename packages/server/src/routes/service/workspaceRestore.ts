import type { GoalEnv, RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';

export default class WorkspaceRestore {
  readonly c: RouteContext<GoalEnv>;
  constructor(c: RouteContext<GoalEnv>) { this.c = c; }

  async execute(): Promise<Response> {
    const { env: { inOrder, repository }, var: { body = {} } } = this.c;
    const { revision, restore: { goalId, version } } = body as { revision: number; restore: { goalId: string; version: string } };
    return inOrder(async () => {
      const saved = await repository.restoreGoal(goalId, version, revision);
      return saved ? Echo.Passed(saved) : Echo.Json(409, await repository.read());
    });
  }
}
