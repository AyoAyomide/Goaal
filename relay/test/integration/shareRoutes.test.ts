import { AddressInfo } from "net";
import { Server } from "http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startServer } from "../../src/index";
import { setShareStore } from "../../src/models/share/shareStore";
import MemoryShareStore from "../../src/models/share/memoryShareStore";
import ServiceConfig from "../../src/constants/config";

let server: Server;
let base = "";

const id = (seed: string) => `${seed}`.padEnd(22, "x");
const payload = (text: string) => ({ iv: "AAAAAAAAAAAAAAAA", data: Buffer.from(text).toString("base64url") });

async function call(path: string, body?: object, headers: Record<string, string> = {}) {
    const response = await fetch(`${base}/v2${path}`, {
        method: body ? "POST" : "GET",
        headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    let json: any = text;
    try { json = JSON.parse(text); } catch { /* plain text */ }
    return { status: response.status, body: json };
}

async function createShare(shareId = id("share1"), host = id("host1")) {
    const created = await call("/share/create", { shareId, memberId: host, payload: payload("v1") });
    expect(created.status).toBe(200);
    return { shareId, host, hostToken: created.body.data.hostToken as string };
}

beforeAll(async () => {
    server = startServer(0);
    await new Promise((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => setShareStore(new MemoryShareStore()));

describe("share routes", () => {
    it("reports status", async () => {
        const status = await call("/status");
        expect(status.status).toBe(200);
        expect(status.body).toMatchObject({ code: 200, success: true, data: { status: "ok" } });
    });

    it("creates a share once and returns the host token only to the creator", async () => {
        const { shareId, hostToken } = await createShare();
        expect(hostToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
        const again = await call("/share/create", { shareId, memberId: id("other"), payload: payload("x") });
        expect(again.status).toBe(409);
    });

    it("sends the payload only when the caller is behind", async () => {
        const { shareId } = await createShare();
        const first = await call("/share/read", { shareId, memberId: id("member1"), knownVersion: 0 });
        expect(first.body.data).toEqual({ version: 1, payload: payload("v1") });
        const same = await call("/share/read", { shareId, memberId: id("member1"), knownVersion: 1 });
        expect(same.body.data).toEqual({ version: 1, payload: null });
    });

    it("saves with compare-and-swap so a stale save is refused", async () => {
        const { shareId, host } = await createShare();
        await call("/share/read", { shareId, memberId: id("member1"), knownVersion: 0 });
        const saved = await call("/share/update", { shareId, memberId: id("member1"), baseVersion: 1, payload: payload("v2") });
        expect(saved.body.data).toEqual({ version: 2 });
        const stale = await call("/share/update", { shareId, memberId: host, baseVersion: 1, payload: payload("old") });
        expect(stale.status).toBe(409);
        expect(stale.body.data.version).toBe(2);
        const read = await call("/share/read", { shareId, memberId: host, knownVersion: 1 });
        expect(read.body.data.payload).toEqual(payload("v2"));
    });

    it("refuses saves from someone who never joined", async () => {
        const { shareId } = await createShare();
        const save = await call("/share/update", { shareId, memberId: id("stranger"), baseVersion: 1, payload: payload("x") });
        expect(save.status).toBe(403);
    });

    it("counts joined and online members for the host only, without counting the host", async () => {
        const { shareId, host, hostToken } = await createShare();
        await call("/share/read", { shareId, memberId: host, knownVersion: 0 });
        await call("/share/read", { shareId, memberId: id("member1"), knownVersion: 0 });
        await call("/share/read", { shareId, memberId: id("member2"), knownVersion: 0 });
        const members = await call("/share/members", { shareId }, { "x-host-token": hostToken });
        expect(members.body.data).toEqual({ joined: 2, online: 2 });
        const forbidden = await call("/share/members", { shareId }, { "x-host-token": "wrong" });
        expect(forbidden.status).toBe(403);
        await call("/share/leave", { shareId, memberId: id("member2") });
        const after = await call("/share/members", { shareId }, { "x-host-token": hostToken });
        expect(after.body.data).toEqual({ joined: 1, online: 1 });
    });

    it("lets only the host stop sharing, after which the share is gone for everyone", async () => {
        const { shareId, hostToken } = await createShare();
        const denied = await call("/share/stop", { shareId });
        expect(denied.status).toBe(403);
        const stopped = await call("/share/stop", { shareId }, { "x-host-token": hostToken });
        expect(stopped.body.data).toEqual({ stopped: true });
        const read = await call("/share/read", { shareId, memberId: id("member1"), knownVersion: 1 });
        expect(read.status).toBe(404);
    });

    it("refuses new members when the share is full", async () => {
        const max = ServiceConfig.share.maxMembers;
        ServiceConfig.share.maxMembers = 1;
        try {
            const { shareId } = await createShare();
            expect((await call("/share/read", { shareId, memberId: id("member1"), knownVersion: 0 })).status).toBe(200);
            expect((await call("/share/read", { shareId, memberId: id("member2"), knownVersion: 0 })).status).toBe(403);
            expect((await call("/share/read", { shareId, memberId: id("member1"), knownVersion: 1 })).status).toBe(200);
        } finally {
            ServiceConfig.share.maxMembers = max;
        }
    });

    it("rejects malformed IDs and payloads", async () => {
        const bad = await call("/share/create", { shareId: "../etc", memberId: id("host"), payload: payload("x") });
        expect(bad.status).toBe(400);
        const noPayload = await call("/share/create", { shareId: id("share9"), memberId: id("host") });
        expect(noPayload.status).toBe(400);
        const badData = await call("/share/create", { shareId: id("share9"), memberId: id("host"), payload: { iv: "AAAAAAAAAAAAAAAA", data: "not base64url!" } });
        expect(badData.status).toBe(400);
    });

    it("sweeps inactive shares only with the sweep token", async () => {
        const { shareId } = await createShare();
        const days = ServiceConfig.share.inactiveDays;
        ServiceConfig.share.inactiveDays = -1;
        try {
            expect((await call("/share/sweep", {})).status).toBe(403);
            ServiceConfig.share.sweepToken = "sweep-secret";
            const swept = await call("/share/sweep", {}, { authorization: "Bearer sweep-secret" });
            expect(swept.body.data.removed).toBe(1);
            expect((await call("/share/read", { shareId, memberId: id("m"), knownVersion: 0 })).status).toBe(404);
        } finally {
            ServiceConfig.share.inactiveDays = days;
            ServiceConfig.share.sweepToken = "";
        }
    });

    it("explains share links opened in a browser", async () => {
        const page = await call(`/s/${id("share1")}`);
        expect(page.status).toBe(200);
        expect(page.body).toContain("Join shared goal");
    });
});
