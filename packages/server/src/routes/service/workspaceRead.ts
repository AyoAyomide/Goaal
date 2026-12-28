import type { GoalEnv, RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';

export default class WorkspaceRead {
  readonly c: RouteContext<GoalEnv>;
  constructor(c: RouteContext<GoalEnv>) { this.c = c; }

  async execute(): Promise<Response> {
    const { inOrder, repository } = this.c.env;
    return Echo.Passed(await inOrder(() => repository.read()));
  }
}
