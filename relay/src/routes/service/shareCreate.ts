import { Request, Response } from "express";
import Echo from "../../helpers/@response";
import { logger } from "../../helpers/@logger";
import { shareStore } from "../../models/share/shareStore";
import { hashToken, newHostToken } from "../middleware/header/hostToken";

export default class ShareCreate {
    req: Request;
    res: Response;

    constructor(req: Request, res: Response) {
        this.req = req;
        this.res = res;
    }

    async execute() {
        try {
            const { shareId, memberId, payload } = this.req.body;
            const now = Date.now();
            const hostToken = newHostToken();
            const created = await shareStore().create({
                shareId,
                hostTokenHash: hashToken(hostToken),
                hostMemberId: memberId,
                version: 1,
                payloadRef: "",
                createdAt: now,
                lastActiveAt: now,
                members: {},
            }, payload);
            if (!created) return Echo.Conflict(this.res, "share already exists");
            // The host token is returned once and stored only as a hash.
            Echo.Passed(this.res, { shareId, hostToken, version: 1 });
        } catch (error) {
            logger.error("shareCreate: failed", { error } as any);
            Echo.Failed(this.res, error as Error);
        }
    }
}
