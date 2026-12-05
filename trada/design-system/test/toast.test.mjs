import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test, { beforeEach, afterEach } from 'node:test'
import React, { act } from 'react'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'
import ts from 'typescript'
import { collectCssRules, splitSelectorList } from './css-test-utils.mjs'
import { collectAllFrontendProductFiles, repoPath } from './ui-unification-guard-helpers.mjs'

const repoRoot = new URL('../../../', import.meta.url)
const initial = new JSDOM('<!doctype html>')
globalThis.window = initial.window; globalThis.document = initial.window.document
const { createRoot } = await import('react-dom/client')
const { ToastProvider, ToastMessage, useToast, createToastDispatcher, DEFAULT_TOAST_DURATION_MS } = await tsImport('../src/toast.tsx', import.meta.url)
const h = React.createElement
let dom, root
beforeEach(() => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'CustomEvent']) globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  root = createRoot(document.getElementById('root'))
})
afterEach(async () => { await act(async () => root.unmount()); dom.window.close() })
test('toast dispatcher and provider deliver, update, dismiss and isolate accessible messages', async () => {
  await act(async () => root.render(h(ToastProvider, { eventName: 'app:toast' }, h('div', null, 'App'))))
  const viewport = document.querySelector('[aria-live="polite"]')
  assert.ok(viewport); assert.equal(viewport.children.length, 0)
  assert.equal(DEFAULT_TOAST_DURATION_MS, 3200)
  const dispatch = createToastDispatcher('app:toast'); const other = createToastDispatcher('other:toast')
  let id
  await act(async () => { id = dispatch(' Working ', 'loading'); other('Invisible') })
  assert.ok(id); assert.equal(viewport.textContent, 'Working')
  assert.equal(viewport.querySelector('[role="status"]').getAttribute('aria-busy'), 'true')
  await act(async () => dispatch.update(id, 'Failed', 'error', { durationMs: null }))
  assert.equal(viewport.querySelectorAll('[role="alert"]').length, 1); assert.equal(viewport.textContent, 'Failed')
  await act(async () => dispatch.dismiss(id))
  assert.equal(viewport.textContent, '')
  assert.equal(dispatch('  '), false); assert.equal(dispatch.dismiss(' '), false)
})
test('toast expires after its requested duration', async () => {
  await act(async () => root.render(h(ToastProvider, { eventName: 'expiry' }, 'App')))
  await act(async () => createToastDispatcher('expiry')('Temporary', 'success', { durationMs: 0 }))
  await act(async () => new Promise(resolve => setTimeout(resolve, 15)))
  assert.equal(document.querySelector('[aria-live="polite"]').textContent, '')
})
test('loading persists and updates cancel a previous expiry', async () => {
  let controller
  function Example() { controller = useToast({ durationMs: 5 }); return h('div', null, controller.toasts.map(t => h('span', { key: t.id }, t.message))) }
  await act(async () => root.render(h(Example)))
  await act(async () => controller.pushToast('Loading', 'loading', { id: 'task' }))
  await act(async () => new Promise(resolve => setTimeout(resolve, 20)))
  assert.equal(document.getElementById('root').textContent, 'Loading')
  await act(async () => controller.updateToast('task', 'Soon', 'success', { durationMs: 10 }))
  await act(async () => controller.updateToast('task', 'Still here', 'loading'))
  await act(async () => new Promise(resolve => setTimeout(resolve, 25)))
  assert.equal(document.getElementById('root').textContent, 'Still here')
})
test('ToastMessage avoids repeated emissions for unchanged content', async () => {
  const calls = []; const dispatch = (...args) => calls.push(args)
  await act(async () => root.render(h(ToastMessage, { dispatch, message: 'Saved', tone: 'success' })))
  await act(async () => root.render(h(ToastMessage, { dispatch, message: 'Saved', tone: 'success' })))
  assert.deepEqual(calls, [['Saved', 'success']])
})
test('toast styles supply layering, tone palettes and reduced motion', async () => {
  const rules = collectCssRules(await readFile(new URL('../src/toast.css', import.meta.url), 'utf8'))
  const rule = selector => rules.find(r => splitSelectorList(r.selector).includes(selector) && !r.atRules.length)
  const viewport = rule('.trada-toast-viewport'); const toast = rule('.trada-toast')
  assert.ok(viewport && toast)
  assert.ok(viewport.body.includes('var(--trada-z-popover)'))
  assert.ok(toast.body.includes('var(--trada-toast-border'))
  assert.ok(toast.body.includes('var(--color-surface'))
  for (const tone of ['loading', 'success', 'error']) assert.ok(rule(`.trada-toast--${tone}`))
  assert.ok(rules.some(r => splitSelectorList(r.selector).includes('.trada-toast--loading::before') && r.atRules.some(a => a.includes('prefers-reduced-motion')) && /animation\s*:\s*none\s*;/.test(r.body)))
})
test('toast marks exiting state before removal when motion is enabled', async () => {
  dom.window.matchMedia = () => ({ matches: false })
  await act(async () => root.render(h(ToastProvider, { eventName: 'exit-motion' }, 'App')))
  const dispatch = createToastDispatcher('exit-motion')
  let id
  await act(async () => { id = dispatch('Saved', 'success', { durationMs: null }) })
  const viewport = document.querySelector('[aria-live="polite"]')
  assert.equal(viewport.querySelector('[data-toast-id]').getAttribute('data-state'), 'open')
  await act(async () => dispatch.dismiss(id))
  const exitingNode = viewport.querySelector('[data-toast-id]')
  assert.ok(exitingNode)
  assert.equal(exitingNode.getAttribute('data-state'), 'closed')
  assert.equal(exitingNode.getAttribute('aria-hidden'), 'true')
  await act(async () => new Promise(resolve => setTimeout(resolve, 140)))
  assert.equal(viewport.textContent, '')
})
test('non-loading toast supports upward swipe dismissal while loading toast resists swipe dismissal', async () => {
  dom.window.matchMedia = () => ({ matches: true })
  await act(async () => root.render(h(ToastProvider, { eventName: 'swipe-toast' }, 'App')))
  const dispatch = createToastDispatcher('swipe-toast')
  await act(async () => {
    dispatch('保存成功', 'success', { durationMs: null })
    dispatch('正在提交…', 'loading', { durationMs: null })
  })
  const firePointer = (node, type, clientY, pointerId = 1) => {
    const event = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: 120, clientY })
    Object.defineProperty(event, 'pointerId', { value: pointerId })
    node.dispatchEvent(event)
  }
  const [successToast, loadingToast] = [...document.querySelectorAll('.trada-toast')]
  assert.ok(successToast.classList.contains('trada-toast--swipeable'))
  assert.equal(loadingToast.classList.contains('trada-toast--swipeable'), false)

  // Loading toast ignores swipe
  await act(async () => {
    firePointer(loadingToast, 'pointerdown', 60)
    firePointer(loadingToast, 'pointermove', 10)
    firePointer(loadingToast, 'pointerup', 10)
  })
  assert.equal(document.querySelectorAll('.trada-toast').length, 2)

  // Small swipe snaps back without dismissing
  await act(async () => {
    firePointer(successToast, 'pointerdown', 60)
    firePointer(successToast, 'pointermove', 48)
    firePointer(successToast, 'pointerup', 48)
  })
  assert.equal(document.querySelectorAll('.trada-toast').length, 2)

  // Full upward swipe dismisses non-loading toast
  await act(async () => {
    firePointer(successToast, 'pointerdown', 60)
    firePointer(successToast, 'pointermove', 20)
    firePointer(successToast, 'pointerup', 20)
  })
  assert.equal(document.querySelectorAll('.trada-toast').length, 1)
  assert.equal(document.querySelector('.trada-toast').textContent, '正在提交…')
})
const parse = (path, source) => ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
function nodes(root, predicate) { const found = []; function visit(n) { if (predicate(n)) found.push(n); ts.forEachChild(n, visit) } visit(root); return found }
test('runtime apps each mount one shared provider with isolated event names', async () => {
  const manifest = JSON.parse(await readFile(new URL('trada/foundation/shared/src/app-manifest.json', repoRoot), 'utf8'))
  const names = []
  const adapters = { passauth: 'components/toastEvents.ts', formdesk: 'components/toastEvents.ts', stoka: 'components/toastEvents.ts', seal: 'components/toastEvents.ts', expenses: 'components/toastEvents.ts', richer: 'toast.ts' }
  for (const app of manifest.apps.filter(a => a.runtimeEnabled)) {
    const mainUrl = new URL(`${app.frontend.workspace}/src/main.tsx`, repoRoot)
    const tree = parse(mainUrl.pathname, await readFile(mainUrl, 'utf8'))
    const imports = nodes(tree, n => ts.isImportDeclaration(n) && n.moduleSpecifier.text === '@trada/ui/toast')
    const providerNames = imports.flatMap(n => n.importClause?.namedBindings && ts.isNamedImports(n.importClause.namedBindings) ? n.importClause.namedBindings.elements.filter(e => (e.propertyName ?? e.name).text === 'ToastProvider').map(e => e.name.text) : [])
    const providers = nodes(tree, n => (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && ts.isIdentifier(n.tagName) && providerNames.includes(n.tagName.text))
    assert.equal(providers.length, 1, `${app.key} must mount exactly one provider`)
    let ancestor = providers[0].parent
    while (ancestor && !(ts.isCallExpression(ancestor) && ts.isPropertyAccessExpression(ancestor.expression) && ancestor.expression.name.text === 'render')) ancestor = ancestor.parent
    assert.ok(ancestor, `${app.key} provider must be passed to render`)
    const attr = providers[0].attributes.properties.find(p => ts.isJsxAttribute(p) && p.name.text === 'eventName')
    assert.ok(attr?.initializer, `${app.key} must supply an event name`)
    let value = ts.isStringLiteral(attr.initializer) ? attr.initializer.text : undefined
    const expr = ts.isJsxExpression(attr.initializer) ? attr.initializer.expression : undefined
    if (expr && ts.isIdentifier(expr)) {
      const declaration = nodes(tree, n => ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === expr.text && n.initializer && ts.isStringLiteral(n.initializer))[0]
      value = declaration?.initializer.text
      if (!value) {
        const imp = nodes(tree, n => ts.isImportDeclaration(n) && n.importClause?.namedBindings && ts.isNamedImports(n.importClause.namedBindings) && n.importClause.namedBindings.elements.some(e => e.name.text === expr.text))[0]
        assert.ok(imp && imp.moduleSpecifier.text.startsWith('.'), `${app.key} event must be a local constant`)
        const element = imp.importClause.namedBindings.elements.find(e => e.name.text === expr.text)
        const importedName = (element.propertyName ?? element.name).text
        const adapterUrl = new URL(`${imp.moduleSpecifier.text}.ts`, mainUrl)
        const adapter = parse(adapterUrl.pathname, await readFile(adapterUrl, 'utf8'))
        value = nodes(adapter, n => ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === importedName && n.initializer && ts.isStringLiteral(n.initializer))[0]?.initializer.text
      }
    }
    assert.ok(value, `${app.key} must use a statically identifiable event name`); names.push(value)
    if (adapters[app.key]) {
      assert.ok(nodes(tree, n => ts.isImportDeclaration(n) && n.moduleSpecifier.text === '@trada/ui/toast.css').length, `${app.key} must load toast styles`)
      const adapterUrl = new URL(`${app.frontend.workspace}/src/${adapters[app.key]}`, repoRoot)
      const adapter = parse(adapterUrl.pathname, await readFile(adapterUrl, 'utf8'))
      const factoryNames = nodes(adapter, n => ts.isImportDeclaration(n) && n.moduleSpecifier.text === '@trada/ui/toast').flatMap(n => n.importClause?.namedBindings && ts.isNamedImports(n.importClause.namedBindings) ? n.importClause.namedBindings.elements.filter(e => (e.propertyName ?? e.name).text === 'createToastDispatcher').map(e => e.name.text) : [])
      const constants = nodes(adapter, n => ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isStringLiteral(n.initializer) && n.initializer.text === value).map(n => n.name.text)
      assert.ok(nodes(adapter, n => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && factoryNames.includes(n.expression.text) && n.arguments[0] && ts.isIdentifier(n.arguments[0]) && constants.includes(n.arguments[0].text)).length, `${app.key} dispatcher must use the provider event`)
    }
  }
  assert.equal(new Set(names).size, names.length, 'event names must be isolated')
})

test('all runtime apps and frontend/integrations pass an explicit tone on object-literal toast calls (M13)', async () => {
  const files = await collectAllFrontendProductFiles(
    (name) => /\.(ts|tsx)$/.test(name) && !/\.(test|spec)\./.test(name),
  )
  const violations = []
  for (const fileUrl of files) {
    const filePath = repoPath(fileUrl)
    const tree = parse(filePath, await readFile(fileUrl, 'utf8'))
    for (const call of nodes(tree, (n) => ts.isCallExpression(n))) {
      const callee = ts.isIdentifier(call.expression) ? call.expression.text : ''
      if (!/^(?:showToast|dispatchToast|pushToast)$/.test(callee)) continue
      const firstArg = call.arguments[0]
      if (!firstArg || !ts.isObjectLiteralExpression(firstArg)) continue
      const hasTone = firstArg.properties.some(
        (prop) => (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) && prop.name.getText(tree) === 'tone',
      )
      const hasSpread = firstArg.properties.some((prop) => ts.isSpreadAssignment(prop))
      if (!hasTone && !hasSpread) {
        const line = tree.getLineAndCharacterOfPosition(call.getStart(tree)).line + 1
        violations.push(`${filePath}:${line} ${callee}({...}) must pass an explicit tone`)
      }
    }
  }
  assert.deepEqual(violations, [])
})
