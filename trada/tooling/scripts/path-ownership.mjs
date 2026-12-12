/**
 * Single source of truth for shared workspace, app-owned package, and
 * frontend product-integration path ownership across boundary checks,
 * incremental verification, release planning, and dependency context.
 *
 * Scoped shared module consumers with an `exportSubpath` are resolved dynamically
 * from real runtime imports via the TypeScript AST so adding a consumer never
 * requires manual multi-file list synchronization.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

function loadTypeScript() {
  try {
    return require('typescript')
  } catch {
    return null
  }
}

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
    backendApps: Object.freeze(['expenses']),
    consumers: Object.freeze(['backend/apps/expenses']),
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
      'src/sequences.ts',
      'src/signingAssets.ts',
      'src/originalContractNumberMerge.ts',
      'src/contractDeletion.ts',
      'src/orderDeletion.ts',
      'src/folioRoleMigration.ts',
      'src/businessCostsMigration.ts',
    ]),
  }),
])

/**
 * Explicit consumer matrix for `@trada/core-db/*` domain subpath exports.
 * Production backend apps must import only their authorized subpaths (never the
 * bare root barrel `@trada/core-db`).
 */
export const CORE_DB_SUBPATH_CONSUMERS = Object.freeze({
  '@trada/core-db/folio-read': Object.freeze([
    'backend/apps/folio',
    'backend/apps/formdesk',
    'backend/apps/pacta',
    'backend/apps/richer',
    'backend/apps/stoka',
  ]),
  '@trada/core-db/signing-assets': Object.freeze([
    'backend/apps/folio',
    'backend/apps/formdesk',
    'backend/apps/pacta',
    'backend/apps/seal',
  ]),
  '@trada/core-db/stoka-projection': Object.freeze([
    'backend/apps/stoka',
  ]),
  '@trada/core-db/folio-master': Object.freeze([
    'backend/apps/folio',
    'backend/apps/pacta',
    'backend/apps/richer',
  ]),
  '@trada/core-db/pacta-fulfillment': Object.freeze([
    'backend/apps/folio',
    'backend/apps/formdesk',
    'backend/apps/pacta',
    'backend/apps/richer',
  ]),
  '@trada/core-db/customer-business': Object.freeze([
    'backend/apps/pacta',
    'backend/apps/richer',
  ]),
  '@trada/core-db/richer-finance': Object.freeze([
    'backend/apps/richer',
  ]),
})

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
    path: 'frontend/integrations/tradeLineage',
    kind: 'dir',
    scope: 'apps',
    frontendApps: Object.freeze(['passauth', 'folio', 'pacta', 'richer']),
  }),
  Object.freeze({
    path: 'frontend/integrations/customerBusiness',
    kind: 'dir',
    scope: 'apps',
    frontendApps: Object.freeze(['pacta', 'richer']),
  }),
  Object.freeze({
    path: 'frontend/integrations/passAuthSession.ts',
    kind: 'file',
    scope: 'all-frontends',
    frontendApps: Object.freeze([]),
  }),
])

