import { NextFunction, Request, Response } from "express";
import Echo from "../../../helpers/@response";
import { ShareRecord } from "../../../types/_interface";

// Only people who joined (read the share at least once) or the host may save to it.
export default (req: Request, res: Response, next: NextFunction) => {
    const share = res.locals.share as ShareRecord;
    const { memberId } = req.body;
    memberId === share.hostMemberId || share.members[memberId]
        ? next()
        : Echo.Forbidden(res, "join the share before saving to it");
};
