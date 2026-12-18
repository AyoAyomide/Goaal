import { getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import initApp from "../firebase";
import ServiceConfig from "../../constants/config";

// Firebase is only set up when the firebase share store is used, so local runs and
// tests need no credentials.
export default class FirePath {
    private static app() {
        const { serviceAccount, storageBucket } = ServiceConfig.firebase;
        return serviceAccount
            ? initApp.init({ appName: "relay", config: serviceAccount, storageBucket })
            : initApp.default();
    }

    static CoreDB() {
        return getFirestore(FirePath.app());
    }

    static Bucket() {
        return getStorage(FirePath.app()).bucket(ServiceConfig.firebase.storageBucket);
    }

    // goaal_shares/{shareId}: version, host token hash, members, and where the payload is.
    static Shares() {
        return FirePath.CoreDB().collection(ServiceConfig.firebase.collection);
    }

    static Share(shareId: string) {
        if (!shareId) throw new Error("Invalid share ID provided.");
        return FirePath.Shares().doc(shareId);
    }

    // Encrypted payloads live in Cloud Storage: a goal can be far larger than a 1 MB document.
    static PayloadFolder(shareId: string) {
        if (!shareId) throw new Error("Invalid share ID provided.");
        return `shares/${shareId}/`;
    }
}
