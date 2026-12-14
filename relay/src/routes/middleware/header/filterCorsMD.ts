import cors from "cors";
import ServiceConfig from "../../../constants/config";

const allowedOrigins = new Set(ServiceConfig.cors.allowedOrigins);

export const isOriginAllowed = (origin?: string): boolean => {
    return !origin || allowedOrigins.has(origin);
};

export const filterCorsMD = cors({
    origin(origin, callback) {
        if (isOriginAllowed(origin)) {
            return callback(null, true);
        }

        return callback(null, false);
    },

    methods: ["GET", "POST", "OPTIONS"],

    allowedHeaders: [
        "content-type",
        "x-host-token",
        "x-request-id",
    ],

    maxAge: 3600,
    optionsSuccessStatus: 204,
});

export default filterCorsMD;