import { readCssBundle } from './css-test-utils.mjs'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'
import React, { act } from 'react'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'

import {
  collectCssRules,
  escapeRegExp,
  lineNumberAt,
  selectorTargetsClass,
  splitSelectorList,
  stripCssComments,
} from './css-test-utils.mjs'

import { repoRoot, appSourceRoot, appManifestUrl, sharedUiSourceRoot, sharedShellCssUrl, sharedShellSourceUrl, shellSelectors, allowedExistingShellSelectorDefinitions, migratedDialogRootClasses, sharedLayoutSpacingSelectors, retiredOutsideHeadingClasses, collectFiles, collectAppSrcFiles, collectRuntimeEnabledFrontendFiles, repoPath, countOccurrences, selectorTargetsAnyClass, collectRuleSpacingDeclarations, collectTopLevelSelectorDefinitions, formatList, collectJsxOpeningTags, hasJsxProp } from './ui-unification-guard-helpers.mjs'

const initialDom = new JSDOM('<!doctype html>')
globalThis.window = initialDom.window
globalThis.document = initialDom.window.document
const { createRoot } = await import('react-dom/client')
const { AppShell } = await tsImport('../src/shell.tsx', import.meta.url)
async function withDom(run) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
  dom.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Element', 'Node', 'File']) globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  const root = createRoot(document.getElementById('root'))
  const bounded = async (work, ms) => { let timer; try { return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('render did not settle')), ms) })]) } finally { clearTimeout(timer) } }
  try { await bounded(run(element => act(async () => root.render(element))), 10000) }
  finally { try { await bounded(act(async () => root.unmount()), 2000) } finally { dom.window.close() } }
}

