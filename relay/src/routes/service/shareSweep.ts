import { Request, Response } from "express";
import Echo from "../../helpers/@response";
import { logger } from "../../helpers/@logger";
import ServiceConfig from "../../constants/config";
import { shareStore } from "../../models/share/shareStore";

const BATCH = 200;

export default class ShareSweep {
    req: Request;
    res: Response;

    constructor(req: Request, res: Response) {
        this.req = req;
        this.res = res;
    }

    async execute() {
        try {
            const before = Date.now() - ServiceConfig.share.inactiveDays * 24 * 60 * 60 * 1000;
            const ids = await shareStore().listInactive(before, BATCH);
            for (const id of ids) await shareStore().remove(id);
            logger.info("share sweep removed inactive shares", { removed: ids.length });
            Echo.Passed(this.res, { removed: ids.length, more: ids.length === BATCH });
        } catch (error) {
            logger.error("shareSweep: failed", { error } as any);
            Echo.Failed(this.res, error as Error);
        }
    }
}
