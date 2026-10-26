import { RUNTIME_ENABLED_APPS } from './appManifest.js';
export const RELEASE_VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const BASELINE_COMMIT = '886600e7243894437a6b2cbc080b1eba7722c09a';
const BASELINE_COMMITTED_AT = '2026-09-06T11:29:56+08:00';
const BASELINE_VERSION = '1.0.0';
const FALLBACK_RELEASE_METADATA = {
    schemaVersion: 1,
    generatedAt: BASELINE_COMMITTED_AT,
    source: { kind: 'fallback', commit: BASELINE_COMMIT, shortCommit: BASELINE_COMMIT.slice(0, 8),
        committedAt: BASELINE_COMMITTED_AT, dirty: false, workingTreeHash: null },
    trada: { version: BASELINE_VERSION },
    apps: Object.fromEntries(RUNTIME_ENABLED_APPS.map((app) => [app.key, {
            version: BASELINE_VERSION, lastChangedCommit: BASELINE_COMMIT, lastChangedAt: BASELINE_COMMITTED_AT,
        }])),
    history: [],
    integrity: 'fallback-only',
};
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export function parseReleaseVersion(value) {
    const match = RELEASE_VERSION_PATTERN.exec(value);
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}
export function isReleaseVersion(value) { return parseReleaseVersion(value) !== null; }
export function parseReleaseMetadata(value) {
    if (!isRecord(value) || value.schemaVersion !== 1 || !isRecord(value.source)) {
        throw new Error('Release metadata must use schema version 1');
    }
    if (typeof value.source.commit !== 'string' || !/^[0-9a-f]{40}$/.test(value.source.commit) ||
        typeof value.source.shortCommit !== 'string' || typeof value.source.committedAt !== 'string' ||
        typeof value.source.dirty !== 'boolean' || !['git', 'development', 'fallback'].includes(String(value.source.kind))) {
        throw new Error('Release metadata source is invalid');
    }
    if (!isRecord(value.trada) || typeof value.trada.version !== 'string' || !isReleaseVersion(value.trada.version)) {
        throw new Error('Release metadata Trada version is invalid');
    }
    if (!isRecord(value.apps) || !Array.isArray(value.history))
        throw new Error('Release metadata Apps or history are missing');
    const expectedAppKeys = RUNTIME_ENABLED_APPS.map((app) => app.key).sort();
    if (Object.keys(value.apps).sort().join('\0') !== expectedAppKeys.join('\0')) {
        throw new Error('Release metadata App keys do not match runtime-enabled Apps');
    }
    for (const appKey of expectedAppKeys) {
        const app = value.apps[appKey];
        if (!isRecord(app) || typeof app.version !== 'string' || !isReleaseVersion(app.version) ||
            typeof app.lastChangedCommit !== 'string' || typeof app.lastChangedAt !== 'string') {
            throw new Error(`Release metadata for ${appKey} is invalid`);
        }
    }
    if (typeof value.generatedAt !== 'string' || typeof value.integrity !== 'string') {
        throw new Error('Release metadata generatedAt or integrity is invalid');
    }
    return value;
}
const injected = typeof __TRADA_RELEASE_METADATA__ === 'undefined' ? undefined : __TRADA_RELEASE_METADATA__;
export const RELEASE_METADATA = injected === undefined ? FALLBACK_RELEASE_METADATA : parseReleaseMetadata(injected);
export const RELEASE_METADATA_SOURCE_IS_FALLBACK = RELEASE_METADATA.source.kind === 'fallback';
export const TRADA_RELEASE_VERSION = RELEASE_METADATA.trada.version;
export const APP_RELEASE_VERSIONS = Object.fromEntries(RUNTIME_ENABLED_APPS.map((app) => [app.key, RELEASE_METADATA.apps[app.key].version]));
export function compareReleaseVersions(left, right) {
    const leftParts = parseReleaseVersion(left);
    const rightParts = parseReleaseVersion(right);
    if (!leftParts || !rightParts)
        throw new Error(`Invalid release version comparison: ${left} vs ${right}`);
    for (let index = 0; index < leftParts.length; index += 1) {
        if (leftParts[index] !== rightParts[index])
            return leftParts[index] < rightParts[index] ? -1 : 1;
    }
    return 0;
}
export function formatAppReleaseVersionLabel(version) { return `v${version}`; }
export function formatTradaReleaseVersionLabel(version = TRADA_RELEASE_VERSION) {
    return `Trada ${formatAppReleaseVersionLabel(version)}`;
}
export function getAppReleaseVersion(key) {
    const app = RUNTIME_ENABLED_APPS.find((candidate) => candidate.key === key);
    return app ? APP_RELEASE_VERSIONS[app.key] : TRADA_RELEASE_VERSION;
}
export function getAppReleaseMetadata(key) {
    const app = RUNTIME_ENABLED_APPS.find((candidate) => candidate.key === key);
    return app ? RELEASE_METADATA.apps[app.key] : { version: TRADA_RELEASE_VERSION,
        lastChangedCommit: RELEASE_METADATA.source.commit, lastChangedAt: RELEASE_METADATA.source.committedAt };
}
export function getReleaseHistory(options = {}) {
    const key = options.appKey;
    const filtered = key ? RELEASE_METADATA.history.flatMap((entry) => {
        if (!entry.apps.includes(key) || entry.appSubjects?.[key] === null)
            return [];
        return [{ ...entry, subject: entry.appSubjects?.[key] ?? entry.subject }];
    }) : RELEASE_METADATA.history;
    if (options.limit === undefined)
        return [...filtered];
    if (!Number.isInteger(options.limit) || options.limit < 0)
        throw new Error('Release history limit must be a non-negative integer');
    return filtered.slice(0, options.limit);
}
export function getReleaseVersionState() {
    return { trada: TRADA_RELEASE_VERSION, apps: { ...APP_RELEASE_VERSIONS } };
}
