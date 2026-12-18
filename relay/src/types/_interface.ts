// Encrypted goal as sent by Goaal. The relay never sees the key, so it cannot read it.
export interface SharePayload {
    iv: string;
    data: string;
}

export interface ShareMember {
    joinedAt: number;
    lastSeen: number;
}

export interface ShareRecord {
    shareId: string;
    hostTokenHash: string;
    hostMemberId: string;
    version: number;
    payloadRef: string;
    createdAt: number;
    lastActiveAt: number;
    members: Record<string, ShareMember>;
}

export type UpdateResult =
    | { status: "ok"; version: number }
    | { status: "conflict"; version: number }
    | { status: "missing" };

export interface ShareStore {
    get(shareId: string): Promise<ShareRecord | null>;
    // Returns false when the share ID is already taken.
    create(record: ShareRecord, payload: SharePayload): Promise<boolean>;
    readPayload(record: ShareRecord): Promise<SharePayload>;
    // Compare-and-swap on the version, so two saves never overwrite each other.
    update(shareId: string, baseVersion: number, payload: SharePayload, now: number): Promise<UpdateResult>;
    saveMember(shareId: string, memberId: string, member: ShareMember, now: number): Promise<void>;
    removeMember(shareId: string, memberId: string): Promise<void>;
    // Marks the share as used, so the inactivity sweep keeps it.
    touch(shareId: string, now: number): Promise<void>;
    remove(shareId: string): Promise<void>;
    listInactive(before: number, limit: number): Promise<string[]>;
}
