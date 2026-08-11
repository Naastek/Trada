import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const source = readFileSync(new URL('../src/form.tsx', import.meta.url), 'utf8')
const foundationCss = readFileSync(new URL('../src/styles/foundation.css', import.meta.url), 'utf8')
const componentCss = readFileSync(new URL('../src/styles/components.css', import.meta.url), 'utf8')

function cssRule(css, selector) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return css.match(new RegExp(`${escapedSelector}\\s*\\{(?<body>[^}]+)\\}`))?.groups?.body ?? ''
}

test('@trada/ui/form is exported and exposes the shared primitive set', () => {
  assert.deepEqual(packageJson.exports?.['./form'], {
    types: './src/form.tsx',
    default: './src/form.tsx',
  })

  for (const symbol of [
    'FieldFrame',
    'DisplayField',
    'SearchField',
    'CheckboxField',
    'DateInput',
    'Field',
    'SelectField',
    'TextAreaField',
    'FileInput',
    'FormGrid',
    'FilterGrid',
    'FormActions',
    'FormSummary',
  ]) {
    assert.match(source, new RegExp(`export function ${symbol}\\b`), `missing export: ${symbol}`)
  }
  assert.match(source, /export type FieldHighlight = false \| 'required' \| 'optional'/)
})

test('ordinary search and checkbox seams are adopted without absorbing authorization or selection controls', () => {
  const sourceFor = (path) => readFileSync(new URL(`../../../apps/${path}`, import.meta.url), 'utf8')
  const platformIdentityManager = sourceFor('platform/src/routes/IdManager.tsx')
  const sealApp = sourceFor('seal/src/App.tsx')
  const customerCenter = sourceFor('stoka/src/pages/config/CustomerCenterPage.tsx')
  const shipmentPage = sourceFor('stoka/src/pages/entry/ShipmentPage.tsx')
  const fullMatrix = sourceFor('stoka/src/pages/workbench/FullMatrixPage.tsx')
  const formdeskApp = sourceFor('formdesk/src/App.tsx')
  const expensesRules = sourceFor('expenses/src/components/RuleWorkspace.tsx')

  for (const [name, appSource] of [
    ['PassAuth account search', platformIdentityManager],
    ['Seal draft/archive search', sealApp],
    ['Stoka customer search', customerCenter],
    ['Stoka shipment search', shipmentPage],
  ]) {
    assert.match(appSource, /<SearchField\b/, `${name} must use the shared search seam`)
  }
  assert.match(sealApp, /<CheckboxField\b/, 'Seal connection enabled is an ordinary boolean presentation')
  assert.match(formdeskApp, /<CheckboxField\b/, 'FormDesk ordinary booleans use the shared checkbox')
  assert.match(expensesRules, /<CheckboxField\b/, 'Expenses rule explanation toggle uses the shared checkbox')

  // Explicit exclusions: authorization, table selection/bulk selection, and
  // switch controls retain their local semantics.
  const accountTable = sourceFor('platform/src/components/AccountTable.tsx')
  const tableSystem = sourceFor('stoka/src/components/TableSystem.tsx')
  const systemSettings = sourceFor('stoka/src/pages/system/SystemSettingsPage.tsx')
  const stokaRedesignCss = sourceFor('stoka/src/styles/trada-redesign.css')
  assert.match(accountTable, /type="checkbox"/)
  assert.doesNotMatch(accountTable, /CheckboxField/)
  assert.match(tableSystem, /type="checkbox"/)
  assert.doesNotMatch(tableSystem, /CheckboxField/)
  assert.match(systemSettings, /setting-switch__input/)
  assert.doesNotMatch(systemSettings, /CheckboxField/)
  assert.match(fullMatrix, /<label className="full-matrix-toggle">[\s\S]*?<input type="checkbox"/)
  assert.doesNotMatch(fullMatrix, /CheckboxField/)
  const fullMatrixSwitchRule = cssRule(stokaRedesignCss, '#full-matrix-filters-panel .full-matrix-toggle input')
  assert.match(fullMatrixSwitchRule, /width:\s*46px/)
  assert.match(fullMatrixSwitchRule, /height:\s*26px/)
  assert.match(fullMatrixSwitchRule, /appearance:\s*none/)

  assert.match(source, /ordinary two-state checkbox/)
  assert.match(source, /authorization,\n \* row\/bulk selection, tri-state, and switch-like controls/)

  const searchFocusRule = cssRule(componentCss, '.trada-search-field:focus-within')
  assert.match(searchFocusRule, /border-color:\s*var\(--color-brand\)/)
  assert.match(searchFocusRule, /box-shadow:\s*0 0 0 3px color-mix\(in srgb, var\(--color-brand\) 16%, transparent\)/)
  const searchDisabledRule = cssRule(componentCss, '.trada-search-field--disabled')
  assert.match(searchDisabledRule, /cursor:\s*not-allowed/)
  assert.match(searchDisabledRule, /opacity:\s*0\.55/)
  const checkboxFocusRule = cssRule(componentCss, '.checkbox-field__input:focus-visible')
  assert.match(checkboxFocusRule, /outline:\s*2px solid var\(--color-brand\)/)
  assert.match(checkboxFocusRule, /outline-offset:\s*2px/)
  const checkboxDisabledRule = cssRule(componentCss, '.checkbox-field--disabled')
  assert.match(checkboxDisabledRule, /cursor:\s*not-allowed/)
  assert.match(checkboxDisabledRule, /opacity:\s*0\.55/)
})

