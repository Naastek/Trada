import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { APP_OWNED_PACKAGES, CORE_DB_SUBPATH_CONSUMERS, FRONTEND_PRODUCT_INTEGRATIONS } from './path-ownership.mjs'

const appManifestRelativePath = 'trada/foundation/shared/src/app-manifest.json'
const appOwnedPackages = APP_OWNED_PACKAGES
const frontendProductIntegrationRoots = FRONTEND_PRODUCT_INTEGRATIONS.map((entry) => entry.path)
const sharedSourceDescriptors = [
  ...frontendProductIntegrationRoots.map(sourceRoot => ({ sourceRoot, role: 'frontend-product-integration' })),
  { sourceRoot: 'trada/foundation/contracts/src', role: 'contracts' },
  { sourceRoot: 'trada/foundation/backend-kit/src', role: 'backend-shared' },
  { sourceRoot: 'trada/design-system/src', role: 'frontend-ui' },
  { sourceRoot: 'trada/foundation/shared/src', role: 'shared' },
  ...appOwnedPackages.map(({ root, role }) => ({ sourceRoot: `${root}/src`, role })),
]

const ignoredDirectoryNames = new Set([
  '.git',
  'node_modules',
  'dist',
  'dist-server',
  'output',
  'outputs',
  '.private',
  '.codex-local',
  '.playwright-cli',
  'data',
  'backups',
  'uploads',
])

function normalizeRelativePath(relativePath) {
  return relativePath.split(path.sep).join('/')
}

export function isIgnoredRelativePath(relativePath) {
  const normalized = normalizeRelativePath(relativePath).replace(/\/$/, '')
  const segments = normalized.split('/').filter(Boolean)
  const basename = segments.at(-1)

  if (basename && ignoredDirectoryNames.has(basename)) {
    return true
  }

  return (
    normalized === 'coverage' ||
    /^coverage\//.test(normalized) ||
    /^apps\/[^/]+\/coverage(\/|$)/.test(normalized) ||
    /^frontend\/apps\/[^/]+\/coverage(\/|$)/.test(normalized) ||
    /^frontend\/packages\/[^/]+\/coverage(\/|$)/.test(normalized) ||
    /^backend\/apps\/[^/]+\/coverage(\/|$)/.test(normalized) ||
    /^packages\/[^/]+\/coverage(\/|$)/.test(normalized) ||
    /^backend\/integrations\/[^/]+\/coverage(\/|$)/.test(normalized) ||
    /^trada\/(?:foundation\/[^/]+|design-system)\/coverage(\/|$)/.test(normalized)
  )
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function manifestError(message, rule = 'app-manifest-invalid') {
  return {
    manifest: undefined,
    violations: [{ file: appManifestRelativePath, rule, dependency: message }],
  }
}

async function loadAppManifest(repoRoot) {
  let source
  try {
    source = await readFile(path.join(repoRoot, appManifestRelativePath), 'utf8')
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      return manifestError('required app manifest is missing', 'app-manifest-missing')
    }
    return manifestError(error instanceof Error ? error.message : String(error))
  }

  let value
  try {
    value = JSON.parse(source)
  } catch (error) {
    return manifestError(error instanceof Error ? error.message : String(error))
  }

  if (!isRecord(value) || value.schemaVersion !== 1 || !Array.isArray(value.apps)) {
    return manifestError('schemaVersion 1 and apps array are required')
  }

  const apps = []
  const keys = new Set()
  const technicalKeys = new Set()
  const packageNames = new Set()
  const publicBasePaths = new Set()
  const apiBasePaths = new Set()
  for (const [index, candidate] of value.apps.entries()) {
    if (!isRecord(candidate) || !isRecord(candidate.frontend) || !isRecord(candidate.backend)) {
      return manifestError(`apps[${index}] must declare frontend and backend ownership`)
    }
    const required = [
      candidate.key,
      candidate.technicalKey,
      candidate.frontend.workspace,
      candidate.frontend.packageName,
      candidate.backend.workspace,
      candidate.backend.packageName,
      candidate.publicBasePath,
      candidate.apiBasePath,
    ]
    if (required.some((entry) => typeof entry !== 'string' || !entry.trim())) {
      return manifestError(`apps[${index}] has an incomplete ownership declaration`)
    }
    if (
      keys.has(candidate.key) ||
      technicalKeys.has(candidate.technicalKey) ||
      candidate.frontend.packageName === candidate.backend.packageName ||
      packageNames.has(candidate.frontend.packageName) ||
      packageNames.has(candidate.backend.packageName) ||
      publicBasePaths.has(candidate.publicBasePath) ||
      apiBasePaths.has(candidate.apiBasePath)
    ) {
      return manifestError(`apps[${index}] duplicates identity, packageName, or path`)
    }
    if (!candidate.frontend.workspace.startsWith('frontend/apps/') || !candidate.backend.workspace.startsWith('backend/apps/')) {
      return manifestError(`apps[${index}] must use split app workspace paths`)
    }
    if (
      !Array.isArray(candidate.frontend.sourceRoots) ||
      candidate.frontend.sourceRoots.length === 0 ||
      !Array.isArray(candidate.backend.sourceRoots) ||
      candidate.backend.sourceRoots.length === 0
    ) {
      return manifestError(`apps[${index}] must declare frontend and backend sourceRoots`)
    }
    const sourceRoots = [...candidate.frontend.sourceRoots, ...candidate.backend.sourceRoots]
    if (sourceRoots.some((sourceRoot) =>
      typeof sourceRoot !== 'string' ||
      !sourceRoot.trim() ||
      sourceRoot.includes('..') ||
      sourceRoot.startsWith('/'),
    )) {
      return manifestError(`apps[${index}] sourceRoots must stay inside their workspace`)
    }
    keys.add(candidate.key)
    technicalKeys.add(candidate.technicalKey)
    packageNames.add(candidate.frontend.packageName)
    packageNames.add(candidate.backend.packageName)
    publicBasePaths.add(candidate.publicBasePath)
    apiBasePaths.add(candidate.apiBasePath)
    apps.push(candidate)
  }

  return { manifest: { apps }, violations: [] }
}

