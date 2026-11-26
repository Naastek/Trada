import { RAW_TRADA_APP_MANIFEST } from './appManifest.generated.js';
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function requiredString(value, field) {
    if (typeof value !== 'string' || !value.trim()) {
        throw new Error(`App manifest ${field} must be a non-empty string`);
    }
    return value.trim();
}
function requiredBoolean(value, field) {
    if (typeof value !== 'boolean') {
        throw new Error(`App manifest ${field} must be a boolean`);
    }
    return value;
}
function requiredPort(value, field) {
    if (!Number.isInteger(value) || value < 1 || value > 65_535) {
        throw new Error(`App manifest ${field} must be a valid TCP port`);
    }
    return value;
}
function parseWorkspace(value, field) {
    if (!isRecord(value) || !Array.isArray(value.sourceRoots) || value.sourceRoots.length === 0) {
        throw new Error(`App manifest ${field} must declare workspace, packageName, and sourceRoots`);
    }
    const sourceRoots = value.sourceRoots.map((sourceRoot, index) => {
        const normalized = requiredString(sourceRoot, `${field}.sourceRoots[${index}]`);
        if (normalized.includes('..') || normalized.startsWith('/')) {
            throw new Error(`App manifest ${field}.sourceRoots[${index}] must stay inside its workspace`);
        }
        return normalized;
    });
    return {
        workspace: requiredString(value.workspace, `${field}.workspace`),
        packageName: requiredString(value.packageName, `${field}.packageName`),
        sourceRoots,
    };
}
function parseApp(value, index) {
    if (!isRecord(value)) {
        throw new Error(`App manifest apps[${index}] must be an object`);
    }
    const lifecycle = requiredString(value.lifecycle, `apps[${index}].lifecycle`);
    if (lifecycle !== 'active' && lifecycle !== 'retiring') {
        throw new Error(`App manifest apps[${index}].lifecycle must be active or retiring`);
    }
    const kind = requiredString(value.kind, `apps[${index}].kind`);
    if (kind !== 'platform-host' && kind !== 'business-app' && kind !== 'shared-tool') {
        throw new Error(`App manifest apps[${index}].kind is unsupported`);
    }
    const publicBasePath = requiredString(value.publicBasePath, `apps[${index}].publicBasePath`);
    const apiBasePath = requiredString(value.apiBasePath, `apps[${index}].apiBasePath`);
    if (!publicBasePath.startsWith('/') || !publicBasePath.endsWith('/')) {
        throw new Error(`App manifest apps[${index}].publicBasePath must be an absolute trailing-slash path`);
    }
    if (!apiBasePath.startsWith('/') || apiBasePath.endsWith('/')) {
        throw new Error(`App manifest apps[${index}].apiBasePath must be an absolute path without a trailing slash`);
    }
    const successorKey = value.successorKey === undefined
        ? undefined
        : requiredString(value.successorKey, `apps[${index}].successorKey`);
    if (lifecycle === 'retiring' && !successorKey) {
        throw new Error(`App manifest apps[${index}].successorKey is required while retiring`);
    }
    return {
        key: requiredString(value.key, `apps[${index}].key`),
        technicalKey: requiredString(value.technicalKey, `apps[${index}].technicalKey`),
        label: requiredString(value.label, `apps[${index}].label`),
        chineseName: requiredString(value.chineseName, `apps[${index}].chineseName`),
        kind,
        lifecycle,
        successorKey,
        runtimeEnabled: requiredBoolean(value.runtimeEnabled, `apps[${index}].runtimeEnabled`),
        grantable: requiredBoolean(value.grantable, `apps[${index}].grantable`),
        localPort: requiredPort(value.localPort, `apps[${index}].localPort`),
        publicBasePath,
        apiBasePath,
        frontend: parseWorkspace(value.frontend, `apps[${index}].frontend`),
        backend: parseWorkspace(value.backend, `apps[${index}].backend`),
    };
}
export function parseTradaAppManifest(value) {
    if (!isRecord(value) || value.schemaVersion !== 1 || !Array.isArray(value.apps)) {
        throw new Error('App manifest must contain schemaVersion 1 and an apps array');
    }
    const apps = value.apps.map(parseApp);
    const byKey = new Map();
    const technicalKeys = new Set();
    const chineseNames = new Set();
    const ports = new Set();
    const packageNames = new Set();
    const publicBasePaths = new Set();
    const apiBasePaths = new Set();
    const frontendWorkspaces = new Set();
    const backendWorkspaces = new Set();
    for (const app of apps) {
        if (byKey.has(app.key) ||
            technicalKeys.has(app.technicalKey) ||
            chineseNames.has(app.chineseName) ||
            ports.has(app.localPort) ||
            app.frontend.packageName === app.backend.packageName ||
            packageNames.has(app.frontend.packageName) ||
            packageNames.has(app.backend.packageName) ||
            publicBasePaths.has(app.publicBasePath) ||
            apiBasePaths.has(app.apiBasePath)) {
            throw new Error(`App manifest has duplicate identity, packageName, path, or localPort for ${app.key}`);
        }
        if (frontendWorkspaces.has(app.frontend.workspace) || backendWorkspaces.has(app.backend.workspace)) {
            throw new Error(`App manifest has duplicate workspace ownership for ${app.key}`);
        }
        byKey.set(app.key, app);
        technicalKeys.add(app.technicalKey);
        chineseNames.add(app.chineseName);
        ports.add(app.localPort);
        packageNames.add(app.frontend.packageName);
        packageNames.add(app.backend.packageName);
        publicBasePaths.add(app.publicBasePath);
        apiBasePaths.add(app.apiBasePath);
        frontendWorkspaces.add(app.frontend.workspace);
        backendWorkspaces.add(app.backend.workspace);
    }
    for (const app of apps) {
        if (!app.successorKey)
            continue;
        const successor = byKey.get(app.successorKey);
        if (!successor || successor.key === app.key || successor.lifecycle !== 'active') {
            throw new Error(`App manifest apps[${app.key}].successorKey must reference an active app`);
        }
    }
    return { schemaVersion: 1, apps };
}
parseTradaAppManifest(RAW_TRADA_APP_MANIFEST);
export const TRADA_APP_MANIFEST = RAW_TRADA_APP_MANIFEST.apps;
export const APP_KEYS = TRADA_APP_MANIFEST.map((app) => app.key);
export const RUNTIME_ENABLED_APPS = TRADA_APP_MANIFEST
    .filter((app) => app.runtimeEnabled);
export const MODULE_KEYS = TRADA_APP_MANIFEST
    .filter((app) => app.grantable)
    .map((app) => app.key);
export function getTradaApp(key) {
    const app = TRADA_APP_MANIFEST.find((candidate) => candidate.key === key);
    if (!app) {
        throw new Error(`Unknown Trada app: ${key}`);
    }
    return app;
}
export function parseModuleKey(value) {
    return MODULE_KEYS.includes(value) ? value : null;
}
