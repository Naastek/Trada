import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'

const repoRoot = new URL('../../../../', import.meta.url)
const appSourceRoot = new URL('frontend/apps/', repoRoot)
const sharedShellCssUrl = new URL('../src/styles/shell.css', import.meta.url)

const shellSelectors = [
  '.brand-block',
  '.mobile-header',
  '.sidebar-footer',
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

function repoPath(fileUrl) {
  return fileUrl.pathname.replace(repoRoot.pathname, '')
}

function stripCssComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ''))
}

function countOccurrences(source, value) {
  return source.split(value).length - 1
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function lineNumberAt(source, index) {
  return source.slice(0, index).split('\n').length
}

function splitSelectorList(selectorPrelude) {
  const selectors = []
  let current = ''
  let depth = 0

  for (const character of selectorPrelude) {
    if (character === '(' || character === '[') depth += 1
    if ((character === ')' || character === ']') && depth > 0) depth -= 1

    if (character === ',' && depth === 0) {
      selectors.push(current.trim())
      current = ''
      continue
    }

    current += character
  }

  if (current.trim()) selectors.push(current.trim())
  return selectors
}

function selectorTargetsClass(selector, classSelector) {
  const className = classSelector.slice(1)
  return new RegExp(`(^|[^\\w-])\\.${escapeRegExp(className)}(?![\\w-])`).test(selector)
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

function collectCssRules(source) {
  const css = stripCssComments(source)
  const rules = []
  const stack = []
  let lastBoundary = 0

  for (let index = 0; index < css.length; index += 1) {
    const character = css[index]

    if (character === '{') {
      const rawPrelude = css.slice(lastBoundary, index)
      const prelude = rawPrelude.trim()
      const firstNonWhitespace = rawPrelude.search(/\S/)
      const preludeStart = firstNonWhitespace >= 0 ? lastBoundary + firstNonWhitespace : index

      stack.push({
        bodyStart: index + 1,
        isStyleRule: Boolean(prelude) && !prelude.startsWith('@'),
        line: lineNumberAt(css, preludeStart),
        selector: prelude,
      })
      lastBoundary = index + 1
      continue
    }

    if (character === '}') {
      const rule = stack.pop()

      if (rule?.isStyleRule) {
        rules.push({
          body: css.slice(rule.bodyStart, index),
          bodyStart: rule.bodyStart,
          line: rule.line,
          selector: rule.selector.replace(/\s+/g, ' '),
        })
      }

      lastBoundary = index + 1
    }
  }

  return rules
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
// - Shared states are covered by frontend/packages/ui/test/states.test.mjs.
// - Stoka shortage-worklist coverage is covered by frontend/apps/stoka/src/pages/analytics/ResultPage.test.tsx.
test('AppShell-adopting apps use the shared shell skeleton via slots', async () => {
  const appShellAdoptingApps = [
    'formdesk',
    'seal',
    'stoka',
    // Platform/PassAuth is excluded by docs/ui/UI_UNIFICATION_STRATEGY.md "AppShell 采用与例外登记".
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
    `Shell skeleton is owned by shared @trada/ui AppShell; apps must adopt it via nav/footer/mobile.menu slots (see UI_UNIFICATION_STRATEGY.md AppShell 采用与例外登记):${formatList(violations)}`,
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
    `App source must use @trada/ui/form Field/NativeSelectField instead of local TextField/SelectField wrapper functions; imported aliases are allowed:${formatList(violations)}`,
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

const foundationCssUrl = new URL('../src/styles/foundation.css', import.meta.url)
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
  const foundation = await readFile(foundationCssUrl, 'utf8')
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
