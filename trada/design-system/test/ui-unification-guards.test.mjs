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

const repoRoot = new URL('../../../', import.meta.url)
const appSourceRoot = new URL('frontend/apps/', repoRoot)
const appManifestUrl = new URL('trada/foundation/shared/src/app-manifest.json', repoRoot)
const sharedUiSourceRoot = new URL('../src/', import.meta.url)
const sharedShellCssUrl = new URL('../src/styles/shell.css', import.meta.url)
const sharedShellSourceUrl = new URL('../src/shell.tsx', import.meta.url)

const shellSelectors = [
  '.brand-block',
  '.mobile-header',
  '.sidebar-footer',
  '.sidebar-navigation',
  '.sidebar-version',
  '.sidebar-switch-cluster',
  '.sidebar-end',
  '.app-shell--sidebar-collapsed',
]

const allowedExistingShellSelectorDefinitions = new Map([
  ['frontend/apps/seal/src/App.css:.brand-block', 1],
  ['frontend/apps/seal/src/App.css:.sidebar-footer', 1],
  ['frontend/apps/stoka/src/styles/trada-redesign.css:.mobile-header', 1],
  ['frontend/apps/stoka/src/styles/trada-redesign.css:.sidebar-footer', 1],
])

const migratedDialogRootClasses = [
  'unrecognized-info-dialog',
  'draft-leave-dialog',
  'role-label-dialog',
  'create-account-dialog',
]

const sharedLayoutSpacingSelectors = [
  '.workspace',
  '.workspace-header',
  '.panel',
  '.panel-heading',
  '.stack',
  '.main-content',
  '.main-area',
]

const retiredOutsideHeadingClasses = [
  'section-title-row',
  'section-heading-row',
  'settings-dashboard-group__header',
  'full-matrix-source-stack__title',
  'signing-section-heading',
]

async function collectFiles(dirUrl, predicate) {
  const entries = await readdir(dirUrl, { withFileTypes: true })
  const files = await Promise.all(
    entries.map((entry) => {
      const entryUrl = new URL(entry.isDirectory() ? `${entry.name}/` : entry.name, dirUrl)
      if (entry.isDirectory()) return collectFiles(entryUrl, predicate)
      if (entry.isFile() && predicate(entry.name)) return [entryUrl]
      return []
    }),
  )
  return files.flat()
}

async function collectAppSrcFiles(predicate) {
  const appDirs = await readdir(appSourceRoot, { withFileTypes: true })
  const files = await Promise.all(
    appDirs
      .filter((entry) => entry.isDirectory())
      .map((entry) => collectFiles(new URL(`${entry.name}/src/`, appSourceRoot), predicate)),
  )

  return files.flat()
}

async function collectRuntimeEnabledFrontendFiles(predicate) {
  const manifest = JSON.parse(await readFile(appManifestUrl, 'utf8'))
  const runtimeFrontendApps = manifest.apps.filter((app) => app.runtimeEnabled && app.frontend)
  const sourceRoots = runtimeFrontendApps
    .flatMap((app) => app.frontend.sourceRoots.map((sourceRoot) => new URL(`${app.frontend.workspace}/${sourceRoot}/`, repoRoot)))
  const entryFiles = runtimeFrontendApps
    .map((app) => new URL(`${app.frontend.workspace}/index.html`, repoRoot))
    .filter((fileUrl) => predicate(fileUrl.pathname.split('/').at(-1)))

  const files = await Promise.all([
    ...sourceRoots.map((sourceRoot) => collectFiles(sourceRoot, predicate)),
    collectFiles(sharedUiSourceRoot, predicate),
  ])

  return [...files.flat(), ...entryFiles]
}

function repoPath(fileUrl) {
  return fileUrl.pathname.replace(repoRoot.pathname, '')
}

function countOccurrences(source, value) {
  return source.split(value).length - 1
}

function selectorTargetsAnyClass(selectorPrelude, classSelectors) {
  return splitSelectorList(selectorPrelude).some((selector) =>
    classSelectors.some((classSelector) => selectorTargetsClass(selector, classSelector)),
  )
}

function isSpacingDeclaration(property) {
  const normalized = property.toLowerCase()

  return (
    normalized === 'gap' ||
    normalized === 'row-gap' ||
    normalized === 'column-gap' ||
    normalized === 'margin' ||
    normalized.startsWith('margin-') ||
    normalized === 'padding' ||
    normalized.startsWith('padding-')
  )
}

