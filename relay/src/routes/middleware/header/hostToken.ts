import crypto from "crypto";

export const newHostToken = (): string => crypto.randomBytes(32).toString("base64url");

export const hashToken = (token: string): string =>
    crypto.createHash("sha256").update(token).digest("hex");

// Constant-time comparison of a presented token against a stored hash.
export const tokenMatches = (token: unknown, hash: string): boolean => {
    if (typeof token !== "string" || !token || !hash) return false;
    const given = Buffer.from(hashToken(token), "hex");
    const expected = Buffer.from(hash, "hex");
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
};
