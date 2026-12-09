import { readCssBundle } from './css-test-utils.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

import {
  collectCssRules,
  splitSelectorList,
} from './css-test-utils.mjs'

import { repoRoot, appSourceRoot, appManifestUrl, sharedUiSourceRoot, sharedShellCssUrl, sharedShellSourceUrl, shellSelectors, allowedExistingShellSelectorDefinitions, migratedDialogRootClasses, sharedLayoutSpacingSelectors, retiredOutsideHeadingClasses, collectFiles, collectAppSrcFiles, collectRuntimeEnabledFrontendFiles, repoPath, countOccurrences, selectorTargetsAnyClass, collectRuleSpacingDeclarations, collectTopLevelSelectorDefinitions, formatList } from './ui-unification-guard-helpers.mjs'

function walk(source, path, visit) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  function traverse(node) { visit(node, file); ts.forEachChild(node, traverse) }
  traverse(file)
}
function opening(node, name) {
  return (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText() === name
}
function attr(node, name) {
  return node.attributes.properties.find(p => ts.isJsxAttribute(p) && p.name.getText() === name)
}
function strings(node) {
  const values = []
  if (node) {
    function visit(n) { if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) values.push(n.text); ts.forEachChild(n, visit) }
    visit(node)
  }
  return values
}
function labeledView(node) {
  return ts.isJsxElement(node) && ['Button', 'TextAction'].includes(node.openingElement.tagName.getText()) && node.children.some((child, index) => ts.isJsxText(child) && child.text.trim() === '查看' && (index === node.children.length - 1 || ts.isJsxElement(node.children[index + 1]) || ts.isJsxSelfClosingElement(node.children[index + 1])))
}
function declaration(css, selector, property) {
  for (const rule of collectCssRules(css.split('\n').filter(line => !line.trim().startsWith('@import ')).join('\n'))) {
    if (!splitSelectorList(rule.selector).includes(selector)) continue
    for (const item of rule.body.split(';')) {
      const colon = item.indexOf(':')
      if (colon >= 0 && item.slice(0, colon).trim() === property) return item.slice(colon + 1).trim()
    }
  }
  return null
}
function readTokenValue(css, name) {
  for (const rule of collectCssRules(css.split('\n').filter(line => !line.trim().startsWith('@import ')).join('\n'))) {
    for (const item of rule.body.split(';')) {
      const colon = item.indexOf(':')
      if (colon >= 0 && item.slice(0, colon).trim() === name) return Number(item.slice(colon + 1).trim())
    }
  }
  return null
}

const foundationCssUrl = new URL('../src/styles/foundation.css', import.meta.url)
test('business date, month and radio controls use shared components', async () => {
  const files = await collectAppSrcFiles((name) => /\.(tsx|jsx)$/.test(name) && !/\.(test|spec)\./.test(name))
  // Shrink-only baseline for legacy Pacta modal inputs; new files must use shared Field / RadioGroup (0 allowed).
  const legacyBaseline = new Map([
    ['frontend/apps/pacta/src/components/BatchOrderEntryPanel.tsx', 2],
    ['frontend/apps/pacta/src/components/ReceiptConfirmModal.tsx', 4],
  ])
  const violations = []
  for (const fileUrl of files) {
    const source = await readFile(fileUrl, 'utf8')
    const filePath = repoPath(fileUrl)
    const hits = []
    walk(source, filePath, (node, file) => {
      if (opening(node, 'input') && strings(attr(node, 'type')?.initializer).some(value => ['date', 'month', 'radio'].includes(value))) hits.push(`${filePath}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`)
    })
    if (hits.length > (legacyBaseline.get(filePath) ?? 0)) violations.push(...hits)
  }
  assert.deepEqual(violations, [], `Use shared Field / RadioGroup:${formatList(violations)}`)
})
const componentsCssUrl = new URL('../src/styles/components.css', import.meta.url)

function resolveZIndexValue(value, foundation) {
  const numeric = value.match(/^\d+$/)
  if (numeric) return Number(value)

  const variable = value.match(/^var\((--[-\w]+),\s*(\d+)\)$/)
  if (!variable) assert.fail(`Unsupported z-index value: ${value}`)

  const [, tokenName, fallbackValue] = variable
  const tokenValue = readTokenValue(foundation, tokenName)
  assert.equal(tokenValue, Number(fallbackValue), `${tokenName} must match its z-index fallback`)
  return tokenValue
}

