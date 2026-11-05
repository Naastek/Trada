import { readCssBundle } from './css-test-utils.mjs'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

import {
  collectCssRules,
  escapeRegExp,
  lineNumberAt,
  selectorTargetsClass,
  splitSelectorList,
  stripCssComments,
} from './css-test-utils.mjs'

import { repoRoot, appSourceRoot, appManifestUrl, sharedUiSourceRoot, sharedShellCssUrl, sharedShellSourceUrl, shellSelectors, allowedExistingShellSelectorDefinitions, migratedDialogRootClasses, sharedLayoutSpacingSelectors, retiredOutsideHeadingClasses, collectFiles, collectAppSrcFiles, collectRuntimeEnabledFrontendFiles, repoPath, countOccurrences, selectorTargetsAnyClass, collectRuleSpacingDeclarations, collectTopLevelSelectorDefinitions, formatList, collectJsxOpeningTags, hasJsxProp } from './ui-unification-guard-helpers.mjs'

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

    if (!source.includes('<AppShell')) {
      violations.push(`${path} must render <AppShell`)
    }
    if (source.includes('<aside className="sidebar"')) {
      violations.push(`${path} must not hand-write <aside className="sidebar"`)
    }
    if (source.includes('<header className="mobile-header"')) {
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

      for (const match of rule.body.matchAll(/(^|[;\n])\s*([-\w]+)\s*:/g)) {
        const property = match[2]
        if (!structuralProperties.has(property)) continue
        const propertyIndex = rule.bodyStart + match.index + match[0].lastIndexOf(property)
        violations.push(`${path}:${lineNumberAt(source, propertyIndex)} ${rule.selector} { ${property} }`)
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
  const shellSource = await readFile(sharedShellSourceUrl, 'utf8')

  assert.match(
    shellSource,
    /light=\{mobile\.light \?\? false\}/,
    'AppShell mobile toggles must opt into the dark-background icon contrast explicitly',
  )
})

test('Richer leaves shared desktop navigation and footer chrome intact', async () => {
  const appSourceUrl = new URL('richer/src/App.tsx', appSourceRoot)
  const appStylesUrl = new URL('richer/src/styles.css', appSourceRoot)
  const [appSource, appStyles] = await Promise.all([
    readFile(appSourceUrl, 'utf8'),
    readFile(appStylesUrl, 'utf8'),
  ])

  assert.match(appSource, /className="nav-list richer-nav"/)
  assert.doesNotMatch(appSource, /footer=\{\s*<div className="richer-user">/s)
  assert.doesNotMatch(appSource, /richer-nav-group--business-center/)
  assert.doesNotMatch(appStyles, /\.richer-nav\s+\.nav-item\s*\{[^}]*background\s*:/s)
  assert.doesNotMatch(appStyles, /richer-nav-group--business-center/)
  assert.doesNotMatch(appStyles, /\.richer-user\b/)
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
      const attr = (name) => attrs.find((item) => ts.isJsxAttribute(item) && item.name.getText(tree) === name)?.initializer?.getText(tree) ?? ''
      const mobile = insideMobileNavigation || /mobile-menu(?:__|[\s"'])/.test(attr('className'))
      if (mobile && /^["']menu(?:item)?["']$/.test(attr('role'))) {
        violations.push(`${repoPath(fileUrl)}:${lineNumberAt(source, node.getStart(tree))} mobile navigation cannot use ${attr('role')}`)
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
  const checkedFiles = [
    new URL('platform/src/', appSourceRoot),
    new URL('formdesk/src/', appSourceRoot),
  ]
  const files = (
    await Promise.all(checkedFiles.map((root) => collectFiles(
      root,
      (name) => /\.(ts|tsx)$/.test(name) && !/\.(test|spec)\./.test(name) && name !== 'designMode.ts',
    )))
  ).flat()
  const formDeskAppPath = 'frontend/apps/formdesk/src/App.tsx'
  const allowedBeforeUnloadAssignment = "event.returnValue = '你确认要离开吗？'"
  const violations = []
  let formDeskAppSource = ''

  for (const fileUrl of files) {
    const source = await readFile(fileUrl, 'utf8')
    const lines = source.split('\n')
    const path = repoPath(fileUrl)

    if (path === formDeskAppPath) {
      formDeskAppSource = source
    }

    for (const [index, line] of lines.entries()) {
      if (line.includes('window.confirm(')) {
        violations.push(`${path}:${index + 1} window.confirm`)
      }
      if (!line.includes('.returnValue =')) {
        continue
      }
      if (path === formDeskAppPath && line.trim() === allowedBeforeUnloadAssignment) {
        continue
      }
      if (path === 'frontend/apps/formdesk/src/components/FolioRecordModal.tsx' && line.trim() === "const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }") {
        assert.ok(source.includes("window.addEventListener('beforeunload', warn)"))
        assert.ok(source.includes("window.removeEventListener('beforeunload', warn)"))
        assert.ok(source.includes('if (!open || !dirty) return'))
        continue
      }
      if (path === 'frontend/apps/platform/src/routes/IdManager.tsx' && line.trim() === "event.returnValue = ''") {
        assert.match(source, /useEffect\(\(\) => \{\s*if \(!hasUnsavedDetailChanges\) return\s*const handleBeforeUnload = \(event: BeforeUnloadEvent\) => \{\s*event\.preventDefault\(\)\s*event\.returnValue = ''\s*\}\s*window\.addEventListener\('beforeunload', handleBeforeUnload\)\s*return \(\) => window\.removeEventListener\('beforeunload', handleBeforeUnload\)\s*\}, \[hasUnsavedDetailChanges\]\)/,
          'PassAuth native confirmation must remain inside the dirty account detail unload effect with cleanup')
        assert.equal(source.match(/\.returnValue =/g)?.length, 1, 'PassAuth has exactly one registered unload assignment')
        continue
      }
      violations.push(`${path}:${index + 1} returnValue`)
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Common confirmations must use shared useConfirmDialog; only registered dirty beforeunload handlers may request native confirmation:${formatList(violations)}`,
  )
  assert.match(
    formDeskAppSource,
    /function handleBeforeUnload\(event: BeforeUnloadEvent\) \{\s*event\.preventDefault\(\)\s*event\.returnValue = '你确认要离开吗？'\s*\}/,
    'FormDesk native confirmation must stay tightly scoped to the registered beforeunload handler',
  )
})

test('apps use shared transient notifications instead of browser or system alerts', async () => {
  const files = await collectAppSrcFiles(
    (name) => /\.(ts|tsx)$/.test(name) && !/\.(test|spec)\./.test(name) && name !== 'designMode.ts',
  )
  const forbiddenPatterns = [
    { label: 'browser alert()', pattern: /\b(?:window\.)?alert\s*\(/g },
    { label: 'system Notification constructor', pattern: /\bnew\s+Notification\s*\(/g },
    { label: 'system Notification permission', pattern: /\bNotification\.requestPermission\s*\(/g },
  ]
  const violations = []

  for (const fileUrl of files) {
    const source = await readFile(fileUrl, 'utf8')
    for (const { label, pattern } of forbiddenPatterns) {
      for (const match of source.matchAll(pattern)) {
        violations.push(`${repoPath(fileUrl)}:${lineNumberAt(source, match.index)} ${label}`)
      }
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
