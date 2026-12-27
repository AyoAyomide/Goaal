// Each route's middleware chain, in order. Validation and lookups happen here; the service
// only performs the action with c.locals.
import type { Middleware } from '../../types/_interface.ts';
import limitRequestMD from './header/limitRequestMD.ts';
import limitCreateMD from './header/limitCreateMD.ts';
import readProofMD from './header/readProofMD.ts';
import readHostTokenMD from './header/readHostTokenMD.ts';
import validateSocketMD from './header/validateSocketMD.ts';
import parseJsonBodyMD from './body/parseJsonBodyMD.ts';
import validateCreateBodyMD from './body/validateCreateBodyMD.ts';
import validateReadBodyMD from './body/validateReadBodyMD.ts';
import validateUpdateBodyMD from './body/validateUpdateBodyMD.ts';
import validateShareBodyMD from './body/validateShareBodyMD.ts';
import validateMemberBodyMD from './body/validateMemberBodyMD.ts';
import validateLeaveBodyMD from './body/validateLeaveBodyMD.ts';

// Runs before every /v2 route, even one that is not found.
const globalMD: Middleware[] = [limitRequestMD];
const statusMD: Middleware[] = [];
const shareLinkMD: Middleware[] = [];
const shareCreateMD = [parseJsonBodyMD, validateCreateBodyMD, limitCreateMD];
const shareReadMD = [parseJsonBodyMD, validateReadBodyMD, readProofMD];
const shareUpdateMD = [parseJsonBodyMD, validateUpdateBodyMD, readProofMD];
const shareMembersMD = [parseJsonBodyMD, validateShareBodyMD, readProofMD, readHostTokenMD];
const shareRemoveMD = [parseJsonBodyMD, validateShareBodyMD, validateMemberBodyMD, readProofMD, readHostTokenMD];
const shareStopMD = [parseJsonBodyMD, validateShareBodyMD, readProofMD, readHostTokenMD];
const shareLeaveMD = [parseJsonBodyMD, validateLeaveBodyMD, readProofMD];
const shareSocketMD = [validateSocketMD];

const routeMD = {
  globalMD,
  statusMD,
  shareLinkMD,
  shareCreateMD,
  shareReadMD,
  shareUpdateMD,
  shareMembersMD,
  shareRemoveMD,
  shareStopMD,
  shareLeaveMD,
  shareSocketMD,
};

export default routeMD;
