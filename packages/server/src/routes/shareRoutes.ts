// The routes for shared goals. They are the same with and without sign-in.
import Echo from '../helpers/@response.ts';
import { privateLogger } from '../helpers/@logger.ts';
import RefusedError from '../errors/refusedError.ts';
import type { Handler, ShareEnv } from '../types/_interface.ts';
import routeMD from './middleware/index.ts';
import { routePath } from './path.ts';
import { onError, wrongMethod } from './router.ts';
import type { Routes } from './router.ts';
import ShareStatus from './service/shareStatus.ts';
import ShareCreate from './service/shareCreate.ts';
import ShareChats from './service/shareChats.ts';
import ShareJoin from './service/shareJoin.ts';
import ShareProfile from './service/shareProfile.ts';
import ShareStop from './service/shareStop.ts';
import ShareLeave from './service/shareLeave.ts';
import ShareMembers from './service/shareMembers.ts';
import ShareRemove from './service/shareRemove.ts';
import ShareDismiss from './service/shareDismiss.ts';

// `action` in the body of POST /api/shares.
const shareActions = new Map<unknown, Handler<ShareEnv>>([
  ['create', c => new ShareCreate(c).execute()],
  ['chats', c => new ShareChats(c).execute()],
  ['join', c => new ShareJoin(c).execute()],
  ['profile', c => new ShareProfile(c).execute()],
  ['stop', c => new ShareStop(c).execute()],
  ['leave', c => new ShareLeave(c).execute()],
  ['members', c => new ShareMembers(c).execute()],
  ['remove', c => new ShareRemove(c).execute()],
  ['dismiss', c => new ShareDismiss(c).execute()],
]);

const isUserError = (error: unknown): error is Error =>
  error instanceof Error
  && Object.getPrototypeOf(error) === Error.prototype
  && !('code' in error)
  && !('errno' in error)
  && !('syscall' in error)
  && !('cause' in error);

// Sharing says what went wrong for expected validation errors, and masks unexpected runtime failures.
const explain = onError(error => {
  if (error instanceof RefusedError) return Echo.Error(error.status, error.message, error.code);
  if (isUserError(error)) return Echo.Error(400, error.message);
  privateLogger.error('Goaal share route failed', error);
  return Echo.Error(500, 'Could not complete share request.');
});

export function addShareRoutes(route: Routes<ShareEnv>): void {
  route.get(routePath.shares, explain, ...routeMD.shareStatusMD, c => new ShareStatus(c).execute());

  route.post(routePath.shares, explain, ...routeMD.shareActionMD, c => shareActions.get(c.var.body!.action)?.(c) ?? Echo.Error(400, 'Unknown action.'));

  route.all(routePath.shares, wrongMethod('Use GET or POST.'));
}
