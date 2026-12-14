import crypto from "crypto";
import { FieldPath, FieldValue } from "firebase-admin/firestore";
import FirePath from "../config/firepath";
import { logger } from "../../helpers/@logger";
import { SharePayload, ShareMember, ShareRecord, ShareStore, UpdateResult } from "../../types/_interface";

const ALREADY_EXISTS = 6;

// Share records in Firestore, encrypted payloads in Cloud Storage. A payload is written
// to a new object first and only then made current inside a transaction, so a failed or
// losing save never leaves the share pointing at a half-written object.
export default class FirebaseShareStore implements ShareStore {
    private async writePayload(shareId: string, version: number, payload: SharePayload): Promise<string> {
        const ref = `${FirePath.PayloadFolder(shareId)}${version}-${crypto.randomUUID()}.json`;
        await FirePath.Bucket().file(ref).save(JSON.stringify(payload), {
            contentType: "application/json",
            resumable: false,
        });
        return ref;
    }

    private async deletePayload(ref: string): Promise<void> {
        await FirePath.Bucket().file(ref).delete({ ignoreNotFound: true }).catch((error) => {
            logger.warn("share: could not delete payload", { ref, error });
        });
    }

    async get(shareId: string): Promise<ShareRecord | null> {
        const snapshot = await FirePath.Share(shareId).get();
        return snapshot.exists ? (snapshot.data() as ShareRecord) : null;
    }

    async create(record: ShareRecord, payload: SharePayload): Promise<boolean> {
        const payloadRef = await this.writePayload(record.shareId, record.version, payload);
        try {
            await FirePath.Share(record.shareId).create({ ...record, payloadRef });
            return true;
        } catch (error) {
            await this.deletePayload(payloadRef);
            if ((error as { code?: number }).code === ALREADY_EXISTS) return false;
            throw error;
        }
    }

    async readPayload(record: ShareRecord): Promise<SharePayload> {
        const [contents] = await FirePath.Bucket().file(record.payloadRef).download();
        return JSON.parse(contents.toString("utf8")) as SharePayload;
    }

    async update(shareId: string, baseVersion: number, payload: SharePayload, now: number): Promise<UpdateResult> {
        const payloadRef = await this.writePayload(shareId, baseVersion + 1, payload);
        const reference = FirePath.Share(shareId);
        let previousRef = "";
        const result = await FirePath.CoreDB().runTransaction(async (transaction): Promise<UpdateResult> => {
            const snapshot = await transaction.get(reference);
            if (!snapshot.exists) return { status: "missing" };
            const record = snapshot.data() as ShareRecord;
            if (record.version !== baseVersion) return { status: "conflict", version: record.version };
            previousRef = record.payloadRef;
            transaction.update(reference, { version: baseVersion + 1, payloadRef, lastActiveAt: now });
            return { status: "ok", version: baseVersion + 1 };
        });
        await this.deletePayload(result.status === "ok" ? previousRef : payloadRef);
        return result;
    }

    async saveMember(shareId: string, memberId: string, member: ShareMember, now: number): Promise<void> {
        await FirePath.Share(shareId).update(new FieldPath("members", memberId), member, "lastActiveAt", now)
            .catch((error) => logger.warn("share: could not save member", { shareId, error }));
    }

    async removeMember(shareId: string, memberId: string): Promise<void> {
        await FirePath.Share(shareId).update(new FieldPath("members", memberId), FieldValue.delete());
    }

    async touch(shareId: string, now: number): Promise<void> {
        await FirePath.Share(shareId).update({ lastActiveAt: now })
            .catch((error) => logger.warn("share: could not mark share active", { shareId, error }));
    }

    async remove(shareId: string): Promise<void> {
        await FirePath.Share(shareId).delete();
        await FirePath.Bucket().deleteFiles({ prefix: FirePath.PayloadFolder(shareId) });
    }

    async listInactive(before: number, limit: number): Promise<string[]> {
        const snapshot = await FirePath.Shares().where("lastActiveAt", "<", before).limit(limit).get();
        return snapshot.docs.map((doc) => doc.id);
    }
}
