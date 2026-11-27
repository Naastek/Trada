import { MODULE_KEYS, type ModuleKey } from './appManifest.js';
import { type ReadOnlyPreviewContext } from './readOnlyPreview.js';
export { READ_ONLY_PREVIEW_COOKIE, assertReadOnlyPreviewRequest, ReadOnlyPreviewError, type ReadOnlyPreviewContext, type PreviewReadAuthorization } from './readOnlyPreview.js';
export { MODULE_KEYS, type ModuleKey };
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
    subordinateAccountIds?: string[];
    permissionDebug?: PermissionDebugContext;
    readonlyPreview?: ReadOnlyPreviewContext;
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
    previewToken?: string;
}
export type VerifyPlatformModuleAccess = (input: VerifyPlatformModuleAccessInput) => Promise<PlatformModuleAccess>;
export interface PlatformModuleAccessVerifierOptions {
    endpointBaseUrl: string;
    requestTimeoutMs?: number;
    sessionCookieName?: string;
    cacheTtlMs?: number;
    cacheMaxEntries?: number;
    now?: () => number;
}
export interface PlatformSessionIdentity {
    authUserId: string;
    username: string;
    displayName?: string;
    isPlatformAdmin?: boolean;
    status: 'active';
}
export interface VerifyPlatformSessionIdentityInput {
    sessionToken: string;
}
export type VerifyPlatformSessionIdentity = (input: VerifyPlatformSessionIdentityInput) => Promise<PlatformSessionIdentity>;
export interface PlatformSessionVerifierOptions {
    endpointBaseUrl: string;
    internalToken: string;
    requestTimeoutMs?: number;
    sessionCookieName?: string;
    cacheTtlMs?: number;
    cacheMaxEntries?: number;
    now?: () => number;
}
export declare const DEFAULT_MODULE_HTTP_TIMEOUT_MS = 5000;
export declare const DEFAULT_PLATFORM_AUTH_CACHE_TTL_MS = 3000;
export declare const DEFAULT_PLATFORM_AUTH_CACHE_MAX_ENTRIES = 512;
export declare const MIN_PRODUCTION_SECRET_BYTES = 32;
/** Marks a 401 from session-identity as rejected internal credentials, not a user session denial. */
export declare const PLATFORM_INTERNAL_AUTH_REJECTED_HEADER = "x-trada-internal-auth-rejected";
/** Fail closed: only an explicit local environment bypasses production secret guards. */
export declare function isProductionLikeEnvironment(nodeEnv: string | null | undefined): boolean;
export declare class PlatformModuleAccessError extends Error {
    readonly status: number;
    constructor(status: number, message: string, options?: {
        cause?: unknown;
    });
}
export declare function assertStrongProductionSecret(name: string, value: string | null | undefined): string;
export declare function normalizePlatformModuleAccessError(error: unknown): PlatformModuleAccessError;
export declare function parseModuleKey(value: string): ModuleKey | null;
export declare function permissionDebugCookieName(moduleKey: ModuleKey): string;
export declare function parsePlatformAuthMode(value: string | undefined, fallback?: PlatformAuthMode): PlatformAuthMode;
export declare function parsePlatformAuthVerifyUrl(value: string | undefined, platformAuthMode: PlatformAuthMode): string | undefined;
export declare function createPlatformModuleAccessVerifier({ endpointBaseUrl, requestTimeoutMs, sessionCookieName, cacheTtlMs, cacheMaxEntries, now, }: PlatformModuleAccessVerifierOptions): VerifyPlatformModuleAccess;
/** Verifies a PassAuth session for internal flows that only need shared identity. */
export declare function createPlatformSessionVerifier({ endpointBaseUrl, internalToken, requestTimeoutMs, sessionCookieName, cacheTtlMs, cacheMaxEntries, now, }: PlatformSessionVerifierOptions): VerifyPlatformSessionIdentity;
