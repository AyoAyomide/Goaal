import { createRouter, onError, wrongMethod } from './router.ts';
import type { Routes } from './router.ts';
import { routePath } from './path.ts';
import routeMD from './middleware/index.ts';
import errorHandler from '../errors/errorHandler.ts';
import Echo from '../helpers/@response.ts';
import type { Handler } from '../types/_interface.ts';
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

const failed = (message: string) => onError((error, route) => errorHandler(error, route, message));
// Sharing says what went wrong, such as a code that is not valid.
const explain = onError(error => Echo.Error(400, (error as Error).message));

// Goals, chats and images: what Vite's dev server also answers.
export function goalRoutes(): Routes {
  const route = createRouter();
  const workspaceFailed = failed('Could not read or save the workspace file.');
  const imageFailed = failed('Could not read or save the image.');

  route.get(routePath.workspace, workspaceFailed, ...routeMD.workspaceReadMD, c => new WorkspaceRead(c).execute());

  route.put(routePath.workspace, workspaceFailed, ...routeMD.workspaceSaveMD, c => (c.var.body!.restore === undefined ? new WorkspaceSave(c) : new WorkspaceRestore(c)).execute());

  route.all(routePath.workspace, wrongMethod('Use GET or PUT.'));

  route.get(routePath.goalHistory, failed('Could not read this goal version.'), ...routeMD.goalHistoryMD, c => new GoalHistory(c).execute());

  route.all(routePath.goalHistory, wrongMethod('Use GET.'));

  route.get(routePath.chats, failed('Could not read the chats on this computer.'), ...routeMD.chatHistoryMD, c => new ChatHistory(c).execute());

  route.post(routePath.chats, failed('Could not reopen the chat.'), ...routeMD.taskSendBackMD, c => new TaskSendBack(c).execute());

  route.all(routePath.chats, wrongMethod('Use GET or POST.'));

  route.get(routePath.work, failed('Could not read the work on this computer.'), ...routeMD.taskWorkMD, c => new TaskWork(c).execute());

  route.all(routePath.work, wrongMethod('Use GET.'));

  route.post(routePath.attachments, imageFailed, ...routeMD.attachmentSaveMD, c => new AttachmentSave(c).execute());

  for (const path of [routePath.attachments, routePath.attachment]) {
    route.get(path, imageFailed, ...routeMD.attachmentReadMD, c => new AttachmentRead(c).execute());

    route.all(path, wrongMethod('Use POST /api/attachments or GET /api/attachments/<sha256>.'));
  }

  return route;
}

// The whole local API.
export default (): Routes => {
  const route = goalRoutes();
  const unexpected = failed('Goaal could not answer.');

  route.all(routePath.info, unexpected, ...routeMD.infoMD, c => new Info(c).execute());

  route.get(routePath.settings, unexpected, ...routeMD.settingsReadMD, c => new SettingsRead(c).execute());

  route.put(routePath.settings, unexpected, ...routeMD.settingsSaveMD, c => new SettingsSave(c).execute());

  route.all(routePath.settings, wrongMethod('Use GET or PUT.'));

  route.get(routePath.shares, explain, ...routeMD.shareStatusMD, c => new ShareStatus(c).execute());

  route.post(routePath.shares, explain, ...routeMD.shareActionMD, c => shareActions.get(c.var.body!.action)?.(c) ?? Echo.Error(400, 'Unknown action.'));

  route.all(routePath.shares, wrongMethod('Use GET or POST.'));

  return route;
};
