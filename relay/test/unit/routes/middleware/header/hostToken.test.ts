import { describe, expect, it } from "vitest";
import { hashToken, newHostToken, tokenMatches } from "../../../../../src/routes/middleware/header/hostToken";

describe("host token", () => {
    it("matches only the token that produced the stored hash", () => {
        const token = newHostToken();
        const hash = hashToken(token);
        expect(tokenMatches(token, hash)).toBe(true);
        expect(tokenMatches(newHostToken(), hash)).toBe(false);
        expect(tokenMatches(undefined, hash)).toBe(false);
        expect(tokenMatches("", hash)).toBe(false);
        expect(tokenMatches(token, "")).toBe(false);
    });
});
