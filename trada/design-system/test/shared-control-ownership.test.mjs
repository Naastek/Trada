import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'
import { collectCssRules, readCssBundle, splitSelectorList } from './css-test-utils.mjs'

const repoRoot = new URL('../../../', import.meta.url)
const manifest = JSON.parse(await readFile(new URL('trada/foundation/shared/src/app-manifest.json', repoRoot), 'utf8'))
const legacyOverrides = JSON.parse(await readFile(new URL('./fixtures/shared-choice-legacy-overrides.json', import.meta.url), 'utf8'))
const sharedChoiceClass = /\.choice-select-(?:trigger|menu(?:__[\w-]+)?|option|check-option|popover)(?:--[\w-]+)?(?![\w-])/
const visualProperty = /^(?:all|(?:-webkit-)?appearance|cursor|color|background(?:-[\w-]+)?|border(?:-[\w-]+)?|outline(?:-[\w-]+)?|box-shadow|font(?:-[\w-]+)?|line-height|letter-spacing|text-(?:align|decoration(?:-[\w-]+)?|transform|shadow)|white-space|opacity|(?:min-|max-)?height|(?:min-|max-)?block-size|padding(?:-[\w-]+)?)$/i

function visualOverrides(css, file = 'fixture.css') {
  return collectCssRules(css).flatMap((rule) => {
    if (!splitSelectorList(rule.selector).some((selector) => sharedChoiceClass.test(selector))) return []
    // Descendant &:hover and nested @media declarations retain the parent's
    // protected selector, even when their own selector has no choice class.
    const declarations = [...rule.body.matchAll(/(?:^|[;{}\n])\s*([\w-]+)\s*:\s*([^;{}]+)(?=[;}\n]|$)/g)]
      .filter((match) => visualProperty.test(match[1]))
      .map((match) => `${match[1].toLowerCase()}: ${match[2].trim()}`).sort()
    return declarations.length ? [{ file, selector: rule.selector, atRules: rule.atRules, declarations }] : []
  })
}

function fingerprint({ file, selector, atRules, declarations }) {
  return JSON.stringify({ file, selector, atRules, declarations })
}

async function cssFiles(directory) {
  return (await Promise.all((await readdir(directory, { withFileTypes: true })).map((entry) => {
    const url = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory)
    return entry.isDirectory() ? cssFiles(url) : entry.name.endsWith('.css') ? [url] : []
  }))).flat()
}

test('choice ownership catches new scoped, grouped, descendant and nested visual overrides', () => {
  for (const css of [
    '.workbench .choice-select-trigger { min-height: 28px; }',
    '#filters > .choice-select-trigger:hover { border-color: red; }',
    '.business-input, .dialog .choice-select-trigger { padding: 3px; }',
    '@media (max-width: 720px) { .mobile .choice-select-menu__mode-button { font-size: 10px; } }',
    '.choice-select-option--selected > span { color: red; }',
    '.scope { .choice-select-trigger { background: red; } }',
    '.choice-select-trigger { &:hover { box-shadow: none; } }',
    '.choice-select-menu { @media (pointer: coarse) { & { height: 24px; } } }',
    '.choice-select-popover .table-filter-option--selected { color: red; }',
    '.choice-select-check-option:focus-visible { outline: 0; }',
    '.choice-select-trigger { all: unset; }',
    '.choice-select-trigger:disabled { cursor: pointer; }',
  ]) assert.ok(visualOverrides(css).length > 0, `missed override: ${css}`)
})

test('choice ownership preserves layout and unrelated business class names', () => {
  assert.deepEqual(visualOverrides(`
    .toolbar .choice-select-trigger { width: 100%; min-width: 0; max-width: 220px; flex: 1; grid-column: 2; position: relative; overflow: hidden; }
    .choice-select-menu { display: grid; gap: 6px; }
    .choice-select-trigger-summary { color: red; padding: 4px; }
    .business-table-filter-option { height: 24px; }
  `), [])
})

test('equivalent declarations continue to be owned by the shared choice implementation', () => {
  const css = readCssBundle(new URL('../src/styles/foundation.css', import.meta.url))
  const rules = collectCssRules(css)
  const body = (selector) => rules.find((rule) => rule.selector === selector)?.body ?? ''
  const trigger = body('.choice-select-trigger')
  assert.match(trigger, /color:\s*var\(--color-text\)/)
  assert.match(trigger, /border-radius:\s*var\(--radius-sm\)/)
  assert.match(trigger, /font-size:\s*12px/)
  assert.match(css, /--radius-sm:\s*6px/)
  assert.match(body('.choice-select-menu__mode-button'), /min-height:\s*30px/)
  assert.match(body('.choice-select-check-option.trada-checkbox--with-content'), /font-weight:\s*650/)
})

test('every runtime App keeps only the exact frozen legacy choice visual overrides', async () => {
  const actual = []
  for (const app of manifest.apps.filter((app) => app.runtimeEnabled && app.frontend)) {
    for (const root of app.frontend.sourceRoots) {
      for (const url of await cssFiles(new URL(`${app.frontend.workspace}/${root}/`, repoRoot))) {
        actual.push(...visualOverrides(await readFile(url, 'utf8'), url.pathname.replace(repoRoot.pathname, '')))
      }
    }
  }
  // Frozen debt includes unchanged mixed-selector rules deferred to avoid
  // duplicating unrelated declarations in historical large stylesheets. These
  // are not new styling permissions. A new rule,
  // changed value/property/media scope, duplicate rule or stale exception fails.
  for (const exception of legacyOverrides) {
    assert.ok(manifest.apps.some((app) => app.runtimeEnabled && app.key === exception.owner))
    assert.ok(exception.reason.length > 30 && exception.exitCondition.length > 30)
  }
  const expected = legacyOverrides.map(fingerprint).sort()
  const observed = actual.map(fingerprint).sort()
  const additions = observed.filter((entry) => !expected.includes(entry))
  const removals = expected.filter((entry) => !observed.includes(entry))
  assert.equal(additions.length + removals.length, 0, `Unreviewed choice visual change:\n${additions.map((entry) => `+ ${entry}`).join('\n')}\n${removals.map((entry) => `- ${entry}`).join('\n')}`)
  assert.equal(observed.length, expected.length, 'duplicate exceptions/rules cannot expand the visual debt budget')
})
