import { Request, Response } from "express";
import Echo from "../../helpers/@response";
import { logger } from "../../helpers/@logger";
import { shareStore } from "../../models/share/shareStore";

export default class ShareLeave {
    req: Request;
    res: Response;

    constructor(req: Request, res: Response) {
        this.req = req;
        this.res = res;
    }

    async execute() {
        try {
            const { shareId, memberId } = this.req.body;
            await shareStore().removeMember(shareId, memberId);
            Echo.Passed(this.res, { left: true });
        } catch (error) {
            logger.error("shareLeave: failed", { error } as any);
            Echo.Failed(this.res, error as Error);
        }
    }
}
