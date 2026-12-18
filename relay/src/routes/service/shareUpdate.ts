import { Request, Response } from "express";
import Echo from "../../helpers/@response";
import { logger } from "../../helpers/@logger";
import { shareStore } from "../../models/share/shareStore";

export default class ShareUpdate {
    req: Request;
    res: Response;

    constructor(req: Request, res: Response) {
        this.req = req;
        this.res = res;
    }

    async execute() {
        try {
            const { shareId, baseVersion, payload } = this.req.body;
            const result = await shareStore().update(shareId, baseVersion, payload, Date.now());
            if (result.status === "missing") return Echo.NotFound(this.res, "share not found");
            if (result.status === "conflict") return Echo.Conflict(this.res, "someone saved first", { version: result.version });
            Echo.Passed(this.res, { version: result.version });
        } catch (error) {
            logger.error("shareUpdate: failed", { error } as any);
            Echo.Failed(this.res, error as Error);
        }
    }
}
