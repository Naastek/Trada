import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { analyzeDependencyChanges } from './verification-dependencies.mjs'

const manifest = {
  apps: [{
    key: 'stoka',
    frontend: { workspace: 'frontend/apps/stoka' },
    backend: { workspace: 'backend/apps/stoka' },
  }],
}

const rootPackage = {
  name: 'trada-platform',
  private: true,
  workspaces: ['frontend/apps/*', 'packages/*'],
  scripts: { test: 'node --test' },
}

function packageEntry(dependencies = {}, extra = {}) {
  return { name: '@trada/fixture', version: '0.1.0', dependencies, ...extra }
}

function lock(packages) {
  return {
    name: 'trada-platform',
    lockfileVersion: 3,
    packages: {
      '': { name: 'trada-platform', workspaces: rootPackage.workspaces },
      ...packages,
    },
  }
}

function analyze(basePackages, headPackages, packages = {}) {
  return analyzeDependencyChanges({
    baseLock: lock(basePackages),
    headLock: lock(headPackages),
    basePackage: { ...rootPackage, ...packages.base },
    headPackage: { ...rootPackage, ...packages.head },
    manifest,
  })
}

test('keeps a new private Stoka dependency inside the Stoka frontend workspace', () => {
  const result = analyze({
    'frontend/apps/stoka': packageEntry(),
  }, {
    'frontend/apps/stoka': packageEntry({ 'private-chart': '1.0.0' }),
    'node_modules/private-chart': { version: '1.0.0', private: true },
  })

  assert.deepEqual(result, {
    safe: true,
    files: ['frontend/apps/stoka/package.json'],
    reasons: [
      'dependency:frontend/apps/stoka',
      'dependency:node_modules/private-chart',
    ],
  })
})

test('includes every workspace consuming a shared transitive dependency', () => {
  const base = {
    'frontend/apps/stoka': packageEntry({ chart: '1.0.0' }),
    'frontend/apps/expenses': packageEntry({ chart: '1.0.0' }),
    'node_modules/chart': { version: '1.0.0', dependencies: { renderer: '1.0.0' } },
    'node_modules/renderer': { version: '1.0.0', integrity: 'sha512-old' },
  }
  const head = {
    ...base,
    'node_modules/renderer': { version: '1.1.0', integrity: 'sha512-new' },
  }

  const result = analyze(base, head)
  assert.equal(result.safe, true)
  assert.deepEqual(result.files, [
    'frontend/apps/expenses/package.json',
    'frontend/apps/stoka/package.json',
  ])
})

test('keeps a deleted package assigned to its former workspace consumer', () => {
  const result = analyze({
    'frontend/apps/stoka': packageEntry({ legacy: '1.0.0' }),
    'node_modules/legacy': { version: '1.0.0', integrity: 'sha512-legacy' },
  }, {
    'frontend/apps/stoka': packageEntry(),
  })

  assert.equal(result.safe, true)
  assert.deepEqual(result.files, ['frontend/apps/stoka/package.json'])
})

test('tracks a package relocation through its old and new Node resolution locations', () => {
  const result = analyze({
    'frontend/apps/stoka': packageEntry({ widget: '1.0.0' }),
    'frontend/apps/stoka/node_modules/widget': { version: '1.0.0', integrity: 'sha512-old' },
  }, {
    'frontend/apps/stoka': packageEntry({ widget: '1.0.0' }),
    'node_modules/widget': { version: '1.0.0', integrity: 'sha512-new' },
  })

  assert.equal(result.safe, true)
  assert.deepEqual(result.files, ['frontend/apps/stoka/package.json'])
})

test('treats integrity-only changes as dependency changes', () => {
  const base = {
    'frontend/apps/stoka': packageEntry({ chart: '1.0.0' }),
    'node_modules/chart': { version: '1.0.0', resolved: 'https://registry.example/chart.tgz', integrity: 'sha512-old' },
  }
  const result = analyze(base, {
    ...base,
    'node_modules/chart': { ...base['node_modules/chart'], integrity: 'sha512-new' },
  })

  assert.equal(result.safe, true)
  assert.deepEqual(result.files, ['frontend/apps/stoka/package.json'])
})

