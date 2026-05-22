export const MODULE_KEYS = ['formdesk', 'stoka'];
export const PLATFORM_AUTH_MODES = ['off', 'bridge', 'required'];
export function parseModuleKey(value) {
    return MODULE_KEYS.includes(value) ? value : null;
}
export function permissionDebugCookieName(moduleKey) {
    return `passauth_debug_${moduleKey}`;
}
export function parsePlatformAuthMode(value, fallback = 'bridge') {
    if (!value) {
        return fallback;
    }
    const normalized = value.trim().toLowerCase();
    if (!normalized) {
        return fallback;
    }
    if (!PLATFORM_AUTH_MODES.includes(normalized)) {
        throw new Error(`Invalid PLATFORM_AUTH_MODE: ${value}`);
    }
    return normalized;
}
export function createPlatformModuleAccessVerifier({ endpointBaseUrl, sessionCookieName = 'passauth_session', }) {
    const normalizedBaseUrl = endpointBaseUrl.trim();
    return async ({ moduleKey, sessionToken, debugToken }) => {
        const url = new URL(`/internal/passauth/module-access/${moduleKey}`, normalizedBaseUrl);
        const cookies = [`${sessionCookieName}=${encodeURIComponent(sessionToken)}`];
        if (debugToken) {
            cookies.push(`${permissionDebugCookieName(moduleKey)}=${encodeURIComponent(debugToken)}`);
        }
        const response = await fetch(url, {
            headers: {
                Cookie: cookies.join('; '),
            },
        });
        if (!response.ok) {
            const error = new Error('PassAuth module access denied');
            Object.assign(error, { status: response.status });
            throw error;
        }
        const body = await response.json();
        const access = body.access;
        const responseModuleKey = typeof access?.moduleKey === 'string' ? parseModuleKey(access.moduleKey) : null;
        if (typeof access?.accountId !== 'string' ||
            typeof access?.username !== 'string' ||
            responseModuleKey !== moduleKey) {
            throw new Error('PassAuth module access response is invalid');
        }
        return {
            accountId: access.accountId,
            username: access.username,
            moduleKey: responseModuleKey,
        };
    };
}
