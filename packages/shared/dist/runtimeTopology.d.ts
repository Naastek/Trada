import type { ModuleKey } from './moduleAccess';
export declare const SHARED_TOOL_KEYS: readonly ["fapiaorule"];
export type SharedToolKey = (typeof SHARED_TOOL_KEYS)[number];
export type RuntimeAppKey = ModuleKey | SharedToolKey | 'passauth';
export declare const TRADA_LOCAL_PORTS: {
    readonly formdesk: 8791;
    readonly stoka: 3000;
    readonly seal: 8792;
    readonly fapiaorule: 8793;
    readonly expenses: 8794;
    readonly passauth: 5176;
};
export declare const TRADA_PUBLIC_ROOT_PATH = "/trada";
export declare const TRADA_PUBLIC_ROOT_WITH_SLASH = "/trada/";
export declare const TRADA_LOGIN_PATH = "/trada/login";
export declare const TRADA_ACCOUNT_CENTER_PATH = "/trada/account-center";
export declare const TRADA_DEPLOY_BASE_PATHS: {
    readonly formdesk: "/trada/formdesk/";
    readonly stoka: "/trada/stoka/";
    readonly seal: "/trada/seal/";
    readonly fapiaorule: "/trada/fapiao/";
    readonly expenses: "/trada/expenses/";
    readonly passauth: "/trada/passauth/";
};
export declare const TRADA_API_BASE_PATHS: {
    readonly formdesk: "/trada/formdesk/api";
    readonly stoka: "/trada/stoka/api";
    readonly seal: "/trada/seal/api";
    readonly fapiaorule: "/trada/fapiao/api";
    readonly expenses: "/trada/expenses/api";
    readonly passauth: "/trada/passauth/api";
};
export declare function withoutTrailingSlash(path: string): string;
export declare function tradaLoginRedirectPath(nextPath?: string): string;
export declare function tradaAuthRecoveryPath(appKey: RuntimeAppKey, status: number): string;
export declare const TRADA_INTERNAL_PLATFORM_PATH = "/internal/platform";
export declare function localHttpOrigin(port: number): string;
export declare function defaultViteApiProxyTarget(appKey: RuntimeAppKey): string;
export declare function defaultModuleInternalBaseUrl(moduleKey: ModuleKey): string;
