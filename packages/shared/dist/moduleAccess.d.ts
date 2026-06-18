export declare const MODULE_KEYS: readonly ["formdesk", "stoka", "seal"];
export type ModuleKey = (typeof MODULE_KEYS)[number];
export declare const PLATFORM_AUTH_MODES: readonly ["off", "bridge", "required"];
export type PlatformAuthMode = (typeof PLATFORM_AUTH_MODES)[number];
export interface ModuleGrant {
    accountId: string;
    moduleKey: ModuleKey;
    enabled: boolean;
    roleLabel?: string;
}
export interface PlatformModuleAccess {
    accountId: string;
    username: string;
    displayName?: string;
    roleLabel?: string;
    isPlatformAdmin?: boolean;
    moduleKey: ModuleKey;
    permissionDebug?: PermissionDebugContext;
}
export interface PermissionDebugAccount {
    accountId: string;
    username: string;
    displayName: string;
}
export interface PermissionDebugContext {
    actor: PermissionDebugAccount;
    target: PermissionDebugAccount;
    moduleKey: ModuleKey;
    expiresAt: string;
}
export interface VerifyPlatformModuleAccessInput {
    moduleKey: ModuleKey;
    sessionToken: string;
    debugToken?: string;
}
export type VerifyPlatformModuleAccess = (input: VerifyPlatformModuleAccessInput) => Promise<PlatformModuleAccess>;
export interface PlatformModuleAccessVerifierOptions {
    endpointBaseUrl: string;
    sessionCookieName?: string;
}
export declare function parseModuleKey(value: string): ModuleKey | null;
export declare function permissionDebugCookieName(moduleKey: ModuleKey): string;
export declare function parsePlatformAuthMode(value: string | undefined, fallback?: PlatformAuthMode): PlatformAuthMode;
export declare function createPlatformModuleAccessVerifier({ endpointBaseUrl, sessionCookieName, }: PlatformModuleAccessVerifierOptions): VerifyPlatformModuleAccess;
