import { NextFunction, Request, Response } from "express";
import Echo from "../../../helpers/@response";
import { ShareRecord } from "../../../types/_interface";
import { tokenMatches } from "./hostToken";

// Only the person who created the share holds its host token (from POST /share/create).
// Runs after hydrateShareMD, which put the share in res.locals.
export default (req: Request, res: Response, next: NextFunction) => {
    const share = res.locals.share as ShareRecord;
    tokenMatches(req.get("x-host-token"), share.hostTokenHash)
        ? next()
        : Echo.Forbidden(res, "only the host can do this");
};
