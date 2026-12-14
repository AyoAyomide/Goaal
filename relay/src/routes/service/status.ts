import { Request, Response } from "express";
import Echo from "../../helpers/@response";
import ServiceConfig from "../../constants/config";

export default class Status {
  req: Request;
  res: Response;

  constructor(req: Request, res: Response) {
    this.req = req;
    this.res = res;

  }

  async execute() {
    try {
      Echo.Passed(this.res, {
        message: "service is up and running",
        status: "ok",
        environment: ServiceConfig.service.environment,
        timestamp: new Date().toISOString(),
        uptimeSeconds: Math.round(process.uptime()),
      });
    }
    catch (error) {
      Echo.Failed(this.res, error as Error);
    }
  }
}