const SCOPED_SHARED_MODULE_SPECS = [
  // @trada/shared modules with strictly frontend-only runtime consumers.
  {
    path: 'trada/foundation/shared/src/browserTransport.ts',
    packageName: '@trada/shared',
    exportSubpath: '@trada/shared/browserTransport',
    scope: 'all-frontends',
    reason: 'shared-frontend-module-source',
  },
  {
    path: 'trada/foundation/shared/src/browserPreview.ts',
    packageName: '@trada/shared',
    exportSubpath: '@trada/shared/browserTransport',
    scope: 'all-frontends',
    reason: 'shared-frontend-module-source',
  },
  {
    path: 'trada/foundation/shared/src/releaseVersions.ts',
    packageName: '@trada/shared',
    exportSubpath: '@trada/shared/releaseVersions',
    scope: 'all-frontends',
    reason: 'shared-frontend-module-source',
  },
  {
    path: 'trada/foundation/shared/src/navigationState.ts',
    packageName: '@trada/shared',
    exportSubpath: '@trada/shared/navigationState',
    scope: 'apps',
    reason: 'shared-frontend-module-source',
  },
  // @trada/contracts type-only contract modules.
  {
    path: 'trada/foundation/contracts/src/platform.ts',
    packageName: '@trada/contracts',
    exportSubpath: '@trada/contracts/platform',
    scope: 'apps',
    reason: 'shared-contract-source',
  },
  {
    path: 'trada/foundation/contracts/src/passauth.ts',
    packageName: '@trada/contracts',
    exportSubpath: '@trada/contracts/passauth',
    scope: 'apps',
    reason: 'shared-contract-source',
  },
  {
    path: 'trada/foundation/contracts/src/formdesk.ts',
    packageName: '@trada/contracts',
    exportSubpath: '@trada/contracts/formdesk',
    scope: 'apps',
    reason: 'shared-contract-source',
  },
  {
    path: 'trada/foundation/contracts/src/stoka.ts',
    packageName: '@trada/contracts',
    exportSubpath: '@trada/contracts/stoka',
    scope: 'apps',
    reason: 'shared-contract-source',
  },
  // @trada/backend-kit modules consumed by business-app backends.
  {
    path: 'trada/foundation/backend-kit/src/capabilityPermissions.ts',
    packageName: '@trada/backend-kit',
    exportSubpath: '@trada/backend-kit/capabilityPermissions',
    scope: 'apps',
    reason: 'shared-backend-kit-source',
  },
  {
    path: 'trada/foundation/backend-kit/src/httpError.ts',
    packageName: '@trada/backend-kit',
    exportSubpath: '@trada/backend-kit/httpError',
    scope: 'apps',
    reason: 'shared-backend-kit-source',
  },
  {
    path: 'trada/foundation/backend-kit/src/passauthRequest.ts',
    packageName: '@trada/backend-kit',
    exportSubpath: '@trada/backend-kit/passauthRequest',
    scope: 'apps',
    reason: 'shared-backend-kit-source',
  },
  // @trada/feishu-identity client bridge.
  {
    path: 'packages/feishu-identity/src/client.ts',
    packageName: '@trada/feishu-identity',
    exportSubpath: '@trada/feishu-identity/client',
    scope: 'apps',
    reason: 'owned-runtime-package-source',
  },
  // @trada/core-db non-migration runtime modules scoped to their backend consumers.
  {
    path: 'packages/trada-core-db/src/contractEditor.ts',
    packageName: '@trada/core-db',
    scope: 'apps',
    frontendApps: [],
    backendApps: ['folio', 'pacta', 'richer'],
    reason: 'owned-runtime-package-source',
  },
  {
    path: 'packages/trada-core-db/src/contracts.ts',
    packageName: '@trada/core-db',
    scope: 'apps',
    frontendApps: [],
    backendApps: ['folio', 'formdesk', 'pacta', 'richer', 'stoka'],
    reason: 'owned-runtime-package-source',
  },
  {
    path: 'packages/trada-core-db/src/folioFields.ts',
    packageName: '@trada/core-db',
    scope: 'apps',
    frontendApps: [],
    backendApps: ['folio', 'formdesk', 'pacta', 'richer', 'stoka'],
    reason: 'owned-runtime-package-source',
  },
  {
    path: 'packages/trada-core-db/src/pacta.ts',
    packageName: '@trada/core-db',
    scope: 'apps',
    frontendApps: [],
    backendApps: ['folio', 'formdesk', 'pacta', 'richer', 'stoka'],
    reason: 'owned-runtime-package-source',
  },
  {
    path: 'packages/trada-core-db/src/customerBusinessTypes.ts',
    packageName: '@trada/core-db',
    scope: 'apps',
    frontendApps: [],
    backendApps: ['pacta', 'richer'],
    reason: 'owned-runtime-package-source',
  },
  {
    path: 'packages/trada-core-db/src/customerBusinessMath.ts',
    packageName: '@trada/core-db',
    scope: 'apps',
    frontendApps: [],
    backendApps: ['pacta', 'richer'],
    reason: 'owned-runtime-package-source',
  },
  {
    path: 'packages/trada-core-db/src/customerBusiness.ts',
    packageName: '@trada/core-db',
    scope: 'apps',
    frontendApps: [],
    backendApps: ['pacta', 'richer'],
    reason: 'owned-runtime-package-source',
  },
  {
    path: 'packages/trada-core-db/src/customerBusinessEntry.ts',
    packageName: '@trada/core-db',
    scope: 'apps',
    frontendApps: [],
    backendApps: ['pacta', 'richer'],
    reason: 'owned-runtime-package-source',
  },
  // @trada/ui leaf modules consumed by a subset of frontends.
  {
    path: 'trada/design-system/src/table.tsx',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/table',
    scope: 'apps',
    reason: 'shared-ui-frontend-source',
  },
  {
    path: 'trada/design-system/src/table',
    kind: 'dir',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/table',
    scope: 'apps',
    reason: 'shared-ui-frontend-source',
  },
  {
    path: 'trada/design-system/src/chunkPreload.ts',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/chunkPreload',
    scope: 'apps',
    reason: 'shared-ui-frontend-source',
  },
  {
    path: 'trada/design-system/src/sessionDataCache.ts',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/sessionDataCache',
    scope: 'apps',
    reason: 'shared-ui-frontend-source',
  },
  {
    path: 'trada/design-system/src/workspaceTabs.tsx',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/workspaceTabs',
    scope: 'apps',
    reason: 'shared-ui-frontend-source',
  },
  {
    path: 'trada/design-system/src/dynamicSummary.tsx',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/dynamicSummary',
    scope: 'apps',
    reason: 'shared-ui-frontend-source',
  },
  {
    path: 'trada/design-system/src/pendingCount.tsx',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/pendingCount',
    scope: 'apps',
    reason: 'shared-ui-frontend-source',
  },
  {
    path: 'trada/design-system/src/deletionNotices.tsx',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/deletionNotices',
    scope: 'apps',
    reason: 'shared-ui-frontend-source',
  },
  {
    path: 'trada/design-system/src/evidence.tsx',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/evidence',
    scope: 'apps',
    reason: 'shared-ui-frontend-source',
  },
  {
    path: 'trada/design-system/src/radio.tsx',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/radio',
    scope: 'apps',
    reason: 'shared-ui-frontend-source',
  },
  {
    path: 'trada/design-system/src/radio.css',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/radio',
    scope: 'apps',
    reason: 'shared-ui-frontend-source',
  },
  {
    path: 'trada/design-system/src/syncStatus.tsx',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/syncStatus',
    scope: 'apps',
    reason: 'shared-ui-frontend-source',
  },
  {
    path: 'trada/design-system/src/visualManual.tsx',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/visualManual',
    scope: 'apps',
    reason: 'shared-ui-frontend-source',
  },
  {
    path: 'trada/design-system/src/styles/visualManual.css',
    packageName: '@trada/ui',
    exportSubpath: '@trada/ui/visualManual',
    scope: 'apps',
    reason: 'shared-ui-frontend-source',
  },
]

