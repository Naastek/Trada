import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const sharedEntry = path.join(root, 'trada/design-system/src/syncStatus.tsx')

// Treat every other App as deleted while bundling each real long-lived adapter.
// Business permissions/requests remain inside the owning App; the shared entry
// must continue to compile without borrowing code or assets from any App.
for (const [app, entry] of [
  ['folio', 'frontend/apps/folio/src/App.tsx'],
  ['stoka', 'frontend/apps/stoka/src/components/StokaFeishuPullStatus.tsx'],
]) {
  test(`${app} sync adapter compiles when the other Apps are unavailable`, async () => {
    const result = await build({
      absWorkingDir: root,
      entryPoints: [entry],
      bundle: true,
      write: false,
      metafile: true,
      format: 'esm',
      platform: 'browser',
      packages: 'external',
      loader: { '.css': 'empty' },
      logLevel: 'silent',
      plugins: [{
        name: 'isolate-sync-adapter',
        setup(builder) {
          builder.onResolve({ filter: /^@trada\/ui\/syncStatus$/ }, () => ({ path: sharedEntry }))
          builder.onLoad({ filter: /[\\/]frontend[\\/]apps[\\/]/ }, ({ path: file }) => {
            const owner = path.relative(path.join(root, 'frontend/apps'), file).split(path.sep)[0]
            if (owner !== app) return { errors: [{ text: `${owner} is unavailable to ${app}` }] }
          })
        },
      }],
    })
    assert.ok(result.metafile.inputs[entry].imports.some(item => item.path === 'trada/design-system/src/syncStatus.tsx'), `${entry} must directly import @trada/ui/syncStatus`)
    const inputs = Object.keys(result.metafile.inputs)
    assert.ok(inputs.includes('trada/design-system/src/syncStatus.tsx'))
    assert.ok(inputs.every(file => !file.startsWith('frontend/apps/') || file.startsWith(`frontend/apps/${app}/`)))
    const sharedInputs = Object.entries(result.metafile.inputs).filter(([file]) => file.startsWith('trada/design-system/'))
    assert.ok(sharedInputs.every(([, value]) => value.imports.every(item => !item.path.includes('frontend/apps/'))))
  })
}
