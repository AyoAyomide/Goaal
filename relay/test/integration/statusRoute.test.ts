import { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import routes from "../../src/routes/routes";

describe("GET /v2/status", () => {
  it('should return the service status payload', async () => {
    const router = routes() as any;
    const route = router.stack.find((layer: any) => layer.route?.path === "/status" && layer.route.methods.get);
    const handler = route.route.stack[0].handle;
    const res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    };

    handler({} as Request, res as unknown as Response);
    await Promise.resolve();

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ message: "service is up and running" }),
    }));
  });
});
