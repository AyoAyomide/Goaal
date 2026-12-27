import { Router } from './router.ts';
import { ROUTE_PREFIX, routePath } from './path.ts';
import routeMD from './middleware/index.ts';
import Status from './service/status.ts';
import ShareLink from './service/shareLink.ts';
import ShareCreate from './service/shareCreate.ts';
import ShareRead from './service/shareRead.ts';
import ShareUpdate from './service/shareUpdate.ts';
import ShareMembers from './service/shareMembers.ts';
import ShareRemove from './service/shareRemove.ts';
import ShareStop from './service/shareStop.ts';
import ShareLeave from './service/shareLeave.ts';
import ShareSocket from './service/shareSocket.ts';

export default () => {
  const route = new Router(ROUTE_PREFIX);

  route.use(routeMD.globalMD);

  route.get(routePath.status, routeMD.statusMD, c => new Status(c).execute());

  route.get(routePath.shareLink, routeMD.shareLinkMD, c => new ShareLink(c).execute());

  route.post(routePath.shareCreate, routeMD.shareCreateMD, c => new ShareCreate(c).execute());

  route.post(routePath.shareRead, routeMD.shareReadMD, c => new ShareRead(c).execute());

  route.post(routePath.shareUpdate, routeMD.shareUpdateMD, c => new ShareUpdate(c).execute());

  route.post(routePath.shareMembers, routeMD.shareMembersMD, c => new ShareMembers(c).execute());

  route.post(routePath.shareRemove, routeMD.shareRemoveMD, c => new ShareRemove(c).execute());

  route.post(routePath.shareStop, routeMD.shareStopMD, c => new ShareStop(c).execute());

  route.post(routePath.shareLeave, routeMD.shareLeaveMD, c => new ShareLeave(c).execute());

  route.get(routePath.shareSocket, routeMD.shareSocketMD, c => new ShareSocket(c).execute());

  return route;
};
