export { createBrowserPreviewController, isReadOnlyPreviewActive, previewReadUrl } from './browserPreview.js';
const TECHNICAL_ERROR_DETAIL = /(?:[<>]|\r|\n|\b(?:error|exception|stack|sqlite\w*|sqlstate|sql|node|errno|econn\w*|enotfound|typeerror|referenceerror|http\w*|undefined|null)\b|(?:^|[\s：:（(])(?:\/(?:[^/\s]+\/)*[^/\s]+|[A-Za-z]:\\(?:[^\\\s]+\\)*[^\\\s]+))/i;
export function sanitizeErrorMessage(value, fallback = '请求失败，请稍后重试。') {
    const message = typeof value === 'string' ? value.trim() : '';
    if (!message || message.length > 160 || TECHNICAL_ERROR_DETAIL.test(message)) {
        return fallback;
    }
    return /[\u3400-\u9fff]/.test(message) ? message : fallback;
}
export function requestErrorMessage(error, fallback = '请求失败，请稍后重试。') {
    const message = error instanceof Error && !(error instanceof TypeError || error instanceof SyntaxError)
        ? error.message
        : undefined;
    return sanitizeErrorMessage(message, fallback);
}
export function parseContentDispositionFilename(disposition, fallbackName) {
    if (!disposition)
        return fallbackName;
    const utf8Match = disposition.match(/filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/i);
    if (utf8Match?.[1]) {
        try {
            const decoded = decodeURIComponent(utf8Match[1].trim()).trim();
            if (decoded)
                return decoded;
        }
        catch {
            // Fall through to plain filename or fallbackName.
        }
    }
    const quotedMatch = disposition.match(/filename\s*=\s*"([^"]+)"/i);
    if (quotedMatch?.[1]?.trim()) {
        return quotedMatch[1].trim();
    }
    const plainMatch = disposition.match(/filename\s*=\s*([^;]+)/i);
    if (plainMatch?.[1]?.trim()) {
        return plainMatch[1].trim().replace(/^["']|["']$/g, '');
    }
    return fallbackName;
}
export function downloadBlob(blob, filename) {
    const url = globalThis.URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = 'none';
    document.body?.appendChild(anchor);
    try {
        anchor.click();
    }
    finally {
        anchor.remove();
        globalThis.URL.revokeObjectURL(url);
    }
}
export async function downloadResponseBlob(response, fallbackName) {
    const blob = await response.blob();
    const filename = parseContentDispositionFilename(response.headers.get('Content-Disposition'), fallbackName);
    downloadBlob(blob, filename);
}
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
function isAbsoluteTradaOrHttpPath(path) {
    return /^\/trada(?:[/?#]|$)/.test(path) || /^https?:\/\//i.test(path);
}
function mergeHeaders(base, ...sources) {
    const headers = { ...base };
    const setHeader = (key, value) => {
        const existingKey = Object.keys(headers).find((headerName) => headerName.toLowerCase() === key.toLowerCase());
        if (existingKey) {
            delete headers[existingKey];
        }
        headers[key] = value;
    };
    for (const source of sources) {
        if (!source)
            continue;
        if (source instanceof Headers) {
            source.forEach((value, key) => setHeader(key, value));
        }
        else if (Array.isArray(source)) {
            for (const [key, value] of source) {
                setHeader(key, value);
            }
        }
        else {
            for (const [key, value] of Object.entries(source)) {
                if (value !== undefined)
                    setHeader(key, value);
            }
        }
    }
    return headers;
}
function jsonHeaders(init, jsonContentType, extraHeaders) {
    const base = { Accept: 'application/json' };
    const body = init?.body;
    if (typeof body === 'string' || (jsonContentType === 'always' && (body === undefined || body === null))) {
        base['Content-Type'] = 'application/json';
    }
    return mergeHeaders(base, extraHeaders, init?.headers);
}
async function parseErrorBody(response, ignoreOn5xx) {
    if (ignoreOn5xx && response.status >= 500) {
        return null;
    }
    try {
        return await response.json();
    }
    catch {
        return null;
    }
}
function extractBodyMessage(body, fallback, sanitize) {
    const raw = typeof body === 'object' && body !== null && 'message' in body && typeof body.message === 'string'
        ? body.message.trim()
        : '';
    if (sanitize) {
        return sanitizeErrorMessage(raw || undefined, fallback);
    }
    return raw || fallback;
}
export function createBrowserTransport({ apiBasePath, fetchImpl, credentials = 'include', jsonContentType = 'when-body', pathMode = 'api-prefix', defaultErrorMessage = '请求失败', ignoreErrorBodyOn5xx = false, sanitizeErrorMessages = false, getHeaders, shouldNotifySessionExpired, onSessionExpired, onErrorResponse, }) {
    const normalizedApiBasePath = apiBasePath.replace(/\/$/, '');
    function apiUrl(path) {
        if (pathMode === 'relative') {
            if (isAbsoluteTradaOrHttpPath(path))
                return path;
            if (isAppApiPath(path))
                return `${normalizedApiBasePath}${path.slice('/api'.length)}`;
            return path.startsWith('/') ? `${normalizedApiBasePath}${path}` : `${normalizedApiBasePath}/${path}`;
        }
        return isAppApiPath(path) ? `${normalizedApiBasePath}${path.slice('/api'.length)}` : path;
    }
    async function sendRaw(path, init, fallbackErrorMessage, includeJsonDefaults) {
        const request = fetchImpl ?? globalThis.fetch;
        const extraHeaders = getHeaders?.(path, init);
        const headers = includeJsonDefaults
            ? jsonHeaders(init, jsonContentType, extraHeaders)
            : mergeHeaders({}, extraHeaders, init?.headers);
        const response = await request(apiUrl(path), {
            ...init,
            credentials: init?.credentials ?? credentials,
            ...(Object.keys(headers).length > 0 ? { headers } : {}),
        });
        if (!response.ok) {
            const notify = shouldNotifySessionExpired
                ? shouldNotifySessionExpired(path, response)
                : response.status === 401 && !isLogoutPath(path);
            if (notify) {
                onSessionExpired?.(path);
            }
            const body = await parseErrorBody(response, ignoreErrorBodyOn5xx);
            const message = extractBodyMessage(body, fallbackErrorMessage, sanitizeErrorMessages);
            const customError = onErrorResponse?.({ path, init, response, body, message });
            if (customError instanceof Error) {
                throw customError;
            }
            throw createRequestError(message, response.status);
        }
        return response;
    }
    async function requestRaw(path, init, fallbackErrorMessage = defaultErrorMessage) {
        return sendRaw(path, init, fallbackErrorMessage, true);
    }
    async function requestJson(path, init) {
        const response = await sendRaw(path, init, defaultErrorMessage, true);
        if (response.status === 204 || (init?.method ?? 'GET').toUpperCase() === 'HEAD') {
            return undefined;
        }
        return await response.json();
    }
    async function requestBlob(path, init, fallbackErrorMessage = '文件下载失败') {
        const response = await sendRaw(path, init, fallbackErrorMessage, false);
        return response.blob();
    }
    async function downloadFile(path, fallbackName, init) {
        const response = await sendRaw(path, init, '文件下载失败', false);
        await downloadResponseBlob(response, fallbackName);
    }
    return { apiUrl, requestRaw, requestJson, requestBlob, downloadFile };
}
