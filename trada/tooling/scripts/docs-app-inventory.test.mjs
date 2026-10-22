import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const root = new URL('../../../', import.meta.url)
const read = (path) => readFile(new URL(path, root), 'utf8')
const manifest = JSON.parse(await read('trada/foundation/shared/src/app-manifest.json'))
const runtimeApps = manifest.apps.filter((app) => app.runtimeEnabled)
const frontendCount = runtimeApps.filter((app) => app.frontend).length
const backendCount = runtimeApps.filter((app) => app.grantable && app.backend).length

test('AGENTS.md names every runtime App without freezing the inventory', async () => {
  const document = await read('AGENTS.md')
  for (const app of runtimeApps) {
    assert.ok(
      [app.label, app.technicalKey].some((name) => document.toLowerCase().includes(name.toLowerCase())),
      'AGENTS.md is missing ' + app.key,
    )
  }
  assert.match(document, /runtimeEnabled/, 'AGENTS.md must defer to the manifest for the app inventory')
})

test('README.md names every runtime App and defers counts to the manifest', async () => {
  const document = await read('README.md')
  for (const app of runtimeApps) {
    assert.ok(document.includes(app.label), 'README.md is missing ' + app.label)
  }
  assert.match(document, /app-manifest\.json/, 'README.md must point at the manifest as the inventory source')
})

test('root package provides a dev script for every runtime App', async () => {
  const { scripts } = JSON.parse(await read('package.json'))
  for (const app of runtimeApps) {
    const script = 'dev:' + (app.key === 'passauth' ? 'platform' : app.key)
    assert.equal(typeof scripts[script], 'string', 'Missing ' + script + ' for ' + app.label)
    assert.ok(scripts[script].trim(), script + ' must not be empty')
  }
})
