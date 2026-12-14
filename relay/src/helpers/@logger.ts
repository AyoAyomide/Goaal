import { createLogger, transports, format } from "winston";
import ServiceConfig from "../constants/config";

const environment = ServiceConfig.service.environment;
const logLevel = ServiceConfig.logging.level;

const serializeError = format((info) => {
  if (info.error instanceof Error) {
    info.error = {
      message: info.error.message,
      stack: info.error.stack,
      name: info.error.name,
    };
  }

  return info;
});

const loggerFormat = format.printf(({ timestamp, level, message, error, ...meta }) => {
  return JSON.stringify({
    environment,
    level,
    severity: level,
    message,
    error,
    ...meta,
  });
});

export const logger = createLogger({
  level: logLevel,
  defaultMeta: {
    environment,
  },
  transports: [new transports.Console()],
  format: format.combine(
    format.timestamp(),
    serializeError(),
    loggerFormat,
  )
});
