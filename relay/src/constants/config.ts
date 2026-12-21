import "dotenv/config";

type ServiceEnvironment = "development" | "test" | "production" | string;

const nodeEnv = process.env.NODE_ENV ?? process.env.ENV ?? "development";

const parseNumber = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const parseCsv = (value: string | undefined): string[] =>
  value === undefined
    ? []
    : value.split(",")
      .map((item) => item.trim())
      .filter(Boolean);

const serviceEnvironment = nodeEnv as ServiceEnvironment;
// Request logs never hold addresses: morgan's combined and common formats start with the caller's IP,
// so production uses this format instead. :route is the path with share IDs hidden (see index.ts).
export const PRIVATE_LOG_FORMAT = ":method :route :status :res[content-length] - :response-time ms";
const logFormat = process.env.LOG_FORMAT ?? (serviceEnvironment === "production" ? PRIVATE_LOG_FORMAT : "dev");
const allowedOrigins = parseCsv(process.env.ALLOWED_URLS ?? process.env.CORS_URL);

export const ServiceConfig = {
  service: {
    nodeEnv,
    environment: serviceEnvironment,
    port: parseNumber(process.env.PORT, 8000),
    trustProxyCount: parseNumber(process.env.TRUST_PROXY_COUNT, 1),
    maxBodyMB: parseNumber(process.env.MAX_BODY_MB, 30),
  },
  logging: {
    level: process.env.LOG_LEVEL ?? (serviceEnvironment === "production" ? "info" : "debug"),
    format: logFormat,
    requestFormat: logFormat,
  },
  cors: {
    allowedOrigins,
    origins: allowedOrigins,
  },
  rateLimit: {
    // A Goaal app polls about every 3 seconds, so allow ~100 requests a minute per address.
    requestLimit: parseNumber(process.env.REQUEST_LIMIT, 600),
    requestDelayMinutes: parseNumber(process.env.REQUEST_DELAY_MIN, 5),
    bypassOrigins: parseCsv(process.env.NO_RATE_LIMIT_URL),
    // New shares per address per hour; stops one caller filling the store.
    createLimitPerHour: parseNumber(process.env.CREATE_LIMIT_PER_HOUR, 30),
  },
  share: {
    // "firebase" stores shares in Firestore and Cloud Storage; "memory" is for local runs and tests.
    store: process.env.SHARE_STORE ?? (serviceEnvironment === "production" ? "firebase" : "memory"),
    maxMembers: parseNumber(process.env.SHARE_MAX_MEMBERS, 100),
    onlineSeconds: parseNumber(process.env.SHARE_ONLINE_SECONDS, 30),
    // Shares nobody has opened for this many days are deleted by POST /v2/share/sweep.
    inactiveDays: parseNumber(process.env.SHARE_INACTIVE_DAYS, 90),
    sweepToken: process.env.SWEEP_TOKEN ?? "",
  },
  firebase: {
    storageBucket: process.env.FIREBASE_STORAGE_BUCKET ?? "",
    serviceAccount: process.env.PROJECT_SA ?? "",
    collection: process.env.SHARE_COLLECTION ?? "goaal_shares",
  },
};

export type ServiceConfigShape = typeof ServiceConfig;

export const validateConfig = (config: ServiceConfigShape = ServiceConfig): void => {
  const undefinedPaths: string[] = [];

  const walk = (value: unknown, path: string): void => {
    if (value === undefined) {
      undefinedPaths.push(path);
      return;
    }

    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, `${path}[${index}]`));
      return;
    }

    if (typeof value === "object" && value !== null) {
      Object.entries(value).forEach(([key, item]) => {
        walk(item, path ? `${path}.${key}` : key);
      });
    }
  };

  walk(config, "ServiceConfig");

  if (undefinedPaths.length > 0) {
    throw new Error(`ServiceConfig contains undefined values: ${undefinedPaths.join(", ")}`);
  }

  if (!["firebase", "memory"].includes(config.share.store)) {
    throw new Error(`SHARE_STORE must be "firebase" or "memory", not "${config.share.store}"`);
  }

  if (config.share.store === "firebase" && !config.firebase.storageBucket) {
    throw new Error("FIREBASE_STORAGE_BUCKET is required when SHARE_STORE is firebase");
  }
};

export default ServiceConfig;