function walkRuntimeSources(repoRoot, dir, out = []) {
  const absolute = path.join(repoRoot, dir)
  if (!existsSync(absolute)) return out
  for (const entry of readdirSync(absolute, { withFileTypes: true })) {
    if (['node_modules', 'dist', 'dist-server', 'test', 'tests', '__tests__'].includes(entry.name)) continue
    const rel = `${dir}/${entry.name}`
    if (entry.isDirectory()) walkRuntimeSources(repoRoot, rel, out)
    else if (/\.[cm]?[jt]sx?$/.test(entry.name) && !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(entry.name)) out.push(rel)
  }
  return out
}

export function scanRuntimeSharedImports(repoRoot = DEFAULT_REPO_ROOT) {
  const runtimeImportsBySpecifier = new Map()
  const manifestPath = path.join(repoRoot, 'trada/foundation/shared/src/app-manifest.json')
  const ts = loadTypeScript()
  if (!ts || !existsSync(manifestPath)) return runtimeImportsBySpecifier

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const runtimeApps = manifest.apps.filter((app) => app.runtimeEnabled)
  const frontendKeyByWorkspace = new Map(runtimeApps.map((app) => [app.frontend.workspace, app.key]))
  const backendKeyByWorkspace = new Map(runtimeApps.map((app) => [app.backend.workspace, app.key]))
  const allFrontendKeys = [...frontendKeyByWorkspace.values()]

  const addImport = (specifier, layer, appKeys) => {
    if (!runtimeImportsBySpecifier.has(specifier)) {
      runtimeImportsBySpecifier.set(specifier, { frontend: new Set(), backend: new Set() })
    }
    for (const key of appKeys) runtimeImportsBySpecifier.get(specifier)[layer].add(key)
  }

  const scanFile = (rel, layer, appKeys) => {
    const sf = ts.createSourceFile(rel, readFileSync(path.join(repoRoot, rel), 'utf8'), ts.ScriptTarget.Latest, true)
    for (const statement of sf.statements) {
      if (!((ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier))) continue
      const specifier = statement.moduleSpecifier.text
      if (!specifier.startsWith('@trada/')) continue
      let isTypeOnly = false
      if (ts.isImportDeclaration(statement)) {
        const clause = statement.importClause
        if (clause?.isTypeOnly) isTypeOnly = true
        else if (clause && !clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings) && clause.namedBindings.elements.length > 0 && clause.namedBindings.elements.every((el) => el.isTypeOnly)) isTypeOnly = true
      } else if (ts.isExportDeclaration(statement) && statement.isTypeOnly) {
        isTypeOnly = true
      }
      if (!isTypeOnly) addImport(specifier, layer, appKeys)
    }
  }

  for (const rel of [...walkRuntimeSources(repoRoot, 'frontend/apps'), ...walkRuntimeSources(repoRoot, 'backend/apps')]) {
    const workspace = rel.split('/').slice(0, 3).join('/')
    const layer = rel.startsWith('frontend/apps/') ? 'frontend' : 'backend'
    const appKey = layer === 'frontend' ? frontendKeyByWorkspace.get(workspace) : backendKeyByWorkspace.get(workspace)
    if (appKey) scanFile(rel, layer, [appKey])
  }
  for (const integration of FRONTEND_PRODUCT_INTEGRATIONS) {
    const files = integration.kind === 'file' ? [integration.path] : walkRuntimeSources(repoRoot, integration.path)
    const appKeys = integration.scope === 'all-frontends' ? allFrontendKeys : integration.frontendApps
    for (const rel of files) scanFile(rel, 'frontend', appKeys)
  }

  return runtimeImportsBySpecifier
}

