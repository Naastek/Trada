import type { ModuleKey } from './appManifest.js';
export declare const READ_ONLY_PREVIEW_COOKIE = "passauth_readonly_preview";
/** Verified by PassAuth against the real login session, never constructed from request headers. */
export interface ReadOnlyPreviewContext {
    id: string;
    actor: {
        accountId: string;
        username: string;
        displayName: string;
        isPlatformAdmin: true;
    };
    target: {
        accountId: string;
        username: string;
        displayName: string;
    };
    readOnly: true;
    expiresAt: string;
}
export interface PreviewReadAuthorization {
    /** This must be a business-app decision about this endpoint, not an HTTP-method inference. */
    sideEffectFree: boolean;
    /** The real administrator must already be allowed to read the requested data. */
    actorCanRead: boolean;
    targetCanRead: boolean;
    containsCredentials: boolean;
    /** Explicit app-owned exception for a query envelope with no business writes. Never inferred from a URL. */
    queryMethod?: 'POST';
}
/** A malformed preview envelope must never fall back to the actor's ordinary session. */
export declare function parseReadOnlyPreviewContext(value: unknown, effectiveAccountId: string, now?: number): ReadOnlyPreviewContext;
export type PreviewRejection = 'invalid_context' | 'expired' | 'write_forbidden' | 'read_not_authorized';
export declare class ReadOnlyPreviewError extends Error {
    readonly code: PreviewRejection;
    readonly status = 403;
    constructor(code: PreviewRejection, message: string);
}
/**
 * Transport invariants only. Each app owns endpoint classification and data scope.
 * Missing authorization is deliberately denied, including for GET and HEAD.
 * This guard must run before an app provisions profiles, refreshes caches, or executes a handler.
 */
export declare function assertReadOnlyPreviewRequest(input: {
    context: ReadOnlyPreviewContext;
    moduleKey: ModuleKey;
    verifiedModuleKey: ModuleKey;
    effectiveAccountId: string;
    method: string;
    read?: PreviewReadAuthorization;
    now?: number;
}): void;
