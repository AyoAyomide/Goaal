import { NextFunction, Request, Response } from "express";
import Echo from "../../../helpers/@response";
import { shareStore } from "../../../models/share/shareStore";

// Loads the share named by req.body.shareId once. A missing share means the host
// stopped sharing (or it never existed), which Goaal treats as "sharing ended".
export default async (req: Request, res: Response, next: NextFunction) => {
    try {
        const share = await shareStore().get(req.body.shareId);
        if (!share) return Echo.NotFound(res, "share not found");
        res.locals.share = share;
        next();
    } catch (error) {
        Echo.Failed(res, error as Error);
    }
};
