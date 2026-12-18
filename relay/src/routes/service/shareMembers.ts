import { Request, Response } from "express";
import Echo from "../../helpers/@response";
import { logger } from "../../helpers/@logger";
import ServiceConfig from "../../constants/config";
import { ShareRecord } from "../../types/_interface";

export default class ShareMembers {
    req: Request;
    res: Response;

    constructor(req: Request, res: Response) {
        this.req = req;
        this.res = res;
    }

    async execute() {
        try {
            const share = this.res.locals.share as ShareRecord;
            const since = Date.now() - ServiceConfig.share.onlineSeconds * 1000;
            // The host is not counted: these are the people the goal was shared with.
            const members = Object.entries(share.members).filter(([id]) => id !== share.hostMemberId).map(([, member]) => member);
            Echo.Passed(this.res, {
                joined: members.length,
                online: members.filter((member) => member.lastSeen >= since).length,
            });
        } catch (error) {
            logger.error("shareMembers: failed", { error } as any);
            Echo.Failed(this.res, error as Error);
        }
    }
}
