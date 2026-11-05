import { readCssBundle } from './css-test-utils.mjs'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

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

function scrollAreas(component) {
  const file = ts.createSourceFile('surface.tsx', component, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const result = []
  const isArea = node => ts.isJsxElement(node) && node.openingElement.tagName.getText(file) === 'ScrollArea'
  function visit(node) {
    if (isArea(node)) {
      const attrs = node.openingElement.attributes.properties.filter(ts.isJsxAttribute)
      const root = attrs.find(attr => attr.name.getText(file) === 'className')?.initializer
      const viewport = attrs.find(attr => attr.name.getText(file) === 'viewportClassName')?.initializer
      const viewportClasses = []
      function collectClasses(value) {
        if (ts.isConditionalExpression(value) || ts.isBinaryExpression(value)) return
        if (ts.isStringLiteralLike(value)) viewportClasses.push(...value.text.split(/\s+/))
        if (ts.isTemplateExpression(value)) {
          viewportClasses.push(...value.head.text.split(/\s+/), ...value.templateSpans.flatMap(span => span.literal.text.split(/\s+/)))
        }
        ts.forEachChild(value, collectClasses)
      }
      if (viewport) collectClasses(viewport)
      let ownsTable = false
      function inspectContent(child) {
        if (isArea(child)) return
        if ((ts.isJsxElement(child) && child.openingElement.tagName.getText(file) === 'table') || (ts.isJsxSelfClosingElement(child) && child.tagName.getText(file) === 'table')) ownsTable = true
        ts.forEachChild(child, inspectContent)
      }
      node.children.forEach(inspectContent)
      result.push({ rootClassName: root && ts.isStringLiteral(root) ? root.text : '', viewportClasses, ownsTable })
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return result
}

test('table geometry checks follow the owning viewport and unconditional class expressions', () => {
  assert.equal(scrollAreas('<ScrollArea viewportClassName="table-viewport"><table /></ScrollArea>')[0].ownsTable, true)
  assert.equal(scrollAreas('<ScrollArea><ScrollArea viewportClassName="table-viewport"><table /></ScrollArea></ScrollArea>')[0].ownsTable, false)
  assert.ok(scrollAreas('<ScrollArea viewportClassName={["table-viewport", extra].join(" ")}><table></table></ScrollArea>')[0].viewportClasses.includes('table-viewport'))
  assert.ok(scrollAreas('<ScrollArea viewportClassName={`table-viewport`}><table /></ScrollArea>')[0].viewportClasses.includes('table-viewport'))
  assert.ok(scrollAreas('<ScrollArea viewportClassName={`${extra} table-viewport`}><table /></ScrollArea>')[0].viewportClasses.includes('table-viewport'))
  assert.ok(!scrollAreas('<ScrollArea viewportClassName={flag ? "table-viewport" : "other"}><table></table></ScrollArea>')[0].viewportClasses.includes('table-viewport'))
})

test('ScrollArea owns visible scrollbar chrome and hides it after idle scrolling', async () => {
  const [component, foundation, components, packageJson] = await Promise.all([
    source('../src/scrollArea.tsx'),
    readCssBundle(new URL('../src/styles/foundation.css', import.meta.url)),
    readCssBundle(new URL('../src/styles/components.css', import.meta.url)),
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
      for (const { rootClassName, viewportClasses, ownsTable } of scrollAreas(component)) {
        if (ownsTable && !viewportClasses.includes('table-viewport')) {
          violations.push(`${fileUrl.pathname}: table ScrollArea must put shared table-viewport on viewportClassName`)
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

test('choice menu grid shrinks the search field to the actual dropdown viewport', async () => {
  const css = await readFile(new URL('../src/styles/inputs.css', import.meta.url), 'utf8')
  assert.match(css, /\.choice-select-menu \{[^}]*grid-template-columns:\s*minmax\(0, 1fr\);/)
  assert.match(css, /\.choice-select-menu > \.trada-search-field \{[^}]*min-width: 0;/)
})
