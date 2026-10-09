import { fileURLToPath } from 'node:url'
import { verifyReleaseCoverage } from './ops/verify-release-coverage.mjs'
import { evaluateDependencyBoundaries } from './check-boundaries.mjs'
import { evaluateAppManifestArtifacts } from '../../foundation/shared/scripts/generate-app-manifest.mjs'

const [report, artifacts] = await Promise.all([
  evaluateDependencyBoundaries(),
  evaluateAppManifestArtifacts(),
])

console.log(`Architecture verification: ${report.ok && artifacts.ok ? 'ok' : 'violations found'}`)
console.log(`Scanned source files: ${report.scannedFiles}`)
console.log(`Scanned package manifests: ${report.scannedManifests}`)

if (!report.ok) {
  console.log('\nViolations:')
  for (const violation of report.violations) {
    const target = violation.import
      ? `imports ${violation.import}`
      : violation.dependency
        ? `declares ${violation.dependencySection ?? 'value'} ${violation.dependency}`
        : 'has an invalid architecture declaration'
    console.log(`- ${violation.file} [${violation.rule}] ${target}`)
  }
  process.exitCode = 1
}

if (!artifacts.ok) {
  console.log('\nStale app manifest artifacts:')
  for (const file of artifacts.staleFiles) {
    const displayPath = file.startsWith('packages/') ? file : `trada/foundation/shared/${file}`
    console.log(`- ${displayPath}`)
  }
  console.log('\nRun npm run generate:app-manifest, then rerun npm run verify:architecture.')
  process.exitCode = 1
}

// Disabled scaffold Apps remain unexposed; activation requires operational adapters.
try {
  await verifyReleaseCoverage(fileURLToPath(new URL('../../../', import.meta.url)))
  console.log('Release maintenance/backup coverage: ok')
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