// Modal must sit ABOVE the mobile header / normal content, but BELOW the popover
// layer so portal popovers (choice-select / table-filter menus) opened inside a
// modal still render above it. This pins the ordering CX9 flagged + CX10 fixed.
test('shared modal z-index sits above the mobile header but below the popover layer', async () => {
  const foundation = await readCssBundle(foundationCssUrl)
  const components = await readCssBundle(componentsCssUrl)
  const shell = await readFile(sharedShellCssUrl, 'utf8')

  const popover = readTokenValue(foundation, '--trada-z-popover')
  const modal = readTokenValue(foundation, '--trada-z-modal')
  const mobileHeader = readTokenValue(foundation, '--trada-z-mobile-header')
  assert.ok(popover, 'foundation.css must define --trada-z-popover')
  assert.ok(modal, 'foundation.css must define --trada-z-modal')
  assert.ok(mobileHeader, 'foundation.css must define --trada-z-mobile-header')

  // .modal-backdrop must consume the modal token (not a hardcoded z-index),
  // and .drawer-backdrop must sit below .modal-backdrop so drawer-launched modals stay on top.
  assert.equal(declaration(components, '.modal-backdrop', 'z-index'), 'var(--trada-z-modal)')
  assert.equal(declaration(components, '.drawer-backdrop', 'z-index'), 'calc(var(--trada-z-modal) - 2)')

  const mobileHeaderValue = declaration(shell, '.mobile-header', 'z-index')
  assert.ok(mobileHeaderValue, 'shell.css .mobile-header z-index expected')
  assert.ok(
    !mobileHeaderValue.includes('--trada-z-popover'),
    '.mobile-header must not use the popover layer token',
  )
  const mobileHeaderZ = resolveZIndexValue(mobileHeaderValue, foundation)

  assert.ok(modal > mobileHeaderZ, `modal z (${modal}) must be > mobile header (${mobileHeaderZ})`)
  assert.ok(modal < popover, `modal z (${modal}) must be < popover (${popover}) so in-modal popovers stay on top`)
})

test('expired-session hard gate sits above every normal popover layer', async () => {
  const foundation = await readCssBundle(foundationCssUrl)
  const components = await readCssBundle(componentsCssUrl)

  const popover = readTokenValue(foundation, '--trada-z-popover')
  const sessionGate = readTokenValue(foundation, '--trada-z-session-gate')
  assert.ok(popover, 'foundation.css must define --trada-z-popover')
  assert.ok(sessionGate, 'foundation.css must define --trada-z-session-gate')
  assert.ok(
    sessionGate > popover,
    `expired-session gate z (${sessionGate}) must be > every normal popover (${popover})`,
  )
  assert.ok(sessionGate <= 2147483647, 'expired-session gate must stay within the maximum portable z-index')
  assert.equal(declaration(components, '.session-expired-backdrop', 'z-index'), 'var(--trada-z-session-gate)')
})

test('shared expired-session dialog uses compact responsive sizing', async () => {
  const components = await readCssBundle(componentsCssUrl)

  assert.equal(declaration(components, '.session-expired-modal', 'width')?.replace(/\s+/g, ''), 'fit-content')
  assert.equal(declaration(components, '.session-expired-modal', 'max-width')?.replace(/\s+/g, ''), 'min(420px,calc(100vw-40px))')
  assert.equal(declaration(components, '.session-expired-modal .form-actions', 'justify-content'), 'center')
})

test('modal form stacks and grids use a 16px body gap, including nested compact stacks', async () => {
  const components = await readCssBundle(componentsCssUrl)
  assert.equal(declaration(components, '.modal-panel', '--modal-body-gap'), '16px')
  assert.equal(declaration(components, '.modal-panel', 'display'), 'flex')
  assert.equal(declaration(components, '.modal-panel', 'flex-direction'), 'column')
  assert.equal(declaration(components, '.modal-panel', 'width'), 'fit-content')
  assert.equal(declaration(components, '.modal-panel .stack', 'gap'), 'var(--modal-body-gap)')
  assert.equal(declaration(components, '.modal-panel .stack.stack--compact', 'gap'), 'var(--modal-body-gap)')
  assert.equal(declaration(components, '.modal-panel .form-grid', 'align-items'), 'start')
  assert.equal(declaration(components, '.modal-panel .form-grid', 'gap'), 'var(--modal-body-gap)')
  assert.equal(declaration(components, '.modal-panel__viewport > .modal-actions', 'margin-top'), 'var(--modal-body-gap)')
  assert.equal(declaration(components, '.modal-footer', 'flex'), '0 0 auto')
  assert.equal(declaration(components, '.form-grid', 'align-items'), 'start')
  assert.equal(declaration(components, '.text-action', 'white-space'), 'nowrap')
})

