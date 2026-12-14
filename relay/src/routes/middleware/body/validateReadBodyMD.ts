import { NextFunction, Request, Response } from "express";
import ObjectValidator from "../../../helpers/@objectValidator";
import Echo from "../../../helpers/@response";
import { memberIdRule, shareIdRule } from "./shareRules";

// knownVersion is the version the caller already has; 0 means none yet.
const compareObject = new ObjectValidator({ ...shareIdRule, ...memberIdRule, knownVersion: "required|integer|min:0" });

export default (req: Request, res: Response, next: NextFunction) => {
    compareObject.validate(req.body)
        ? next()
        : Echo.Error(res, compareObject.response);
};
