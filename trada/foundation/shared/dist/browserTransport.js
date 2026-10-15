export { createBrowserPreviewController, isReadOnlyPreviewActive, previewReadUrl } from './browserPreview.js';
function createRequestError(message, status) {
    return Object.assign(new Error(message), { status });
}
export function requestErrorStatus(error) {
    return typeof error === 'object' &&
        error !== null &&
        'status' in error &&
        typeof error.status === 'number'
        ? error.status
        : null;
}
function isLogoutPath(path) {
    const queryOrHashIndex = path.search(/[?#]/);
    const pathname = queryOrHashIndex === -1 ? path : path.slice(0, queryOrHashIndex);
    return pathname === '/auth/logout' || pathname.endsWith('/auth/logout');
}
function isAppApiPath(path) {
    return /^\/api(?:[/?#]|$)/.test(path);
}
function jsonHeaders(init, jsonContentType) {
    const headers = { Accept: 'application/json' };
    const body = init?.body;
    if (typeof body === 'string' || (jsonContentType === 'always' && (body === undefined || body === null))) {
        headers['Content-Type'] = 'application/json';
    }
    if (!init?.headers) {
        return headers;
    }
    new Headers(init.headers).forEach((value, key) => {
        const existingKey = Object.keys(headers).find((headerName) => headerName.toLowerCase() === key.toLowerCase());
        if (existingKey) {
            delete headers[existingKey];
        }
        headers[key] = value;
    });
    return headers;
}
async function errorMessage(response, fallback) {
    try {
        const body = await response.json();
        return typeof body?.message === 'string' && body.message.trim() ? body.message : fallback;
    }
    catch {
        return fallback;
    }
}
export function createBrowserTransport({ apiBasePath, fetchImpl, jsonContentType = 'when-body', onSessionExpired, }) {
    const normalizedApiBasePath = apiBasePath.replace(/\/$/, '');
    function apiUrl(path) {
        return isAppApiPath(path) ? `${normalizedApiBasePath}${path.slice('/api'.length)}` : path;
    }
    async function requestJson(path, init) {
        const request = fetchImpl ?? globalThis.fetch;
        const response = await request(apiUrl(path), {
            ...init,
            credentials: 'include',
            headers: jsonHeaders(init, jsonContentType),
        });
        if (!response.ok) {
            if (response.status === 401 && !isLogoutPath(path)) {
                onSessionExpired?.();
            }
            throw createRequestError(await errorMessage(response, '请求失败'), response.status);
        }
        if (response.status === 204 || (init?.method ?? 'GET').toUpperCase() === 'HEAD') {
            return undefined;
        }
        return await response.json();
    }
    return { apiUrl, requestJson };
}