export function resolveScopedSharedModules(repoRoot = DEFAULT_REPO_ROOT) {
  const runtimeImports = scanRuntimeSharedImports(repoRoot)
  return Object.freeze(SCOPED_SHARED_MODULE_SPECS.map((spec) => {
    if (!spec.exportSubpath) {
      return Object.freeze({
        ...spec,
        frontendApps: Object.freeze([...(spec.frontendApps ?? [])]),
        backendApps: Object.freeze([...(spec.backendApps ?? [])]),
      })
    }
    const actual = runtimeImports.get(spec.exportSubpath) ?? { frontend: new Set(), backend: new Set() }
    const frontendApps = spec.scope === 'all-frontends' ? [] : [...actual.frontend].sort()
    const backendApps = [...actual.backend].sort()
    return Object.freeze({
      ...spec,
      frontendApps: Object.freeze(frontendApps),
      backendApps: Object.freeze(backendApps),
    })
  }))
}

export const SCOPED_SHARED_MODULES = resolveScopedSharedModules(DEFAULT_REPO_ROOT)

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
  const basename = relative.split('/').pop() ?? ''
  if (/(?:^|\/|[a-z])(?:migrat|seed)[a-z0-9_.-]*\.[cm]?[jt]s$/i.test(basename)) return pkg
  if (/^(?:schema|schemaSql)(?:\.[a-z]+)+$/i.test(basename)) return pkg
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
