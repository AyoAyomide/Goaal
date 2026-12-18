// Runs against the Firestore and Storage emulators: npm run test-emulator
import { describe, expect, it } from "vitest";

const emulated = Boolean(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_STORAGE_EMULATOR_HOST);

describe.skipIf(!emulated)("FirebaseShareStore (emulator)", async () => {
    process.env.FIREBASE_STORAGE_BUCKET ??= "demo-goaal-relay.appspot.com";
    const { default: ServiceConfig } = await import("../../src/constants/config");
    ServiceConfig.firebase.storageBucket = process.env.FIREBASE_STORAGE_BUCKET;
    const { default: FirebaseShareStore } = await import("../../src/models/share/firebaseShareStore");
    const { default: FirePath } = await import("../../src/models/config/firepath");
    const store = new FirebaseShareStore();
    const shareId = `emu${Date.now()}`.padEnd(20, "x");
    const files = async () => (await FirePath.Bucket().getFiles({ prefix: FirePath.PayloadFolder(shareId) }))[0].map((file) => file.name);
    const record = { shareId, hostTokenHash: "h", hostMemberId: "host", version: 1, payloadRef: "", createdAt: 1, lastActiveAt: 1, members: {} };

    it("creates once, stores the payload in Storage, and reads it back", async () => {
        expect(await store.create(record, { iv: "iv1", data: "one" })).toBe(true);
        expect(await store.create(record, { iv: "iv1", data: "dup" })).toBe(false);
        const saved = await store.get(shareId);
        expect(saved?.version).toBe(1);
        expect(await store.readPayload(saved!)).toEqual({ iv: "iv1", data: "one" });
        expect(await files()).toHaveLength(1);
    });

    it("updates with compare-and-swap and keeps exactly one payload object", async () => {
        expect(await store.update(shareId, 1, { iv: "iv2", data: "two" }, 2)).toEqual({ status: "ok", version: 2 });
        expect(await store.update(shareId, 1, { iv: "iv3", data: "late" }, 3)).toEqual({ status: "conflict", version: 2 });
        const results = await Promise.all([2, 2, 2].map((base, i) => store.update(shareId, base, { iv: "r", data: `race${i}` }, 4)));
        expect(results.filter((result) => result.status === "ok")).toHaveLength(1);
        const saved = await store.get(shareId);
        expect(saved?.version).toBe(3);
        expect(await files()).toEqual([saved!.payloadRef]);
    });

    it("tracks members, finds inactive shares, and removes everything", async () => {
        await store.saveMember(shareId, "member_one_xxxxxxxx", { joinedAt: 5, lastSeen: 6 }, 6);
        expect((await store.get(shareId))?.members).toEqual({ member_one_xxxxxxxx: { joinedAt: 5, lastSeen: 6 } });
        await store.removeMember(shareId, "member_one_xxxxxxxx");
        expect((await store.get(shareId))?.members).toEqual({});
        expect(await store.listInactive(100, 10)).toContain(shareId);
        await store.remove(shareId);
        expect(await store.get(shareId)).toBeNull();
        expect(await files()).toEqual([]);
        expect(await store.update(shareId, 3, { iv: "x", data: "x" }, 9)).toEqual({ status: "missing" });
        expect(await files()).toEqual([]);
    });
});
