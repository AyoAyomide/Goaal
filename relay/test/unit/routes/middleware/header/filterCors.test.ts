import { afterEach, describe, expect, it, vi } from "vitest";

async function load(origins: string) {
    vi.resetModules();
    vi.stubEnv("ALLOWED_URLS", origins);
    return import("../../../../../src/routes/middleware/header/filterCorsMD");
}

afterEach(() => vi.unstubAllEnvs());

describe("filterCorsMD", () => {
    it("allows calls without an origin, which is how Goaal's local server calls the relay", async () => {
        const { isOriginAllowed } = await load("");
        expect(isOriginAllowed(undefined)).toBe(true);
    });

    it("allows only listed browser origins", async () => {
        const { isOriginAllowed } = await load("https://app.example.com");
        expect(isOriginAllowed("https://app.example.com")).toBe(true);
        expect(isOriginAllowed("https://evil.example.com")).toBe(false);
    });
});
