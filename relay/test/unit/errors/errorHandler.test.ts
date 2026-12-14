import { NextFunction, Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import errorHandlers from "../../../src/errors/errorHandler";
import Echo from "../../../src/helpers/@response";
import { logger } from "../../../src/helpers/@logger";

describe("errorHandler", () => {
  const generalError = errorHandlers[0] as (
    error: unknown,
    req: Request,
    res: Response,
    next: NextFunction
  ) => Response;
  const invalidRoute = errorHandlers[1] as (req: Request, res: Response) => Response;
  let res: Response;

  beforeEach(() => {
    res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    } as unknown as Response;
    vi.restoreAllMocks();
  });

  it("should return a bad request for malformed JSON bodies", () => {
    const errorSpy = vi.spyOn(Echo, "Error").mockReturnValue(res);
    const syntaxError = new SyntaxError("Unexpected token") as SyntaxError & { body?: string };
    syntaxError.body = "{";

    generalError(
      syntaxError,
      { originalUrl: "/v2/time", method: "POST" } as Request,
      res,
      vi.fn()
    );

    expect(errorSpy).toHaveBeenCalledWith(res, "invalid request body");
  });

  it("should log and return a server error for unhandled exceptions", () => {
    const loggerSpy = vi.spyOn(logger, "error").mockImplementation(() => logger);
    const failedSpy = vi.spyOn(Echo, "Failed").mockReturnValue(res);
    const error = new Error("boom");

    generalError(
      error,
      { originalUrl: "/v2/error", method: "POST" } as Request,
      res,
      vi.fn()
    );

    expect(loggerSpy).toHaveBeenCalledWith(
      "unhandled request error",
      expect.objectContaining({
        error,
        path: "/v2/error",
        method: "POST",
      })
    );
    expect(failedSpy).toHaveBeenCalledWith(res, error);
  });

  it("should return a descriptive not found response", () => {
    const notFoundSpy = vi.spyOn(Echo, "NotFound").mockReturnValue(res);

    invalidRoute({ originalUrl: "/v2/missing" } as Request, res);

    expect(notFoundSpy).toHaveBeenCalledWith(res, "route /v2/missing was not found");
  });
});
