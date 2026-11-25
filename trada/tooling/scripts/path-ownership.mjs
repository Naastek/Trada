/**
 * Single source of truth for shared workspace, app-owned package, and
 * frontend product-integration path ownership across boundary checks,
 * incremental verification, release planning, and dependency context.
 *
 * Keep consumer lists aligned with `trada/foundation/shared/releaseVersionPolicy.json`.
 */

export const APP_OWNED_PACKAGES = Object.freeze([
  Object.freeze({
    packageName: '@trada/formdesk-domain',
    root: 'packages/formdesk-domain',
    role: 'app-domain',
    frontendApps: Object.freeze(['formdesk']),
    backendApps: Object.freeze(['formdesk']),
    consumers: Object.freeze(['frontend/apps/formdesk', 'backend/apps/formdesk']),
    hasSchemaMigrations: false,
  }),
  Object.freeze({
    packageName: '@trada/document-text',
    root: 'packages/document-text',
    role: 'backend-shared',
    frontendApps: Object.freeze([]),
    backendApps: Object.freeze(['expenses', 'buttercheck']),
    consumers: Object.freeze(['backend/apps/expenses', 'backend/apps/buttercheck']),
    hasSchemaMigrations: false,
  }),
  Object.freeze({
    packageName: '@trada/feishu-identity',
    root: 'packages/feishu-identity',
    role: 'backend-shared',
    frontendApps: Object.freeze([]),
    backendApps: Object.freeze(['passauth', 'seal', 'expenses']),
    consumers: Object.freeze(['backend/apps/platform', 'backend/apps/seal', 'backend/apps/expenses']),
    hasSchemaMigrations: false,
  }),
  Object.freeze({
    packageName: '@trada/feishu-ingress',
    root: 'backend/integrations/feishu-ingress',
    role: 'backend-shared',
    frontendApps: Object.freeze([]),
    backendApps: Object.freeze(['passauth']),
    consumers: Object.freeze(['backend/apps/platform']),
    hasSchemaMigrations: false,
  }),
  Object.freeze({
    packageName: '@trada/core-db',
    root: 'packages/trada-core-db',
    role: 'backend-shared',
    frontendApps: Object.freeze([]),
    backendApps: Object.freeze(['folio', 'richer', 'stoka', 'formdesk', 'seal']),
    consumers: Object.freeze(['backend/apps/folio', 'backend/apps/richer', 'backend/apps/stoka', 'backend/apps/formdesk', 'backend/apps/seal']),
    hasSchemaMigrations: true,
  }),
])

export const FOUNDATION_SHARED_WORKSPACES = Object.freeze([
  'trada/design-system',
  'trada/foundation/shared',
  'trada/foundation/contracts',
  'trada/foundation/backend-kit',
])

export const ALL_SHARED_WORKSPACES = Object.freeze([
  ...FOUNDATION_SHARED_WORKSPACES,
  ...APP_OWNED_PACKAGES.map((entry) => entry.root),
])

export const FRONTEND_PRODUCT_INTEGRATIONS = Object.freeze([
  Object.freeze({
    path: 'frontend/integrations/feishuIdentity',
    kind: 'dir',
    scope: 'all-frontends',
    frontendApps: Object.freeze([]),
  }),
  Object.freeze({
    path: 'frontend/integrations/themePreference',
    kind: 'dir',
    scope: 'all-frontends',
    frontendApps: Object.freeze([]),
    integrationTestScript: 'test:theme-integration',
  }),
  Object.freeze({
    path: 'frontend/integrations/folioCatalog',
    kind: 'dir',
    scope: 'apps',
    frontendApps: Object.freeze(['folio', 'formdesk', 'richer', 'stoka', 'label', 'seal']),
  }),
  Object.freeze({
    path: 'frontend/integrations/passAuthSession.ts',
    kind: 'file',
    scope: 'all-frontends',
    frontendApps: Object.freeze([]),
  }),
])

export function matchFrontendIntegration(sourcePath) {
  return FRONTEND_PRODUCT_INTEGRATIONS.find((entry) => (
    entry.kind === 'file'
      ? sourcePath === entry.path
      : sourcePath === entry.path || sourcePath.startsWith(`${entry.path}/`)
  )) ?? null
}

export function matchAppOwnedPackage(sourcePath) {
  return APP_OWNED_PACKAGES.find((entry) => (
    sourcePath === entry.root || sourcePath.startsWith(`${entry.root}/`)
  )) ?? null
}

export function isSharedMigrationOrSchemaPath(sourcePath) {
  const pkg = matchAppOwnedPackage(sourcePath)
  if (!pkg?.hasSchemaMigrations) return null
  const relative = sourcePath.slice(pkg.root.length + 1)
  if (/(?:^|\/)(?:migrations?|seeds?)(?:\/|$)/.test(relative)) return pkg
  if (/\.sql$/i.test(relative)) return pkg
  if (/^drizzle\/meta\/[^/]+\.json$/i.test(relative)) return pkg
  if (/^(?:migrate|migration|schema|schemaSql|[A-Za-z]*[Ss]eed)(?:\.[a-z]+)+$/i.test(relative.split('/').pop() ?? '')) return pkg
  return null
}

export function frontendWorkspaceForAppKey(appKey, manifest) {
  return manifest.apps.find((app) => app.key === appKey)?.frontend?.workspace ?? null
}
