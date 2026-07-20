export type SearchParamUpdates = Record<string, string | null | undefined>;
export interface NavigationStateEnvironment {
    hash: string;
    pathname: string;
    search: string;
    replaceState(path: string): void;
}
export declare function readAllowedSearchParam<T extends string>(key: string, allowed: readonly T[], search?: string): T | null;
export declare function replaceSearchParams(updates: SearchParamUpdates, environment?: NavigationStateEnvironment): void;
