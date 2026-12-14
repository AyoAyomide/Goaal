import { Request, Response } from "express";
import Echo from "../../helpers/@response";
import { logger } from "../../helpers/@logger";
import { shareStore } from "../../models/share/shareStore";

export default class ShareStop {
    req: Request;
    res: Response;

    constructor(req: Request, res: Response) {
        this.req = req;
        this.res = res;
    }

    async execute() {
        try {
            // Deletes the encrypted copy. Every member then sees "sharing stopped" and keeps their own copy.
            await shareStore().remove(this.req.body.shareId);
            Echo.Passed(this.res, { stopped: true });
        } catch (error) {
            logger.error("shareStop: failed", { error } as any);
            Echo.Failed(this.res, error as Error);
        }
    }
}
