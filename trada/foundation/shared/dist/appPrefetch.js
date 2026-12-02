const MAX_CONCURRENT_APP_PREFETCH = 2;
const prefetchedAppEntries = new Set();
const pendingAppEntries = new Set();
const appPrefetchQueue = [];
let activeAppPrefetchCount = 0;
export function shouldSkipAppAssetPrefetch() {
    if (typeof window === 'undefined' || typeof document === 'undefined')
        return true;
    if (typeof navigator !== 'undefined') {
        if (navigator.onLine === false)
            return true;
        const connection = navigator.connection;
        if (connection?.saveData)
            return true;
        if (connection?.effectiveType === '2g' || connection?.effectiveType === 'slow-2g')
            return true;
    }
    return false;
}
export function normalizeTradaAppUrl(href) {
    if (typeof window === 'undefined')
        return null;
    try {
        const targetUrl = new URL(href, window.location.origin);
        if (targetUrl.origin !== window.location.origin || !targetUrl.pathname.startsWith('/trada/')) {
            return null;
        }
        return targetUrl;
    }
    catch {
        return null;
    }
}
function appAssetPathPrefix(appPathname) {
    const match = /^\/trada\/([a-z0-9-]+)(?:\/|$)/i.exec(appPathname);
    if (!match)
        return null;
    return `/trada/${match[1]}/assets/`;
}
function injectPrefetchLink(href, as, dataKey, crossOrigin = false) {
    const head = document.head;
    if (!head)
        return;
    const escapedKey = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(dataKey)
        : dataKey.replace(/"/g, '\\"');
    if (head.querySelector(`link[rel="prefetch"][data-trada-app-prefetch="${escapedKey}"]`)) {
        return;
    }
    const link = document.createElement('link');
    link.rel = 'prefetch';
    link.setAttribute('as', as);
    if (crossOrigin) {
        link.setAttribute('crossorigin', 'anonymous');
    }
    link.href = href;
    link.dataset.tradaAppPrefetch = dataKey;
    head.appendChild(link);
}
export function extractAppEntryAssetHints(html, appUrl) {
    const assetPrefix = appAssetPathPrefix(appUrl.pathname);
    if (!assetPrefix)
        return [];
    const hints = [];
    const seen = new Set();
    const register = (rawPath, as, crossOrigin) => {
        if (!rawPath)
            return;
        let resolved;
        try {
            resolved = new URL(rawPath, appUrl);
        }
        catch {
            return;
        }
        if (resolved.origin !== appUrl.origin || !resolved.pathname.startsWith(assetPrefix))
            return;
        const key = `${as}:${resolved.pathname}`;
        if (seen.has(key))
            return;
        seen.add(key);
        hints.push({ href: resolved.href, as, crossOrigin });
    };
    if (typeof DOMParser === 'function') {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        for (const script of Array.from(doc.querySelectorAll('script[src]'))) {
            const isModule = script.getAttribute('type')?.toLowerCase() === 'module';
            register(script.getAttribute('src'), 'script', isModule || script.hasAttribute('crossorigin'));
        }
        for (const link of Array.from(doc.querySelectorAll('link[rel="modulepreload"][href]'))) {
            register(link.getAttribute('href'), 'script', true);
        }
        for (const link of Array.from(doc.querySelectorAll('link[rel="stylesheet"][href]'))) {
            register(link.getAttribute('href'), 'style', link.hasAttribute('crossorigin'));
        }
        return hints;
    }
    for (const match of html.matchAll(/<script\b([^>]*)>/gi)) {
        const attrs = match[1] ?? '';
        const srcMatch = /\bsrc=["']([^"']+)["']/i.exec(attrs);
        if (!srcMatch)
            continue;
        const isModule = /\btype=["']module["']/i.test(attrs);
        const hasCrossOrigin = /\bcrossorigin\b/i.test(attrs);
        register(srcMatch[1], 'script', isModule || hasCrossOrigin);
    }
    for (const match of html.matchAll(/<link\b[^>]*rel=["']modulepreload["'][^>]*href=["']([^"']+)["'][^>]*>/gi)) {
        register(match[1], 'script', true);
    }
    for (const match of html.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi)) {
        register(match[1], 'style', /\bcrossorigin\b/i.test(match[0]));
    }
    return hints;
}
async function fetchAndPrefetchAppAssets(appUrl) {
    if (typeof fetch !== 'function')
        return;
    try {
        const response = await fetch(appUrl.href, {
            credentials: 'same-origin',
            headers: { Accept: 'text/html' },
        });
        if (!response.ok)
            return;
        const contentType = response.headers.get('content-type') ?? '';
        if (contentType && !contentType.toLowerCase().includes('text/html'))
            return;
        const html = await response.text();
        if (shouldSkipAppAssetPrefetch())
            return;
        const hints = extractAppEntryAssetHints(html, appUrl);
        for (const hint of hints) {
            const key = `${hint.as}:${new URL(hint.href).pathname}`;
            injectPrefetchLink(hint.href, hint.as, key, hint.crossOrigin);
        }
    }
    catch {
        // Best-effort prefetch; swallow network/offline errors silently.
    }
}
function drainAppPrefetchQueue() {
    while (activeAppPrefetchCount < MAX_CONCURRENT_APP_PREFETCH && appPrefetchQueue.length > 0) {
        if (shouldSkipAppAssetPrefetch()) {
            appPrefetchQueue.length = 0;
            pendingAppEntries.clear();
            return;
        }
        const nextHref = appPrefetchQueue.shift();
        const targetUrl = normalizeTradaAppUrl(nextHref);
        if (!targetUrl)
            continue;
        const cacheKey = targetUrl.pathname;
        if (prefetchedAppEntries.has(cacheKey)) {
            pendingAppEntries.delete(cacheKey);
            continue;
        }
        prefetchedAppEntries.add(cacheKey);
        injectPrefetchLink(targetUrl.href, 'document', cacheKey, false);
        activeAppPrefetchCount += 1;
        void fetchAndPrefetchAppAssets(targetUrl).finally(() => {
            pendingAppEntries.delete(cacheKey);
            activeAppPrefetchCount = Math.max(0, activeAppPrefetchCount - 1);
            drainAppPrefetchQueue();
        });
    }
}
/** Prefetches a target Trada app entry document and its hashed JS/CSS entry assets into browser cache. */
export function prefetchTradaAppAssets(href) {
    if (shouldSkipAppAssetPrefetch())
        return false;
    const targetUrl = normalizeTradaAppUrl(href);
    if (!targetUrl)
        return false;
    const cacheKey = targetUrl.pathname;
    if (prefetchedAppEntries.has(cacheKey) || pendingAppEntries.has(cacheKey))
        return false;
    pendingAppEntries.add(cacheKey);
    appPrefetchQueue.push(targetUrl.href);
    drainAppPrefetchQueue();
    return true;
}
export function resetTradaAppAssetPrefetchForTest() {
    prefetchedAppEntries.clear();
    pendingAppEntries.clear();
    appPrefetchQueue.length = 0;
    activeAppPrefetchCount = 0;
}
