import { type RuntimeEnabledAppKey } from './appManifest.js';
export declare const RELEASE_VERSION_PATTERN: RegExp;
export type ReleaseVersionTuple = readonly [major: number, minor: number, patch: number];
export type ReleaseBump = 'patch' | 'minor' | 'major';
export type ReleaseHistoryKind = 'numbered' | 'unnumbered' | 'development';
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
export type ReleaseHistoryEntry = {
    kind: ReleaseHistoryKind;
    commit: string | null;
    shortCommit: string | null;
    committedAt: string | null;
    subject: string;
    /** Original Git title retained for traceability; absent in older archives. */
    originalSubject?: string | null;
    apps: RuntimeEnabledAppKey[];
    bump: ReleaseBump | null;
    tradaVersion: string | null;
    appVersions: Partial<Record<RuntimeEnabledAppKey, string>>;
    /** App-specific user-facing notes; null hides a reviewed technical-only row. */
    appSubjects?: Partial<Record<RuntimeEnabledAppKey, string | null>>;
};
export type ReleaseMetadata = {
    schemaVersion: 1;
    generatedAt: string;
    source: ReleaseSourceMetadata;
    trada: {
        version: string;
    };
    apps: Record<RuntimeEnabledAppKey, AppReleaseMetadata>;
    history: ReleaseHistoryEntry[];
    /** Present only in the bounded App-specific browser view. Full records stay in the release archive. */
    historyTotal?: number;
    integrity: string;
};
export type ReleaseVersionState = {
    trada: string;
    apps: Record<RuntimeEnabledAppKey, string>;
};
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
export declare function getReleaseHistory(options?: {
    appKey?: string;
    limit?: number;
}): ReleaseHistoryEntry[];
export declare function getReleaseVersionState(): ReleaseVersionState;
