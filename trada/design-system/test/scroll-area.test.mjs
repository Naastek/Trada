import { readCssBundle } from './css-test-utils.mjs'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'
import React, { act } from 'react'
import { JSDOM } from 'jsdom'
import { createRoot } from 'react-dom/client'
import { tsImport } from 'tsx/esm/api'

import { collectCssRules, selectorTargetsClass, splitSelectorList } from './css-test-utils.mjs'

const source = relativePath => readFile(new URL(relativePath, import.meta.url), 'utf8')
const { ScrollArea } = await tsImport('../src/scrollArea.tsx', import.meta.url)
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
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node']) globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  const root = createRoot(document.getElementById('root'))
  const bounded = async (work, ms, stage) => {
    let timer
    try { return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${stage} did not settle in ${ms}ms`)), ms) })]) }
    finally { clearTimeout(timer) }
  }
  try {
    await bounded((async () => {
      await act(async () => root.render(React.createElement(ScrollArea, null, 'Content')))
      const area = document.querySelector('.trada-scroll-area')
      const viewport = area.querySelector('.trada-scroll-area__viewport')
      const thumb = area.querySelector('[role="scrollbar"][aria-orientation="vertical"]')
      const track = thumb.parentElement
      Object.defineProperties(viewport, { clientHeight: { value: 100 }, scrollHeight: { value: 400 } })
      Object.defineProperty(track, 'clientHeight', { value: 100 })
      let captured = false
      thumb.setPointerCapture = () => { captured = true }
      thumb.hasPointerCapture = () => captured
      thumb.releasePointerCapture = () => { captured = false }
      await act(async () => viewport.dispatchEvent(new window.Event('scroll')))
      assert.equal(area.dataset.scrollbarsVisible, 'true')
      await act(async () => new Promise(resolve => window.setTimeout(resolve, 40)))
      assert.equal(thumb.getAttribute('aria-valuemax'), '300')
      assert.equal(track.dataset.scrollable, 'true')
      const pointer = (type, y) => {
        const event = new window.MouseEvent(type, { bubbles: true, clientY: y })
        Object.defineProperty(event, 'pointerId', { value: 1 })
        thumb.dispatchEvent(event)
      }
      await act(async () => pointer('pointerdown', 0))
      assert.equal(captured, true)
      await act(async () => pointer('pointermove', 36))
      assert.ok(viewport.scrollTop > 0)
      await act(async () => pointer('pointerup', 36))
      assert.equal(captured, false)
      await act(async () => new Promise(resolve => window.setTimeout(resolve, 400)))
      assert.equal(area.dataset.scrollbarsVisible, 'true')
      await act(async () => new Promise(resolve => window.setTimeout(resolve, 500)))
      assert.equal(area.dataset.scrollbarsVisible, 'false')
    })(), 10000, 'test body')
  } finally {
    try { await bounded(act(async () => root.unmount()), 2000, 'unmount') } finally { dom.window.close() }
  }
  const [foundation, components, packageJson] = await Promise.all([
    readCssBundle(new URL('../src/styles/foundation.css', import.meta.url)),
    readCssBundle(new URL('../src/styles/components.css', import.meta.url)),
    source('../package.json'),
  ])
  const cssRule = (css, selector) => {
    const rule = collectCssRules(css).find(item => splitSelectorList(item.selector).includes(selector))
    assert.ok(rule, selector)
    return Object.fromEntries(rule.body.split(';').map(part => part.split(':').map(value => value.trim())).filter(part => part.length === 2))
  }
  assert.equal(cssRule(foundation, '.trada-scroll-area__viewport')['scrollbar-width'], 'none')
  assert.equal(cssRule(foundation, '.trada-scroll-area__viewport::-webkit-scrollbar').display, 'none')
  const visible = cssRule(components, '.trada-scroll-area[data-scrollbars-visible="true"] > .trada-scroll-area__track[data-scrollable="true"]')
  assert.equal(visible.opacity, '1')
  assert.equal(visible['pointer-events'], 'auto')
  assert.equal(cssRule(components, '.trada-scroll-area__thumb').cursor, 'grab')
  assert.ok(JSON.parse(packageJson).exports['./scrollArea'])
})

test('ScrollArea geometry keeps bounded content inside its visible surface across all apps and frontend/integrations (M8)', async () => {
  const appDirs = await readdir(new URL('frontend/apps/', repoRoot), { withFileTypes: true })
  const scanRoots = [
    ...appDirs.filter(entry => entry.isDirectory()).map(entry => ({
      label: entry.name,
      root: new URL(`frontend/apps/${entry.name}/src/`, repoRoot),
    })),
    { label: 'frontend/integrations', root: new URL('frontend/integrations/', repoRoot) },
  ]
  const violations = []

  for (const { label, root: srcRoot } of scanRoots) {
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
            violations.push(`${label}: .${className} sets max-height without a definite height; bound the ScrollArea viewport instead`)
          }
        }
      }
    }
  }

  assert.deepEqual(violations, [])
})

test('choice menu grid shrinks the search field to the actual dropdown viewport', async () => {
  const css = await readFile(new URL('../src/styles/inputs.css', import.meta.url), 'utf8')
  const rules = collectCssRules(css)
  const value = (selector, property) => {
    const rule = rules.find(item => splitSelectorList(item.selector).includes(selector))
    assert.ok(rule, selector)
    return rule.body.split(';').map(part => part.split(':').map(value => value.trim())).find(([name]) => name === property)?.[1]
  }
  assert.equal(value('.choice-select-menu', 'display'), 'grid')
  assert.equal(value('.choice-select-menu', 'grid-template-columns').replace(/\s/g, ''), 'minmax(0,1fr)')
  assert.equal(Number(value('.choice-select-menu > .trada-search-field', 'min-width')), 0)
  assert.equal(value('.choice-select-menu__options', 'max-height'), undefined)
  assert.equal(value('.choice-select-menu__options', 'overflow'), undefined)
  assert.equal(rules.some(item => splitSelectorList(item.selector).includes('.choice-select-popover > .trada-scroll-area__track')), false)
  assert.equal(value('.choice-select-popover > .trada-floating-surface__viewport', 'overflow-x'), 'hidden')
})
