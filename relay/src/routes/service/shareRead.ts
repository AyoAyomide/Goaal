import { Request, Response } from "express";
import Echo from "../../helpers/@response";
import { logger } from "../../helpers/@logger";
import ServiceConfig from "../../constants/config";
import { shareStore } from "../../models/share/shareStore";
import { ShareRecord } from "../../types/_interface";

// Presence is saved at most this often, so polling does not write on every request.
const PRESENCE_WRITE_MS = 10 * 1000;

export default class ShareRead {
    req: Request;
    res: Response;

    constructor(req: Request, res: Response) {
        this.req = req;
        this.res = res;
    }

    async execute() {
        try {
            const share = this.res.locals.share as ShareRecord;
            const { memberId, knownVersion } = this.req.body;
            const now = Date.now();
            if (memberId !== share.hostMemberId) {
                const member = share.members[memberId];
                const stale = !member || now - member.lastSeen >= PRESENCE_WRITE_MS;
                if (stale) await shareStore().saveMember(share.shareId, memberId, { joinedAt: member?.joinedAt ?? now, lastSeen: now }, now);
            } else if (now - share.lastActiveAt >= ServiceConfig.share.onlineSeconds * 1000) {
                await shareStore().touch(share.shareId, now);
            }
            // Send the payload only when the caller does not have this version yet.
            const payload = knownVersion === share.version ? null : await shareStore().readPayload(share);
            Echo.Passed(this.res, { version: share.version, payload });
        } catch (error) {
            logger.error("shareRead: failed", { error } as any);
            Echo.Failed(this.res, error as Error);
        }
    }
}
