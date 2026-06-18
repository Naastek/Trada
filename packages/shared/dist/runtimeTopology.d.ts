import type { ModuleKey } from './moduleAccess';
export type RuntimeAppKey = ModuleKey | 'passauth';
export declare const TRADA_LOCAL_PORTS: {
    readonly formdesk: 8791;
    readonly stoka: 3000;
    readonly seal: 8792;
    readonly passauth: 5176;
};
export declare const TRADA_DEPLOY_BASE_PATHS: {
    readonly formdesk: "/formdesk/";
    readonly stoka: "/stoka/";
    readonly seal: "/seal/";
    readonly passauth: "/passauth/";
};
export declare const TRADA_INTERNAL_PLATFORM_PATH = "/internal/platform";
export declare function localHttpOrigin(port: number): string;
export declare function defaultViteApiProxyTarget(appKey: RuntimeAppKey): string;
export declare function defaultModuleInternalBaseUrl(moduleKey: ModuleKey): string;
