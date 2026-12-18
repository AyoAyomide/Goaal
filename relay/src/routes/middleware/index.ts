import validateCreateBodyMD from "./body/validateCreateBodyMD";
import validateReadBodyMD from "./body/validateReadBodyMD";
import validateUpdateBodyMD from "./body/validateUpdateBodyMD";
import validateShareBodyMD from "./body/validateShareBodyMD";
import validateLeaveBodyMD from "./body/validateLeaveBodyMD";
import hydrateShareMD from "./body/hydrateShareMD";
import { filterCorsMD } from "./header/filterCorsMD";
import limitCreateMD from "./header/limitCreateMD";
import verifyHostTokenMD from "./header/verifyHostTokenMD";
import verifySweepTokenMD from "./header/verifySweepTokenMD";
import validateMemberMD from "./locals/validateMemberMD";
import validateRoomMD from "./locals/validateRoomMD";

const shareCreateMD = [filterCorsMD, validateCreateBodyMD, limitCreateMD];
const shareReadMD = [filterCorsMD, validateReadBodyMD, hydrateShareMD, validateRoomMD];
const shareUpdateMD = [filterCorsMD, validateUpdateBodyMD, hydrateShareMD, validateMemberMD];
const shareStopMD = [filterCorsMD, validateShareBodyMD, hydrateShareMD, verifyHostTokenMD];
const shareMembersMD = [filterCorsMD, validateShareBodyMD, hydrateShareMD, verifyHostTokenMD];
const shareLeaveMD = [filterCorsMD, validateLeaveBodyMD, hydrateShareMD];
const shareSweepMD = [verifySweepTokenMD];

const routeMD = {
    shareCreateMD,
    shareReadMD,
    shareUpdateMD,
    shareStopMD,
    shareMembersMD,
    shareLeaveMD,
    shareSweepMD,
};

export { shareCreateMD, shareReadMD, shareUpdateMD, shareStopMD, shareMembersMD, shareLeaveMD, shareSweepMD };
export default routeMD;
