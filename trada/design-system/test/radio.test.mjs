import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const sourceUrl = new URL('../src/radio.tsx', import.meta.url)
const cssUrl = new URL('../src/radio.css', import.meta.url)
const packageUrl = new URL('../package.json', import.meta.url)

test('RadioGroup exposes button-based radio semantics with roving keyboard navigation', async () => {
  const source = await readFile(sourceUrl, 'utf8')

  assert.match(source, /role="radiogroup"/)
  assert.match(source, /role="radio"/)
  assert.match(source, /aria-checked=\{checked\}/)
  assert.match(source, /aria-disabled=\{optionDisabled \|\| undefined\}/)
  assert.match(source, /tabIndex=\{!optionDisabled && option\.value === rovingValue \? 0 : -1\}/)
  assert.match(source, /ArrowRight.*ArrowDown/s)
  assert.match(source, /ArrowLeft.*ArrowUp/s)
  assert.match(source, /event\.key === 'Home'/)
  assert.match(source, /event\.key === 'End'/)
  assert.doesNotMatch(source, /<input[^>]+type=["']radio["']/)
})

test('RadioGroup styling consumes shared tokens and keeps disabled options visibly muted', async () => {
  const css = await readFile(cssUrl, 'utf8')
  const packageJson = JSON.parse(await readFile(packageUrl, 'utf8'))

  assert.match(css, /var\(--color-brand\)/)
  assert.match(css, /var\(--color-surface-muted\)/)
  assert.match(css, /\.trada-radio-option--disabled/)
  assert.equal(packageJson.exports['./radio'].default, './src/radio.tsx')
})
