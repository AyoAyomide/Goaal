import ServiceConfig from "../../constants/config";
import { ShareStore } from "../../types/_interface";
import MemoryShareStore from "./memoryShareStore";

let store: ShareStore | undefined;

// The one store every middleware and service uses. Firebase is loaded only when
// selected, so memory mode never touches Google credentials.
export function shareStore(): ShareStore {
    if (!store) {
        store = ServiceConfig.share.store === "firebase"
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            ? new (require("./firebaseShareStore").default)()
            : new MemoryShareStore();
    }
    return store as ShareStore;
}

// Tests swap in a fresh store.
export function setShareStore(next: ShareStore): void {
    store = next;
}
