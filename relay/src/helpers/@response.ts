import {Response} from "express";
import {logger} from "./@logger";

export default class Echo {

  // Method for a successful response
  static Passed(res: Response, data: any): Response {

    return res.status(200).json({
      code: 200,
      data,
      success: true,
    });
  }

  // Method for errors response
  static Error(res: Response, resError: object | string, error?: Error): Response {

    if (error instanceof Error) logger.error(error);

    return res.status(400).json({
      code: 400,
      data: {
        message: "unable to perform operation",
        errors: resError,
      },
      success: false,
    });

  }

  // Method for errors response
  static ErrorService(res: Response, resError: string): Response {
    logger.error(resError);
    return Echo.Error(res, resError);
  }

  // Method for a not found response
  static NotFound(res: Response, errors: string): Response {
    return res.status(404).json({
      code: 404,
      data: {
        message: "request not found",
        errors,
      },
      success: false,
    });
  }

  // Method for a server error response
  static Failed(res: Response, error?: Error): Response {

    if (error)
      logger.error(error);

    return res.status(500).json({
      code: 500,
      data: {
        message: "error from server",
        errors: "try again",
      },
      success: false,
    });
  }

  // Method for a stale write: someone else saved first.
  static Conflict(res: Response, errors: string, extra: object = {}): Response {
    return res.status(409).json({
      code: 409,
      data: {
        message: "conflict",
        errors,
        ...extra,
      },
      success: false,
    });
  }

  static Forbidden(res: Response, errors: string): Response {
    return res.status(403).json({
      code: 403,
      data: {
        message: "permission denied",
        errors,
      },
      success: false,
    });
  }

  static ErrorPub(res: Response, error?: Error | string): Response {
    logger.error(error);

    return res.status(200).json({
      code: 200,
      data: {
        message: "unable to perform operation",
        reason: error,
      },
      success: false,
    });
  }

}