import { type RuntimeEnabledAppKey } from './appManifest.js';
/** Semver shown as `vX.Y.Z`. Bump the changed App, then raise Trada in the same change.
 *  Also update packages/shared/test/releaseVersionSnapshot.json and the launcher HTML. */
export declare const RELEASE_VERSION_PATTERN: RegExp;
export type ReleaseVersionTuple = readonly [major: number, minor: number, patch: number];
export declare const TRADA_RELEASE_VERSION = "1.0.0";
export declare const APP_RELEASE_VERSIONS: {
    readonly passauth: "1.0.0";
    readonly formdesk: "1.0.0";
    readonly stoka: "1.0.0";
    readonly seal: "1.0.0";
    readonly expenses: "1.0.0";
    readonly richer: "1.0.0";
    readonly calculator: "1.0.0";
};
export type ReleaseVersionState = {
    trada: string;
    apps: Record<RuntimeEnabledAppKey, string>;
};
export declare function parseReleaseVersion(value: string): ReleaseVersionTuple | null;
export declare function isReleaseVersion(value: string): boolean;
export declare function compareReleaseVersions(left: string, right: string): number;
export declare function formatAppReleaseVersionLabel(version: string): string;
export declare function formatTradaReleaseVersionLabel(version?: string): string;
export declare function getAppReleaseVersion(key: string): string;
export declare function getReleaseVersionState(): ReleaseVersionState;
