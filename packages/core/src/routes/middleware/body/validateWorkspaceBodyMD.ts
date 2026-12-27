import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { isRevision, isSafeId } from '../../../helpers/@rules.ts';
import { validWorkspace } from '../../../models/workspace-repository.ts';

// { revision, workspace, changes? } saves all goals; { revision, restore } brings one version back.
export default ({ body: { revision, workspace, restore } }: RouteContext) => {
  if (restore !== undefined) {
    const { goalId, version } = (restore ?? {}) as Record<string, unknown>;
    if (!isRevision(revision) || !isSafeId(goalId) || !isSafeId(version)) return Echo.Error(400, 'Invalid restore request.');
  } else if (!isRevision(revision) || !validWorkspace(workspace)) return Echo.Error(400, 'Invalid workspace.');
};
