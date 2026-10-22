import { readCssBundle } from './css-test-utils.mjs'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'
import assert from 'node:assert/strict'

const stylesDir = new URL('../src/styles/', import.meta.url)
const controlsSourceUrl = new URL('../src/controls.tsx', import.meta.url)
const shellSourceUrl = new URL('../src/shell.tsx', import.meta.url)

async function cssFiles(dirUrl) {
  const entries = await readdir(dirUrl, { withFileTypes: true })
  const files = await Promise.all(
    entries.map((entry) => {
      const entryUrl = new URL(entry.name, dirUrl)
      if (entry.isDirectory()) return cssFiles(new URL(`${entry.name}/`, dirUrl))
      if (entry.isFile() && entry.name.endsWith('.css')) return [entryUrl]
      return []
    }),
  )
  return files.flat()
}

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

test('shared UI component styles consume design tokens instead of hardcoded colors', async () => {
  const violations = []
  for (const fileUrl of await cssFiles(stylesDir)) {
    const css = stripComments(await readFile(fileUrl, 'utf8'))
    css.split('\n').forEach((line, index) => {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('--')) return
      if (/(#[0-9a-fA-F]{3,8}\b|rgba?\()/.test(trimmed)) {
        violations.push(`${fileUrl.pathname}:${index + 1}: ${trimmed}`)
      }
    })
  }

  assert.deepEqual(violations, [])
})

test('shared UI radii stay on the 8px component scale', async () => {
  const violations = []
  for (const fileUrl of await cssFiles(stylesDir)) {
    const css = stripComments(await readFile(fileUrl, 'utf8'))
    css.split('\n').forEach((line, index) => {
      const trimmed = line.trim()
      if (!trimmed.includes('border-radius')) return
      if (/border-radius:\s*(?:9|1[0-5])px\b/.test(trimmed)) {
        violations.push(`${fileUrl.pathname}:${index + 1}: ${trimmed}`)
      }
    })
  }

  assert.deepEqual(violations, [])
})

test('text fields and choice triggers use the 6px control radius rather than the panel radius', async () => {
  const css = await readCssBundle(new URL('../src/styles/foundation.css', import.meta.url))
  assert.match(css, /--radius-sm:\s*6px/)
  assert.match(css, /\.field textarea\s*\{[^}]*border-radius:\s*var\(--radius-sm\)/s)
  assert.match(css, /\.choice-select-trigger\s*\{[^}]*border-radius:\s*var\(--radius-sm\)/s)
})

test('shared app switch links keep readable accessible names', async () => {
  const source = await readFile(shellSourceUrl, 'utf8')

  assert.match(source, /aria-label=\{`\$\{option\.label\} \$\{option\.description\}`\}/)
})

test('shared app switch menu keeps compact desktop rows and touch-sized coarse-pointer targets', async () => {
  const shellStyles = stripComments(await readFile(new URL('../src/styles/shell.css', import.meta.url), 'utf8'))

  assert.match(shellStyles, /@media \(min-width: 1024px\) and \(pointer: fine\)\s*\{[\s\S]*?\.sidebar-app-switch__menu \.sidebar-app-switch__option\[role='menuitem'\]\s*\{\s*min-height:\s*28px;/)
  assert.match(shellStyles, /@media \(pointer: coarse\)\s*\{[\s\S]*?\.sidebar-app-switch__menu \.sidebar-app-switch__option\[role='menuitem'\]\s*\{\s*min-height:\s*44px;/)
})

test('shared shell nav items expose one active indicator for every app shell', async () => {
  const shellStyles = await readFile(new URL('../src/styles/shell.css', import.meta.url), 'utf8')

  assert.match(shellStyles, /\.nav-item\.nav-item--active,\n\.nav-item--active,\n\.nav-item\.active,\n\.nav-item\.is-active/)
  assert.match(
    shellStyles,
    /\.nav-item\.nav-item--active::before,\n\.nav-item--active::before,\n\.nav-item\.active::before,\n\.nav-item\.is-active::before/,
  )
  assert.match(shellStyles, /background: var\(--color-sidebar-active-bar\);/)
})

test('shared text actions support links without local class wiring', async () => {
  const source = await readFile(controlsSourceUrl, 'utf8')

  assert.match(source, /export function TextActionLink/)
  assert.match(source, /className=\{\['text-action'/)
})

test('shared text buttons preserve complete action labels in flex toolbars', async () => {
  const foundation = stripComments(await readCssBundle(new URL('../src/styles/foundation.css', import.meta.url)))
  const components = stripComments(await readFile(new URL('../src/styles/components.css', import.meta.url), 'utf8'))
  const textButtonRule = foundation.match(
    /\.primary-button,\s*\.secondary-button,\s*\.danger-button,\s*\.black-button\s*\{([^}]*)\}/s,
  )?.[1] ?? ''
  const panelHeadingRule = components.match(/\.panel-heading\s*\{([^}]*)\}/s)?.[1] ?? ''
  const panelToolsRule = components.match(/\.panel-tools\s*\{([^}]*)\}/s)?.[1] ?? ''

  assert.match(textButtonRule, /flex:\s*0\s+0\s+auto;/)
  assert.match(textButtonRule, /white-space:\s*nowrap;/)
  assert.match(panelHeadingRule, /flex-wrap:\s*wrap;/)
  assert.match(panelToolsRule, /max-width:\s*100%;/)
})
