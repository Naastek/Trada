import { evaluateDependencyBoundaries } from './check-boundaries.mjs'
import { evaluateArchitectureGuards } from './architecture-guards.mjs'
import { evaluateAppManifestArtifacts } from '../../foundation/shared/scripts/generate-app-manifest.mjs'

const [report, artifacts, guards] = await Promise.all([
  evaluateDependencyBoundaries(),
  evaluateAppManifestArtifacts(),
  Promise.resolve(evaluateArchitectureGuards()),
])

const ok = report.ok && artifacts.ok && guards.ok
console.log(`Architecture verification: ${ok ? 'ok' : 'violations found'}`)
console.log(`Scanned source files: ${report.scannedFiles}`)
console.log(`Scanned package manifests: ${report.scannedManifests}`)
console.log(`Checked tracked repository files: ${guards.checkedFiles}`)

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

if (!guards.ok) {
  console.log('\nRepository guard violations:')
  for (const violation of guards.violations) {
    console.log(`- ${violation.file} [${violation.rule}] ${violation.detail}`)
  }
  process.exitCode = 1
}

if (!artifacts.ok) {
  console.log('\nStale app manifest artifacts:')
  for (const file of artifacts.staleFiles) {
    const displayPath = file.startsWith('packages/') ? file : `trada/foundation/shared/${file}`
    console.log(`- ${displayPath}`)
  }
  console.log('\nRun npm run generate:app-manifest, then rerun npm run check:architecture.')
  process.exitCode = 1
}
