import {logger} from "../helpers/@logger";

export default class ErrorHandler extends Error {
    isSafe: boolean;

    constructor(m: string, isSafe: boolean, error?: unknown) {
        super(m as string);
        this.isSafe = isSafe;
        // Set the prototype explicitly.
        Object.setPrototypeOf(this, ErrorHandler.prototype);
        if (error)
            logger.error(m, {error});
        else
            logger.error(m);
    }
}