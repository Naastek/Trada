import { readCssBundle } from './css-test-utils.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const repoRoot = new URL('../../../', import.meta.url)

async function readRepoFile(path) {
  return readFile(new URL(path, repoRoot), 'utf8')
}

test('runtime app roots use the shared fullscreen state contract', async () => {
  const manifest = JSON.parse(await readRepoFile('trada/foundation/shared/src/app-manifest.json'))
  const appSources = await Promise.all(manifest.apps.filter((app) => app.runtimeEnabled).map((app) => readRepoFile(`${app.frontend.workspace}/src/App.tsx`)))
  const appStyles = await Promise.all([
    readRepoFile('frontend/apps/platform/src/styles.css'),
    readRepoFile('frontend/apps/formdesk/src/App.css'),
    readRepoFile('frontend/apps/stoka/src/App.css'),
    readRepoFile('frontend/apps/seal/src/App.css'),
    readRepoFile('frontend/apps/expenses/src/App.css'),
    readRepoFile('frontend/apps/richer/src/styles.css'),
    readRepoFile('frontend/apps/calculator/src/styles.css'),
    readRepoFile('frontend/apps/folio/src/styles.css'),
    readRepoFile('frontend/apps/buttercheck/src/styles.css'),
  ])
  const [statesSource, authScreensSource, foundation, motion] = await Promise.all([
    readRepoFile('trada/design-system/src/states.tsx'),
    readRepoFile('trada/design-system/src/authScreens.tsx'),
    readCssBundle(new URL('../src/styles/foundation.css', import.meta.url)),
    readRepoFile('trada/design-system/src/motion.css'),
  ])

  for (const source of appSources) assert.match(source, /FullscreenState/)
  for (const css of appStyles) assert.doesNotMatch(css, /(?:^|\n)\s*\.loading-screen\s*[,\{]/)
  assert.match(statesSource, /export function FullscreenState/)
  assert.match(authScreensSource, /login-shell trada-fullscreen-state/)
  assert.match(foundation, /min-height: 100dvh;/)
  assert.match(foundation, /\.trada-fullscreen-state--loading::before/)
  assert.match(motion, /trada-fullscreen-state--loading::before/)
  assert.match(motion, /prefers-reduced-motion: reduce/)
})