function collectRuleSpacingDeclarations(source, rule) {
  const declarations = []
  const declarationPattern = /(^|[;\n])\s*([-\w]+)\s*:/g

  for (const match of rule.body.matchAll(declarationPattern)) {
    const property = match[2]
    if (property.startsWith('--') || !isSpacingDeclaration(property)) continue

    const propertyIndex = rule.bodyStart + match.index + match[0].lastIndexOf(property)
    declarations.push({
      line: lineNumberAt(source, propertyIndex),
      property,
    })
  }

  return declarations
}

function collectTopLevelSelectorDefinitions(source, selectors) {
  const matches = []
  const wanted = new Set(selectors)
  const lines = stripCssComments(source).split('\n')
  let depth = 0
  let pendingSelector = ''
  let pendingLine = 0

  for (const [index, line] of lines.entries()) {
    const lineNumber = index + 1
    const trimmed = line.trim()

    if (depth === 0 && trimmed && !trimmed.startsWith('}')) {
      if (!pendingSelector) pendingLine = lineNumber

      const openIndex = line.indexOf('{')
      if (openIndex >= 0) {
        const prelude = `${pendingSelector} ${line.slice(0, openIndex).trim()}`.trim()
        if (prelude && !prelude.startsWith('@')) {
          for (const selector of prelude.split(',').map((part) => part.trim())) {
            if (wanted.has(selector)) {
              matches.push({ selector, line: pendingLine })
            }
          }
        }
        pendingSelector = ''
      } else {
        pendingSelector = `${pendingSelector} ${trimmed}`.trim()
      }
    }

    depth += countOccurrences(line, '{') - countOccurrences(line, '}')
    if (depth < 0) depth = 0
  }

  return matches
}

function formatList(items) {
  return items.length > 0 ? `\n${items.join('\n')}` : ''
}

function collectJsxOpeningTags(source, tagName) {
  const tags = []
  const tagPattern = new RegExp(`<${escapeRegExp(tagName)}(?=[\\s>/])`, 'g')
  let match

  while ((match = tagPattern.exec(source))) {
    const start = match.index
    let braceDepth = 0
    let quote = null

    for (let index = tagPattern.lastIndex; index < source.length; index += 1) {
      const character = source[index]

      if (quote) {
        if (character === '\\') {
          index += 1
          continue
        }
        if (character === quote) quote = null
        continue
      }

      if (character === '"' || character === "'" || character === '`') {
        quote = character
        continue
      }

      if (character === '{') {
        braceDepth += 1
        continue
      }

      if (character === '}' && braceDepth > 0) {
        braceDepth -= 1
        continue
      }

      if (character === '>' && braceDepth === 0) {
        tags.push({
          line: lineNumberAt(source, start),
          source: source.slice(start, index + 1),
        })
        tagPattern.lastIndex = index + 1
        break
      }
    }
  }

  return tags
}

function stripJsxExpressionContents(source) {
  let output = ''
  let braceDepth = 0
  let quote = null

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]

    if (braceDepth === 0) {
      if (character === '{') {
        braceDepth = 1
        output += character
        continue
      }

      output += character
      continue
    }

    if (quote) {
      if (character === '\\') {
        output += ' '
        index += 1
        if (index < source.length) output += source[index] === '\n' ? '\n' : ' '
        continue
      }

      if (character === quote) quote = null
      output += character === '\n' ? '\n' : ' '
      continue
    }

    if (character === '"' || character === "'" || character === '`') {
      quote = character
      output += ' '
      continue
    }

    if (character === '{') {
      braceDepth += 1
      output += ' '
      continue
    }

    if (character === '}') {
      braceDepth -= 1
      output += braceDepth === 0 ? character : ' '
      continue
    }

    output += character === '\n' ? '\n' : ' '
  }

  return output
}

function hasJsxProp(openingTag, propName) {
  const topLevelProps = stripJsxExpressionContents(openingTag)
  return new RegExp(`(^|[\\s<])${escapeRegExp(propName)}(?=\\s*(?:=|[\\s/>]))`).test(topLevelProps)
}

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

