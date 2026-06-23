import type { ModuleKey } from './moduleAccess';
export type RuntimeAppKey = ModuleKey | 'passauth';
export declare const TRADA_LOCAL_PORTS: {
    readonly formdesk: 8791;
    readonly stoka: 3000;
    readonly seal: 8792;
    readonly passauth: 5176;
};
export declare const TRADA_PUBLIC_ROOT_PATH = "/Trada";
export declare const TRADA_LOGIN_PATH = "/Trada/login";
export declare const TRADA_ACCOUNT_CENTER_PATH = "/Trada/account-center";
export declare const TRADA_DEPLOY_BASE_PATHS: {
    readonly formdesk: "/Trada/formdesk/";
    readonly stoka: "/Trada/stoka/";
    readonly seal: "/Trada/seal/";
    readonly passauth: "/Trada/passauth/";
};
export declare const TRADA_API_BASE_PATHS: {
    readonly formdesk: "/Trada/formdesk/api";
    readonly stoka: "/Trada/stoka/api";
    readonly seal: "/Trada/seal/api";
    readonly passauth: "/Trada/passauth/api";
};
export declare function withoutTrailingSlash(path: string): string;
export declare const TRADA_INTERNAL_PLATFORM_PATH = "/internal/platform";
export declare function localHttpOrigin(port: number): string;
export declare function defaultViteApiProxyTarget(appKey: RuntimeAppKey): string;
export declare function defaultModuleInternalBaseUrl(moduleKey: ModuleKey): string;
