import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const packageJson = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
const packageLock = JSON.parse(readFileSync(resolve(root, 'package-lock.json'), 'utf8'))

function versionParts(version) {
  return version.split('.').map((part) => Number.parseInt(part, 10))
}

function isAtLeast(version, minimum) {
  const actual = versionParts(version)
  const expected = versionParts(minimum)
  for (let index = 0; index < Math.max(actual.length, expected.length); index += 1) {
    const actualPart = actual[index] ?? 0
    const expectedPart = expected[index] ?? 0
    if (actualPart > expectedPart) return true
    if (actualPart < expectedPart) return false
  }
  return true
}

test('keeps every locked esbuild release past GHSA-67mh-4wv8-2f99', () => {
  assert.equal(packageJson.devDependencies.esbuild, '0.28.1')
  assert.deepEqual(packageJson.overrides['@esbuild-kit/core-utils'], { esbuild: '$esbuild' })

  const esbuildNodes = Object.entries(packageLock.packages)
    .filter(([path]) => path === 'node_modules/esbuild' || path.endsWith('/node_modules/esbuild'))
    .map(([path, entry]) => ({ path, version: entry.version }))

  assert.ok(esbuildNodes.length > 0)
  assert.deepEqual(
    esbuildNodes.filter(({ version }) => !isAtLeast(version, '0.25.0')),
    [],
    `vulnerable esbuild lock nodes: ${JSON.stringify(esbuildNodes)}`,
  )
})
