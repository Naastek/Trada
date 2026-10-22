import { readCssBundle } from './css-test-utils.mjs'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'

const foundationCssUrl = new URL('../src/styles/foundation.css', import.meta.url)
const frontendRootUrl = new URL('../../../frontend/', import.meta.url)

async function collectCssFiles(dirUrl) {
  const entries = await readdir(dirUrl, { withFileTypes: true })
  const files = await Promise.all(entries.map((entry) => {
    // Both app bundles and the copied launcher are generated output. The launcher
    // source remains scanned; its foundation copy is verified by release.test.ts.
    if (entry.isDirectory() && ['dist', 'dist-selector', 'node_modules'].includes(entry.name)) return []
    const entryUrl = new URL(entry.isDirectory() ? `${entry.name}/` : entry.name, dirUrl)
    if (entry.isDirectory()) return collectCssFiles(entryUrl)
    return entry.isFile() && entry.name.endsWith('.css') ? [entryUrl] : []
  }))
  return files.flat()
}

test('shared styles theme every horizontal, vertical, and root scrollbar', async () => {
  const css = await readCssBundle(foundationCssUrl)

  assert.match(css, /--trada-scrollbar-size:\s*10px;/)
  assert.match(css, /--trada-scrollbar-track:/)
  assert.match(css, /--trada-scrollbar-thumb:/)
  assert.match(css, /--trada-scrollbar-thumb-hover:/)
  assert.match(css, /html,\s*\n\*,\s*\n\*::before,\s*\n\*::after\s*\{[^}]*scrollbar-width:\s*thin;[^}]*scrollbar-color:/s)
  assert.match(css, /\*::-webkit-scrollbar\s*\{[^}]*width:\s*var\(--trada-scrollbar-size\);[^}]*height:\s*var\(--trada-scrollbar-size\);/s)
  assert.match(css, /\*::-webkit-scrollbar-thumb\s*\{[^}]*background:/s)
  assert.match(css, /\*::-webkit-scrollbar-thumb:hover\s*\{[^}]*background:/s)
  assert.match(css, /\*::-webkit-scrollbar-button\s*\{[^}]*display:\s*none;/s)
  assert.match(css, /\*::-webkit-scrollbar-corner\s*\{[^}]*background:/s)
})

test('scrollbar appearance cannot be overridden outside the shared foundation', async () => {
  const cssFiles = await collectCssFiles(frontendRootUrl)
  const violations = []

  for (const fileUrl of cssFiles) {
    if (fileUrl.href === foundationCssUrl.href) continue
    const css = await readFile(fileUrl, 'utf8')
    if (/scrollbar-(?:width|color)\s*:|::-webkit-scrollbar/.test(css)) {
      violations.push(fileUrl.pathname.replace(frontendRootUrl.pathname, 'frontend/'))
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Scrollbar chrome belongs to @trada/ui foundation; remove local overrides:\n${violations.join('\n')}`,
  )
})
