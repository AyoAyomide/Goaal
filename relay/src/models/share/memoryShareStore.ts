import { SharePayload, ShareMember, ShareRecord, ShareStore, UpdateResult } from "../../types/_interface";

// Keeps shares in this process. For local runs and tests: everything is lost on restart,
// and several instances would not see each other's shares.
export default class MemoryShareStore implements ShareStore {
    private shares = new Map<string, { record: ShareRecord; payload: SharePayload }>();

    async get(shareId: string): Promise<ShareRecord | null> {
        const entry = this.shares.get(shareId);
        return entry ? structuredClone(entry.record) : null;
    }

    async create(record: ShareRecord, payload: SharePayload): Promise<boolean> {
        if (this.shares.has(record.shareId)) return false;
        this.shares.set(record.shareId, { record: structuredClone(record), payload });
        return true;
    }

    async readPayload(record: ShareRecord): Promise<SharePayload> {
        const entry = this.shares.get(record.shareId);
        if (!entry) throw new Error("share not found");
        return entry.payload;
    }

    async update(shareId: string, baseVersion: number, payload: SharePayload, now: number): Promise<UpdateResult> {
        const entry = this.shares.get(shareId);
        if (!entry) return { status: "missing" };
        if (entry.record.version !== baseVersion) return { status: "conflict", version: entry.record.version };
        entry.record.version += 1;
        entry.record.lastActiveAt = now;
        entry.payload = payload;
        return { status: "ok", version: entry.record.version };
    }

    async saveMember(shareId: string, memberId: string, member: ShareMember, now: number): Promise<void> {
        const entry = this.shares.get(shareId);
        if (!entry) return;
        entry.record.members[memberId] = member;
        entry.record.lastActiveAt = now;
    }

    async removeMember(shareId: string, memberId: string): Promise<void> {
        delete this.shares.get(shareId)?.record.members[memberId];
    }

    async touch(shareId: string, now: number): Promise<void> {
        const entry = this.shares.get(shareId);
        if (entry) entry.record.lastActiveAt = now;
    }

    async remove(shareId: string): Promise<void> {
        this.shares.delete(shareId);
    }

    async listInactive(before: number, limit: number): Promise<string[]> {
        return [...this.shares.values()]
            .filter(({ record }) => record.lastActiveAt < before)
            .slice(0, limit)
            .map(({ record }) => record.shareId);
    }
}
