export const TRADA_LOCAL_PORTS = {
    formdesk: 8791,
    stoka: 3000,
    seal: 8792,
    passauth: 5176,
};
export const TRADA_DEPLOY_BASE_PATHS = {
    formdesk: '/formdesk/',
    stoka: '/stoka/',
    seal: '/seal/',
    passauth: '/passauth/',
};
export const TRADA_INTERNAL_PLATFORM_PATH = '/internal/platform';
export function localHttpOrigin(port) {
    return `http://127.0.0.1:${port}`;
}
export function defaultViteApiProxyTarget(appKey) {
    return localHttpOrigin(TRADA_LOCAL_PORTS[appKey]);
}
export function defaultModuleInternalBaseUrl(moduleKey) {
    return `${defaultViteApiProxyTarget(moduleKey)}${TRADA_INTERNAL_PLATFORM_PATH}`;
}
