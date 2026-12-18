import { NextFunction, Request, Response } from "express";
import ServiceConfig from "../../../constants/config";
import Echo from "../../../helpers/@response";
import { hashToken, tokenMatches } from "./hostToken";

// The cleanup route is for a scheduler (for example Cloud Scheduler), not for Goaal.
// With no SWEEP_TOKEN set, the route is off.
export default (req: Request, res: Response, next: NextFunction) => {
    const token = ServiceConfig.share.sweepToken;
    const presented = (req.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    token && tokenMatches(presented, hashToken(token))
        ? next()
        : Echo.Forbidden(res, "invalid sweep token");
};
