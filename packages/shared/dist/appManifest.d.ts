export type TradaAppKind = 'platform-host' | 'business-app' | 'shared-tool';
export type AppLifecycle = 'active' | 'retiring';
export interface AppWorkspace {
    workspace: string;
    packageName: string;
    sourceRoots: readonly string[];
}
export interface TradaAppManifestEntry<Key extends string = string> {
    key: Key;
    technicalKey: string;
    label: string;
    kind: TradaAppKind;
    lifecycle: AppLifecycle;
    successorKey?: Key;
    /** Lifecycle metadata never changes this value implicitly. */
    runtimeEnabled: boolean;
    /** Whether PassAuth may currently issue the module grant. */
    grantable: boolean;
    localPort: number;
    publicBasePath: string;
    apiBasePath: string;
    frontend: AppWorkspace;
    backend: AppWorkspace;
}
export interface TradaAppManifest<Key extends string = string> {
    schemaVersion: 1;
    apps: readonly TradaAppManifestEntry<Key>[];
}
export declare function parseTradaAppManifest(value: unknown): TradaAppManifest<string>;
export declare const TRADA_APP_MANIFEST: readonly [{
    readonly key: "passauth";
    readonly technicalKey: "passauth";
    readonly label: "PassAuth";
    readonly kind: "platform-host";
    readonly lifecycle: "active";
    readonly runtimeEnabled: true;
    readonly grantable: false;
    readonly localPort: 5176;
    readonly publicBasePath: "/trada/passauth/";
    readonly apiBasePath: "/trada/passauth/api";
    readonly frontend: {
        readonly workspace: "frontend/apps/platform";
        readonly packageName: "@trada/platform-web";
        readonly sourceRoots: readonly ["src", "static"];
    };
    readonly backend: {
        readonly workspace: "backend/apps/platform";
        readonly packageName: "@trada/platform-api";
        readonly sourceRoots: readonly ["server"];
    };
}, {
    readonly key: "formdesk";
    readonly technicalKey: "formdesk";
    readonly label: "FormDesk";
    readonly kind: "business-app";
    readonly lifecycle: "active";
    readonly runtimeEnabled: true;
    readonly grantable: true;
    readonly localPort: 8791;
    readonly publicBasePath: "/trada/formdesk/";
    readonly apiBasePath: "/trada/formdesk/api";
    readonly frontend: {
        readonly workspace: "frontend/apps/formdesk";
        readonly packageName: "@trada/formdesk-web";
        readonly sourceRoots: readonly ["src", "shared"];
    };
    readonly backend: {
        readonly workspace: "backend/apps/formdesk";
        readonly packageName: "@trada/formdesk-api";
        readonly sourceRoots: readonly ["server", "shared"];
    };
}, {
    readonly key: "stoka";
    readonly technicalKey: "stoka";
    readonly label: "Stoka";
    readonly kind: "business-app";
    readonly lifecycle: "active";
    readonly runtimeEnabled: true;
    readonly grantable: true;
    readonly localPort: 3000;
    readonly publicBasePath: "/trada/stoka/";
    readonly apiBasePath: "/trada/stoka/api";
    readonly frontend: {
        readonly workspace: "frontend/apps/stoka";
        readonly packageName: "@trada/stoka-web";
        readonly sourceRoots: readonly ["src"];
    };
    readonly backend: {
        readonly workspace: "backend/apps/stoka";
        readonly packageName: "@trada/stoka-api";
        readonly sourceRoots: readonly ["server"];
    };
}, {
    readonly key: "seal";
    readonly technicalKey: "seal";
    readonly label: "Seal";
    readonly kind: "business-app";
    readonly lifecycle: "active";
    readonly runtimeEnabled: true;
    readonly grantable: true;
    readonly localPort: 8792;
    readonly publicBasePath: "/trada/seal/";
    readonly apiBasePath: "/trada/seal/api";
    readonly frontend: {
        readonly workspace: "frontend/apps/seal";
        readonly packageName: "@trada/seal-web";
        readonly sourceRoots: readonly ["src", "shared"];
    };
    readonly backend: {
        readonly workspace: "backend/apps/seal";
        readonly packageName: "@trada/seal-api";
        readonly sourceRoots: readonly ["server", "shared"];
    };
}, {
    readonly key: "fapiaorule";
    readonly technicalKey: "fapiaorule";
    readonly label: "Fapiao";
    readonly kind: "shared-tool";
    readonly lifecycle: "retiring";
    readonly successorKey: "expenses";
    readonly runtimeEnabled: true;
    readonly grantable: true;
    readonly localPort: 8793;
    readonly publicBasePath: "/trada/fapiao/";
    readonly apiBasePath: "/trada/fapiao/api";
    readonly frontend: {
        readonly workspace: "frontend/apps/fapiaorule";
        readonly packageName: "@trada/fapiaorule-web";
        readonly sourceRoots: readonly ["src"];
    };
    readonly backend: {
        readonly workspace: "backend/apps/fapiaorule";
        readonly packageName: "@trada/fapiaorule-api";
        readonly sourceRoots: readonly ["server"];
    };
}, {
    readonly key: "expenses";
    readonly technicalKey: "expenses";
    readonly label: "Expenses";
    readonly kind: "business-app";
    readonly lifecycle: "active";
    readonly runtimeEnabled: true;
    readonly grantable: true;
    readonly localPort: 8794;
    readonly publicBasePath: "/trada/expenses/";
    readonly apiBasePath: "/trada/expenses/api";
    readonly frontend: {
        readonly workspace: "frontend/apps/expenses";
        readonly packageName: "@trada/expenses-web";
        readonly sourceRoots: readonly ["src"];
    };
    readonly backend: {
        readonly workspace: "backend/apps/expenses";
        readonly packageName: "@trada/expenses-api";
        readonly sourceRoots: readonly ["server"];
    };
}];
export type TradaAppEntry = (typeof TRADA_APP_MANIFEST)[number];
export type AppKey = TradaAppEntry['key'];
export type RuntimeEnabledAppEntry = Extract<TradaAppEntry, {
    readonly runtimeEnabled: true;
}>;
export type RuntimeEnabledAppKey = RuntimeEnabledAppEntry['key'];
export type GrantableAppEntry = Extract<TradaAppEntry, {
    readonly grantable: true;
}>;
export type ModuleKey = GrantableAppEntry['key'];
export declare const APP_KEYS: readonly AppKey[];
export declare const RUNTIME_ENABLED_APPS: RuntimeEnabledAppEntry[];
export declare const MODULE_KEYS: readonly ModuleKey[];
export declare function getTradaApp<Key extends AppKey>(key: Key): Extract<TradaAppEntry, {
    readonly key: Key;
}>;
export declare function parseModuleKey(value: string): ModuleKey | null;
