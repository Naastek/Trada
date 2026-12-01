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
    frontendApps: Object.freeze(['formdesk', 'pacta']),
    backendApps: Object.freeze(['formdesk', 'pacta']),
    consumers: Object.freeze([
      'frontend/apps/formdesk',
      'backend/apps/formdesk',
      'frontend/apps/pacta',
      'backend/apps/pacta',
      'packages/logistics-pdf-renderer',
      'frontend/integrations/logisticsDocumentPreview',
      'frontend/integrations/logisticsDraftWorkbench',
    ]),
    hasSchemaMigrations: false,
  }),
  Object.freeze({
    packageName: '@trada/logistics-pdf-renderer',
    root: 'packages/logistics-pdf-renderer',
    role: 'backend-shared',
    frontendApps: Object.freeze([]),
    backendApps: Object.freeze(['formdesk', 'pacta']),
    consumers: Object.freeze(['backend/apps/formdesk', 'backend/apps/pacta']),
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
    backendApps: Object.freeze(['folio', 'richer', 'stoka', 'formdesk', 'seal', 'pacta']),
    consumers: Object.freeze(['backend/apps/folio', 'backend/apps/richer', 'backend/apps/stoka', 'backend/apps/formdesk', 'backend/apps/seal', 'backend/apps/pacta']),
    hasSchemaMigrations: true,
    migrationPaths: Object.freeze([
      'src/schema.ts',
      'src/migration.ts',
      'src/sequences.ts',
      'src/richerContractSimplification.ts',
      'src/formdeskConsolidation.ts',
      'src/signingAssets.ts',
      'scripts/migrate-core-db.mjs',
      'scripts/migrate-richer-1to1.mjs',
      'scripts/migrate-signing-assets.mjs',
      'scripts/consolidate-formdesk-to-folio.mjs',
    ]),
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
    path: 'frontend/integrations/tableViewPreference',
    kind: 'dir',
    scope: 'all-frontends',
    frontendApps: Object.freeze([]),
    integrationTestScript: 'test:table-view-integration',
  }),
  Object.freeze({
    path: 'frontend/integrations/folioCatalog',
    kind: 'dir',
    scope: 'apps',
    frontendApps: Object.freeze(['folio', 'formdesk', 'pacta', 'richer', 'stoka', 'label', 'seal']),
  }),
  Object.freeze({
    path: 'frontend/integrations/contractEntry',
    kind: 'dir',
    scope: 'apps',
    frontendApps: Object.freeze(['folio', 'formdesk', 'pacta', 'richer']),
  }),
  Object.freeze({
    path: 'frontend/integrations/logisticsDocumentPreview',
    kind: 'dir',
    scope: 'apps',
    frontendApps: Object.freeze(['formdesk', 'pacta']),
  }),
  Object.freeze({
    path: 'frontend/integrations/logisticsDraftWorkbench',
    kind: 'dir',
    scope: 'apps',
    frontendApps: Object.freeze(['formdesk', 'pacta']),
  }),
  Object.freeze({
    path: 'frontend/integrations/passAuthSession.ts',
    kind: 'file',
    scope: 'all-frontends',
    frontendApps: Object.freeze([]),
  }),
])

