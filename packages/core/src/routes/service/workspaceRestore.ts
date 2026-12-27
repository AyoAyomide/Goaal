import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';

export default class WorkspaceRestore {
  readonly c: RouteContext;
  constructor(c: RouteContext) { this.c = c; }

  async execute(): Promise<Response> {
    const { env: { inOrder, repository }, body } = this.c;
    const { revision, restore: { goalId, version } } = body as { revision: number; restore: { goalId: string; version: string } };
    return inOrder(async () => {
      const saved = await repository.restoreGoal(goalId, version, revision);
      return saved ? Echo.Passed(saved) : Echo.Json(409, await repository.read());
    });
  }
}
