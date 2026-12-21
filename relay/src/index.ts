import "express-async-errors"; // catch unhandled errors and send it to the error handler
import crypto from "crypto";
import express, { Express, Request } from "express";
import { Server } from "http";
import morgan from "morgan";
import helmet from "helmet";
import { rateLimit } from 'express-rate-limit'
import routes from "./routes/routes";
import errorHandler from "./errors/errorHandler";
import { logger } from "./helpers/@logger";
import ServiceConfig, { validateConfig } from "./constants/config";

validateConfig();

const app: Express = express();
const port = ServiceConfig.service.port;
const environment = ServiceConfig.service.environment;
const requestLogFormat = ServiceConfig.logging.format;
const trustProxyCount = ServiceConfig.service.trustProxyCount;
const allowedUrls = ServiceConfig.rateLimit.bypassOrigins;
const requestDelayMinutes = ServiceConfig.rateLimit.requestDelayMinutes;
const requestLimit = ServiceConfig.rateLimit.requestLimit;

app.disable("x-powered-by");
app.set("trust proxy", trustProxyCount);

app.use((req, res, next) => {
  const requestId = req.get("x-request-id") || crypto.randomUUID();
  req.headers["x-request-id"] = requestId;
  res.setHeader("x-request-id", requestId);
  next();
});

const limiter = rateLimit({
  windowMs: requestDelayMinutes * 60 * 1000,
  max: requestLimit,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    code: 429,
    data: {
      message: "too many requests",
      errors: "rate limit exceeded",
    },
    success: false,
  },
  skip: (req: Request) => {
    const origin = req.get("origin");
    return allowedUrls.includes(origin as string);
  },
  handler: (req, res, _next, options) => {
    // No address or share ID in logs.
    logger.warn("rate limit exceeded", {
      path: req.path.replace(/\/s\/[^/]+/, "/s/:shareId"),
      method: req.method,
    });

    res.status(options.statusCode).json(options.message);
  },
});

// The request path without the share ID that old share links carry.
morgan.token("route", (req: Request) => (req.originalUrl || req.url || "").split("?")[0].replace(/\/s\/[^/]+/, "/s/:shareId"));
app.use(morgan(requestLogFormat));
app.use(helmet());
app.use(express.json({ limit: `${ServiceConfig.service.maxBodyMB}mb` }));
app.use(limiter);

app.use("/v2", routes());

app.use(errorHandler);

export const startServer = (listenPort: number | string = port): Server => app.listen(listenPort, () => {
    logger.info("goaal relay listening", {
      url: `http://localhost:${listenPort}/v2`,
      environment,
      store: ServiceConfig.share.store,
    });
  });

let server: Server | undefined;
if (ServiceConfig.service.environment !== "test")
  server = startServer(port);

export { app, server };
export default app;