function sourceRootDescriptors(manifest) {
  if (!manifest) {
    return sharedSourceDescriptors
  }

  const descriptors = []
  for (const app of manifest.apps) {
    for (const sourceRoot of app.frontend.sourceRoots) {
      descriptors.push({
        sourceRoot: path.posix.join(app.frontend.workspace, sourceRoot),
        layer: 'frontend',
        role: 'frontend-app',
        app,
        workspace: app.frontend.workspace,
        packageName: app.frontend.packageName,
      })
    }
    for (const sourceRoot of app.backend.sourceRoots) {
      descriptors.push({
        sourceRoot: path.posix.join(app.backend.workspace, sourceRoot),
        layer: 'backend',
        role: 'backend-app',
        app,
        workspace: app.backend.workspace,
        packageName: app.backend.packageName,
      })
    }
  }

  return [...descriptors, ...sharedSourceDescriptors]
}

const sourceExtensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'])

const frontendAppPackageRoot = 'frontend/apps'
const backendAppPackageRoot = 'backend/apps'
const supportPackageManifestPaths = [
  'trada/design-system/package.json',
  'trada/foundation/backend-kit/package.json',
  ...appOwnedPackages.map(({ root }) => `${root}/package.json`),
  'trada/foundation/contracts/package.json',
  'trada/foundation/shared/package.json',
]
const runtimeDependencySections = ['dependencies', 'optionalDependencies', 'peerDependencies']
const backendSharedDependencySections = [...runtimeDependencySections, 'devDependencies']
const backendOnlyRuntimeDependencies = [
  'bcrypt',
  'better-sqlite3',
  'connect-pg-simple',
  'cookie-parser',
  'dotenv',
  'drizzle-kit',
  'drizzle-orm',
  'express',
  'express-session',
  'multer',
  'node-cron',
  'pdf-lib',
  'pg',
  'pg-mem',
  'sharp',
  'sqlite3',
  'supertest',
  'tsx',
]
const frontendOnlyRuntimeDependencies = [
  '@trada/ui',
  'lucide-react',
  'pdfjs-dist',
  'react',
  'react-dom',
  'vite',
]
const forbiddenFrontendRuntimeModules = [
  'child_process',
  'crypto',
  'fs',
  'fs/promises',
  'os',
  'path',
  'stream',
  'url',
]

const importPattern =
  /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g

function matchesPackageName(packageName, forbiddenPackage) {
  return packageName === forbiddenPackage || packageName.startsWith(`${forbiddenPackage}/`)
}

function isBackendRuntimeDependency(packageName, backendAppPackageNames = []) {
  return (
    backendOnlyRuntimeDependencies.some((forbiddenPackage) =>
      matchesPackageName(packageName, forbiddenPackage),
    ) || backendAppPackageNames.includes(packageName)
  )
}

function isFrontendRuntimeDependency(packageName, frontendAppPackageNames = []) {
  return (
    frontendOnlyRuntimeDependencies.some((forbiddenPackage) =>
      matchesPackageName(packageName, forbiddenPackage),
    ) ||
    packageName.startsWith('@vitejs/') ||
    frontendAppPackageNames.includes(packageName)
  )
}

