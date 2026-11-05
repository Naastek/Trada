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

