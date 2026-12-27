import { Router } from './router.ts';
import { ROUTE_PREFIX, routePath } from './path.ts';
import routeMD from './middleware/index.ts';
import errorHandler from '../errors/errorHandler.ts';
import Echo from '../helpers/@response.ts';
import type { Handler, OnError } from '../types/_interface.ts';
import Info from './service/info.ts';
import SettingsRead from './service/settingsRead.ts';
import SettingsSave from './service/settingsSave.ts';
import WorkspaceRead from './service/workspaceRead.ts';
import WorkspaceSave from './service/workspaceSave.ts';
import WorkspaceRestore from './service/workspaceRestore.ts';
import GoalHistory from './service/goalHistory.ts';
import ChatHistory from './service/chatHistory.ts';
import TaskWork from './service/taskWork.ts';
import TaskSendBack from './service/taskSendBack.ts';
import AttachmentRead from './service/attachmentRead.ts';
import AttachmentSave from './service/attachmentSave.ts';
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
const shareActions = new Map<unknown, Handler>([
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

const failed = (message: string): OnError => (error, route) => errorHandler(error, route, message);
// Sharing says what went wrong, such as a code that is not valid.
const explain: OnError = error => Echo.Error(400, (error as Error).message);

// Goals, chats and images: what Vite's dev server also answers.
export function goalRoutes(route = new Router(ROUTE_PREFIX)): Router {
  const workspaceFailed = failed('Could not read or save the workspace file.');
  const imageFailed = failed('Could not read or save the image.');

  route.get(routePath.workspace, routeMD.workspaceReadMD, c => new WorkspaceRead(c).execute(), workspaceFailed);

  route.put(routePath.workspace, routeMD.workspaceSaveMD, c => (c.body.restore === undefined ? new WorkspaceSave(c) : new WorkspaceRestore(c)).execute(), workspaceFailed);

  route.other(routePath.workspace, 'Use GET or PUT.');

  route.get(routePath.goalHistory, routeMD.goalHistoryMD, c => new GoalHistory(c).execute(), failed('Could not read this goal version.'));

  route.other(routePath.goalHistory, 'Use GET.');

  route.get(routePath.chats, routeMD.chatHistoryMD, c => new ChatHistory(c).execute(), failed('Could not read the chats on this computer.'));

  route.post(routePath.chats, routeMD.taskSendBackMD, c => new TaskSendBack(c).execute(), failed('Could not reopen the chat.'));

  route.other(routePath.chats, 'Use GET or POST.');

  route.get(routePath.work, routeMD.taskWorkMD, c => new TaskWork(c).execute(), failed('Could not read the work on this computer.'));

  route.other(routePath.work, 'Use GET.');

  route.post(routePath.attachments, routeMD.attachmentSaveMD, c => new AttachmentSave(c).execute(), imageFailed);

  for (const path of [routePath.attachments, routePath.attachment]) {
    route.get(path, routeMD.attachmentReadMD, c => new AttachmentRead(c).execute(), imageFailed);

    route.head(path, routeMD.attachmentReadMD, c => new AttachmentRead(c).execute(), imageFailed);

    route.other(path, 'Use POST /api/attachments or GET /api/attachments/<sha256>.');
  }

  return route;
}

// The whole local API.
export default (): Router => {
  const route = goalRoutes();

  route.any(routePath.info, routeMD.infoMD, c => new Info(c).execute());

  route.get(routePath.settings, routeMD.settingsReadMD, c => new SettingsRead(c).execute());

  route.put(routePath.settings, routeMD.settingsSaveMD, c => new SettingsSave(c).execute());

  route.other(routePath.settings, 'Use GET or PUT.');

  route.get(routePath.shares, routeMD.shareStatusMD, c => new ShareStatus(c).execute(), explain);

  route.post(routePath.shares, routeMD.shareActionMD, c => shareActions.get(c.body.action)?.(c) ?? Echo.Error(400, 'Unknown action.'), explain);

  route.other(routePath.shares, 'Use GET or POST.');

  return route;
};