function isForbiddenFrontendRuntimeModule(specifier) {
  if (specifier.startsWith('node:')) {
    return true
  }

  return forbiddenFrontendRuntimeModules.some((moduleName) =>
    matchesPackageName(specifier, moduleName),
  )
}

const rules = [
  {
    id: 'app-domain-no-framework-or-io-imports',
    appliesTo: (file) => file.startsWith('packages/formdesk-domain/src/'),
    matches: (specifier) => isForbiddenFrontendRuntimeModule(specifier) || isBackendRuntimeDependency(specifier) || isFrontendRuntimeDependency(specifier),
  },
  {
    id: 'frontend-no-server-imports',
    appliesTo: (file) => /^(apps|frontend\/apps)\/[^/]+\/src\//.test(file),
    matches: (specifier) =>
      isForbiddenFrontendRuntimeModule(specifier) ||
      /(^|\/)\.\.?\/server(\/|$)/.test(specifier) ||
      /^(apps|backend\/apps)\/[^/]+\/server(\/|$)/.test(specifier) ||
      /^backend\//.test(specifier) ||
      /(^|\/)(db|repository|repositories|env\.server|secrets)(\/|\.|$)/.test(specifier),
  },
  {
    id: 'backend-no-frontend-imports',
    appliesTo: (file) => /^(apps\/[^/]+|backend\/apps\/[^/]+)\/(server|shared)\//.test(file),
    matches: (specifier) =>
      specifier === 'react' ||
      specifier.startsWith('react-dom') ||
      specifier.startsWith('@trada/ui') ||
      /(^|\/)\.\.?\/src(\/|$)/.test(specifier) ||
      /^frontend\//.test(specifier) ||
      /(^|\/)src\/(components|pages|hooks)(\/|$)/.test(specifier) ||
      /\.css($|\?)/.test(specifier),
  },
  {
    id: 'ui-no-app-or-server-imports',
    appliesTo: (file) => file.startsWith('trada/design-system/src/'),
    matches: (specifier) =>
      /^apps\//.test(specifier) ||
      /^frontend\/apps\//.test(specifier) ||
      /^backend\//.test(specifier) ||
      /(^|\/)(server|db|repository|repositories|env|secrets)(\/|\.|$)/.test(specifier) ||
      ['express', 'pg', 'better-sqlite3', 'drizzle-orm', 'dotenv'].some(
        (moduleName) => specifier === moduleName || specifier.startsWith(`${moduleName}/`),
      ),
  },
  {
    id: 'contracts-no-runtime-imports',
    appliesTo: (file) => file.startsWith('trada/foundation/contracts/src/'),
    matches: (specifier) =>
      specifier === 'react' ||
      specifier.startsWith('react-dom') ||
      specifier.startsWith('@trada/ui') ||
      /^apps\//.test(specifier) ||
      /^frontend\/apps\//.test(specifier) ||
      /^backend\/apps\//.test(specifier) ||
      /(^|\/)(server|db|repository|repositories|env|secrets)(\/|\.|$)/.test(specifier) ||
      /\.css($|\?)/.test(specifier) ||
      ['express', 'pg', 'better-sqlite3', 'drizzle-orm', 'dotenv', 'vite'].some(
        (moduleName) => specifier === moduleName || specifier.startsWith(`${moduleName}/`),
      ),
  },
  {
    id: 'shared-no-react-server-db-imports',
    appliesTo: (file) => file.startsWith('trada/foundation/shared/src/'),
    matches: (specifier) =>
      specifier === 'react' ||
      specifier.startsWith('react-dom') ||
      specifier.startsWith('@trada/ui') ||
      /^apps\//.test(specifier) ||
      /^frontend\/apps\//.test(specifier) ||
      /^backend\/apps\//.test(specifier) ||
      ['express', 'pg', 'better-sqlite3', 'drizzle-orm', 'dotenv', 'vite'].some(
        (moduleName) => specifier === moduleName || specifier.startsWith(`${moduleName}/`),
      ),
  },
  {
    id: 'backend-shared-no-app-source-imports',
    appliesTo: (file) => file.startsWith('trada/foundation/backend-kit/src/') || appOwnedPackages.some(({root,role})=>role==='backend-shared' && file.startsWith(`${root}/src/`)),
    matches: (specifier) => /(^|\/)(?:frontend|backend)\/apps\//.test(specifier),
  },
  {
    id: 'backend-shared-no-frontend-runtime-imports',
    appliesTo: (file) => file.startsWith('trada/foundation/backend-kit/src/') || appOwnedPackages.some(({root,role})=>role==='backend-shared' && file.startsWith(`${root}/src/`)),
    matches: (specifier) =>
      isFrontendRuntimeDependency(specifier) ||
      /\.css($|\?)/.test(specifier),
  },
]

