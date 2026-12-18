import { beforeEach, describe, expect, it, vi } from "vitest";
import Status from '../../../src/routes/service/status';
import { Request, Response } from "express";
import Echo from "../../../src/helpers/@response";

describe('Status class', () => {
  let status: Status;

  beforeEach(() => {
    status = new Status({} as Request, { status: vi.fn().mockReturnThis(), json: vi.fn() } as unknown as Response);
    vi.restoreAllMocks();
  });

  describe('execute', () => {
    it('should send the current status message', async () => {
      const responseSpy = vi.spyOn(Echo, "Passed").mockImplementation(() => ({}) as Response);

      await status.execute();

      expect(responseSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          message: "service is up and running",
          status: "ok",
          environment: expect.any(String),
          timestamp: expect.any(String),
          uptimeSeconds: expect.any(Number),
        })
      );
    });
  });
});
