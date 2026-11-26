import { type RuntimeEnabledAppKey } from './appManifest.js';
export declare const RELEASE_VERSION_PATTERN: RegExp;
export type ReleaseVersionTuple = readonly [major: number, minor: number, patch: number];
export type ReleaseSourceMetadata = {
    kind: 'git' | 'development' | 'fallback';
    commit: string;
    shortCommit: string;
    committedAt: string;
    dirty: boolean;
    workingTreeHash: string | null;
};
export type AppReleaseMetadata = {
    version: string;
    lastChangedCommit: string;
    lastChangedAt: string;
};
export type ReleaseMetadata = {
    schemaVersion: 1;
    generatedAt: string;
    source: ReleaseSourceMetadata;
    trada: {
        version: string;
    };
    apps: Record<RuntimeEnabledAppKey, AppReleaseMetadata>;
    integrity: string;
};
export type ReleaseVersionState = {
    trada: string;
    apps: Record<RuntimeEnabledAppKey, string>;
};
export type AppReleaseIdentity = {
    schemaVersion: 1;
    source: ReleaseSourceMetadata;
    trada: {
        version: string;
    };
    app: AppReleaseMetadata & {
        key: RuntimeEnabledAppKey;
    };
};
export type ReleaseUpdateKind = 'feature' | 'patch';
export interface AppReleaseUpdate {
    appKey: RuntimeEnabledAppKey;
    currentVersion: string;
    nextVersion: string;
    updateKind: ReleaseUpdateKind;
    nextCommit: string;
    sourceCommit: string;
}
export declare function parseReleaseVersion(value: string): ReleaseVersionTuple | null;
export declare function isReleaseVersion(value: string): boolean;
export declare function parseReleaseMetadata(value: unknown): ReleaseMetadata;
export declare const RELEASE_METADATA: ReleaseMetadata;
export declare const RELEASE_METADATA_SOURCE_IS_FALLBACK: boolean;
export declare const TRADA_RELEASE_VERSION: string;
export declare const APP_RELEASE_VERSIONS: Readonly<Record<RuntimeEnabledAppKey, string>>;
export declare function compareReleaseVersions(left: string, right: string): number;
export declare function formatAppReleaseVersionLabel(version: string): string;
export declare function formatTradaReleaseVersionLabel(version?: string): string;
export declare function getAppReleaseVersion(key: string): string;
export declare function getAppReleaseMetadata(key: string): AppReleaseMetadata;
export declare function getReleaseVersionState(): ReleaseVersionState;
/** Parse a single app's public `release-metadata.json` payload safely without throwing. */
export declare function parseAppReleaseIdentity(value: unknown, expectedAppKey?: RuntimeEnabledAppKey): AppReleaseIdentity | null;
/** Compare the running app identity against a fetched `release-metadata.json` for the same sub-app. */
export declare function classifyAppReleaseUpdate(local: {
    appKey: RuntimeEnabledAppKey;
    version: string;
    lastChangedCommit?: string;
    sourceDirty?: boolean;
    sourceKind?: ReleaseSourceMetadata['kind'];
}, remote: AppReleaseIdentity): AppReleaseUpdate | null;
/** Resolve the uncached `release-metadata.json` URL for the active sub-app across Nginx and standalone deployments. */
export declare function resolveAppReleaseMetadataUrl(appKey: RuntimeEnabledAppKey, pathname?: string): string;
export declare function probeAppReleaseUpdate({ appKey, currentVersion, lastChangedCommit, sourceDirty, sourceKind, signal, fetchImpl, pathname, }: {
    appKey: RuntimeEnabledAppKey;
    currentVersion: string;
    lastChangedCommit?: string;
    sourceDirty?: boolean;
    sourceKind?: ReleaseSourceMetadata['kind'];
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    pathname?: string;
}): Promise<AppReleaseUpdate | null>;
