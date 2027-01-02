// Each route's middleware chain, in order. Validation and lookups happen here; the service
// only performs the action with c.locals.
import type { Middleware } from '../../types/_interface.ts';
import limitRequestMD from './header/limitRequestMD.ts';
import onlyServerMD from './header/onlyServerMD.ts';
import limitCreateMD from './header/limitCreateMD.ts';
import readProofMD from './header/readProofMD.ts';
import readHostTokenMD from './header/readHostTokenMD.ts';
import readMemberTokenMD from './header/readMemberTokenMD.ts';
import validateSocketMD from './header/validateSocketMD.ts';
import parseJsonBodyMD, { METADATA_MAX_BYTES } from './body/parseJsonBodyMD.ts';
import validateCreateBodyMD from './body/validateCreateBodyMD.ts';
import validateReadBodyMD from './body/validateReadBodyMD.ts';
import validateUpdateBodyMD from './body/validateUpdateBodyMD.ts';
import validateShareBodyMD from './body/validateShareBodyMD.ts';
import validateMemberBodyMD from './body/validateMemberBodyMD.ts';
import validateLeaveBodyMD from './body/validateLeaveBodyMD.ts';

const parsePayloadBodyMD = parseJsonBodyMD();
const parseMetadataBodyMD = parseJsonBodyMD(METADATA_MAX_BYTES);

// Runs before every /v2 route, even one that is not found.
const globalMD: Middleware[] = [limitRequestMD];
const statusMD: Middleware[] = [];
const shareLinkMD: Middleware[] = [];
const shareCreateMD = [onlyServerMD, limitCreateMD, parsePayloadBodyMD, validateCreateBodyMD];
const shareReadMD = [onlyServerMD, readProofMD, readHostTokenMD, readMemberTokenMD, parseMetadataBodyMD, validateReadBodyMD];
const shareUpdateMD = [onlyServerMD, readProofMD, readHostTokenMD, readMemberTokenMD, parsePayloadBodyMD, validateUpdateBodyMD];
const shareMembersMD = [onlyServerMD, readProofMD, readHostTokenMD, parseMetadataBodyMD, validateShareBodyMD];
const shareRemoveMD = [onlyServerMD, readProofMD, readHostTokenMD, parseMetadataBodyMD, validateShareBodyMD, validateMemberBodyMD];
// Open to all, also with SERVER_ONLY: lets a host end what they shared before.
const shareStopMD = [readProofMD, readHostTokenMD, parseMetadataBodyMD, validateShareBodyMD];
const shareLeaveMD = [onlyServerMD, readProofMD, readHostTokenMD, readMemberTokenMD, parseMetadataBodyMD, validateLeaveBodyMD];
const shareSocketMD = [onlyServerMD, validateSocketMD];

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
