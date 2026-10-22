import { readCssBundle } from './css-test-utils.mjs'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'

import { collectCssRules, selectorTargetsClass } from './css-test-utils.mjs'

const source = relativePath => readFile(new URL(relativePath, import.meta.url), 'utf8')
const repoRoot = new URL('../../../', import.meta.url)

async function collectFiles(dirUrl, extension) {
  const entries = await readdir(dirUrl, { withFileTypes: true })
  const nested = await Promise.all(entries.map((entry) => {
    const entryUrl = new URL(entry.isDirectory() ? `${entry.name}/` : entry.name, dirUrl)
    if (entry.isDirectory()) return collectFiles(entryUrl, extension)
    return entry.isFile() && entry.name.endsWith(extension) ? [entryUrl] : []
  }))
  return nested.flat()
}

function declarations(ruleBody) {
  return new Set(Array.from(ruleBody.matchAll(/(?:^|;)\s*([\w-]+)\s*:/g), match => match[1]))
}

test('ScrollArea owns visible scrollbar chrome and hides it after idle scrolling', async () => {
  const [component, foundation, components, packageJson] = await Promise.all([
    source('../src/scrollArea.tsx'),
    readCssBundle(new URL('../src/styles/foundation.css', import.meta.url)),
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

test('ScrollArea geometry keeps bounded content inside its visible surface', async () => {
  const appDirs = await readdir(new URL('frontend/apps/', repoRoot), { withFileTypes: true })
  const violations = []

  for (const appDir of appDirs.filter(entry => entry.isDirectory())) {
    const srcRoot = new URL(`frontend/apps/${appDir.name}/src/`, repoRoot)
    const [tsxFiles, cssFiles] = await Promise.all([
      collectFiles(srcRoot, '.tsx'),
      collectFiles(srcRoot, '.css'),
    ])
    const cssRules = (await Promise.all(cssFiles.map(async fileUrl => ({
      fileUrl,
      rules: collectCssRules(await readFile(fileUrl, 'utf8')),
    })))).flatMap(entry => entry.rules.map(rule => ({ ...rule, fileUrl: entry.fileUrl })))

    for (const fileUrl of tsxFiles) {
      const component = await readFile(fileUrl, 'utf8')
      for (const match of component.matchAll(/<ScrollArea\b([\s\S]*?)>([\s\S]*?)<\/ScrollArea>/g)) {
        const [, props, body] = match
        const rootClassName = props.match(/\bclassName="([^"]+)"/)?.[1]
        const viewportClassName = props.match(/\bviewportClassName="([^"]+)"/)?.[1] ?? ''

        if (body.includes('<table') && !viewportClassName.split(/\s+/).includes('table-viewport')) {
          violations.push(`${appDir.name}: table ScrollArea must put shared table-viewport on viewportClassName`)
        }

        if (!rootClassName) continue
        for (const className of rootClassName.split(/\s+/)) {
          const rootRules = cssRules.filter(rule => selectorTargetsClass(rule.selector, `.${className}`))
          const properties = new Set(rootRules.flatMap(rule => Array.from(declarations(rule.body))))
          if (properties.has('max-height') && !properties.has('height')) {
            violations.push(`${appDir.name}: .${className} sets max-height without a definite height; bound the ScrollArea viewport instead`)
          }
        }
      }
    }
  }

  assert.deepEqual(violations, [])
})
