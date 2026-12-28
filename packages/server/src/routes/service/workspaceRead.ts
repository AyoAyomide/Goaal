import type { GoalEnv, RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';

export default class WorkspaceRead {
  readonly c: RouteContext<GoalEnv>;
  constructor(c: RouteContext<GoalEnv>) { this.c = c; }

  // ?since: the revision that the page has. Then only the goals that changed after it are sent, if the
  // server can tell.
  async execute(): Promise<Response> {
    const { env: { inOrder, repository }, req } = this.c;
    const since = /^\d{1,15}$/.test(req.query('since') ?? '') ? Number(req.query('since')) : 0;
    return Echo.Passed(await inOrder(async () => (since ? await repository.readSince(since) : null) ?? repository.read()));
  }
}
