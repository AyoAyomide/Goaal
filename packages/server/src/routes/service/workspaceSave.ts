import type { GoalEnv, RouteContext } from '../../types/_interface.ts';
import type { WorkspaceChanges } from '../../models/goal-rules.ts';
import type { Workspace } from '../../shared/types.ts';
import Echo from '../../helpers/@response.ts';

export default class WorkspaceSave {
  readonly c: RouteContext<GoalEnv>;
  constructor(c: RouteContext<GoalEnv>) { this.c = c; }

  // Optional `changes` ({ goals: [ids], order }) lets a save from an older revision succeed when
  // nobody else changed those goals.
  async execute(): Promise<Response> {
    const { env: { inOrder, repository }, var: { body = {} } } = this.c;
    const { revision, workspace, changes } = body as { revision: number; workspace: Workspace; changes?: WorkspaceChanges | null };
    const { conflict, saved } = await inOrder(() => repository.compareAndSwap(revision, workspace, changes));
    return Echo.Json(conflict ? 409 : 200, saved);
  }
}