test('FieldFrame owns the .field wrapper + missing/optional state classes', () => {
  assert.match(source, /'field'/)
  assert.match(source, /field--missing/)
  assert.match(source, /field--optional/)
  // Historical DOM preserved: label.field > span(label) > control
  assert.match(source, /<label className=\{fieldStateClassName/)
})

test('DisplayField expresses derived or preselected values without impersonating an input', () => {
  const block = source.slice(source.indexOf('export function DisplayField'), source.indexOf('/**\n * A compact, controlled native search input'))
  assert.match(block, /label: ReactNode/)
  assert.match(block, /value\?: ReactNode/)
  assert.match(block, /emptyText = '—'/)
  assert.match(block, /<output aria-labelledby=\{labelId\} className="display-field__value">/)
  assert.match(block, /value === undefined \|\| value === null \|\| value === '' \? emptyText : value/)
  assert.doesNotMatch(block, /<input|<textarea|<select|onChange|readOnly/)
  assert.doesNotMatch(block, /\bdisabled\??\s*:/)

  const displayRule = cssRule(foundationCss, '.display-field__value')
  assert.match(displayRule, /min-height:\s*36px/)
  assert.match(displayRule, /background:\s*var\(--color-surface-subtle\)/)
  assert.match(displayRule, /overflow-wrap:\s*anywhere/)
  assert.match(displayRule, /white-space:\s*pre-wrap/)
  assert.doesNotMatch(displayRule, /:disabled|opacity:\s*0\./)
})

test('SelectField renders the shared ChoiceSelect popover instead of a native select', () => {
  assert.match(source, /export function SelectField[\s\S]*?ChoiceSelectField/)
  const selectBlock = source.slice(source.indexOf('export function SelectField'), source.indexOf('export function TextAreaField'))
  assert.doesNotMatch(selectBlock, /<select/)
})

test('ChoiceSelect owns shared option styling and supports long ordered form choices', () => {
  const choiceSource = readFileSync(new URL('../src/choiceSelect.tsx', import.meta.url), 'utf8')
  assert.match(choiceSource, /sortOptions\?: boolean/)
  assert.match(choiceSource, /wrapOptionLabels\?: boolean/)
  assert.match(choiceSource, /choice-select-option/)
  assert.match(choiceSource, /choice-select-menu--wrap-labels/)
  assert.match(foundationCss, /\.choice-select-option\s*\{/)
  assert.match(foundationCss, /\.choice-select-menu--wrap-labels \.choice-select-option\s*\{/)
  assert.match(foundationCss, /\.choice-select--wrap-labels \.choice-select-trigger span,/)
})

test('ChoiceSelect exposes an accessible in-menu create action', () => {
  const choiceSource = readFileSync(new URL('../src/choiceSelect.tsx', import.meta.url), 'utf8')
  assert.match(choiceSource, /export type ChoiceSelectCreateAction/)
  assert.match(choiceSource, /choice-select-menu__create-button/)
  assert.match(choiceSource, /<Plus aria-hidden="true" size=\{14\} \/>/)
  assert.match(foundationCss, /\.choice-select-menu__create-button\s*\{/)
  assert.match(foundationCss, /\.choice-select-menu__create-button:disabled\s*\{/)
})

test('inputs support readOnly + invalid + native passthrough props', () => {
  // DateInput honors readOnly (so migrated read-only date fields stay read-only)
  // but renders an app-owned text trigger + calendar popover, not the browser date picker.
  assert.match(source, /export function DateInput[\s\S]*?readOnly/)
  const dateInputBlock = source.slice(source.indexOf('export function DateInput'), source.indexOf('export function Field({'))
  assert.match(dateInputBlock, /ariaInvalid\?: boolean/)
  assert.match(dateInputBlock, /aria-invalid=\{ariaInvalid \|\| undefined\}/)
  assert.match(dateInputBlock, /type="text"/)
  assert.doesNotMatch(dateInputBlock, /type="date"/)
  assert.match(dateInputBlock, /date-input-popover/)
  // Field exposes the native passthrough surface required for safe migrations
  for (const prop of ['readOnly', 'name', 'id', 'autoComplete', 'maxLength', 'inputMode', 'highlight']) {
    assert.match(source, new RegExp(`\\b${prop}\\b`), `Field should support ${prop}`)
  }
  // invalid state is expressed via aria-invalid on the control, driven by highlight
  assert.match(source, /aria-invalid=\{isRequiredHighlight \|\| undefined\}/)
  const fieldDateBranch = source.match(/\{type === 'date' \? \(\s*<DateInput[\s\S]*?\/>\s*\) : \(/)?.[0] ?? ''
  assert.match(fieldDateBranch, /ariaInvalid=\{isRequiredHighlight\}/)
})

test('DateInput measures its popover before paint to avoid visible position jumps', () => {
  const dateInputBlock = source.slice(source.indexOf('export function DateInput'), source.indexOf('export function Field({'))
  assert.match(source, /useLayoutEffect/)
  assert.match(dateInputBlock, /if \(open\) \{[\s\S]*?updatePopoverPosition\(\)[\s\S]*?return[\s\S]*?\}/)
  assert.match(dateInputBlock, /setPopoverPosition\(null\)[\s\S]*?setOpen\(true\)/)
  assert.match(dateInputBlock, /useLayoutEffect\(\(\) => \{[\s\S]*?updatePopoverPosition\(\)/)
})

test('FileInput owns click, keyboard, drag, and paste while hiding native browser chrome', () => {
  const block = source.slice(source.indexOf('export function FileInput'), source.indexOf('type FormGridVariant'))
  assert.match(block, /type="file"/)
  assert.match(block, /className="sr-only file-input-native"/)
  assert.match(block, /file-input-control/)
  assert.match(block, /role="button"/)
  assert.match(block, /onDrop=\{handleDrop\}/)
  assert.match(block, /onPaste=\{handlePaste\}/)
  assert.match(block, /event\.key !== 'Enter' && event\.key !== ' '/)
  assert.match(block, /instruction = '选择、拖拽或粘贴文件'/)
  assert.match(block, /description\?: ReactNode/)
  assert.match(block, /formats\?: readonly string\[\]/)
  assert.match(block, /description \? <small className="file-input-description" id=\{descriptionId\}>\{description\}<\/small> : null/)
  assert.match(block, /visibleFormats\.map\(\(format\) => <b className="file-input-format" key=\{format\}>\{format\}<\/b>\)/)
  assert.match(block, /multiple=\{multiple\}/)
  assert.match(block, /selectedText \? <span aria-live="polite" className="file-input-name" id=\{statusId\}>/)
  assert.doesNotMatch(block, /selectedText \|\| placeholder\}\s*<\/span>/)
  assert.match(block, /onClick=\{\(event\) => event\.stopPropagation\(\)\}/)
  assert.match(block, /localError \? <span className="field-error" role="alert">/)
  assert.match(block, /aria-describedby=\{\[description \? descriptionId : '', visibleFormats\.length \? formatsId : '', statusId\]\.filter\(Boolean\)\.join\(' '\)\}/)
  assert.match(block, /namePastedFile/)
  assert.match(block, /粘贴的\$\{noun\}/)

  const hiddenRule = foundationCss.match(/\.file-input-native\s*\{(?<body>[\s\S]*?)\}/)?.groups?.body ?? ''
  assert.notEqual(hiddenRule, '', 'FileInput must own a robust native-input hiding rule')
  for (const declaration of [
    ['position', 'absolute'],
    ['width', '1px'],
    ['height', '1px'],
    ['min-width', '0'],
    ['min-height', '0'],
    ['margin', '-1px'],
    ['padding', '0'],
    ['overflow', 'hidden'],
    ['clip-path', 'inset\\(50%\\)'],
    ['white-space', 'nowrap'],
    ['border', '0'],
  ]) {
    const [property, value] = declaration
    assert.match(
      hiddenRule,
      new RegExp(`(?:^|\\n)\\s*${property}\\s*:\\s*${value}\\s*!important\\s*;`),
      `${property} must resist later .field input rules`,
    )
  }
  assert.doesNotMatch(hiddenRule, /display\s*:\s*none|visibility\s*:\s*hidden/)
})

test('TextAreaField is a native textarea with blur-commit + readOnly support', () => {
  const block = source.slice(source.indexOf('export function TextAreaField'))
  assert.match(block, /<textarea/)
  assert.match(block, /onBlur=\{onBlur\}/)
  assert.match(block, /readOnly=\{readOnly\}/)
})

test('logout errors stay below hard dialogs and every app suppresses them after session expiry', () => {
  const bannerRule = componentCss.match(/\.logout-error-banner\s*\{(?<body>[\s\S]*?)\}/)?.groups?.body ?? ''
  assert.notEqual(bannerRule, '', 'shared logout error banner rule must exist')
  assert.doesNotMatch(bannerRule, /z-index\s*:\s*var\(--trada-z-popover\)/)
  assert.match(bannerRule, /z-index\s*:\s*calc\(var\(--trada-z-modal\) - 1\)/)

  for (const app of ['formdesk', 'platform', 'seal', 'stoka', 'expenses']) {
    const appSource = readFileSync(new URL(`../../../apps/${app}/src/App.tsx`, import.meta.url), 'utf8')
    assert.match(
      appSource,
      /\{logoutError && !sessionExpired \? \(/,
      `${app} must hide its retry banner while the session-expired hard gate is open`,
    )
  }
})

test('FileInput copy and filename styles do not use truncation ellipses', () => {
  const block = source.slice(source.indexOf('export function FileInput'), source.indexOf('type FormGridVariant'))
  const styleBlock = foundationCss.slice(
    foundationCss.indexOf('.file-input-control'),
    foundationCss.indexOf('.field--checkbox'),
  )

  assert.doesNotMatch(block, /\.\.\.|…/)
  assert.doesNotMatch(styleBlock, /text-overflow\s*:\s*ellipsis/)
  assert.match(styleBlock, /overflow-wrap\s*:\s*anywhere/)
  assert.match(styleBlock, /\.file-input-description\s*\{[\s\S]*?min-width:\s*0[\s\S]*?flex-basis:\s*100%[\s\S]*?font-size:\s*11px[\s\S]*?overflow-wrap:\s*anywhere[\s\S]*?text-align:\s*center/)
  assert.match(styleBlock, /\.file-input-formats\s*\{[\s\S]*?border-top:\s*1px solid var\(--color-border-subtle\)/)
  assert.match(styleBlock, /\.file-input-format\s*\{[\s\S]*?background:\s*var\(--color-surface\)[\s\S]*?font-weight:\s*800/)
})
