import { collectCssRules, splitSelectorList, readCssBundle } from './css-test-utils.mjs'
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
  const rules = collectCssRules(await readCssBundle(foundationCssUrl))
  const declarations = rule => Object.fromEntries(rule.body.split(';').map(part => {
    const colon = part.indexOf(':')
    return colon < 0 ? null : [part.slice(0, colon).trim(), part.slice(colon + 1).trim()]
  }).filter(Boolean))
  const ruleFor = selector => {
    const rule = rules.find(item => splitSelectorList(item.selector).includes(selector))
    assert.ok(rule, `missing scrollbar selector ${selector}`)
    return declarations(rule)
  }
  const tokens = Object.assign({}, ...collectCssRules(await readFile(new URL('../src/styles/tokens.css', import.meta.url), 'utf8')).map(declarations))
  for (const token of ['size', 'native-size', 'thumb-idle', 'thumb-active', 'edge-inset', 'track', 'thumb', 'thumb-hover']) assert.ok(tokens[`--trada-scrollbar-${token}`])
  for (const selector of ['html', '*', '*::before', '*::after']) {
    const properties = declarations(rules.find(item => splitSelectorList(item.selector).includes(selector) && declarations(item)['scrollbar-width']))
    assert.equal(properties['scrollbar-width'], 'thin')
    assert.ok(properties['scrollbar-color'].includes('var(--trada-scrollbar-thumb)'))
    assert.ok(properties['scrollbar-color'].includes('var(--trada-scrollbar-track)'))
  }
  const scrollbar = ruleFor('*::-webkit-scrollbar')
  assert.ok(scrollbar.width.includes('var(--trada-scrollbar-native-size'))
  assert.equal(scrollbar.height, scrollbar.width)
  assert.ok(ruleFor('*::-webkit-scrollbar-thumb').background.includes('var(--trada-scrollbar-thumb)'))
  assert.ok(ruleFor('*::-webkit-scrollbar-thumb:hover').background.includes('var(--trada-scrollbar-thumb-hover)'))
  assert.equal(ruleFor('*::-webkit-scrollbar-button').display, 'none')
  assert.ok(ruleFor('*::-webkit-scrollbar-corner').background)

})

test('scrollbar appearance cannot be overridden outside the shared foundation', async () => {
  const cssFiles = await collectCssFiles(frontendRootUrl)
  const violations = []

  for (const fileUrl of cssFiles) {
    if (fileUrl.href === foundationCssUrl.href) continue
    const css = await readFile(fileUrl, 'utf8')
    if (collectCssRules(css).some(rule => splitSelectorList(rule.selector).some(selector => selector.includes('::-webkit-scrollbar')) || rule.body.split(';').some(declaration => ['scrollbar-width', 'scrollbar-color'].includes(declaration.split(':')[0].trim())))) {
      violations.push(fileUrl.pathname.replace(frontendRootUrl.pathname, 'frontend/'))
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Scrollbar chrome belongs to @trada/ui foundation; remove local overrides:\n${violations.join('\n')}`,
  )
})
