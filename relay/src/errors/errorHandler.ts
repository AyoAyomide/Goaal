import {Request, Response, NextFunction} from "express";
import Echo from "../helpers/@response";
import {logger} from "../helpers/@logger";

function generalError(error: any, req: Request, res: Response, next: NextFunction) {
  if (error instanceof SyntaxError && 'body' in error) {
    return Echo.Error(res, "invalid request body");
  } else if (error?.type === "entity.too.large") {
    return res.status(413).json({
      code: 413,
      data: { message: "request too large", errors: "the shared goal is too large for this relay" },
      success: false,
    });
  } else {
    logger.error("unhandled request error", { error, path: req.originalUrl, method: req.method });
    return Echo.Failed(res, error);
  }
}

function invalidRoute(req: Request, res: Response) {
  return Echo.NotFound(res, `route ${req.originalUrl} was not found`);
}

export default [generalError, invalidRoute];