function ast(source) { return ts.createSourceFile('app.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX) }
function nodes(tree, predicate) {
  const found = []
  const visit = node => { if (predicate(node)) found.push(node); ts.forEachChild(node, visit) }
  visit(tree)
  return found
}
function opening(tree) { return nodes(tree, node => ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) }
function attr(node, name) { return node.attributes.properties.find(item => ts.isJsxAttribute(item) && item.name.text === name)?.initializer }
function literal(node) { return node && ts.isStringLiteral(node) ? node.text : '' }
function cssProperties(rule) { return Object.fromEntries(rule.body.split(';').map(part => { const i = part.indexOf(':'); return i < 0 ? null : [part.slice(0, i).trim(), part.slice(i + 1).trim()] }).filter(Boolean)) }

// Phase F coverage note:
// - z-index ladder and .modal-backdrop token usage are covered below in this file.
// - Page shadowing, shared shell selectors, and migrated dialog root classes are covered below in this file.
// - Shared states are covered by trada/design-system/test/states.test.mjs.
// - Stoka shortage-worklist coverage is covered by frontend/apps/stoka/src/pages/analytics/ResultPage.test.tsx.
test('AppShell-adopting apps use the shared shell skeleton via slots', async () => {
  const appShellAdoptingApps = [
    'formdesk',
    'seal',
    'expenses',
    'stoka',
    'richer',
    // Platform/PassAuth is excluded by docs/ui/trada-ui-design-system.md "AppShell 采用与例外登记".
  ]
  const violations = []

  for (const app of appShellAdoptingApps) {
    const appFileUrl = new URL(`${app}/src/App.tsx`, appSourceRoot)
    const source = await readFile(appFileUrl, 'utf8')
    const path = repoPath(appFileUrl)

    const tree = ast(source)
    const tags = opening(tree)
    if (!tags.some(tag => tag.tagName.getText(tree) === 'AppShell')) {
      violations.push(`${path} must render <AppShell`)
    }
    if (tags.some(tag => tag.tagName.getText(tree) === 'aside' && literal(attr(tag, 'className')) === 'sidebar')) {
      violations.push(`${path} must not hand-write <aside className="sidebar"`)
    }
    if (tags.some(tag => tag.tagName.getText(tree) === 'header' && literal(attr(tag, 'className')) === 'mobile-header')) {
      violations.push(`${path} must not hand-write <header className="mobile-header"`)
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Shell skeleton is owned by shared @trada/ui AppShell; apps must adopt it via nav/footer/mobile.menu slots (see docs/ui/trada-ui-design-system.md AppShell 采用与例外登记):${formatList(violations)}`,
  )
})

test('app CSS does not re-own shared AppShell and sidebar structure', async () => {
  const cssFiles = await collectAppSrcFiles((name) => /\.css$/.test(name))
  const structuralProperties = new Set([
    'position',
    'top',
    'height',
    'min-height',
    'display',
    'grid-template-columns',
    'flex-direction',
    'gap',
    'padding',
    'overflow',
    'overflow-x',
    'overflow-y',
    'overscroll-behavior',
  ])
  const violations = []

  for (const fileUrl of cssFiles) {
    const source = await readFile(fileUrl, 'utf8')
    const path = repoPath(fileUrl)

    for (const rule of collectCssRules(source)) {
      const selectors = splitSelectorList(rule.selector)
      if (!selectors.includes('.app-shell') && !selectors.includes('.sidebar')) continue

      for (const property of Object.keys(cssProperties(rule))) {
        if (!structuralProperties.has(property)) continue
        violations.push(`${path}:${rule.line} ${rule.selector} { ${property} }`)
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Shared shell.css owns AppShell/sidebar layout, scrolling and spacing across all five AppShell adopters:${formatList(violations)}`,
  )
})

test('AppShell chooses the visible mobile toggle contrast without changing IconButton defaults', async () => {
  await withDom(async render => {
    const props = { collapsed: false, onToggleCollapsed() {}, brand: { title: '测试' }, nav: null, footer: null, appSwitchOptions: [], version: '1.0.0', mobile: { menuOpen: false, onToggleMenu() {}, menu: null } }
    await render(React.createElement(AppShell, props, '内容'))
    assert.ok(!document.querySelector('.mobile-menu-toggle').classList.contains('icon-button--light'))
    await render(React.createElement(AppShell, { ...props, mobile: { ...props.mobile, light: true } }, '内容'))
    assert.ok(document.querySelector('.mobile-menu-toggle').classList.contains('icon-button--light'))
  })

})

test('Richer leaves shared desktop navigation and footer chrome intact', async () => {
  const appSourceUrl = new URL('richer/src/App.tsx', appSourceRoot)
  const appStylesUrl = new URL('richer/src/styles.css', appSourceRoot)
  const [appSource, appStyles] = await Promise.all([
    readFile(appSourceUrl, 'utf8'),
    readFile(appStylesUrl, 'utf8'),
  ])

  const tree = ast(appSource)
  const tags = opening(tree)
  assert.ok(tags.some(tag => literal(attr(tag, 'className')).split(/\s+/).includes('richer-nav') && literal(attr(tag, 'className')).split(/\s+/).includes('nav-list')))
  assert.ok(!tags.some(tag => literal(attr(tag, 'className')).split(/\s+/).includes('richer-user')))
  assert.ok(!tags.some(tag => literal(attr(tag, 'className')).includes('richer-nav-group--business-center')))
  const rules = collectCssRules(appStyles)
  assert.ok(!rules.some(rule => splitSelectorList(rule.selector).some(selector => selector.includes('.richer-nav .nav-item')) && cssProperties(rule).background))
  assert.ok(!rules.some(rule => splitSelectorList(rule.selector).some(selector => selectorTargetsAnyClass(selector, ['.richer-nav-group--business-center', '.richer-user']))))

})

test('mobile navigation keeps native nav, link, and button semantics instead of incomplete ARIA menu roles', async () => {
  const checkedFiles = [
    sharedShellSourceUrl,
    new URL('platform/src/App.tsx', appSourceRoot),
    new URL('formdesk/src/App.tsx', appSourceRoot),
    new URL('stoka/src/App.tsx', appSourceRoot),
    new URL('seal/src/App.tsx', appSourceRoot),
    new URL('expenses/src/App.tsx', appSourceRoot),
    new URL('richer/src/App.tsx', appSourceRoot),
  ]
  const violations = []

  for (const fileUrl of checkedFiles) {
    const source = await readFile(fileUrl, 'utf8')
    const tree = ts.createSourceFile(repoPath(fileUrl), source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const visit = (node, insideMobileNavigation = false) => {
      const opening = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null
      const attrs = opening?.attributes.properties ?? []
      const attribute = name => attrs.find(item => ts.isJsxAttribute(item) && item.name.text === name)?.initializer
      const classValue = attribute('className')
      const strings = classValue ? nodes(classValue, item => ts.isStringLiteral(item) || ts.isNoSubstitutionTemplateLiteral(item)).map(item => item.text) : []
      const mobile = insideMobileNavigation || strings.some(value => value.split(/\s+/).some(name => name === 'mobile-menu' || name.startsWith('mobile-menu__')))
      const role = literal(attribute('role'))
      if (mobile && ['menu', 'menuitem'].includes(role)) {
        violations.push(`${repoPath(fileUrl)}:${lineNumberAt(source, node.getStart(tree))} mobile navigation cannot use ${role}`)
      }
      ts.forEachChild(node, (child) => visit(child, mobile))
    }
    visit(tree)
  }

  assert.deepEqual(
    violations,
    [],
    `Mobile navigation is a disclosure-style nav; do not claim the ARIA menu keyboard model:${formatList(violations)}`,
  )
})

test('Platform and FormDesk reserve native confirmation for registered dirty beforeunload handlers only', async () => {
  const roots = [new URL('platform/src/', appSourceRoot), new URL('formdesk/src/', appSourceRoot)]
  const files = (await Promise.all(roots.map(root => collectFiles(root, name => /\.(ts|tsx)$/.test(name) && !/\.(test|spec)\./.test(name) && name !== 'designMode.ts')))).flat()
  const allowed = new Map([
    ['frontend/apps/formdesk/src/App.tsx', ['hasUnsavedDraftWork', 'handleBeforeUnload']],
    ['frontend/apps/formdesk/src/components/FolioRecordModal.tsx', ['dirty', 'warn']],
    ['frontend/apps/platform/src/routes/IdManager.tsx', ['hasUnsavedDetailChanges', 'handleBeforeUnload']],
  ])
  const violations = []
  const seen = new Map()
  for (const file of files) {
    const path = repoPath(file)
    const tree = ast(await readFile(file, 'utf8'))
    for (const call of nodes(tree, node => ts.isCallExpression(node))) {
      if (ts.isPropertyAccessExpression(call.expression) && call.expression.expression.getText(tree) === 'window' && call.expression.name.text === 'confirm') violations.push(`${path}: window.confirm`)
    }
    for (const assignment of nodes(tree, node => ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left) && node.left.name.text === 'returnValue')) {
      const contract = allowed.get(path)
      if (!contract) { violations.push(`${path}: returnValue`); continue }
      const expectedValue = path === 'frontend/apps/formdesk/src/App.tsx' ? '你确认要离开吗？' : ''
      if (!ts.isPropertyAccessExpression(assignment.left) || assignment.left.expression.getText(tree) !== 'event' || literal(assignment.right) !== expectedValue) violations.push(`${path}: unexpected unload value`)
      seen.set(path, (seen.get(path) ?? 0) + 1)
      let effect = assignment.parent
      while (effect && !(ts.isCallExpression(effect) && effect.expression.getText(tree) === 'useEffect')) effect = effect.parent
      if (!effect) { violations.push(`${path}: missing effect`); continue }
      const [dirty, handler] = contract
      const calls = nodes(effect, node => ts.isCallExpression(node))
      const listener = method => calls.find(call => ts.isPropertyAccessExpression(call.expression) && call.expression.expression.getText(tree) === 'window' && call.expression.name.text === method && call.arguments[0] && literal(call.arguments[0]) === 'beforeunload' && call.arguments[1]?.getText(tree) === handler)
      const add = listener('addEventListener')
      const remove = listener('removeEventListener')
      const cleanup = remove && (() => { let node = remove.parent; while (node && node !== effect) { if (ts.isReturnStatement(node)) return true; node = node.parent } return false })()
      const dirtyGuard = nodes(effect, node => ts.isIfStatement(node)).some(node => nodes(node.expression, item => ts.isPrefixUnaryExpression(item) && item.operator === ts.SyntaxKind.ExclamationToken && ts.isIdentifier(item.operand) && item.operand.text === dirty).length && nodes(node.thenStatement, ts.isReturnStatement).length)
      const deps = effect.arguments[1] && ts.isArrayLiteralExpression(effect.arguments[1]) && effect.arguments[1].elements.some(node => ts.isIdentifier(node) && node.text === dirty)
      let handlerNode = assignment.parent
      while (handlerNode && handlerNode !== effect && !(ts.isFunctionDeclaration(handlerNode) || ts.isArrowFunction(handlerNode))) handlerNode = handlerNode.parent
      const handlerName = ts.isFunctionDeclaration(handlerNode) ? handlerNode.name?.text : ts.isArrowFunction(handlerNode) && ts.isVariableDeclaration(handlerNode.parent) ? handlerNode.parent.name.getText(tree) : ''
      const prevent = handlerNode && nodes(handlerNode, ts.isCallExpression).some(call => ts.isPropertyAccessExpression(call.expression) && call.expression.expression.getText(tree) === 'event' && call.expression.name.text === 'preventDefault')
      if (!dirtyGuard || !deps || !add || !cleanup || !prevent || handlerName !== handler) violations.push(`${path}: incomplete dirty unload effect`)
    }
  }
  assert.deepEqual(violations, [])
  assert.deepEqual([...seen.entries()].sort(), [...allowed.keys()].sort().map(path => [path, 1]))
})

test('apps use shared transient notifications instead of browser or system alerts', async () => {
  const files = await collectAppSrcFiles(
    (name) => /\.(ts|tsx)$/.test(name) && !/\.(test|spec)\./.test(name) && name !== 'designMode.ts',
  )
  const violations = []
  for (const fileUrl of files) {
    const tree = ast(await readFile(fileUrl, 'utf8'))
    for (const node of nodes(tree, node => ts.isCallExpression(node) || ts.isNewExpression(node))) {
      const expression = node.expression
      const name = ts.isIdentifier(expression) ? expression.text : ts.isPropertyAccessExpression(expression) ? `${expression.expression.getText(tree)}.${expression.name.text}` : ''
      if ((ts.isCallExpression(node) && ['alert', 'window.alert', 'Notification.requestPermission'].includes(name)) || (ts.isNewExpression(node) && name === 'Notification')) violations.push(`${repoPath(fileUrl)} ${name}`)
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Transient feedback must use @trada/ui/toast; browser alerts and operating-system notifications fragment placement and lifecycle:${formatList(violations)}`,
  )
})

test('app CSS does not create a second toast or notification viewport', async () => {
  const cssFiles = await collectAppSrcFiles((name) => name.endsWith('.css'))
  const localToastSelector = /(^|[\s>+~,#])\.(?:toast(?:[-_][\w-]+)?|notification-(?:toast|viewport))(?:$|[\s>+~,.:[#])/i
  const violations = []

  for (const fileUrl of cssFiles) {
    const source = await readFile(fileUrl, 'utf8')
    for (const rule of collectCssRules(source)) {
      if (!splitSelectorList(rule.selector).some((selector) => localToastSelector.test(selector))) continue
      violations.push(`${repoPath(fileUrl)}:${rule.line} ${rule.selector}`)
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Toast placement, geometry, palette, and motion belong to @trada/ui/toast.css; apps must not create local toast selectors:${formatList(violations)}`,
  )
})

test('FormDesk does not override shared shell or simple Modal root selectors', async () => {
  const formDeskCssUrl = new URL('formdesk/src/App.css', appSourceRoot)
  const source = await readFile(formDeskCssUrl, 'utf8')
  const sharedRootSelectors = new Set([
    '.app-shell',
    '.sidebar',
    '.mobile-header',
    '.mobile-menu',
    '.modal-backdrop',
    '.modal-panel',
    '.modal-heading',
    '.modal-heading__title',
    '.session-expired-backdrop',
    '.session-expired-modal',
  ])
  const violations = []

  for (const rule of collectCssRules(source)) {
    for (const selector of splitSelectorList(rule.selector)) {
      if (sharedRootSelectors.has(selector)) {
        violations.push(`frontend/apps/formdesk/src/App.css:${rule.line} ${selector}`)
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `FormDesk must inherit shared shell/mobile/Modal roots and keep only business-specific selectors:${formatList(violations)}`,
  )
})