test('follows npm workspace links before traversing their dependencies', () => {
  const base = {
    'frontend/apps/stoka': packageEntry({ '@trada/chart': 'file:../../../packages/chart' }),
    'node_modules/@trada/chart': { resolved: 'packages/chart', link: true },
    'packages/chart': packageEntry({ renderer: '1.0.0' }),
    'node_modules/renderer': { version: '1.0.0', integrity: 'sha512-old' },
  }
  const result = analyze(base, {
    ...base,
    'node_modules/renderer': { version: '1.0.0', integrity: 'sha512-new' },
  })

  assert.equal(result.safe, true)
  assert.deepEqual(result.files, [
    'frontend/apps/stoka/package.json',
    'packages/chart/package.json',
  ])
})

test('assigns newly added workspace link entries to their consuming workspaces', () => {
  const base = {
    'frontend/apps/stoka': packageEntry(),
  }
  const head = {
    'frontend/apps/stoka': packageEntry({ '@trada/chart': 'file:../../../packages/chart' }),
    'node_modules/@trada/chart': { resolved: 'packages/chart', link: true },
    'packages/chart': packageEntry(),
  }
  const result = analyze(base, head)

  assert.equal(result.safe, true)
  assert.deepEqual(result.files, [
    'frontend/apps/stoka/package.json',
    'packages/chart/package.json',
  ])
})

test('assigns leaf app workspace symlink entries to the target workspace itself', () => {
  const base = {
    'frontend/apps/stoka': packageEntry(),
  }
  const head = {
    'frontend/apps/stoka': packageEntry(),
    'frontend/apps/pacta': packageEntry(),
    'node_modules/@trada/pacta-web': { resolved: 'frontend/apps/pacta', link: true },
  }
  const result = analyze(base, head)

  assert.equal(result.safe, true)
  assert.deepEqual(result.files, [
    'frontend/apps/pacta/package.json',
  ])
})

test('matches the real hoisted ECharts shape including nested tslib', () => {
  const base = {
    'frontend/apps/stoka': packageEntry(),
  }
  const head = {
    'frontend/apps/stoka': packageEntry({ echarts: '6.1.0' }),
    'node_modules/echarts': {
      version: '6.1.0',
      integrity: 'sha512-echarts',
      dependencies: { tslib: '2.3.0', zrender: '6.1.0' },
    },
    'node_modules/echarts/node_modules/tslib': { version: '2.3.0', integrity: 'sha512-tslib' },
    'node_modules/zrender': { version: '6.1.0', integrity: 'sha512-zrender', dependencies: { tslib: '2.3.0' } },
    'node_modules/zrender/node_modules/tslib': { version: '2.3.0', integrity: 'sha512-tslib' },
  }

  const result = analyze(base, head)
  assert.equal(result.safe, true)
  assert.deepEqual(result.files, ['frontend/apps/stoka/package.json'])
})

test('fails closed for unowned entries, unresolved dependency edges, and unsupported locks', () => {
  const unowned = analyze({
    'frontend/apps/stoka': packageEntry(),
  }, {
    'frontend/apps/stoka': packageEntry(),
    'node_modules/orphan': { version: '1.0.0' },
  })
  assert.deepEqual(unowned, {
    safe: false,
    files: [],
    reasons: ['unowned-dependency:node_modules/orphan'],
  })

  const unresolved = analyze({
    'frontend/apps/stoka': packageEntry({ missing: '1.0.0' }),
  }, {
    'frontend/apps/stoka': packageEntry({ missing: '1.0.0' }),
    'node_modules/other': { version: '1.0.0', integrity: 'sha512-new' },
  })
  assert.deepEqual(unresolved, {
    safe: false,
    files: [],
    reasons: ['unresolved-dependency:frontend/apps/stoka->missing'],
  })

  const oldLock = analyzeDependencyChanges({
    baseLock: { lockfileVersion: 2, packages: {} },
    headLock: lock({}),
    basePackage: rootPackage,
    headPackage: rootPackage,
    manifest,
  })
  assert.deepEqual(oldLock, {
    safe: false,
    files: [],
    reasons: ['unsupported-lockfile:base'],
  })
})

test('fails closed for malformed v3 package records', () => {
  const result = analyzeDependencyChanges({
    baseLock: { lockfileVersion: 3, packages: [] },
    headLock: lock({}),
    basePackage: rootPackage,
    headPackage: rootPackage,
    manifest,
  })
  assert.deepEqual(result, {
    safe: false,
    files: [],
    reasons: ['unsupported-lockfile:base'],
  })
})

