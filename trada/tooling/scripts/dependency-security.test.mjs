import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const packageJson = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
const packageLock = JSON.parse(readFileSync(resolve(root, 'package-lock.json'), 'utf8'))

function versionParts(version) {
  const match = typeof version === 'string'
    ? /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version)
    : null
  return match ? { numbers: match.slice(1, 4).map(Number), prerelease: Boolean(match[4]) } : null
}

function isAtLeast(version, minimum) {
  const actual = versionParts(version)
  const expected = versionParts(minimum)
  if (!actual || !expected) return false
  for (let index = 0; index < 3; index += 1) {
    const actualPart = actual.numbers[index]
    const expectedPart = expected.numbers[index]
    if (actualPart > expectedPart) return true
    if (actualPart < expectedPart) return false
  }
  return !actual.prerelease
}

// Floors come from the production and full npm audit snapshots taken on 2026-10-24.
// Keep these explicit so a future lock refresh cannot silently restore a vulnerable node.
const auditedFixedFloors = {
  '@vitest/coverage-v8': '4.1.12',
  '@vitest/mocker': '4.1.12',
  'baseline-browser-mapping': '2.11.0',
  'body-parser': '2.4.0',
  browserslist: '4.28.7',
  'js-yaml': '4.3.2',
  moment: '2.31.0',
  multer: '2.5.0',
  'proxy-addr': '2.0.8',
  qs: '6.16.0',
  sharp: '0.35.5',
  'shell-quote': '1.11.0',
  'source-map-js': '1.2.2',
  undici: '7.30.1',
  vite: '8.1.6',
  vitest: '4.1.12',
  zod: '4.6.6',
}

function hasAuditedFix(name, version) {
  if (name === 'brace-expansion') {
    const major = versionParts(version)?.numbers[0]
    if (major === 1) return isAtLeast(version, '1.1.21')
    if (major === 2) return isAtLeast(version, '2.1.7')
    if (major === 3) return true
    if (major === 4) return false
    if (major === 5) return isAtLeast(version, '5.0.12')
    return major >= 6
  }
  if (name === 'concurrently') {
    const major = versionParts(version)?.numbers[0]
    return major === 9 ? isAtLeast(version, '9.2.5') : isAtLeast(version, '10.0.6')
  }
  return isAtLeast(version, auditedFixedFloors[name])
}

function lockedNodes(name) {
  return Object.entries(packageLock.packages)
    .filter(([path]) => path === `node_modules/${name}` || path.endsWith(`/node_modules/${name}`))
    .map(([path, entry]) => ({ path, version: entry.version }))
}

test('keeps every locked esbuild release past GHSA-67mh-4wv8-2f99', () => {
  assert.equal(packageJson.devDependencies.esbuild, '0.28.1')
  assert.deepEqual(packageJson.overrides['@esbuild-kit/core-utils'], { esbuild: '$esbuild' })

  const esbuildNodes = lockedNodes('esbuild')

  assert.ok(esbuildNodes.length > 0)
  assert.deepEqual(
    esbuildNodes.filter(({ version }) => !isAtLeast(version, '0.25.0')),
    [],
    `vulnerable esbuild lock nodes: ${JSON.stringify(esbuildNodes)}`,
  )
})

test('keeps every audited production and development lock node on a fixed release', () => {
  const names = [...Object.keys(auditedFixedFloors), 'brace-expansion', 'concurrently']
  const vulnerableNodes = names.flatMap((name) => lockedNodes(name)
    .filter(({ version }) => !hasAuditedFix(name, version))
    .map(({ path, version }) => ({ name, path, version })))

  assert.deepEqual(vulnerableNodes, [], `vulnerable lock nodes: ${JSON.stringify(vulnerableNodes)}`)
})

test('accepts fixed brace-expansion branches without allowing their vulnerable neighbors', () => {
  for (const version of ['1.1.21', '2.1.7', '3.0.0', '5.0.12', '5.1.0', '6.0.0']) {
    assert.equal(hasAuditedFix('brace-expansion', version), true, version)
  }
  for (const version of ['1.1.20', '2.1.6', '4.9.9', '5.0.11', '5.0.12-rc.1']) {
    assert.equal(hasAuditedFix('brace-expansion', version), false, version)
  }
})

test('accepts fixed concurrently branches and rejects prerelease floor lookalikes', () => {
  for (const version of ['9.2.5', '9.3.0', '10.0.6', '10.1.0', '11.0.0']) {
    assert.equal(hasAuditedFix('concurrently', version), true, version)
  }
  for (const version of ['9.2.4', '10.0.5', '10.0.6-rc.1']) {
    assert.equal(hasAuditedFix('concurrently', version), false, version)
  }
  assert.equal(hasAuditedFix('sharp', '0.35.5-rc.1'), false)
  assert.equal(hasAuditedFix('sharp', '0.35.5'), true)
})
