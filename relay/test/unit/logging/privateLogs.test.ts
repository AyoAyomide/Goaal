import { readdirSync, readFileSync, statSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "vitest";
import { PRIVATE_LOG_FORMAT } from "../../../src/constants/config";

const sources = (folder: string): string[] => readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory() ? sources(path) : path.endsWith(".ts") ? [path] : [];
});

describe("logs keep no addresses", () => {
    it("the production request log format has no IP", () => {
        expect(PRIVATE_LOG_FORMAT).not.toMatch(/remote-addr|remote-user/);
    });

    it("no source logs req.ip or uses an IP log format", () => {
        for (const file of sources(join(__dirname, "../../../src"))) {
            const text = readFileSync(file, "utf8");
            expect(text, file).not.toMatch(/req\.ip\b|req\.ips\b|x-forwarded-for|"combined"|"common"/i);
        }
    });
});