function relativeToRepo(repoRoot, absolutePath) {
  return normalizeRelativePath(path.relative(repoRoot, absolutePath))
}

function isPathInside(absolutePath, possibleParent) {
  const relative = path.relative(possibleParent, absolutePath)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

async function appManifestCompletenessViolations(repoRoot, manifest) {
  if (!manifest) {
    return []
  }

  const violations = []
  for (const [layer, directory] of [
    ['frontend', frontendAppPackageRoot],
    ['backend', backendAppPackageRoot],
  ]) {
    const expectedWorkspaces = new Set(manifest.apps.map((app) => app[layer].workspace))
    let entries = []
    try {
      entries = await readdir(path.join(repoRoot, directory), { withFileTypes: true })
    } catch {
      entries = []
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || isIgnoredRelativePath(path.posix.join(directory, entry.name))) continue
      const workspace = path.posix.join(directory, entry.name)
      if (!expectedWorkspaces.has(workspace)) {
        violations.push({ file: workspace, rule: `app-manifest-unregistered-${layer}-app` })
      }
    }
    for (const workspace of expectedWorkspaces) {
      try {
        const workspaceStat = await stat(path.join(repoRoot, workspace))
        if (!workspaceStat.isDirectory()) throw new Error('not a directory')
      } catch {
        violations.push({ file: workspace, rule: `app-manifest-missing-${layer}-app` })
      }
    }

    for (const app of manifest.apps) {
      const declaration = app[layer]
      const packageFile = path.posix.join(declaration.workspace, 'package.json')
      let packageManifest
      try {
        packageManifest = JSON.parse(await readFile(path.join(repoRoot, packageFile), 'utf8'))
      } catch (error) {
        const rule = error && typeof error === 'object' && error.code === 'ENOENT'
          ? `app-manifest-missing-${layer}-package-manifest`
          : `app-manifest-invalid-${layer}-package-manifest`
        violations.push({ file: packageFile, rule })
      }
      if (packageManifest && packageManifest.name !== declaration.packageName) {
        violations.push({
          file: packageFile,
          rule: `app-manifest-${layer}-package-name-mismatch`,
          dependency: packageManifest.name ?? '(missing name)',
        })
      }

      for (const sourceRoot of declaration.sourceRoots) {
        const sourceRootPath = path.posix.join(declaration.workspace, sourceRoot)
        try {
          const sourceRootStat = await stat(path.join(repoRoot, sourceRootPath))
          if (!sourceRootStat.isDirectory()) throw new Error('not a directory')
        } catch {
          violations.push({ file: sourceRootPath, rule: `app-manifest-missing-${layer}-source-root` })
        }
      }
    }
  }

  return violations
}

function sameLayerCrossAppImportViolation({
  repoRoot,
  absoluteFile,
  relativeFile,
  specifier,
  sourceDescriptor,
  manifest,
}) {
  if (!manifest || !sourceDescriptor.app) {
    return undefined
  }

  const currentApp = sourceDescriptor.app
  const sameLayerApps = manifest.apps.filter((app) => app.key !== currentApp.key)
  const targetByPackageName = sameLayerApps.find((app) =>
    specifier === app[sourceDescriptor.layer].packageName ||
    specifier.startsWith(`${app[sourceDescriptor.layer].packageName}/`),
  )
  if (targetByPackageName) {
    return {
      file: relativeFile,
      rule: `${sourceDescriptor.layer}-app-no-cross-app-imports`,
      import: specifier,
    }
  }

  const targetByWorkspaceSpecifier = sameLayerApps.find((app) =>
    specifier === app[sourceDescriptor.layer].workspace ||
    specifier.startsWith(`${app[sourceDescriptor.layer].workspace}/`),
  )
  if (targetByWorkspaceSpecifier) {
    return {
      file: relativeFile,
      rule: `${sourceDescriptor.layer}-app-no-cross-app-imports`,
      import: specifier,
    }
  }

  const possibleTargets = []
  if (specifier.startsWith('.')) {
    possibleTargets.push(path.resolve(path.dirname(absoluteFile), specifier))
  }
  if ((specifier.startsWith('@/') || specifier.startsWith('~/')) && specifier.includes('..')) {
    possibleTargets.push(path.resolve(repoRoot, sourceDescriptor.sourceRoot, specifier.slice(2)))
  }

  const targetByLocalPath = sameLayerApps.find((app) => possibleTargets.some((absoluteTarget) =>
    isPathInside(absoluteTarget, path.join(repoRoot, app[sourceDescriptor.layer].workspace)),
  ))
  if (!targetByLocalPath) {
    return undefined
  }

  return {
    file: relativeFile,
    rule: `${sourceDescriptor.layer}-app-no-cross-app-imports`,
    import: specifier,
  }
}

