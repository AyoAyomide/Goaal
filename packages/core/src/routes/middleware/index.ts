// Each route's middleware chain, in order. Validation happens here; the service only performs
// the action.
import type { Middleware } from '../../types/_interface.ts';
import { MAX_SHARE_BODY, MAX_SMALL_BODY } from '../../constants/index.ts';
import { MAX_WORKSPACE_BYTES } from '../../shared/attachments.ts';
import sameOriginMD from './header/sameOriginMD.ts';
import requireJsonMD from './header/requireJsonMD.ts';
import requireBytesMD from './header/requireBytesMD.ts';
import readHistoryQueryMD from './header/readHistoryQueryMD.ts';
import readChatsQueryMD from './header/readChatsQueryMD.ts';
import parseJsonBodyMD from './body/parseJsonBodyMD.ts';
import readImageMD from './body/readImageMD.ts';
import validateSettingsBodyMD from './body/validateSettingsBodyMD.ts';
import validateWorkspaceBodyMD from './body/validateWorkspaceBodyMD.ts';
import validateSendBackBodyMD from './body/validateSendBackBodyMD.ts';

const none: Middleware[] = [];

const routeMD = {
  infoMD: none,
  settingsReadMD: none,
  settingsSaveMD: [parseJsonBodyMD(MAX_SMALL_BODY, undefined, { emptyIsFine: true }), validateSettingsBodyMD],
  workspaceReadMD: none,
  workspaceSaveMD: [sameOriginMD, requireJsonMD, parseJsonBodyMD(MAX_WORKSPACE_BYTES, 'Workspace exceeds 32 MB.'), validateWorkspaceBodyMD],
  goalHistoryMD: [sameOriginMD, readHistoryQueryMD],
  chatHistoryMD: [readChatsQueryMD],
  taskWorkMD: [readChatsQueryMD],
  taskSendBackMD: [sameOriginMD, requireJsonMD, parseJsonBodyMD(MAX_SMALL_BODY), validateSendBackBodyMD],
  attachmentReadMD: none,
  attachmentSaveMD: [sameOriginMD, requireBytesMD, readImageMD],
  shareStatusMD: none,
  shareActionMD: [sameOriginMD, requireJsonMD, parseJsonBodyMD(MAX_SHARE_BODY)],
} satisfies Record<string, Middleware[]>;

export default routeMD;
