// Each route's middleware chain, in order. Validation happens here; the service only performs
// the action.
import type { GoalEnv, Middleware } from '../../types/_interface.ts';
import { MAX_POST_BODY, MAX_SHARE_BODY } from '../../constants/index.ts';
import sameOriginMD from './header/sameOriginMD.ts';
import requireJsonMD from './header/requireJsonMD.ts';
import requireBytesMD from './header/requireBytesMD.ts';
import readHistoryQueryMD from './header/readHistoryQueryMD.ts';
import readChatsQueryMD from './header/readChatsQueryMD.ts';
import parseJsonBodyMD from './body/parseJsonBodyMD.ts';
import readImageMD from './body/readImageMD.ts';
import validateWorkspaceBodyMD from './body/validateWorkspaceBodyMD.ts';
import validateChatBodyMD from './body/validateChatBodyMD.ts';

const none: Middleware<GoalEnv>[] = [];

const routeMD = {
  infoMD: none,
  workspaceReadMD: none,
  workspaceSaveMD: (maxBytes: number): Middleware<GoalEnv>[] => [sameOriginMD, requireJsonMD, parseJsonBodyMD(maxBytes, `Your goals exceed ${maxBytes / 1024 / 1024} MB.`), validateWorkspaceBodyMD],
  goalHistoryMD: [sameOriginMD, readHistoryQueryMD],
  chatHistoryMD: [readChatsQueryMD],
  taskWorkMD: [readChatsQueryMD],
  seenAgentsMD: none,
  chatChangeMD: [sameOriginMD, requireJsonMD, parseJsonBodyMD(MAX_POST_BODY, 'This message is too long.'), validateChatBodyMD],
  attachmentReadMD: none,
  attachmentSaveMD: [sameOriginMD, requireBytesMD, readImageMD] as Middleware<GoalEnv>[],
  shareStatusMD: none,
  shareActionMD: [sameOriginMD, requireJsonMD, parseJsonBodyMD(MAX_SHARE_BODY)],
} satisfies Record<string, Middleware[] | ((maxBytes: number) => Middleware<GoalEnv>[])>;

export default routeMD;