test('fails closed for lockfile metadata changes even when packages are unchanged', () => {
  const unchanged = { 'frontend/apps/stoka': packageEntry() }
  const baseLock = lock(unchanged)
  const headLock = lock(unchanged)
  baseLock.requires = false
  headLock.requires = true

  const requiresChanged = analyzeDependencyChanges({
    baseLock,
    headLock,
    basePackage: rootPackage,
    headPackage: rootPackage,
    manifest,
  })
  assert.deepEqual(requiresChanged, {
    safe: false,
    files: [],
    reasons: ['lock-metadata:requires'],
  })

  const unknownMetadata = analyzeDependencyChanges({
    baseLock: lock(unchanged),
    headLock: { ...lock(unchanged), customResolutionPolicy: 'experimental' },
    basePackage: rootPackage,
    headPackage: rootPackage,
    manifest,
  })
  assert.deepEqual(unknownMetadata, {
    safe: false,
    files: [],
    reasons: ['lock-metadata:customResolutionPolicy'],
  })
})

test('accepts the repository npm v3 lockfile top-level shape unchanged', () => {
  const actualLock = JSON.parse(readFileSync(new URL('../../../package-lock.json', import.meta.url), 'utf8'))
  const actualPackage = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'))
  const result = analyzeDependencyChanges({
    baseLock: actualLock,
    headLock: actualLock,
    basePackage: actualPackage,
    headPackage: actualPackage,
    manifest,
  })
  assert.deepEqual(result, { safe: true, files: [], reasons: [] })
})

test('does not let an owned dependency change conceal an unowned entry', () => {
  const result = analyze({
    'frontend/apps/stoka': packageEntry(),
  }, {
    'frontend/apps/stoka': packageEntry({ chart: '1.0.0' }),
    'node_modules/chart': { version: '1.0.0' },
    'node_modules/orphan': { version: '1.0.0' },
  })

  assert.deepEqual(result, {
    safe: false,
    files: [],
    reasons: ['unowned-dependency:node_modules/orphan'],
  })
})

test('fails closed when a changed transitive dependency is reachable from the root toolchain', () => {
  const baseLock = lock({
    'node_modules/runner': { version: '1.0.0', dependencies: { shared: '1.0.0' } },
    'node_modules/shared': { version: '1.0.0', integrity: 'sha512-old' },
  })
  const headLock = lock({
    'node_modules/runner': { version: '1.0.0', dependencies: { shared: '1.0.0' } },
    'node_modules/shared': { version: '1.1.0', integrity: 'sha512-new' },
  })
  baseLock.packages[''].dependencies = { runner: '1.0.0' }
  headLock.packages[''].dependencies = { runner: '1.0.0' }
  const packageWithRunner = { ...rootPackage, dependencies: { runner: '1.0.0' } }

  const result = analyzeDependencyChanges({
    baseLock,
    headLock,
    basePackage: packageWithRunner,
    headPackage: packageWithRunner,
    manifest,
  })
  assert.deepEqual(result, {
    safe: false,
    files: [],
    reasons: ['root-dependency:node_modules/shared'],
  })
})

test('accepts platform-optional dependency subtrees that npm does not install', () => {
  const result = analyze({
    'frontend/apps/stoka': packageEntry({ chart: '1.0.0' }),
    'node_modules/chart': { version: '1.0.0', dependencies: { platform: '1.0.0' } },
    'node_modules/platform': { version: '1.0.0', optional: true, dependencies: { absent: '1.0.0' } },
  }, {
    'frontend/apps/stoka': packageEntry({ chart: '1.0.0' }),
    'node_modules/chart': { version: '1.0.0', dependencies: { platform: '1.0.0' } },
    'node_modules/platform': { version: '1.1.0', optional: true, dependencies: { absent: '1.0.0' } },
  })

  assert.equal(result.safe, true)
  assert.deepEqual(result.files, ['frontend/apps/stoka/package.json'])
})

test('ignores root scripts but fails closed for root dependency and toolchain configuration', () => {
  const unchanged = { 'frontend/apps/stoka': packageEntry() }
  const scriptsOnly = analyze(unchanged, unchanged, {
    head: { scripts: { test: 'node --test --test-concurrency=1' } },
  })
  assert.deepEqual(scriptsOnly, { safe: true, files: [], reasons: [] })

  for (const [field, value] of [
    ['dependencies', { eslint: '9.0.0' }],
    ['overrides', { vite: '8.0.1' }],
    ['workspaces', ['frontend/apps/*']],
    ['engines', { node: '>=24' }],
    ['packageManager', 'npm@12.0.0'],
  ]) {
    const result = analyze(unchanged, unchanged, { head: { [field]: value } })
    assert.deepEqual(result, {
      safe: false,
      files: [],
      reasons: [`root-config:${field}`],
    })
  }
})