function manifestAppPackageImportViolation({ relativeFile, specifier, sourceDescriptor, manifest }) {
  if (!manifest) return undefined

  const frontendOwner = manifest.apps.find((app) =>
    matchesPackageName(specifier, app.frontend.packageName),
  )
  const backendOwner = manifest.apps.find((app) =>
    matchesPackageName(specifier, app.backend.packageName),
  )
  if (!frontendOwner && !backendOwner) return undefined

  if (sourceDescriptor.role === 'app-domain') {
    return { file: relativeFile, rule: 'app-domain-no-app-package-imports', import: specifier }
  }
  if (sourceDescriptor.role === 'shared') {
    return { file: relativeFile, rule: 'shared-no-react-server-db-imports', import: specifier }
  }
  if (sourceDescriptor.role === 'contracts') {
    return { file: relativeFile, rule: 'contracts-no-runtime-imports', import: specifier }
  }
  if (sourceDescriptor.role === 'frontend-product-integration') {
    return { file: relativeFile, rule: 'frontend-product-integration-no-app-imports', import: specifier }
  }
  if (sourceDescriptor.role === 'frontend-ui') {
    return { file: relativeFile, rule: 'ui-no-app-or-server-imports', import: specifier }
  }
  if (sourceDescriptor.role === 'backend-shared') {
    return { file: relativeFile, rule: 'backend-shared-no-app-package-imports', import: specifier }
  }
  if (sourceDescriptor.role === 'frontend-app' && backendOwner) {
    return { file: relativeFile, rule: 'frontend-no-server-imports', import: specifier }
  }
  if (sourceDescriptor.role === 'backend-app' && frontendOwner) {
    return { file: relativeFile, rule: 'backend-no-frontend-imports', import: specifier }
  }

  return undefined
}

function frontendProductIntegrationViolation({ repoRoot, file, specifier, sourceDescriptor }) {
  const sourceRoot = frontendProductIntegrationRoots.find(root => file.startsWith(`${root}/`))
  const sourceInside = Boolean(sourceRoot)
  const target = specifier.startsWith('.')
    ? relativeToRepo(repoRoot, path.resolve(repoRoot, path.dirname(file), specifier))
    : specifier.startsWith('@/') || specifier.startsWith('~/')
      ? relativeToRepo(repoRoot, path.resolve(repoRoot, sourceDescriptor.sourceRoot, specifier.slice(2)))
      : specifier
  const matchedIntegration = FRONTEND_PRODUCT_INTEGRATIONS.find(
    (entry) => (target === entry.path || target.startsWith(`${entry.path}/`)) && entry.path !== sourceRoot,
  )
  if (matchedIntegration) {
    if (sourceDescriptor.role !== 'frontend-app') {
      return { file, rule: 'frontend-product-integration-app-consumers-only', import: specifier }
    }
    if (
      matchedIntegration.scope === 'apps' &&
      Array.isArray(matchedIntegration.frontendApps) &&
      !matchedIntegration.frontendApps.includes(sourceDescriptor.app?.key)
    ) {
      return { file, rule: 'frontend-product-integration-disallowed-app-consumer', import: specifier }
    }
  }
  if (sourceInside && (isForbiddenFrontendRuntimeModule(specifier) || isBackendRuntimeDependency(specifier)
    || /^(?:frontend|backend)\/apps(?:\/|$)/.test(target)
    || /(^|\/)(?:server|db|repository|repositories|env\.server|secrets)(?:\/|\.|$)/.test(target))) {
    return { file, rule: 'frontend-product-integration-no-app-or-server-imports', import: specifier }
  }
  return undefined
}

const ingressRoot = 'backend/integrations/feishu-ingress'
const ingressStoragePackages = ['@trada/feishu-identity', 'better-sqlite3', 'sqlite3', 'pg', 'drizzle-orm', 'drizzle-kit']

function ingressStorageImportViolation(repoRoot, file, specifier) {
  if (!file.startsWith(`${ingressRoot}/src/`)) return undefined
  const resolved = specifier.startsWith('.')
    ? relativeToRepo(repoRoot, path.resolve(repoRoot, path.dirname(file), specifier))
    : specifier
  if (
    ingressStoragePackages.some((name) => matchesPackageName(specifier, name)) ||
    specifier === 'node:sqlite' ||
    resolved.startsWith('backend/apps/') ||
    resolved.startsWith('packages/feishu-identity/')
  ) return { file, rule: 'ingress-no-auth-or-business-storage-imports', import: specifier }
  return undefined
}