test('Folio consumes shared sync status and does not fork a second freshness pill', async () => {
  const folioApp = await readFile(new URL('folio/src/App.tsx', appSourceRoot), 'utf8')
  const folioTable = await readFile(new URL('folio/src/FolioCatalogTable.tsx', appSourceRoot), 'utf8')
  let sharedImport = false
  let suspended = false
  const violations = []
  let compactStackCount = 0
  walk(folioApp, 'App.tsx', node => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === '@trada/ui/syncStatus') sharedImport = true
    if (ts.isIdentifier(node) && node.text === 'detailsSuspended') suspended = true
    if (ts.isIdentifier(node) && node.text === 'FolioSyncStatus') violations.push('FolioSyncStatus')
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && (node.text.includes('folio-sync-') || node.text.includes('FolioSyncStatus'))) violations.push('retired Folio sync status')
    if (opening(node, 'Stack') && attr(node, 'compact')) {
      compactStackCount += 1
      if (compactStackCount > 2) violations.push('Stack compact')
    }
  })
  walk(folioTable, 'FolioCatalogTable.tsx', node => { if (labeledView(node)) violations.push('labeled 查看') })
  assert.ok(sharedImport, 'Folio must import shared sync status')
  assert.ok(suspended, 'Folio must use detailsSuspended')
  assert.deepEqual(violations, [])
})

test('operational tables do not use labeled wrapping 查看 buttons', async () => {
  const files = await collectAppSrcFiles((name) => /\.(tsx|jsx)$/.test(name))
  // Shrink-only baseline: recycle-bin read-only trigger in FolioCatalogTable (1); all new tables allow 0.
  const legacyViewBaseline = new Map([
    ['frontend/integrations/folioCatalog/FolioCatalogTable.tsx', 1],
  ])
  const violations = []
  for (const fileUrl of files) {
    const source = await readFile(fileUrl, 'utf8')
    const filePath = repoPath(fileUrl)
    const hits = []
    walk(source, filePath, (node, file) => {
      if (labeledView(node)) hits.push(`${filePath}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1} labeled 查看`)
    })
    if (hits.length > (legacyViewBaseline.get(filePath) ?? 0)) violations.push(...hits)
  }
  assert.deepEqual(
    violations,
    [],
    `Table cells must not use labeled 查看 buttons; use row click, TextAction 编辑/删除, or IconButton:${formatList(violations)}`,
  )
})


test('runtime App multiline editors use the shared native textarea viewport', async () => {
  const files = await collectAppSrcFiles(name => /\.tsx$/.test(name) && !/\.(test|spec)\./.test(name))
  const violations = []
  for (const fileUrl of files) {
    const source = await readFile(fileUrl, 'utf8')
    walk(source, repoPath(fileUrl), (node, file) => { if (opening(node, 'textarea')) violations.push(`${repoPath(fileUrl)}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`) })
  }
  assert.deepEqual(violations, [], `Use TextAreaField or TextAreaControl for editable native textareas:${formatList(violations)}`)
})

test('shared horizontal rails enforce constant single-row rail height and center alignment', async () => {
  const tokens = await readFile(new URL('../src/styles/tokens.css', import.meta.url), 'utf8')
  const components = await readCssBundle(componentsCssUrl)
  const inputs = await readFile(new URL('../src/styles/inputs.css', import.meta.url), 'utf8')
  const workspaceTabs = await readFile(new URL('../src/styles/workspaceTabs.css', import.meta.url), 'utf8')

  assert.equal(declaration(tokens, ':root', '--trada-rail-height'), 'var(--trada-control-height)')

  assert.equal(declaration(components, '.workspace-header', 'align-items'), 'center')
  assert.ok(declaration(components, '.workspace-header', 'min-height')?.includes('--trada-rail-height'))
  assert.equal(declaration(components, '.workspace-header__actions', 'padding-top'), null)

  for (const selector of ['.page-actions', '.trada-section__header', '.trada-section__actions', '.panel-heading', '.panel-tools']) {
    assert.equal(declaration(components, selector, 'align-items'), 'center', `${selector} must align items on the horizontal center rail`)
    assert.ok(declaration(components, selector, 'min-height')?.includes('--trada-rail-height'), `${selector} must anchor min-height to --trada-rail-height`)
  }

  for (const selector of ['.trada-table-toolbar', '.trada-table-toolbar__controls', '.trada-table-toolbar__result', '.trada-table-toolbar--batch', '.trada-table-toolbar__batch-summary', '.trada-table-toolbar__batch-actions']) {
    assert.equal(declaration(inputs, selector, 'align-items'), 'center', `${selector} must align items on the horizontal center rail`)
    assert.ok(declaration(inputs, selector, 'min-height')?.includes('--trada-rail-height'), `${selector} must anchor min-height to --trada-rail-height`)
  }
  assert.equal(declaration(inputs, '.trada-table-toolbar__filters', 'flex-wrap'), 'nowrap')
  assert.ok(declaration(inputs, '.trada-table-toolbar__filters', 'height')?.includes('--trada-rail-height'))
  assert.equal(declaration(components, '.trada-document-toolbar', 'align-items'), 'center')
  assert.ok(declaration(components, '.trada-document-toolbar', 'min-height')?.includes('--trada-rail-height'))

  assert.equal(declaration(workspaceTabs, '.trada-workspace-tabs__bar', 'align-items'), 'center')
  assert.ok(declaration(workspaceTabs, '.trada-workspace-tabs__bar', 'min-height')?.includes('--trada-rail-height'))
  assert.equal(declaration(workspaceTabs, '.trada-workspace-tabs__actions', 'align-items'), 'center')
  assert.ok(declaration(workspaceTabs, '.trada-workspace-tabs__actions', 'min-height')?.includes('--trada-rail-height'))
})