test('app CSS leaves ChoiceSelect popover positioning, stacking, and motion to shared UI', async () => {
  const cssFiles = await collectAppSrcFiles((name) => /\.css$/.test(name))
  const sharedOwnedProperties = new Set([
    'position',
    'z-index',
    'animation',
    'transform',
    'transform-origin',
    'transition',
    'transition-duration',
  ])
  const violations = []

  for (const fileUrl of cssFiles) {
    const source = await readFile(fileUrl, 'utf8')
    const path = repoPath(fileUrl)

    for (const rule of collectCssRules(source)) {
      if (!splitSelectorList(rule.selector).includes('.choice-select-popover')) continue

      for (const match of rule.body.matchAll(/(^|[;\n])\s*([-\w]+)\s*:/g)) {
        const property = match[2]
        if (!sharedOwnedProperties.has(property)) continue
        const propertyIndex = rule.bodyStart + match.index + match[0].lastIndexOf(property)
        violations.push(`${path}:${lineNumberAt(source, propertyIndex)} .choice-select-popover { ${property} }`)
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `ChoiceSelect is body-ported and shared UI owns its fixed position, popover tier, and motion:${formatList(violations)}`,
  )
})

test('app CSS does not set content spacing on shared layout selectors', async () => {
  const cssFiles = await collectAppSrcFiles((name) => /\.css$/.test(name))
  const violations = []

  for (const fileUrl of cssFiles) {
    const source = await readFile(fileUrl, 'utf8')
    const path = repoPath(fileUrl)

    for (const rule of collectCssRules(source)) {
      if (!selectorTargetsAnyClass(rule.selector, sharedLayoutSpacingSelectors)) continue

      for (const declaration of collectRuleSpacingDeclarations(stripCssComments(source), rule)) {
        violations.push(`${path}:${declaration.line} ${rule.selector} { ${declaration.property} }`)
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `App CSS must not set padding/gap/margin on shared layout selectors; override foundation tokens in :root instead:${formatList(violations)}`,
  )
})

test('apps do not redeclare local form wrappers that duplicate @trada/ui/form primitives', async () => {
  const files = await collectFiles(
    appSourceRoot,
    (name) => /\.(ts|tsx)$/.test(name) && !/\.(test|spec)\./.test(name) && !/\.d\.ts$/.test(name),
  )
  const localFormWrapperPatterns = [
    { name: 'TextField', pattern: /function\s+TextField\s*\(/ },
    { name: 'SelectField', pattern: /function\s+SelectField\s*\(/ },
  ]
  const violations = []

  for (const fileUrl of files) {
    const source = await readFile(fileUrl, 'utf8')
    for (const { name, pattern } of localFormWrapperPatterns) {
      if (pattern.test(source)) {
        violations.push(`${repoPath(fileUrl)} defines local function ${name}`)
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `App source must use @trada/ui/form Field/SelectField instead of local TextField/SelectField wrapper functions; imported aliases are allowed:${formatList(violations)}`,
  )
})

test('apps use the shared custom choice controls instead of native selects', async () => {
  const files = await collectAppSrcFiles(
    (name) => /\.(?:jsx|tsx)$/.test(name) && !/\.(test|spec)\.(?:jsx|tsx)$/.test(name),
  )
  const violations = []

  for (const fileUrl of files) {
    const source = await readFile(fileUrl, 'utf8')
    const path = repoPath(fileUrl)

    for (const match of source.matchAll(/<select\b/g)) {
      violations.push(`${path}:${lineNumberAt(source, match.index)} renders <select>`)
    }

    for (const match of source.matchAll(/\bNativeSelectField\b/g)) {
      violations.push(`${path}:${lineNumberAt(source, match.index)} references NativeSelectField`)
    }

    for (const match of source.matchAll(/(?:\bReact\.)?\bcreateElement\s*\(\s*['"]select['"]/g)) {
      violations.push(`${path}:${lineNumberAt(source, match.index)} creates a select element imperatively`)
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Business choices must use @trada/ui/form SelectField or @trada/ui/choiceSelect ChoiceSelectControl; native select controls are forbidden:${formatList(violations)}`,
  )
})

test('runtime frontends render no native checkbox controls', async () => {
  const files = await collectRuntimeEnabledFrontendFiles(
    (name) => /\.(?:[cm]?[jt]sx?|css|html)$/.test(name) && !/\.(test|spec)\./.test(name) && !/\.d\.ts$/.test(name),
  )
  const manifest = JSON.parse(await readFile(appManifestUrl, 'utf8'))
  const collectedPaths = new Set(files.map(repoPath))
  const missingEntryFiles = manifest.apps
    .filter((app) => app.runtimeEnabled && app.frontend)
    .map((app) => `${app.frontend.workspace}/index.html`)
    .filter((path) => !collectedPaths.has(path))
  const violations = []

  assert.deepEqual(missingEntryFiles, [], 'The native-checkbox guard must scan every runtime frontend index.html entrypoint')

  for (const fileUrl of files) {
    const source = await readFile(fileUrl, 'utf8')
    const path = repoPath(fileUrl)

    if (/\.(?:[cm]?[jt]sx?|html)$/.test(fileUrl.pathname)) {
      for (const tag of collectJsxOpeningTags(source, 'input')) {
        const hasCheckboxLiteralType = /\btype\s*=\s*(?:["']checkbox["']|\{\s*["']checkbox["']\s*\})/i.test(tag.source)
        const hasCheckboxInStaticExpression = /\btype\s*=\s*\{[^}]*["']checkbox["'][^}]*\}/i.test(tag.source)
        if (hasCheckboxLiteralType || hasCheckboxInStaticExpression) {
          violations.push(`${path}:${tag.line} renders <input type="checkbox">`)
        }
      }

      for (const match of source.matchAll(/(?:\bReact\.)?\bcreateElement\s*\(\s*["']input["']\s*,\s*\{[^}]*\btype\s*:\s*["']checkbox["']/gi)) {
        violations.push(`${path}:${lineNumberAt(source, match.index)} creates an input checkbox imperatively`)
      }

      for (const match of source.matchAll(/\b([A-Za-z_$][\w$]*)\s*=\s*document\.createElement\s*\(\s*["']input["']\s*\)/g)) {
        const [statement, variableName] = match
        const remainder = source.slice(match.index + statement.length)
        const assignment = new RegExp(`\\b${escapeRegExp(variableName)}\\.type\\s*=\\s*["']checkbox["']`, 'i').exec(remainder)
        const attribute = new RegExp(`\\b${escapeRegExp(variableName)}\\.setAttribute\\s*\\(\\s*["']type["']\\s*,\\s*["']checkbox["']`, 'i').exec(remainder)
        if (assignment) violations.push(`${path}:${lineNumberAt(source, match.index + statement.length + assignment.index)} assigns checkbox to a document-created input`)
        if (attribute) violations.push(`${path}:${lineNumberAt(source, match.index + statement.length + attribute.index)} sets checkbox on a document-created input`)
      }

      for (const match of source.matchAll(/\bdocument\.createElement\s*\(\s*["']input["']\s*\)\s*\.\s*type\s*=\s*["']checkbox["']/gi)) {
        violations.push(`${path}:${lineNumberAt(source, match.index)} assigns checkbox to a document-created input`)
      }

      for (const match of source.matchAll(/\bdocument\.createElement\s*\(\s*["']input["']\s*\)\s*\.\s*setAttribute\s*\(\s*["']type["']\s*,\s*["']checkbox["']/gi)) {
        violations.push(`${path}:${lineNumberAt(source, match.index)} sets checkbox on a document-created input`)
      }
    }

    if (fileUrl.pathname.endsWith('.css')) {
      for (const rule of collectCssRules(source)) {
        if (/\binput\s*\[\s*type\s*=\s*(?:["']?checkbox["']?)\s*\]/i.test(rule.selector)) {
          violations.push(`${path}:${rule.line} styles input[type="checkbox"]`)
        }
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `All checkbox-style controls must use @trada/ui/checkbox Checkbox or CheckboxField, and switches must use Switch or SwitchField; runtime frontend source may not render or style native input checkboxes:${formatList(violations)}`,
  )
})

test('app choice-control styles target shared triggers instead of retired select elements', async () => {
  const files = await collectAppSrcFiles((name) => name.endsWith('.css'))
  const retiredTypeSelectors = []

  for (const fileUrl of files) {
    const source = await readFile(fileUrl, 'utf8')
    const path = repoPath(fileUrl)
    retiredTypeSelectors.push(
      ...collectCssRules(source).flatMap((rule) =>
        splitSelectorList(rule.selector)
          .filter((selector) => /(^|[\s>+~,])select(?=$|[\s.:#\[])/.test(selector))
          .map((selector) => `${path}:${rule.line} ${selector}`),
      ),
    )
  }

  assert.deepEqual(
    retiredTypeSelectors,
    [],
    `App CSS must style SelectField through .choice-select/.choice-select-trigger after native select retirement:${formatList(retiredTypeSelectors)}`,
  )
})

test('app Page descriptions and eyebrows are only used with visible titles', async () => {
  const files = await collectAppSrcFiles((name) => /\.tsx$/.test(name) && !/\.(test|spec)\.tsx$/.test(name))
  const violations = []

  for (const fileUrl of files) {
    const source = await readFile(fileUrl, 'utf8')

    // This pragmatic scan checks literal <Page ...> opening tags in non-test app TSX.
    // It intentionally does not expand prop spreads or aliases; production pages are
    // expected to use the shared Page name directly so guard failures stay low-noise.
    for (const tag of collectJsxOpeningTags(source, 'Page')) {
      const hasDeadDescription = hasJsxProp(tag.source, 'description')
      const hasDeadEyebrow = hasJsxProp(tag.source, 'eyebrow')
      if (!hasDeadDescription && !hasDeadEyebrow) continue
      if (hasJsxProp(tag.source, 'showTitle')) continue

      const props = [
        hasDeadDescription ? 'description' : null,
        hasDeadEyebrow ? 'eyebrow' : null,
      ].filter(Boolean)
      violations.push(`${repoPath(fileUrl)}:${tag.line} <Page> passes ${props.join(' + ')} without showTitle`)
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Page description/eyebrow is only meaningful when showTitle makes the page header visible:${formatList(violations)}`,
  )
})

test('apps do not define a local Page component that shadows @trada/ui/surfaces', async () => {
  const files = await collectFiles(
    appSourceRoot,
    (name) => /\.(ts|tsx)$/.test(name) && !/\.(test|spec)\./.test(name) && !/\.d\.ts$/.test(name),
  )
  const pageDefinitionPatterns = [
    /\bexport\s+(?:default\s+)?function\s+Page\s*\(/,
    /(?<![\w$])function\s+Page\s*\(/,
    /\b(?:export\s+)?const\s+Page\b\s*(?::[^=]+)?=/,
  ]
  const violations = []

  for (const fileUrl of files) {
    const source = await readFile(fileUrl, 'utf8')
    if (pageDefinitionPatterns.some((pattern) => pattern.test(source))) {
      violations.push(repoPath(fileUrl))
    }
  }

  assert.deepEqual(
    violations,
    [],
    `App source must import/re-export shared Page instead of defining a local Page component:${formatList(violations)}`,
  )
})

test('retired local outside-heading classes do not reappear in app source', async () => {
  const files = await collectAppSrcFiles(
    (name) => /\.css$/.test(name) || (/\.tsx$/.test(name) && !/\.(test|spec)\.tsx$/.test(name)),
  )
  const violations = []

  for (const fileUrl of files) {
    const source = await readFile(fileUrl, 'utf8')
    for (const className of retiredOutsideHeadingClasses) {
      if (source.includes(className)) {
        violations.push(`${repoPath(fileUrl)} contains ${className}`)
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Migrated local outside-heading classes must stay retired; use shared Section or semantic fieldset instead:${formatList(violations)}`,
  )
})

test('shared shell selectors stay owned by @trada/ui/styles/shell.css', async () => {
  const sharedSource = await readFile(sharedShellCssUrl, 'utf8')
  const sharedDefinitions = collectTopLevelSelectorDefinitions(sharedSource, shellSelectors)
  const missingSharedSelectors = shellSelectors.filter(
    (selector) => !sharedDefinitions.some((definition) => definition.selector === selector),
  )

  assert.deepEqual(
    missingSharedSelectors,
    [],
    `Shared shell.css must define the consolidated shell selectors:${formatList(missingSharedSelectors)}`,
  )

  const cssFiles = await collectFiles(appSourceRoot, (name) => /\.css$/.test(name))
  const seenAllowedDefinitions = new Map()
  const violations = []

  for (const fileUrl of cssFiles) {
    const source = await readFile(fileUrl, 'utf8')
    for (const definition of collectTopLevelSelectorDefinitions(source, shellSelectors)) {
      const path = repoPath(fileUrl)
      const key = `${path}:${definition.selector}`
      const allowedCount = allowedExistingShellSelectorDefinitions.get(key) ?? 0
      const seenCount = (seenAllowedDefinitions.get(key) ?? 0) + 1
      seenAllowedDefinitions.set(key, seenCount)
      if (seenCount <= allowedCount) continue
      violations.push(`${path}:${definition.line} ${definition.selector}`)
    }
  }

  assert.deepEqual(
    violations,
    [],
    `App CSS must not add top-level definitions for shell selectors owned by shared shell.css:${formatList(violations)}`,
  )
})

test('migrated simple dialog root classes are only applied to shared Modal', async () => {
  const files = await collectFiles(
    appSourceRoot,
    (name) => /\.tsx$/.test(name) && !/\.(test|spec)\./.test(name),
  )
  const classAttributePattern = /<([A-Za-z][\w.]*)\b[^<>]*\bclassName=\{?["'`]([^"'`}]*)["'`]\}?/g
  const forbiddenClasses = new Set(migratedDialogRootClasses)
  const violations = []

  for (const fileUrl of files) {
    const source = await readFile(fileUrl, 'utf8')
    for (const match of source.matchAll(classAttributePattern)) {
      const [, tagName, className] = match
      const classes = className.split(/\s+/).filter(Boolean)
      const matchedClass = classes.find((classNamePart) => forbiddenClasses.has(classNamePart))
      if (!matchedClass || tagName === 'Modal') continue
      violations.push(`${repoPath(fileUrl)} uses ${matchedClass} on <${tagName}>`)
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Migrated simple dialog root classes must stay on shared Modal instances only:${formatList(violations)}`,
  )
})

test('app upload flows use shared FileInput instead of native file controls', async () => {
  const files = await collectAppSrcFiles(
    (name) => /\.(tsx|jsx)$/.test(name) && !/\.(test|spec)\./.test(name),
  )
  const violations = []

  for (const fileUrl of files) {
    const source = await readFile(fileUrl, 'utf8')
    for (const tag of collectJsxOpeningTags(source, 'input')) {
      if (/\btype\s*=\s*["']file["']/.test(tag.source)) {
        violations.push(`${repoPath(fileUrl)}:${tag.line}`)
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `App source must use @trada/ui/form FileInput; native file inputs belong only in the shared component:${formatList(violations)}`,
  )
})

const foundationCssUrl = new URL('../src/styles/foundation.css', import.meta.url)
test('business date, month and radio controls use shared components', async () => {
  const files = await collectAppSrcFiles((name) => /\.(tsx|jsx)$/.test(name) && !/\.(test|spec)\./.test(name))
  const violations = []
  for (const fileUrl of files) {
    const source = await readFile(fileUrl, 'utf8')
    for (const tag of collectJsxOpeningTags(source, 'input')) {
      if (/\btype\s*=\s*["'](?:date|month|radio)["']/.test(tag.source)) violations.push(`${repoPath(fileUrl)}:${tag.line}`)
    }
  }
  assert.deepEqual(violations, [], `Use shared Field / RadioGroup:${formatList(violations)}`)
})
const componentsCssUrl = new URL('../src/styles/components.css', import.meta.url)

function readTokenValue(css, name) {
  const match = css.match(new RegExp(`${escapeRegExp(name)}\\s*:\\s*(\\d+)`))
  return match ? Number(match[1]) : null
}

function readSelectorDeclarationValue(css, selector, property) {
  const rulePattern = new RegExp(`${escapeRegExp(selector)}\\s*\\{([^}]*)\\}`, 'g')
  const declarationPattern = new RegExp(`(?:^|;)\\s*${escapeRegExp(property)}\\s*:\\s*([^;]+)`)

  for (const match of stripCssComments(css).matchAll(rulePattern)) {
    const declaration = match[1].match(declarationPattern)
    if (declaration) return declaration[1].trim()
  }

  return null
}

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
  const components = await readFile(componentsCssUrl, 'utf8')
  const shell = await readFile(sharedShellCssUrl, 'utf8')

  const popover = readTokenValue(foundation, '--trada-z-popover')
  const modal = readTokenValue(foundation, '--trada-z-modal')
  const mobileHeader = readTokenValue(foundation, '--trada-z-mobile-header')
  assert.ok(popover, 'foundation.css must define --trada-z-popover')
  assert.ok(modal, 'foundation.css must define --trada-z-modal')
  assert.ok(mobileHeader, 'foundation.css must define --trada-z-mobile-header')

  // .modal-backdrop must consume the modal token (not a hardcoded z-index).
  assert.match(
    components,
    /\.modal-backdrop\s*\{[^}]*z-index:\s*var\(--trada-z-modal\)/s,
    '.modal-backdrop must use var(--trada-z-modal)',
  )

  const mobileHeaderValue = readSelectorDeclarationValue(shell, '.mobile-header', 'z-index')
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
  const components = await readFile(componentsCssUrl, 'utf8')

  const popover = readTokenValue(foundation, '--trada-z-popover')
  const sessionGate = readTokenValue(foundation, '--trada-z-session-gate')
  assert.ok(popover, 'foundation.css must define --trada-z-popover')
  assert.ok(sessionGate, 'foundation.css must define --trada-z-session-gate')
  assert.ok(
    sessionGate > popover,
    `expired-session gate z (${sessionGate}) must be > every normal popover (${popover})`,
  )
  assert.ok(sessionGate <= 2147483647, 'expired-session gate must stay within the maximum portable z-index')
  assert.match(
    components,
    /\.session-expired-backdrop\s*\{[^}]*z-index:\s*var\(--trada-z-session-gate\)/s,
    '.session-expired-backdrop must use var(--trada-z-session-gate)',
  )
})

test('shared expired-session dialog uses compact responsive sizing', async () => {
  const components = await readFile(componentsCssUrl, 'utf8')

  assert.match(
    components,
    /\.session-expired-modal\s*\{[^}]*width:\s*min\(420px,\s*100%\)/s,
    'SessionExpiredDialog must not inherit the generic 880px modal width',
  )
  assert.match(
    components,
    /\.session-expired-modal \.form-actions\s*\{[^}]*justify-content:\s*center/s,
    'SessionExpiredDialog actions should stay centered at compact widths',
  )
})

test('modal form stacks and grids use a 16px body gap, including nested compact stacks', async () => {
  const components = await readFile(componentsCssUrl, 'utf8')
  assert.match(
    components,
    /\.modal-panel\s*\{[^}]*--modal-body-gap:\s*16px/s,
    'Modal panels must define --modal-body-gap: 16px',
  )
  assert.match(
    components,
    /\.modal-panel \.stack,\s*\.modal-panel \.stack\.stack--compact\s*\{[^}]*gap:\s*var\(--modal-body-gap\)/s,
    'Every stack inside a Modal, including compact, must use --modal-body-gap rather than --panel-gap',
  )
  assert.match(
    components,
    /\.modal-panel \.form-grid\s*\{[^}]*align-items:\s*start[^}]*gap:\s*var\(--modal-body-gap\)/s,
    'Modal FormGrid must start-align and use --modal-body-gap',
  )
  assert.match(
    components,
    /\.modal-panel__viewport > \.modal-actions\s*\{[^}]*margin-top:\s*var\(--modal-body-gap\)/s,
    'ModalActions must sit at least --modal-body-gap below fields',
  )
  assert.match(
    components,
    /\.text-action\s*\{[^}]*white-space:\s*nowrap/s,
    'Row TextAction labels must stay on one line',
  )
})

test('Folio consumes shared sync status and does not fork a second freshness pill', async () => {
  const folioApp = await readFile(new URL('folio/src/App.tsx', appSourceRoot), 'utf8')
  const folioTable = await readFile(new URL('folio/src/FolioCatalogTable.tsx', appSourceRoot), 'utf8')
  assert.match(folioApp, /from ['"]@trada\/ui\/syncStatus['"]/)
  assert.match(folioApp, /detailsSuspended/)
  assert.doesNotMatch(folioApp, /FolioSyncStatus|folio-sync-/)
  assert.doesNotMatch(folioApp, /<Stack compact/)
  assert.doesNotMatch(folioTable, /<(?:Button|TextAction)\b[^>]*>\s*查看\s*</)
})

test('operational tables do not use labeled wrapping 查看 buttons', async () => {
  const files = await collectAppSrcFiles((name) => /\.(tsx|jsx)$/.test(name))
  const violations = []
  const labeledView = /<(?:Button|TextAction)\b[^>]*>\s*查看\s*</g
  for (const fileUrl of files) {
    const source = await readFile(fileUrl, 'utf8')
    const path = repoPath(fileUrl)
    for (const match of source.matchAll(labeledView)) {
      violations.push(`${path}: ${match[0].replace(/\s+/g, ' ')}`)
    }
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
    for (const tag of collectJsxOpeningTags(source, 'textarea')) violations.push(`${repoPath(fileUrl)}:${tag.line}`)
  }
  assert.deepEqual(violations, [], `Use TextAreaField or TextAreaControl for editable native textareas:${formatList(violations)}`)
})
