/*
Generic Firebase Admin initialization helper.

Supports multiple Firebase projects. The `init()` method handles named
apps with explicit service account credentials. The `default()` method
uses Application Default Credentials for the primary project.

Usage:
    import initApp from "./src/models/firebase";

    // Default app (ADC — works on Cloud Run / local gcloud auth)
    const app = initApp.default();
    const db = getFirestore(app);

    // Named app with explicit SA JSON from env var
    const namedApp = initApp.init({ appName: "relay", config: ServiceConfig.firebase.serviceAccount });
*/

import { initializeApp, cert, getApps, getApp, applicationDefault } from "firebase-admin/app";
import ServiceConfig from "../constants/config";

interface InitConfig {
    appName: string;
    config?: string;
    storageBucket?: string;
}

class initApp {
    static getInit(appName: string): boolean {
        const apps = getApps().map((app) => app.name);
        return apps.includes(appName);
    }

    static init({ appName, config, storageBucket }: InitConfig) {
        try {
            if (!config) {
                throw new Error(`Firebase SA config not found for "${appName}" — check env var`);
            }

            return initApp.getInit(appName)
                ? getApp(appName)
                : initializeApp(
                    {
                        credential: cert(JSON.parse(config)),
                        storageBucket,
                    },
                    appName
                );
        } catch (error) {
            throw new Error(`Unable to connect to Firebase project "${appName}": ${(error as Error).message}`);
        }
    }

    static default() {
        return initApp.getInit("[DEFAULT]")
            ? getApp()
            : initializeApp({
                credential: applicationDefault(),
                storageBucket: ServiceConfig.firebase.storageBucket,
            });
    }

}

export default initApp;
