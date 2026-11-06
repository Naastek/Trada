import { collectCssRules, splitSelectorList } from './css-test-utils.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'
import { tsImport } from 'tsx/esm/api'
import React, { act } from 'react'
import { JSDOM } from 'jsdom'

const repoRoot = new URL('../../../', import.meta.url)
const readRepoFile = path => readFile(new URL(path, repoRoot), 'utf8')
const initialDom = new JSDOM('<!doctype html>')
globalThis.window = initialDom.window
globalThis.document = initialDom.window.document
const { createRoot } = await import('react-dom/client')
const { AccessDeniedScreen } = await tsImport('../src/authScreens.tsx', import.meta.url)
const { FullscreenState } = await tsImport('../src/states.tsx', import.meta.url)
const declarations = rule => Object.fromEntries(rule.body.split(';').map(part => { const i = part.indexOf(':'); return i < 0 ? null : [part.slice(0, i).trim(), part.slice(i + 1).trim()] }).filter(Boolean))

test('runtime app roots use the shared fullscreen state contract', async () => {
  const manifest = JSON.parse(await readRepoFile('trada/foundation/shared/src/app-manifest.json'))
  for (const app of manifest.apps.filter(app => app.runtimeEnabled)) {
    const path = `${app.frontend.workspace}/src/App.tsx`
    const tree = ts.createSourceFile(path, await readRepoFile(path), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    let rendered = false
    let imported = false
    const visit = node => {
      if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(tree) === 'FullscreenState') rendered = true
      if (ts.isImportDeclaration(node) && node.moduleSpecifier.text === '@trada/ui/states') {
        imported = node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings) && node.importClause.namedBindings.elements.some(item => item.name.text === 'FullscreenState')
      }
      ts.forEachChild(node, visit)
    }
    visit(tree)
    assert.ok(imported && rendered, path)
  }
  for (const path of ['platform/src/styles.css', 'formdesk/src/App.css', 'stoka/src/App.css', 'seal/src/App.css', 'expenses/src/App.css', 'richer/src/styles.css', 'calculator/src/styles.css', 'folio/src/styles.css', 'buttercheck/src/styles.css']) {
    const rules = collectCssRules(await readRepoFile(`frontend/apps/${path}`))
    assert.ok(!rules.some(rule => splitSelectorList(rule.selector).includes('.loading-screen')), path)
  }
  // TypeScript checks the FullscreenState export and its props.
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const root = createRoot(document.getElementById('root'))
  const bounded = async (work, ms) => { let timer; try { return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('render did not settle')), ms) })]) } finally { clearTimeout(timer) } }
  try {
    await bounded(act(async () => root.render(React.createElement(React.Fragment, null, React.createElement(FullscreenState, { loading: true }, '加载'), React.createElement(AccessDeniedScreen, { eyebrow: '测试', heading: '拒绝', message: '拒绝访问' })))), 10000)
    assert.ok(document.querySelector('.trada-fullscreen-state.trada-fullscreen-state--loading'))
    assert.ok(document.querySelector('.login-shell.trada-fullscreen-state'))
  } finally { try { await bounded(act(async () => root.unmount()), 2000) } finally { dom.window.close() } }
  const foundation = collectCssRules(await readRepoFile('trada/design-system/src/styles/authentication.css'))
  const rule = (rules, selector, condition = () => true) => rules.find(item => splitSelectorList(item.selector).includes(selector) && condition(item))
  assert.equal(declarations(rule(foundation, '.login-shell'))['min-height'], '100dvh')
  assert.ok(rule(foundation, '.trada-fullscreen-state--loading::before'))
  const motion = collectCssRules(await readRepoFile('trada/design-system/src/motion.css'))
  const indicator = '.trada-fullscreen-state--loading::before'
  assert.ok(declarations(rule(motion, indicator, item => item.atRules.some(at => at.includes('no-preference')))).animation)
  assert.ok(declarations(rule(motion, indicator, item => item.atRules.some(at => at.includes('prefers-reduced-motion: reduce')))).animation.startsWith('none'))
})
