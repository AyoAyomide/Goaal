import { NextFunction, Request, Response } from "express";
import ObjectValidator from "../../../helpers/@objectValidator";
import Echo from "../../../helpers/@response";
import { shareIdRule } from "./shareRules";

const compareObject = new ObjectValidator({ ...shareIdRule });

export default (req: Request, res: Response, next: NextFunction) => {
    compareObject.validate(req.body)
        ? next()
        : Echo.Error(res, compareObject.response);
};
