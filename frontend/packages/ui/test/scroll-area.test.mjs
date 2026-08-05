import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = relativePath => readFile(new URL(relativePath, import.meta.url), 'utf8')

test('ScrollArea owns visible scrollbar chrome and hides it after idle scrolling', async () => {
  const [component, foundation, components, packageJson] = await Promise.all([
    source('../src/scrollArea.tsx'),
    source('../src/styles/foundation.css'),
    source('../src/styles/components.css'),
    source('../package.json'),
  ])

  assert.match(component, /autoHideDelay = 800/)
  assert.match(component, /window\.setTimeout\(hideControls, autoHideDelay\)/)
  assert.match(component, /setBooleanData\(root, 'scrollbarsVisible'/)
  assert.match(component, /role="scrollbar"/)
  assert.match(component, /setPointerCapture/)
  assert.match(component, /requestAnimationFrame/)
  assert.match(foundation, /\.trada-scroll-area__viewport\s*\{[^}]*scrollbar-width:\s*none;/s)
  assert.match(foundation, /\.trada-scroll-area__viewport::\-webkit-scrollbar\s*\{[^}]*display:\s*none;/s)
  assert.match(components, /\.trada-scroll-area\[data-scrollbars-visible="true"\]/)
  assert.match(components, /\.trada-scroll-area__thumb/)
  assert.match(packageJson, /"\.\/scrollArea"/)
})