test('single-row toolbars and action rails forbid double-layer labeled form fields', async () => {
  const files = await collectAppSrcFiles((name) => /\.(tsx|jsx)$/.test(name) && !/\.(test|spec)\./.test(name))
  const doubleLayerFields = new Set(['Field', 'SelectField', 'ChoiceSelectField', 'DisplayField', 'TextAreaField', 'CheckboxField', 'SwitchField', 'NumericField', 'FileInput'])
  const railComponents = new Set(['TableToolbar', 'PageActions'])
  const railSlotOwners = new Set(['Page', 'Panel', 'CollapsiblePanel', 'Section', 'WorkspaceTabsPage', 'TableToolbar'])
  const railSlotProps = new Set(['action', 'actions'])
  const railClassPattern = /\b(panel-tools|trada-table-toolbar|trada-workspace-tabs__actions|workspace-header__actions|page-actions|folio-signing-toolbar|pdf-export-settings__toolbar)\b/
  const violations = []

  for (const fileUrl of files) {
    const source = await readFile(fileUrl, 'utf8')
    const path = repoPath(fileUrl)
    const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)

    const visit = (node, railContext) => {
      let nextContext = railContext
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = ts.isJsxElement(node) ? node.openingElement : node
        const tagName = tag.tagName.getText(file)

        if (railContext && doubleLayerFields.has(tagName)) {
          const line = file.getLineAndCharacterOfPosition(tag.getStart(file)).line + 1
          violations.push(`${path}:${line} <${tagName}> inside ${railContext}`)
        }

        if (railComponents.has(tagName)) nextContext = `<${tagName}>`

        for (const prop of tag.attributes.properties) {
          if (!ts.isJsxAttribute(prop)) continue
          const propName = prop.name.getText(file)
          if (propName === 'role' && strings(prop.initializer).includes('toolbar')) {
            nextContext = 'role="toolbar"'
          }
          if (propName === 'className' && strings(prop.initializer).some((value) => railClassPattern.test(value))) {
            nextContext = `className(${strings(prop.initializer).find((value) => railClassPattern.test(value))})`
          }
          if (railSlotOwners.has(tagName) && railSlotProps.has(propName) && prop.initializer) {
            visit(prop.initializer, `<${tagName} ${propName}=...>`)
          }
        }
      }

      ts.forEachChild(node, (child) => {
        if (ts.isJsxAttribute(child) && railSlotProps.has(child.name.getText(file))) return
        visit(child, nextContext)
      })
    }

    visit(file, null)
  }

  assert.deepEqual(
    violations,
    [],
    `Single-row horizontal rails (TableToolbar, PageActions, Page/Panel/Section/WorkspaceTabsPage actions, role="toolbar") must only use single-layer controls (Button, SearchField, ChoiceSelectControl, SegmentedControl) instead of double-layer labeled form fields:${formatList(violations)}`,
  )
})

test('search inputs across apps and integrations use shared SearchField', async () => {
  const files = await collectAppSrcFiles((name) => /\.(tsx|jsx)$/.test(name) && !/\.(test|spec)\./.test(name))
  const violations = []
  for (const fileUrl of files) {
    const source = await readFile(fileUrl, 'utf8')
    const path = repoPath(fileUrl)
    walk(source, path, (node, file) => {
      if (opening(node, 'input') && strings(attr(node, 'type')?.initializer).includes('search')) {
        violations.push(`${path}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`)
      }
    })
  }
  assert.deepEqual(
    violations,
    [],
    `Use @trada/ui/form SearchField instead of hand-written <input type="search">:${formatList(violations)}`,
  )
})

