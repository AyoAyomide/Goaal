import { NextFunction, Request, Response } from "express";
import ServiceConfig from "../../../constants/config";
import Echo from "../../../helpers/@response";
import { ShareRecord } from "../../../types/_interface";

// A new member can join only while the share has room.
export default (req: Request, res: Response, next: NextFunction) => {
    const share = res.locals.share as ShareRecord;
    const { memberId } = req.body;
    const known = memberId === share.hostMemberId || Boolean(share.members[memberId]);
    known || Object.keys(share.members).length < ServiceConfig.share.maxMembers
        ? next()
        : Echo.Forbidden(res, "this share is full");
};