export const SCOPED_SHARED_MODULES = Object.freeze([
  // @trada/shared modules with strictly frontend-only runtime consumers.
  Object.freeze({
    path: 'trada/foundation/shared/src/browserTransport.ts',
    packageName: '@trada/shared',
    exportSubpath: '@trada/shared/browserTransport',
    scope: 'all-frontends',
    frontendApps: Object.freeze([]),
    backendApps: Object.freeze([]),
    reason: 'shared-frontend-module-source',
  }),
  Object.freeze({
    path: 'trada/foundation/shared/src/browserPreview.ts',
    packageName: '@trada/shared',
    exportSubpath: '@trada/shared/browserTransport',
    scope: 'all-frontends',
    frontendApps: Object.freeze([]),
    backendApps: Object.freeze([]),
    reason: 'shared-frontend-module-source',
  }),
  Object.freeze({
    path: 'trada/foundation/shared/src/releaseVersions.ts',
    packageName: '@trada/shared',
    exportSubpath: '@trada/shared/releaseVersions',
    scope: 'all-frontends',
    frontendApps: Object.freeze([]),
    backendApps: Object.freeze([]),
    reason: 'shared-frontend-module-source',
  }),
  Object.freeze({
    path: 'trada/foundation/shared/src/navigationState.ts',
    packageName: '@trada/shared',
    exportSubpath: '@trada/shared/navigationState',
    scope: 'apps',
    frontendApps: Object.freeze(['passauth', 'stoka', 'seal', 'expenses']),
    backendApps: Object.freeze([]),
    reason: 'shared-frontend-module-source',
  }),
  // @trada/contracts type-only contract modules (no runtime consumers today;
  // consumer test enforces exact sync if runtime imports are ever added).
  Object.freeze({
    path: 'trada/foundation/contracts/src/platform.ts',
    packageName: '@trada/contracts',
    exportSubpath: '@trada/contracts/platform',
    scope: 'apps',
    frontendApps: Object.freeze([]),
    backendApps: Object.freeze([]),
    reason: 'shared-contract-source',
  }),
  Object.freeze({
    path: 'trada/foundation/contracts/src/passauth.ts',
    packageName: '@trada/contracts',
    exportSubpath: '@trada/contracts/passauth',
    scope: 'apps',
    frontendApps: Object.freeze([]),
    backendApps: Object.freeze([]),
    reason: 'shared-contract-source',
  }),
  Object.freeze({
    path: 'trada/foundation/contracts/src/formdesk.ts',
    packageName: '@trada/contracts',
    exportSubpath: '@trada/contracts/formdesk',
    scope: 'apps',
    frontendApps: Object.freeze([]),
    backendApps: Object.freeze([]),
    reason: 'shared-contract-source',
  }),
  Object.freeze({
    path: 'trada/foundation/contracts/src/stoka.ts',
    packageName: '@trada/contracts',
    exportSubpath: '@trada/contracts/stoka',
    scope: 'apps',
    frontendApps: Object.freeze([]),
    backendApps: Object.freeze([]),
    reason: 'shared-contract-source',
  }),
  // @trada/backend-kit modules consumed exclusively by business-app backends.
  Object.freeze({
    path: 'trada/foundation/backend-kit/src/capabilityPermissions.ts',
    packageName: '@trada/backend-kit',
    exportSubpath: '@trada/backend-kit/capabilityPermissions',
    scope: 'apps',
    frontendApps: Object.freeze([]),
    backendApps: Object.freeze(['buttercheck', 'calculator', 'expenses', 'folio', 'label']),
    reason: 'shared-backend-kit-source',
  }),
  Object.freeze({
    path: 'trada/foundation/backend-kit/src/httpError.ts',
    packageName: '@trada/backend-kit',
    exportSubpath: '@trada/backend-kit/httpError',
    scope: 'apps',
    frontendApps: Object.freeze([]),
    backendApps: Object.freeze(['buttercheck', 'calculator', 'expenses', 'folio', 'formdesk', 'label', 'richer', 'seal']),
    reason: 'shared-backend-kit-source',
  }),
  Object.freeze({
    path: 'trada/foundation/backend-kit/src/passauthRequest.ts',
    packageName: '@trada/backend-kit',
    exportSubpath: '@trada/backend-kit/passauthRequest',
    scope: 'apps',
    frontendApps: Object.freeze([]),
    backendApps: Object.freeze(['formdesk', 'stoka', 'seal', 'expenses', 'richer', 'calculator', 'folio', 'buttercheck', 'label']),
    reason: 'shared-backend-kit-source',
  }),
  // @trada/feishu-identity client bridge is consumed only by business-app backends.
  Object.freeze({
    path: 'packages/feishu-identity/src/client.ts',
    packageName: '@trada/feishu-identity',
    exportSubpath: '@trada/feishu-identity/client',
    scope: 'apps',
    frontendApps: Object.freeze([]),
    backendApps: Object.freeze(['seal', 'expenses']),
    reason: 'owned-runtime-package-source',
  }),
  // @trada/core-db non-migration runtime modules scoped to their actual backend consumers.
  Object.freeze({
    path: 'packages/trada-core-db/src/contractEditor.ts',
    packageName: '@trada/core-db',
    scope: 'apps',
    frontendApps: Object.freeze([]),
    backendApps: Object.freeze(['folio', 'pacta', 'richer']),
    reason: 'owned-runtime-package-source',
  }),
  Object.freeze({
    path: 'packages/trada-core-db/src/contracts.ts',
    packageName: '@trada/core-db',
    scope: 'apps',
    frontendApps: Object.freeze([]),
    backendApps: Object.freeze(['folio', 'formdesk', 'pacta', 'richer', 'stoka']),
    reason: 'owned-runtime-package-source',
  }),
  Object.freeze({
    path: 'packages/trada-core-db/src/folioFields.ts',
    packageName: '@trada/core-db',
    scope: 'apps',
    frontendApps: Object.freeze([]),
    backendApps: Object.freeze(['folio', 'formdesk', 'pacta', 'richer', 'stoka']),
    reason: 'owned-runtime-package-source',
  }),
  Object.freeze({
    path: 'packages/trada-core-db/src/pacta.ts',
    packageName: '@trada/core-db',
    scope: 'apps',
    frontendApps: Object.freeze([]),
    backendApps: Object.freeze(['folio', 'formdesk', 'pacta', 'richer', 'stoka']),
    reason: 'owned-runtime-package-source',
  }),
  // @trada/ui leaf modules consumed by a strict subset of frontends.
  Object.freeze({
    path: 'trada/design-system/src/table.tsx',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/table',
    scope: 'apps',
    frontendApps: Object.freeze(['buttercheck', 'expenses', 'folio', 'formdesk', 'label', 'pacta', 'passauth', 'richer', 'seal', 'stoka']),
    backendApps: Object.freeze([]),
    reason: 'shared-ui-frontend-source',
  }),
  Object.freeze({
    path: 'trada/design-system/src/table',
    kind: 'dir',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/table',
    scope: 'apps',
    frontendApps: Object.freeze(['buttercheck', 'expenses', 'folio', 'formdesk', 'label', 'pacta', 'passauth', 'richer', 'seal', 'stoka']),
    backendApps: Object.freeze([]),
    reason: 'shared-ui-frontend-source',
  }),
  Object.freeze({
    path: 'trada/design-system/src/chunkPreload.ts',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/chunkPreload',
    scope: 'apps',
    frontendApps: Object.freeze(['buttercheck', 'expenses', 'folio', 'formdesk', 'label', 'pacta', 'passauth', 'richer', 'seal', 'stoka']),
    backendApps: Object.freeze([]),
    reason: 'shared-ui-frontend-source',
  }),
  Object.freeze({
    path: 'trada/design-system/src/sessionDataCache.ts',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/sessionDataCache',
    scope: 'apps',
    frontendApps: Object.freeze(['folio', 'formdesk', 'label', 'pacta', 'passauth', 'richer', 'seal', 'stoka']),
    backendApps: Object.freeze([]),
    reason: 'shared-ui-frontend-source',
  }),
  Object.freeze({
    path: 'trada/design-system/src/workspaceTabs.tsx',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/workspaceTabs',
    scope: 'apps',
    frontendApps: Object.freeze(['expenses', 'folio', 'formdesk', 'pacta', 'passauth', 'richer', 'stoka']),
    backendApps: Object.freeze([]),
    reason: 'shared-ui-frontend-source',
  }),
  Object.freeze({
    path: 'trada/design-system/src/dynamicSummary.tsx',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/dynamicSummary',
    scope: 'apps',
    frontendApps: Object.freeze(['buttercheck', 'expenses', 'passauth', 'richer', 'stoka']),
    backendApps: Object.freeze([]),
    reason: 'shared-ui-frontend-source',
  }),
  Object.freeze({
    path: 'trada/design-system/src/pendingCount.tsx',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/pendingCount',
    scope: 'apps',
    frontendApps: Object.freeze(['folio', 'pacta', 'seal']),
    backendApps: Object.freeze([]),
    reason: 'shared-ui-frontend-source',
  }),
  Object.freeze({
    path: 'trada/design-system/src/deletionNotices.tsx',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/deletionNotices',
    scope: 'apps',
    frontendApps: Object.freeze(['folio', 'richer']),
    backendApps: Object.freeze([]),
    reason: 'shared-ui-frontend-source',
  }),
  Object.freeze({
    path: 'trada/design-system/src/evidence.tsx',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/evidence',
    scope: 'apps',
    frontendApps: Object.freeze(['buttercheck', 'expenses']),
    backendApps: Object.freeze([]),
    reason: 'shared-ui-frontend-source',
  }),
  Object.freeze({
    path: 'trada/design-system/src/radio.tsx',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/radio',
    scope: 'apps',
    frontendApps: Object.freeze(['passauth', 'stoka']),
    backendApps: Object.freeze([]),
    reason: 'shared-ui-frontend-source',
  }),
  Object.freeze({
    path: 'trada/design-system/src/radio.css',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/radio',
    scope: 'apps',
    frontendApps: Object.freeze(['passauth', 'stoka']),
    backendApps: Object.freeze([]),
    reason: 'shared-ui-frontend-source',
  }),
  Object.freeze({
    path: 'trada/design-system/src/syncStatus.tsx',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/syncStatus',
    scope: 'apps',
    frontendApps: Object.freeze(['folio', 'stoka']),
    backendApps: Object.freeze([]),
    reason: 'shared-ui-frontend-source',
  }),
])

