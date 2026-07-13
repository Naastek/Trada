import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const sourceRoots = [
  'frontend/apps/platform/src',
  'frontend/apps/platform/static',
  'backend/apps/platform/server',
  'frontend/apps/formdesk/src',
  'frontend/apps/formdesk/shared',
  'backend/apps/formdesk/server',
  'backend/apps/formdesk/shared',
  'frontend/apps/stoka/src',
  'backend/apps/stoka/server',
  'frontend/apps/seal/src',
  'frontend/apps/seal/shared',
  'backend/apps/seal/server',
  'backend/apps/seal/shared',
  'frontend/apps/fapiaorule/src',
  'backend/apps/fapiaorule/server',
  'packages/contracts/src',
  'frontend/packages/ui/src',
  'packages/shared/src',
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
    /^packages\/[^/]+\/coverage(\/|$)/.test(normalized)
  )
}

const sourceExtensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'])

const frontendAppPackageRoot = 'frontend/apps'
const backendAppPackageRoot = 'backend/apps'
const packageManifestPaths = [
  'frontend/packages/ui/package.json',
  'packages/contracts/package.json',
  'packages/shared/package.json',
]
const runtimeDependencySections = ['dependencies', 'optionalDependencies', 'peerDependencies']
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

function isBackendRuntimeDependency(packageName) {
  return (
    backendOnlyRuntimeDependencies.some((forbiddenPackage) =>
      matchesPackageName(packageName, forbiddenPackage),
    ) || /^@trada\/(?:formdesk|platform|stoka|seal|fapiaorule)-api$/.test(packageName)
  )
}

function isFrontendRuntimeDependency(packageName) {
  return (
    frontendOnlyRuntimeDependencies.some((forbiddenPackage) =>
      matchesPackageName(packageName, forbiddenPackage),
    ) ||
    packageName.startsWith('@vitejs/') ||
    /^@trada\/(?:formdesk|platform|stoka|seal|fapiaorule)-web$/.test(packageName)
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
    appliesTo: (file) => file.startsWith('frontend/packages/ui/src/'),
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
    appliesTo: (file) => file.startsWith('packages/contracts/src/'),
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
    appliesTo: (file) => file.startsWith('packages/shared/src/'),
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
]

function relativeToRepo(repoRoot, absolutePath) {
  return normalizeRelativePath(path.relative(repoRoot, absolutePath))
}

async function collectSourceFiles(repoRoot, relativeDirectory, files = []) {
  const absoluteDirectory = path.join(repoRoot, relativeDirectory)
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

async function collectPackageManifests(repoRoot) {
  const manifests = [
    ...(await directoryPackageManifests(repoRoot, frontendAppPackageRoot)),
    ...(await directoryPackageManifests(repoRoot, backendAppPackageRoot)),
    ...packageManifestPaths,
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
  if (file === 'frontend/packages/ui/package.json') {
    return 'frontend-ui'
  }
  if (/^backend\/apps\/[^/]+\/package\.json$/.test(file)) {
    return 'backend-app'
  }
  if (file === 'packages/contracts/package.json') {
    return 'contracts'
  }
  if (file === 'packages/shared/package.json') {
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

function runtimeDependencies(manifest) {
  const dependencies = []
  for (const section of runtimeDependencySections) {
    const values = manifest[section]
    if (!values || typeof values !== 'object' || Array.isArray(values)) {
      continue
    }

    for (const packageName of Object.keys(values)) {
      dependencies.push({ section, packageName })
    }
  }

  return dependencies
}

function manifestRuleForDependency(role, packageName) {
  if (role === 'frontend-app' && isBackendRuntimeDependency(packageName)) {
    return 'frontend-manifest-no-backend-runtime-deps'
  }

  if (role === 'backend-app' && isFrontendRuntimeDependency(packageName)) {
    return 'backend-manifest-no-frontend-runtime-deps'
  }

  if (
    (role === 'contracts' || role === 'shared') &&
    (isBackendRuntimeDependency(packageName) || isFrontendRuntimeDependency(packageName))
  ) {
    return `${role}-manifest-no-runtime-deps`
  }

  return undefined
}

async function evaluatePackageManifests(repoRoot) {
  const violations = []
  const manifests = await collectPackageManifests(repoRoot)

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
    for (const { section, packageName } of runtimeDependencies(manifest)) {
      const rule = manifestRuleForDependency(role, packageName)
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
  const repoRoot = options.repoRoot ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const violations = []
  const scannedFiles = []

  for (const sourceRoot of sourceRoots) {
    const files = await collectSourceFiles(repoRoot, sourceRoot)
    for (const absoluteFile of files) {
      const file = relativeToRepo(repoRoot, absoluteFile)
      scannedFiles.push(file)
      const source = await readFile(absoluteFile, 'utf8')
      const specifiers = importedSpecifiers(source)

      for (const specifier of specifiers) {
        for (const rule of rules) {
          if (rule.appliesTo(file) && rule.matches(specifier)) {
            violations.push({ file, rule: rule.id, import: specifier })
          }
        }
      }
    }
  }

  const manifestReport = await evaluatePackageManifests(repoRoot)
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
      : `declares ${violation.dependencySection ?? 'dependency'} ${violation.dependency}`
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