async function collectSourceFiles(repoRoot, relativeDirectory, files = []) {
  const absoluteDirectory = path.join(repoRoot, relativeDirectory)
  try {
    const info = await stat(absoluteDirectory)
    if (info.isFile()) {
      const extension = path.extname(relativeDirectory)
      if (sourceExtensions.has(extension) && !path.basename(relativeDirectory).includes('.test.')) {
        files.push(absoluteDirectory)
      }
      return files
    }
  } catch {
    return files
  }
  let entries = []
  try {
    entries = await readdir(absoluteDirectory, { withFileTypes: true })
  } catch {
    return files
  }

  for (const entry of entries) {
    if (entry.isDirectory()) {
      const childDirectory = path.posix.join(relativeDirectory, entry.name)
      if (!isIgnoredRelativePath(childDirectory)) {
        await collectSourceFiles(repoRoot, childDirectory, files)
      }
      continue
    }

    if (!entry.isFile()) {
      continue
    }

    const extension = path.extname(entry.name)
    if (sourceExtensions.has(extension) && !entry.name.includes('.test.')) {
      files.push(path.join(absoluteDirectory, entry.name))
    }
  }

  return files
}

function importedSpecifiers(source) {
  const specifiers = []
  for (const match of source.matchAll(importPattern)) {
    specifiers.push(match[1] ?? match[2] ?? match[3])
  }
  return specifiers
}

async function directoryPackageManifests(repoRoot, relativeDirectory) {
  const absoluteDirectory = path.join(repoRoot, relativeDirectory)
  let entries = []
  try {
    entries = await readdir(absoluteDirectory, { withFileTypes: true })
  } catch {
    return []
  }

  return entries
    .filter((entry) => entry.isDirectory() && !isIgnoredRelativePath(path.posix.join(relativeDirectory, entry.name)))
    .map((entry) => path.posix.join(relativeDirectory, entry.name, 'package.json'))
}

function appPackageManifestPaths(manifest) {
  if (!manifest) {
    return []
  }
  return manifest.apps.flatMap((app) => [
    path.posix.join(app.frontend.workspace, 'package.json'),
    path.posix.join(app.backend.workspace, 'package.json'),
  ])
}

async function collectPackageManifests(repoRoot, manifest) {
  const manifests = [
    ...(manifest
      ? appPackageManifestPaths(manifest)
      : [
          ...(await directoryPackageManifests(repoRoot, frontendAppPackageRoot)),
          ...(await directoryPackageManifests(repoRoot, backendAppPackageRoot)),
        ]),
    ...supportPackageManifestPaths,
  ]
  const existingManifests = []

  for (const manifest of manifests) {
    try {
      await readFile(path.join(repoRoot, manifest), 'utf8')
      existingManifests.push(manifest)
    } catch {
      // Optional workspace packages may not exist in minimal test fixtures.
    }
  }

  return Array.from(new Set(existingManifests)).sort()
}

function classifyPackageManifest(file) {
  if (/^frontend\/apps\/[^/]+\/package\.json$/.test(file)) {
    return 'frontend-app'
  }
  if (file === 'trada/design-system/package.json') {
    return 'frontend-ui'
  }
  if (file === 'trada/foundation/backend-kit/package.json') {
    return 'backend-shared'
  }
  const owned = appOwnedPackages.find((entry) => `${entry.root}/package.json` === file)
  if (owned) return owned.role
  if (/^backend\/apps\/[^/]+\/package\.json$/.test(file)) {
    return 'backend-app'
  }
  if (file === 'trada/foundation/contracts/package.json') {
    return 'contracts'
  }
  if (file === 'trada/foundation/shared/package.json') {
    return 'shared'
  }

  return 'unknown'
}

function parsePackageManifest(source) {
  try {
    return JSON.parse(source)
  } catch (error) {
    return {
      parseError: error instanceof Error ? error.message : String(error),
    }
  }
}

function declaredDependencies(manifest, role) {
  const dependencies = []
  const sections = backendSharedDependencySections
  for (const section of sections) {
    const values = manifest[section]
    if (!values || typeof values !== 'object' || Array.isArray(values)) {
      continue
    }

    for (const packageName of Object.keys(values)) {
      if (section === 'devDependencies' && role !== 'backend-shared' && !appOwnedPackages.some((entry) => entry.packageName === packageName)) continue
      dependencies.push({ section, packageName })
    }
  }

  return dependencies
}

function ownsAppPackageConsumer(file, entry) {
  return file.startsWith(`${entry.root}/`) || entry.consumers.some((consumer) => file.startsWith(`${consumer}/`))
}