test('zero box-in-box: Panel and CollapsiblePanel must never directly nest another Panel (M10)', async () => {
  const files = await collectAppSrcFiles((name) => /\.(tsx|jsx)$/.test(name) && !/\.(test|spec)\./.test(name))
  const violations = []
  for (const fileUrl of files) {
    const source = await readFile(fileUrl, 'utf8')
    const filePath = repoPath(fileUrl)
    const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const visit = (node, enclosingPanel) => {
      let nextPanel = enclosingPanel
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = ts.isJsxElement(node) ? node.openingElement : node
        const tagName = tag.tagName.getText(sf)
        if (tagName === 'Panel' && enclosingPanel) {
          const line = sf.getLineAndCharacterOfPosition(tag.getStart(sf)).line + 1
          violations.push(`${filePath}:${line} nests <Panel> inside <${enclosingPanel}>`)
        }
        if (tagName === 'Panel' || tagName === 'CollapsiblePanel') {
          nextPanel = tagName
        }
      }
      ts.forEachChild(node, (child) => visit(child, nextPanel))
    }
    visit(sf, null)
  }
  assert.deepEqual(
    violations,
    [],
    `Zero box-in-box rule forbids nesting <Panel> inside <Panel>/<CollapsiblePanel>:${formatList(violations)}`,
  )
})

test('tabbed pages and embedded tab views across apps and shared integrations keep single-row top bars', async () => {
  const files = await collectAppSrcFiles((name) => /\.(tsx|jsx)$/.test(name) && !/\.(test|spec)\./.test(name))
  const violations = []

  const hasTag = (root, name) => {
    let found = false
    const scan = (node) => {
      if (found) return
      if (opening(node, name)) {
        found = true
        return
      }
      ts.forEachChild(node, scan)
    }
    scan(root)
    return found
  }

  for (const fileUrl of files) {
    const source = await readFile(fileUrl, 'utf8')
    const path = repoPath(fileUrl)
    const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)

    const visit = (node, context) => {
      let nextContext = context

      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = ts.isJsxElement(node) ? node.openingElement : node
        const tagName = tag.tagName.getText(file)
        const line = file.getLineAndCharacterOfPosition(tag.getStart(file)).line + 1

        if (tagName === 'WorkspaceTabsPage') {
          if (attr(tag, 'beforeTabs')) {
            violations.push(`${path}:${line} <WorkspaceTabsPage beforeTabs=...> is retired; move summary/notices into children and actions into top-bar actions`)
          }
          nextContext = { ...nextContext, insideWorkspaceTabsPage: true }
        }

        const classValues = strings(attr(tag, 'className')?.initializer)
        if (classValues.some((value) => /-integration-embed\b/.test(value))) {
          nextContext = { ...nextContext, insideIntegrationEmbed: true }
        }

        if (tagName === 'Page' && attr(tag, 'action')) {
          if (context.insideWorkspaceTabsPage) {
            violations.push(`${path}:${line} <Page action=...> nested inside <WorkspaceTabsPage> creates a double-layer top bar`)
          }
          if (context.insideIntegrationEmbed) {
            violations.push(`${path}:${line} <Page action=...> inside an embedded integration view creates a double-layer top bar under the host tabs`)
          }
          if (context.pairedWithDocumentTabsBar) {
            violations.push(`${path}:${line} <Page action=...> rendered alongside <DocumentTabsBar> creates a double-layer top bar; move actions into DocumentTabsBar actions/actionsRef`)
          }
        }
      }

      if (
        (ts.isJsxFragment(node) || ts.isJsxElement(node)) &&
        !context.pairedWithDocumentTabsBar &&
        node.children.some((child) => hasTag(child, 'DocumentTabsBar'))
      ) {
        nextContext = { ...nextContext, pairedWithDocumentTabsBar: true }
      }

      ts.forEachChild(node, (child) => visit(child, nextContext))
    }

    visit(file, {
      insideWorkspaceTabsPage: false,
      insideIntegrationEmbed: false,
      pairedWithDocumentTabsBar: false,
    })
  }

  assert.deepEqual(
    violations,
    [],
    `Tabbed workspaces and embedded tab views across frontend/apps and frontend/integrations must keep page-level actions in the single top tab bar:${formatList(violations)}`,
  )
})