export function matchScopedSharedModule(sourcePath) {
  return SCOPED_SHARED_MODULES.find((entry) => (
    entry.kind === 'dir'
      ? sourcePath === entry.path || sourcePath.startsWith(`${entry.path}/`)
      : entry.path === sourcePath
  )) ?? null
}

export function matchScopedSharedCompanionDist(sourcePath) {
  const match = /^(.+)\/dist\/(.+?)(?:\.d\.ts|\.js)$/.exec(sourcePath)
  if (!match) return null
  const expectedSource = `${match[1]}/src/${match[2]}.ts`
  return SCOPED_SHARED_MODULES.find((entry) => entry.path === expectedSource) ?? null
}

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
  if (pkg.migrationPaths?.includes(relative)) return pkg
  if (/(?:^|\/)(?:migrations?|seeds?)(?:\/|$)/.test(relative)) return pkg
  if (/\.sql$/i.test(relative)) return pkg
  if (/^drizzle\/meta\/[^/]+\.json$/i.test(relative)) return pkg
  if (/^scripts\/.*\.(?:[cm]?js|ts)$/i.test(relative)) return pkg
  if (/^(?:migrate|migration)(?:[-_.].*)?(?:\.[a-z]+)+$/i.test(relative.split('/').pop() ?? '')) return pkg
  if (/^(?:schema|schemaSql|[A-Za-z]*[Ss]eed)(?:\.[a-z]+)+$/i.test(relative.split('/').pop() ?? '')) return pkg
  return null
}

export function sharedBackendSchemaRootsForApp(appKey) {
  const roots = new Set(['trada/foundation/backend-kit/src'])
  for (const pkg of APP_OWNED_PACKAGES) {
    if (pkg.backendApps.includes(appKey)) roots.add(`${pkg.root}/src`)
  }
  return [...roots].sort()
}

export function frontendWorkspaceForAppKey(appKey, manifest) {
  return manifest.apps.find((app) => app.key === appKey)?.frontend?.workspace ?? null
}

export function backendWorkspaceForAppKey(appKey, manifest) {
  return manifest.apps.find((app) => app.key === appKey)?.backend?.workspace ?? null
}