function coreDbSubpathImportViolation(file, specifier) {
  if (!matchesPackageName(specifier, '@trada/core-db')) return undefined
  if (!file.startsWith('backend/apps/')) return undefined
  const allowedConsumers = CORE_DB_SUBPATH_CONSUMERS[specifier]
  if (!allowedConsumers) {
    return { file, rule: 'core-db-subpath-required', import: specifier }
  }
  const appWorkspace = file.split('/').slice(0, 3).join('/')
  if (!allowedConsumers.includes(appWorkspace)) {
    return { file, rule: 'core-db-subpath-consumer', import: specifier }
  }
  return undefined
}

function appOwnedImportViolation(repoRoot, file, specifier, sourceDescriptor) {
  const candidates = [specifier]
  if (specifier.startsWith('.')) candidates.push(relativeToRepo(repoRoot, path.resolve(repoRoot, path.dirname(file), specifier)))
  if (specifier.startsWith('@/') || specifier.startsWith('~/')) {
    candidates.push(relativeToRepo(repoRoot, path.resolve(repoRoot, sourceDescriptor.sourceRoot, specifier.slice(2))))
  }
  const entry = appOwnedPackages.find((item) => matchesPackageName(specifier, item.packageName)
    || candidates.some((candidate) => candidate === item.root || candidate.startsWith(`${item.root}/`)))
  if (entry && !ownsAppPackageConsumer(file, entry)) return { file, rule: 'app-owned-package-consumer', import: specifier }
  return undefined
}

function manifestRuleForDependency(role, packageName, appPackageNames, file) {
  const owned = appOwnedPackages.find((entry) => entry.packageName === packageName)
  if (owned && !ownsAppPackageConsumer(file, owned)) return 'app-owned-package-consumer'
  if (role === 'app-domain' && (isBackendRuntimeDependency(packageName, appPackageNames.backend) || isFrontendRuntimeDependency(packageName, appPackageNames.frontend))) return 'app-domain-manifest-no-runtime-deps'
  const isFrontendAppPackage = appPackageNames.frontend.includes(packageName)
  const isBackendAppPackage = appPackageNames.backend.includes(packageName)
  const isAnyAppPackage = isFrontendAppPackage || isBackendAppPackage

  if (role === 'backend-shared' && isAnyAppPackage) {
    return 'backend-shared-manifest-no-app-deps'
  }

  if (role === 'backend-shared' && isFrontendRuntimeDependency(packageName, appPackageNames.frontend)) {
    return 'backend-shared-manifest-no-frontend-runtime-deps'
  }

  if (role === 'frontend-app' && isFrontendAppPackage) {
    return 'frontend-app-manifest-no-cross-app-deps'
  }

  if (role === 'backend-app' && isBackendAppPackage) {
    return 'backend-app-manifest-no-cross-app-deps'
  }

  if (role === 'frontend-app' && isBackendRuntimeDependency(packageName, appPackageNames.backend)) {
    return 'frontend-manifest-no-backend-runtime-deps'
  }

  if (role === 'backend-app' && isFrontendRuntimeDependency(packageName, appPackageNames.frontend)) {
    return 'backend-manifest-no-frontend-runtime-deps'
  }

  if (role === 'frontend-ui' && isAnyAppPackage) {
    return 'frontend-ui-manifest-no-app-runtime-deps'
  }

  if (role === 'frontend-ui' && isBackendRuntimeDependency(packageName, appPackageNames.backend)) {
    return 'frontend-ui-manifest-no-backend-runtime-deps'
  }

  if (
    (role === 'contracts' || role === 'shared') &&
    (
      isBackendRuntimeDependency(packageName, appPackageNames.backend) ||
      isFrontendRuntimeDependency(packageName, appPackageNames.frontend)
    )
  ) {
    return `${role}-manifest-no-runtime-deps`
  }

  return undefined
}

async function evaluatePackageManifests(repoRoot, manifest) {
  const violations = []
  const manifests = await collectPackageManifests(repoRoot, manifest)
  const appPackageNames = {
    frontend: manifest ? manifest.apps.map((app) => app.frontend.packageName) : [],
    backend: manifest ? manifest.apps.map((app) => app.backend.packageName) : [],
  }

  for (const file of manifests) {
    const source = await readFile(path.join(repoRoot, file), 'utf8')
    const manifest = parsePackageManifest(source)
    if (manifest.parseError) {
      violations.push({
        file,
        rule: 'package-manifest-json-parse-error',
        dependency: manifest.parseError,
      })
      continue
    }

    const role = classifyPackageManifest(file)
    for (const { section, packageName } of declaredDependencies(manifest, role)) {
      if (file === `${ingressRoot}/package.json` && ingressStoragePackages.some((name) => matchesPackageName(packageName, name))) {
        violations.push({ file, rule: 'ingress-manifest-no-auth-or-business-storage-deps', dependency: packageName, dependencySection: section })
      }
      const rule = manifestRuleForDependency(role, packageName, appPackageNames, file)
      if (rule) {
        violations.push({
          file,
          rule,
          dependency: packageName,
          dependencySection: section,
        })
      }
    }
  }

  return {
    scannedManifests: manifests.length,
    violations,
  }
}

