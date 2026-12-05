import { readCssBundle } from './css-test-utils.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { JSDOM } from 'jsdom'
import test from 'node:test'
import ts from 'typescript'

import {
  collectCssRules,
  lineNumberAt,
  splitSelectorList,
  stripCssComments,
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
function calls(node, receiver, method, arg) {
  return ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.expression.getText() === receiver && node.expression.name.text === method && node.arguments[0] && strings(node.arguments[0]).includes(arg)
}
function reactCreate(node, tag) {
  return ts.isCallExpression(node) && (node.expression.getText() === 'createElement' || node.expression.getText() === 'React.createElement') && node.arguments[0] && strings(node.arguments[0]).includes(tag)
}
function line(file, node) { return file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1 }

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

      for (const declaration of rule.body.split(';')) {
        const property = declaration.split(':', 1)[0].trim()
        if (!sharedOwnedProperties.has(property)) continue
        violations.push(`${path}:${rule.line} .choice-select-popover { ${property} }`)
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
        // Folio clears the notice's own margin here so the shared panel gap applies once.
        if ((path === 'frontend/apps/folio/src/styles.css' || path === 'frontend/integrations/folioCatalog/styles.css') &&
            rule.selector === '.trada-workspace-tabs__panel > .folio-readonly' &&
            declaration.property === 'margin-bottom') continue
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
  const violations = []
  for (const fileUrl of files) {
    walk(await readFile(fileUrl, 'utf8'), repoPath(fileUrl), node => {
      if (ts.isFunctionDeclaration(node) && ['TextField', 'SelectField'].includes(node.name?.text))
        violations.push(`${repoPath(fileUrl)} defines local function ${node.name.text}`)
    })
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

    walk(source, path, (node, file) => {
      if (opening(node, 'select')) violations.push(`${path}:${line(file, node)} renders <select>`)
      if (ts.isIdentifier(node) && node.text === 'NativeSelectField') violations.push(`${path}:${line(file, node)} references NativeSelectField`)
      if (reactCreate(node, 'select')) violations.push(`${path}:${line(file, node)} creates a select element imperatively`)
    })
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

    if (!fileUrl.pathname.endsWith('.css')) {
      const html = fileUrl.pathname.endsWith('.html') ? new JSDOM(source) : null
      if (html) {
        for (const input of html.window.document.querySelectorAll('input')) {
          if (input.getAttribute('type')?.toLowerCase() === 'checkbox') violations.push(`${path} renders <input type="checkbox">`)
        }
      }
      const scripts = html ? [...html.window.document.querySelectorAll('script:not([src])')].map(script => script.textContent) : [source]
      for (const script of scripts) {
        const created = new Set()
        walk(script, path, node => {
          if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && calls(node.initializer, 'document', 'createElement', 'input')) created.add(node.name.text)
          if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(node.left) && calls(node.right, 'document', 'createElement', 'input')) created.add(node.left.text)
        })
        walk(script, path, (node, file) => {
          const report = message => violations.push(`${path}:${line(file, node)} ${message}`)
          if (opening(node, 'input') && strings(attr(node, 'type')?.initializer).some(v => v.toLowerCase() === 'checkbox')) report('renders <input type="checkbox">')
          if (reactCreate(node, 'input') && node.arguments[1] && ts.isObjectLiteralExpression(node.arguments[1]) && node.arguments[1].properties.some(p => ts.isPropertyAssignment(p) && p.name.getText() === 'type' && strings(p.initializer).some(v => v.toLowerCase() === 'checkbox'))) report('creates an input checkbox imperatively')
          const isCreated = n => (ts.isIdentifier(n) && created.has(n.text)) || calls(n, 'document', 'createElement', 'input')
          if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left) && node.left.name.text === 'type' && isCreated(node.left.expression) && strings(node.right).some(v => v.toLowerCase() === 'checkbox')) report('assigns checkbox to a document-created input')
          if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'setAttribute' && isCreated(node.expression.expression) && strings(node.arguments[0]).some(v => v.toLowerCase() === 'type') && strings(node.arguments[1]).some(v => v.toLowerCase() === 'checkbox')) report('sets checkbox on a document-created input')
        })
      }
      html?.window.close()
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

    walk(source, repoPath(fileUrl), (node, file) => {
      if (!opening(node, 'Page')) return
      const props = ['description', 'eyebrow'].filter(name => attr(node, name))
      if (props.length && !attr(node, 'showTitle')) violations.push(`${repoPath(fileUrl)}:${line(file, node)} <Page> passes ${props.join(' + ')} without showTitle`)
    })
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
  const violations = []
  for (const fileUrl of files) {
    walk(await readFile(fileUrl, 'utf8'), repoPath(fileUrl), node => {
      if ((ts.isFunctionDeclaration(node) && node.name?.text === 'Page') || (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'Page' && node.initializer && (node.parent.flags & ts.NodeFlags.Const))) violations.push(repoPath(fileUrl))
    })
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
    const values = []
    if (fileUrl.pathname.endsWith('.css')) {
      for (const rule of collectCssRules(source)) values.push(rule.selector, rule.body)
    } else {
      walk(source, repoPath(fileUrl), node => {
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) values.push(node.text)
      })
    }
    for (const className of retiredOutsideHeadingClasses) {
      if (values.some(value => value.includes(className))) violations.push(`${repoPath(fileUrl)} contains ${className}`)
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
  const forbiddenClasses = new Set(migratedDialogRootClasses)
  const violations = []

  for (const fileUrl of files) {
    const source = await readFile(fileUrl, 'utf8')
    walk(source, repoPath(fileUrl), node => {
      if (!(ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))) return
      const tagName = node.tagName.getText()
      if (tagName === 'Modal') return
      for (const value of strings(attr(node, 'className')?.initializer)) {
        for (const className of value.split(/\s+/)) if (forbiddenClasses.has(className)) violations.push(`${repoPath(fileUrl)} uses ${className} on <${tagName}>`)
      }
    })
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
  // Shrink-only baseline for legacy hidden file pickers; new files must use FileInput (0 allowed).
  const legacyFileInputBaseline = new Map([
    ['frontend/apps/expenses/src/components/InvoiceApprovalGroupRow.tsx', 1],
    ['frontend/apps/expenses/src/components/Workbench.tsx', 1],
    ['frontend/apps/expenses/src/components/WorkbenchReviewComponents.tsx', 2],
    ['frontend/apps/pacta/src/components/ReceiptConfirmModal.tsx', 1],
  ])
  const violations = []

  for (const fileUrl of files) {
    const source = await readFile(fileUrl, 'utf8')
    const filePath = repoPath(fileUrl)
    const hits = []
    walk(source, filePath, (node, file) => {
      if (opening(node, 'input') && strings(attr(node, 'type')?.initializer).includes('file')) hits.push(`${filePath}:${line(file, node)}`)
    })
    const allowed = legacyFileInputBaseline.get(filePath) ?? 0
    if (hits.length > allowed) {
      violations.push(...hits)
    }
  }

  assert.deepEqual(
    violations,
    [],
    `App source must use @trada/ui/form FileInput; native file inputs belong only in the shared component:${formatList(violations)}`,
  )
})

test('business views never pass indicator="dot" on StatusBadge or MicroStatus (M13)', async () => {
  const files = await collectAppSrcFiles((name) => /\.(tsx|jsx)$/.test(name) && !/\.(test|spec)\./.test(name))
  const violations = []
  for (const fileUrl of files) {
    const source = await readFile(fileUrl, 'utf8')
    walk(source, repoPath(fileUrl), (node, file) => {
      if (!opening(node, 'StatusBadge') && !opening(node, 'MicroStatus')) return
      const indicator = attr(node, 'indicator')
      if (indicator && strings(indicator.initializer).includes('dot')) {
        violations.push(`${repoPath(fileUrl)}:${line(file, node)} <${node.tagName.getText(file)} indicator="dot">`)
      }
    })
  }
  assert.deepEqual(
    violations,
    [],
    `Status indicators must use crisp micro-icons (default indicator="icon"), never indicator="dot":${formatList(violations)}`,
  )
})

