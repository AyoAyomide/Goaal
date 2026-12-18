import { rateLimit } from "express-rate-limit";
import ServiceConfig from "../../../constants/config";

// Caps new shares per address, on top of the service-wide request limit.
export default rateLimit({
    windowMs: 60 * 60 * 1000,
    max: ServiceConfig.rateLimit.createLimitPerHour,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        code: 429,
        data: { message: "too many requests", errors: "too many new shares, try again later" },
        success: false,
    },
});