export async function evaluateDependencyBoundaries(options = {}) {
  const repoRoot = options.repoRoot ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const violations = []
  const scannedFiles = []
  const manifestResult = await loadAppManifest(repoRoot)
  const manifest = manifestResult.manifest
  violations.push(...manifestResult.violations)
  violations.push(...await appManifestCompletenessViolations(repoRoot, manifest))

  for (const sourceDescriptor of sourceRootDescriptors(manifest)) {
    const files = await collectSourceFiles(repoRoot, sourceDescriptor.sourceRoot)
    for (const absoluteFile of files) {
      const file = relativeToRepo(repoRoot, absoluteFile)
      scannedFiles.push(file)
      const source = await readFile(absoluteFile, 'utf8')
      const specifiers = importedSpecifiers(source)

      for (const specifier of specifiers) {
        const integrationViolation = frontendProductIntegrationViolation({ repoRoot, file, specifier, sourceDescriptor })
        if (integrationViolation) violations.push(integrationViolation)
        const ingressViolation = ingressStorageImportViolation(repoRoot, file, specifier)
        if (ingressViolation) violations.push(ingressViolation)
        const ownedViolation = appOwnedImportViolation(repoRoot, file, specifier, sourceDescriptor)
        if (ownedViolation) violations.push(ownedViolation)
        const coreDbSubpathViolation = coreDbSubpathImportViolation(file, specifier)
        if (coreDbSubpathViolation) violations.push(coreDbSubpathViolation)
        for (const rule of rules) {
          if (rule.appliesTo(file) && rule.matches(specifier)) {
            violations.push({ file, rule: rule.id, import: specifier })
          }
        }
        const crossAppViolation = sameLayerCrossAppImportViolation({
          repoRoot,
          absoluteFile,
          relativeFile: file,
          specifier,
          sourceDescriptor,
          manifest,
        })
        if (crossAppViolation) {
          violations.push(crossAppViolation)
        }
        const appPackageViolation = manifestAppPackageImportViolation({
          relativeFile: file,
          specifier,
          sourceDescriptor,
          manifest,
        })
        if (appPackageViolation) {
          violations.push(appPackageViolation)
        }
      }
    }
  }

  const manifestReport = await evaluatePackageManifests(repoRoot, manifest)
  violations.push(...manifestReport.violations)

  violations.sort((left, right) => {
    const fileOrder = left.file.localeCompare(right.file)
    if (fileOrder !== 0) {
      return fileOrder
    }

    const ruleOrder = left.rule.localeCompare(right.rule)
    if (ruleOrder !== 0) {
      return ruleOrder
    }

    return (left.import ?? left.dependency ?? '').localeCompare(right.import ?? right.dependency ?? '')
  })

  return {
    ok: violations.length === 0,
    checkedAt: new Date().toISOString(),
    scannedFiles: scannedFiles.length,
    scannedManifests: manifestReport.scannedManifests,
    violations,
  }
}

function cliOptionValue(name) {
  const index = process.argv.indexOf(name)
  return index === -1 ? undefined : process.argv[index + 1]
}

function printHumanReport(report) {
  console.log(`Dependency boundary check: ${report.ok ? 'ok' : 'violations found'}`)
  console.log(`Checked at: ${report.checkedAt}`)
  console.log(`Scanned source files: ${report.scannedFiles}`)
  console.log(`Scanned package manifests: ${report.scannedManifests}`)

  if (report.violations.length === 0) {
    return
  }

  console.log('\nViolations:')
  for (const violation of report.violations) {
    const target = violation.import
      ? `imports ${violation.import}`
      : violation.dependency
        ? `declares ${violation.dependencySection ?? 'value'} ${violation.dependency}`
        : 'has an invalid architecture declaration'
    console.log(`- ${violation.file} [${violation.rule}] ${target}`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await evaluateDependencyBoundaries({ repoRoot: cliOptionValue('--repo-root') })
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    printHumanReport(report)
  }

  if (!report.ok && process.argv.includes('--strict')) {
    process.exitCode = 1
  }
}
