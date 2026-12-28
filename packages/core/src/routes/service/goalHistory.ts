import type { GoalEnv, RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';

export default class GoalHistory {
  readonly c: RouteContext<GoalEnv>;
  constructor(c: RouteContext<GoalEnv>) { this.c = c; }

  async execute(): Promise<Response> {
    const { env: { repository }, locals: { goalId, version } } = this.c;
    const data = await repository.goalHistory(goalId!, version);
    return data ? Echo.Passed(data) : Echo.Error(404, 'Goal or version not found.');
  }
}
