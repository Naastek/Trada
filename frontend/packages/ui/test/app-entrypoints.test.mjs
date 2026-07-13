import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const repoRoot = new URL('../../../../', import.meta.url)
const appNames = ['platform', 'formdesk', 'stoka', 'seal', 'fapiaorule']
const appIndexes = new Map(appNames.map((appName) => [
  appName,
  readFileSync(new URL(`frontend/apps/${appName}/index.html`, repoRoot), 'utf8'),
]))

test('every Trada app entrypoint declares an icon without relying on /favicon.ico', () => {
  for (const [appName, source] of appIndexes) {
    assert.match(source, /<link\s+rel="icon"(?:\s|>)[^>]*>/, `${appName} must declare its app icon`)
    assert.doesNotMatch(source, /href=["']\/?favicon\.ico["']/, `${appName} must not rely on an implicit favicon`)
  }
})

test('Seal uses an inline SVG icon so design-mode does not request a missing asset', () => {
  assert.match(
    appIndexes.get('seal'),
    /<link\s+rel="icon"\s+href="data:image\/svg\+xml,%3Csvg\b[^>]*>/,
  )
})
