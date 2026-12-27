import type { RouteContext } from '../../types/_interface.ts';
import type { WorkspaceChanges } from '../../models/workspace-repository.ts';
import type { Workspace } from '../../shared/types.ts';
import Echo from '../../helpers/@response.ts';

export default class WorkspaceSave {
  readonly c: RouteContext;
  constructor(c: RouteContext) { this.c = c; }

  // Optional `changes` ({ goals: [ids], order }) lets a save from an older revision succeed when
  // nobody else changed those goals.
  async execute(): Promise<Response> {
    const { env: { inOrder, repository }, body } = this.c;
    const { revision, workspace, changes } = body as { revision: number; workspace: Workspace; changes?: WorkspaceChanges | null };
    try {
      const { conflict, saved } = await inOrder(() => repository.compareAndSwap(revision, workspace, changes));
      return Echo.Json(conflict ? 409 : 200, saved);
    } catch (error) {
      const { message } = error as Error;
      if (/exceeds 5 MB/.test(message)) return Echo.Error(413, message);
      throw error;
    }
  }
}
