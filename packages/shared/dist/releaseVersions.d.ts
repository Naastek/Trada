/** Date-style CalVer shown in the desktop sidebar. Bump the matching app (or Trada) on a user-visible release. */
export declare const RELEASE_VERSION_PATTERN: RegExp;
export declare const TRADA_RELEASE_VERSION = "2026.09.02";
export declare const APP_RELEASE_VERSIONS: {
    readonly passauth: "2026.09.02";
    readonly formdesk: "2026.09.02";
    readonly stoka: "2026.09.02";
    readonly seal: "2026.09.02";
    readonly expenses: "2026.09.02";
    readonly richer: "2026.09.02";
    readonly calculator: "2026.09.02";
};
export declare function isReleaseVersion(value: string): boolean;
export declare function getAppReleaseVersion(key: string): string;
