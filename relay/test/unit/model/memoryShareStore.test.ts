import { describe, expect, it } from "vitest";
import MemoryShareStore from "../../../src/models/share/memoryShareStore";

const record = (shareId: string, lastActiveAt = 0) => ({
    shareId, hostTokenHash: "h", hostMemberId: "host", version: 1, payloadRef: "",
    createdAt: 0, lastActiveAt, members: {},
});

describe("MemoryShareStore", () => {
    it("returns copies, so callers cannot change stored records by accident", async () => {
        const store = new MemoryShareStore();
        await store.create(record("a"), { iv: "i", data: "d" });
        const got = await store.get("a");
        got!.version = 99;
        expect((await store.get("a"))!.version).toBe(1);
    });

    it("only updates from the current version", async () => {
        const store = new MemoryShareStore();
        await store.create(record("a"), { iv: "i", data: "d" });
        expect(await store.update("a", 1, { iv: "i", data: "2" }, 1)).toEqual({ status: "ok", version: 2 });
        expect(await store.update("a", 1, { iv: "i", data: "x" }, 2)).toEqual({ status: "conflict", version: 2 });
        expect(await store.update("missing", 1, { iv: "i", data: "x" }, 2)).toEqual({ status: "missing" });
    });

    it("lists shares inactive before a time", async () => {
        const store = new MemoryShareStore();
        await store.create(record("old", 10), { iv: "i", data: "d" });
        await store.create(record("new", 1000), { iv: "i", data: "d" });
        expect(await store.listInactive(500, 10)).toEqual(["old"]);
    });
});
