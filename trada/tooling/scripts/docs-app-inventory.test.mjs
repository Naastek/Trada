import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const root = new URL('../../../', import.meta.url)
const read = (path) => readFile(new URL(path, root), 'utf8')
const manifest = JSON.parse(await read('trada/foundation/shared/src/app-manifest.json'))
const runtimeApps = manifest.apps.filter((app) => app.runtimeEnabled)
const frontendCount = runtimeApps.filter((app) => app.frontend).length
const backendCount = runtimeApps.filter((app) => app.grantable && app.backend).length

test('root package provides a dev script for every runtime App', async () => {
  const { scripts } = JSON.parse(await read('package.json'))
  for (const app of runtimeApps) {
    const script = 'dev:' + (app.key === 'passauth' ? 'platform' : app.key)
    assert.equal(typeof scripts[script], 'string', 'Missing ' + script + ' for ' + app.label)
    assert.ok(scripts[script].trim(), script + ' must not be empty')
  }
})
