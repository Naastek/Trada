export type AppAssetHint = {
    href: string;
    as: 'script' | 'style';
    crossOrigin: boolean;
};
export declare function shouldSkipAppAssetPrefetch(): boolean;
export declare function normalizeTradaAppUrl(href: string): URL | null;
export declare function extractAppEntryAssetHints(html: string, appUrl: URL): AppAssetHint[];
/** Prefetches a target Trada app entry document and its hashed JS/CSS entry assets into browser cache. */
export declare function prefetchTradaAppAssets(href: string): boolean;
export declare function resetTradaAppAssetPrefetchForTest(): void;
