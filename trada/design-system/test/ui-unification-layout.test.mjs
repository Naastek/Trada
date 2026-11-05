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
  const components = await readCssBundle(componentsCssUrl)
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
  assert.match(
    components,
    /\.session-expired-backdrop\s*\{[^}]*z-index:\s*var\(--trada-z-session-gate\)/s,
    '.session-expired-backdrop must use var(--trada-z-session-gate)',
  )
})

test('shared expired-session dialog uses compact responsive sizing', async () => {
  const components = await readCssBundle(componentsCssUrl)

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
  const components = await readCssBundle(componentsCssUrl)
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
