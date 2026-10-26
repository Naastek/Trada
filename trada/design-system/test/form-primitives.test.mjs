import { collectCssRules, readCssBundle, splitSelectorList } from './css-test-utils.mjs'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { tsImport } from 'tsx/esm/api'
import ts from 'typescript'

const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const source = readFileSync(new URL('../src/form.tsx', import.meta.url), 'utf8')
const fieldFrameSource = readFileSync(new URL('../src/fieldFeedback.tsx', import.meta.url), 'utf8')
const checkboxSource = readFileSync(new URL('../src/checkbox.tsx', import.meta.url), 'utf8')
const surfacesSource = readFileSync(new URL('../src/surfaces.tsx', import.meta.url), 'utf8')
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
const foundationCss = readCssBundle(new URL('../src/styles/foundation.css', import.meta.url))
const componentCss = readCssBundle(new URL('../src/styles/components.css', import.meta.url))
const formExports = await tsImport('../src/form.tsx', import.meta.url)

test('checked and mixed Checkbox marks keep brand contrast without recoloring their labels', () => {
  const rules = collectCssRules(componentCss)
  for (const state of ['checked', 'mixed']) {
    const selector = `.trada-checkbox--with-content.trada-checkbox--${state} .trada-checkbox__indicator`
    const rule = rules.find(rule => splitSelectorList(rule.selector).includes(selector))
    assert.ok(rule, `${state} indicator must have an explicit selected style`)
    assert.match(rule.body, /background:\s*var\(--color-brand\);/)
    assert.match(rule.body, /color:\s*var\(--color-brand-contrast\);/,
      `${state} mark must not inherit the darker label text color`)
  }
  const labelRule = rules.find(rule => splitSelectorList(rule.selector).includes('.trada-checkbox--with-content'))
  assert.match(labelRule.body, /color:\s*var\(--color-text-secondary\);/)
})

function cssRule(css, selector) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return css.match(new RegExp(`${escapedSelector}\\s*\\{(?<body>[^}]+)\\}`))?.groups?.body ?? ''
}

function allRuleBodies(css, selectorPattern) {
  const bodies = []
  const rule = new RegExp(`${selectorPattern}\\s*\\{(?<body>[^}]*)\\}`, 'g')
  for (const match of css.matchAll(rule)) bodies.push(match.groups.body)
  return bodies
}

function appCssFiles() {
  const appsRoot = new URL('../../../frontend/apps/', import.meta.url)
  const files = []
  for (const appEntry of readdirSync(appsRoot, { withFileTypes: true })) {
    if (!appEntry.isDirectory()) continue
    const stylesRoot = new URL(`${appEntry.name}/src/`, appsRoot)
    const pending = [stylesRoot]
    while (pending.length) {
      const directory = pending.pop()
      let entries
      try { entries = readdirSync(directory, { withFileTypes: true }) } catch { continue }
      for (const entry of entries) {
        const url = new URL(entry.name, directory)
        if (entry.isDirectory()) pending.push(new URL(`${entry.name}/`, directory))
        else if (entry.name.endsWith('.css')) files.push({ app: appEntry.name, path: url.pathname, css: readFileSync(url, 'utf8') })
      }
    }
  }
  return files
}

function appSource(app) {
  const root = new URL(`../../../frontend/apps/${app}/src/`, import.meta.url)
  const pending = [root]
  const sources = []
  while (pending.length) {
    const directory = pending.pop()
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const url = new URL(entry.name, directory)
      if (entry.isDirectory()) pending.push(new URL(`${entry.name}/`, directory))
      else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) sources.push(readFileSync(url, 'utf8'))
    }
  }
  return sources.join('\n')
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
    'DateInput',
    'MonthInput',
    'Field',
    'SelectField',
    'TextAreaField',
    'FileInput',
    'FormGrid',
    'FilterGrid',
    'FormActions',
    'FormSummary',
  ]) {
    assert.equal(typeof formExports[symbol], 'function', `missing public export: ${symbol}`)
  }
  assert.match(source, /export \{ CheckboxField \} from '\.\/checkbox'/)
  assert.match(source, /export type FieldHighlight = false \| 'required' \| 'optional'/)
  assert.match(packageJson.exports?.['./checkbox']?.default ?? '', /checkbox\.tsx/)
  assert.match(checkboxSource, /export function Checkbox\b/)
  assert.match(checkboxSource, /export function CheckboxField\b/)
  assert.match(checkboxSource, /export function Switch\b/)
  assert.match(checkboxSource, /export function SwitchField\b/)
})

test('HelpTip exposes a business-neutral body-ported disclosure contract', () => {
  assert.deepEqual(packageJson.exports?.['./surfaces'], {
    types: './src/surfaces.tsx',
    default: './src/surfaces.tsx',
  })
  assert.match(surfacesSource, /export function HelpTip\(\{ content, label, triggerText \}/)
  assert.match(surfacesSource, /content: ReactNode; label: string/)
  assert.match(surfacesSource, /<FloatingPopover open=\{open\} onClose=\{close\} anchorRef=\{triggerRef\} role="tooltip"/)
  assert.match(surfacesSource, /onPointerLeave=\{schedulePointerLeaveClose\}/)
  assert.match(surfacesSource, /<HelpTip content=\{titleHint\} label=\{`\$\{title\}说明`\} \/>/)
  assert.match(readme, /independent long-lived app adapters/)
  assert.match(readme, /never business data, workflow links, permissions, or help-page content/)
})

test('ordinary search and checkbox seams are adopted without absorbing business semantics', () => {
  const sourceFor = (path) => readFileSync(new URL(`../../../frontend/apps/${path}`, import.meta.url), 'utf8')
  const platformIdentityManager = sourceFor('platform/src/routes/IdManager.tsx')
  const sealApp = appSource('seal')
  const customerCenter = sourceFor('stoka/src/pages/config/CustomerCenterPage.tsx')
  const inventoryPage = sourceFor('stoka/src/pages/entry/InventoryPage.tsx')
  const transitPanel = sourceFor('stoka/src/pages/entry/TransitSchedulePanel.tsx')
  const fullMatrix = sourceFor('stoka/src/pages/workbench/FullMatrixPage.tsx')
  const formdeskApp = appSource('formdesk')
  const expensesRules = sourceFor('expenses/src/components/RuleWorkspace.tsx')
  const folioApp = appSource('folio')

  for (const [name, appSource] of [
    ['PassAuth account search', platformIdentityManager],
    ['Seal draft/archive search', sealApp],
    ['Stoka inventory search', inventoryPage],
    ['Stoka transit search', transitPanel],
    ['Folio catalog search', folioApp],
  ]) {
    assert.match(appSource, /<SearchField\b/, `${name} must use the shared search seam`)
  }
  const hasCustomerSearchInput = /<SearchField\b|<input\b[^>]*(?:type=["']search|aria-label=["'][^"']*搜索|placeholder=["'][^"']*搜索)/.test(customerCenter)
  if (hasCustomerSearchInput) {
    assert.match(customerCenter, /<SearchField\b/, 'Stoka customer filters must use the shared search seam when a search input is present')
  }
  assert.match(sealApp, /<CheckboxField\b/, 'Seal connection enabled is an ordinary boolean presentation')
  assert.match(formdeskApp, /@trada\/ui\/checkbox/, 'FormDesk uses the shared checkbox entry point')
  assert.match(formdeskApp, /<CheckboxField\b/, 'FormDesk ordinary booleans use the shared checkbox')
  assert.match(expensesRules, /<CheckboxField\b/, 'Expenses rule explanation toggle uses the shared checkbox')

  const accountTable = sourceFor('platform/src/components/AccountTable.tsx')
  const tableSystem = sourceFor('stoka/src/components/TableSystem.tsx')
  const systemSettings = sourceFor('stoka/src/pages/system/SystemSettingsPage.tsx')
  const stokaRedesignCss = sourceFor('stoka/src/styles/trada-redesign.css')
  // R1 moves editable account flags out of the six-column list into its detail sections.
  for (const path of ['platform/src/App.tsx', 'platform/src/routes/AccountDetail.tsx',
    'platform/src/routes/AccountAccessSections.tsx', 'platform/src/routes/BusinessPermissionPanel.tsx']) {
    const source = sourceFor(path)
    assert.match(source, /@trada\/ui\/checkbox/, `${path} must use the shared checkbox entry point`)
    assert.match(source, /<Checkbox\b/, `${path} must render ordinary booleans with the shared checkbox`)
    assert.doesNotMatch(source, /<input[^>]+type=["']checkbox["']/, `${path} cannot reintroduce native checkbox presentation`)
  }
  assert.doesNotMatch(accountTable, /<Checkbox\b/, 'Account list flags belong in the guarded account detail')
  assert.doesNotMatch(accountTable, /<input[^>]+type="checkbox"/)
  assert.match(tableSystem, /<Checkbox\b/)
  const booleanParameterKeys = systemSettings.match(/const BOOLEAN_PARAMETER_KEYS = new Set(?:<string>)?\(\[([\s\S]*?)\]\)/)?.[1]?.trim() ?? ''
  if (booleanParameterKeys) {
    assert.match(systemSettings, /<SwitchField\b/, 'Stoka boolean parameters must use the shared switch seam')
  }
  assert.match(fullMatrix, /<SwitchField\b/)
  assert.doesNotMatch(stokaRedesignCss, /full-matrix-toggle input/)

  assert.match(checkboxSource, /export type CheckedState = boolean \| 'mixed'/)
  assert.match(checkboxSource, /role="checkbox"/)
  assert.match(checkboxSource, /aria-checked=\{checked\}/)
  assert.match(checkboxSource, /data-trada-checkbox="true"/)
  assert.match(checkboxSource, /onCheckedChange\?\.\(checked !== true\)/)
  assert.match(checkboxSource, /<Check size=\{13\}/)
  assert.match(checkboxSource, /<Minus size=\{13\}/)
  assert.match(checkboxSource, /role="switch"/)
  assert.match(checkboxSource, /onCheckedChange\?\.\(!checked\)/)
  assert.doesNotMatch(checkboxSource, /<input[\s\S]*?type="checkbox"/)
  assert.doesNotMatch(source, /<input[\s\S]*?type="checkbox"/)

  const searchFocusRule = cssRule(componentCss, '.trada-search-field:focus-within')
  assert.match(searchFocusRule, /border-color:\s*var\(--color-brand\)/)
  assert.match(searchFocusRule, /box-shadow:\s*0 0 0 3px color-mix\(in srgb, var\(--color-brand\) 16%, transparent\)/)
  const searchDisabledRule = cssRule(componentCss, '.trada-search-field--disabled')
  assert.match(searchDisabledRule, /cursor:\s*not-allowed/)
  assert.match(searchDisabledRule, /opacity:\s*0\.55/)
  const checkboxFocusRule = componentCss.match(/\.trada-checkbox:focus-visible,\s*\.trada-switch:focus-visible\s*\{(?<body>[^}]+)\}/)?.groups?.body ?? ''
  assert.match(checkboxFocusRule, /outline:\s*2px solid var\(--color-brand\)/)
  assert.match(checkboxFocusRule, /outline-offset:\s*2px/)
  const checkboxDisabledRule = componentCss.match(/\.trada-checkbox:disabled,\s*\.trada-switch:disabled\s*\{(?<body>[^}]+)\}/)?.groups?.body ?? ''
  assert.match(checkboxDisabledRule, /cursor:\s*not-allowed/)
  assert.match(checkboxDisabledRule, /opacity:\s*0\.55/)
  const labelledSwitchRule = cssRule(componentCss, '.trada-switch.trada-switch--with-content')
  assert.match(labelledSwitchRule, /width:\s*auto/)
  assert.match(labelledSwitchRule, /height:\s*auto/)
  const labelledSwitchTrackRule = cssRule(componentCss, '.trada-switch--with-content .trada-switch__track')
  assert.match(labelledSwitchTrackRule, /width:\s*44px/)
  assert.match(labelledSwitchTrackRule, /flex:\s*0 0 44px/)
})

test('ChoiceSelect uses the shared checkbox instead of native checkbox inputs', () => {
  const choiceSource = readFileSync(new URL('../src/choiceSelect.tsx', import.meta.url), 'utf8')
  assert.match(choiceSource, /import \{ Checkbox \} from '\.\/checkbox'/)
  assert.match(choiceSource, /<Checkbox[\s\S]*?size="compact"/)
  assert.match(choiceSource, /\[role="checkbox"\]/)
  assert.match(choiceSource, /\[role="checkbox"\]\[aria-checked="true"\]/)
  assert.doesNotMatch(choiceSource, /<input[\s\S]*?type="checkbox"/)
  assert.doesNotMatch(choiceSource, /input\[type="checkbox"\]/)
})

test('shared checkbox and switch require an explicit editable or inactive contract', () => {
  assert.match(checkboxSource, /type EditableCheckboxProps[\s\S]*?onCheckedChange: \(checked: boolean\) => void/)
  assert.match(checkboxSource, /type ReadOnlyCheckboxProps[\s\S]*?readOnly: true[\s\S]*?onCheckedChange\?: never/)
  assert.match(checkboxSource, /type DisabledCheckboxProps[\s\S]*?disabled: true[\s\S]*?onCheckedChange\?: never/)
  assert.match(checkboxSource, /type EditableSwitchProps[\s\S]*?onCheckedChange: \(checked: boolean\) => void/)
  assert.match(checkboxSource, /type ReadOnlySwitchProps[\s\S]*?readOnly: true[\s\S]*?onCheckedChange\?: never/)
  assert.match(checkboxSource, /type DisabledSwitchProps[\s\S]*?disabled: true[\s\S]*?onCheckedChange\?: never/)

  // Native buttons provide consistent Space/Enter activation. The role supplies
  // checkbox/switch state to assistive technology without reintroducing native inputs.
  assert.match(checkboxSource, /<button[\s\S]*?role="checkbox"[\s\S]*?type="button"[\s\S]*?onClick=/)
  assert.match(checkboxSource, /<button[\s\S]*?role="switch"[\s\S]*?type="button"[\s\S]*?onClick=/)
  assert.match(checkboxSource, /checked === true \? <Check[\s\S]*?checked === 'mixed' \? <Minus/)
  assert.match(checkboxSource, /if \(!readOnly\) onCheckedChange\?\.\(checked !== true\)/)
  assert.match(checkboxSource, /if \(!readOnly\) onCheckedChange\?\.\(!checked\)/)
  assert.match(checkboxSource, /disabled=\{disabled\}/)
})

test('FieldFrame owns the .field wrapper + missing/optional state classes', () => {
  assert.match(fieldFrameSource, /'field'/)
  assert.match(fieldFrameSource, /field--missing/)
  assert.match(fieldFrameSource, /field--optional/)
  // Historical DOM preserved: label.field > span(label) > control
  assert.match(fieldFrameSource, /<label className=\{fieldStateClassName/)
})

test('DisplayField expresses derived or preselected values without impersonating an input', () => {
  const ast = ts.createSourceFile('form.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const declaration = ast.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === 'DisplayField')
  assert.ok(declaration, 'DisplayField must remain an exported function')
  const block = declaration.getText(ast)
  assert.match(block, /label: ReactNode/)
  assert.match(block, /value\?: ReactNode/)
  assert.match(block, /emptyText = '—'/)
  assert.match(block, /<output aria-labelledby=\{labelId\} className="display-field__value">/)
  assert.match(block, /value === undefined \|\| value === null \|\| value === '' \? emptyText : value/)
  assert.doesNotMatch(block, /<input|<textarea|<select|onChange|readOnly/)
  assert.doesNotMatch(block, /\bdisabled\??\s*:/)

  const displayRule = cssRule(foundationCss, '.display-field__value')
  assert.match(displayRule, /min-height:\s*var\(--trada-control-height, 32px\)/)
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
  assert.match(dateInputBlock, /autoFocus\?: boolean/)
  assert.match(dateInputBlock, /onCommit\?: \(value: string\) => void/)
  assert.match(dateInputBlock, /onClick=\{\(\) => \{\s*onChange\(cell\.iso\)\s*onCommit\?\.\(cell\.iso\)/)
  assert.match(dateInputBlock, /popoverPointerInteractionRef\.current = true/)
  assert.match(dateInputBlock, /const continuesInCalendar = isDateInputFocusTarget\(nextTarget\) \|\| popoverPointerInteractionRef\.current/)
  assert.match(dateInputBlock, /if \(!continuesInCalendar\) onCommit\?\.\(committedValue\)/)
  // Field exposes the native passthrough surface required for safe migrations
  for (const prop of ['readOnly', 'name', 'id', 'autoComplete', 'maxLength', 'inputMode', 'highlight']) {
    assert.match(source, new RegExp(`\\b${prop}\\b`), `Field should support ${prop}`)
  }
  // invalid state is expressed via aria-invalid on the control, driven by highlight
  assert.match(source, /aria-invalid=\{isRequiredHighlight \|\| undefined\}/)
  const fieldDateBranch = source.match(/\{type === 'date' \? \(\s*<DateInput[\s\S]*?\/>\s*\) : \(/)?.[0] ?? ''
  assert.match(fieldDateBranch, /ariaInvalid=\{isRequiredHighlight\}/)
})

test('DateInput and ChoiceSelect use the shared stable floating popover layer', () => {
  const dateInputBlock = source.slice(source.indexOf('export function DateInput'), source.indexOf('export function Field({'))
  const choiceSource = readFileSync(new URL('../src/choiceSelect.tsx', import.meta.url), 'utf8')

  assert.match(source, /import \{ FloatingPopover \} from '\.\/floating'/)
  assert.match(dateInputBlock, /<FloatingPopover[\s\S]*?role="dialog"[\s\S]*?width=\{276\}/)
  assert.match(dateInputBlock, /contentRef=\{popoverRef\}/)
  assert.match(dateInputBlock, /if \(!disabled && !readOnly\) return[\s\S]*?setOpen\(false\)/)
  assert.doesNotMatch(dateInputBlock, /\.focus\(\)(?!\s*=>)/)
  assert.doesNotMatch(dateInputBlock, /createPortal|updatePopoverPosition|setPopoverPosition|dateInputPopoverPosition/)

  assert.match(choiceSource, /import \{ FloatingPopover \} from '\.\/floating'/)
  assert.match(choiceSource, /<FloatingPopover[\s\S]*?role="dialog"[\s\S]*?width=\{220\}/)
  assert.match(choiceSource, /matchAnchorWidth/)
  assert.match(choiceSource, /contentRef=\{popoverRef\}/)
  assert.match(choiceSource, /if \(disabled && open\) closePopover\(false\)/)
  assert.doesNotMatch(choiceSource, /\.focus\(\)(?!\s*=>)/)
  assert.doesNotMatch(choiceSource, /createPortal|choiceSelectPopoverPosition|updatePopoverPosition|setPopoverPosition/)

  for (const selector of ['.date-input-popover', '.choice-select-popover']) {
    const body = cssRule(foundationCss, selector)
    assert.doesNotMatch(body, /z-index|position|box-shadow|animation|transform-origin/)
  }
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
  assert.match(block, /const visibleError = localError \|\| error/)
  assert.match(block, /visibleError \? <span className="field-error" id=\{`\$\{statusId\}-error`\} role="alert">/)
  assert.match(block, /aria-describedby=\{\[visibleError \? `\$\{statusId\}-error` : '', description \? descriptionId : '', visibleFormats\.length \? formatsId : '', statusId\]\.filter\(Boolean\)\.join\(' '\)\}/)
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
  assert.match(block, /<TextAreaControl/)
  assert.match(source, /viewportAs="textarea"/)
  assert.match(block, /onBlur=\{onBlur\}/)
  assert.match(block, /readOnly=\{readOnly\}/)
})

test('logout errors stay below hard dialogs and every app suppresses them after session expiry', () => {
  const bannerRule = componentCss.match(/\.logout-error-banner\s*\{(?<body>[\s\S]*?)\}/)?.groups?.body ?? ''
  assert.notEqual(bannerRule, '', 'shared logout error banner rule must exist')
  assert.doesNotMatch(bannerRule, /z-index\s*:\s*var\(--trada-z-popover\)/)
  assert.match(bannerRule, /z-index\s*:\s*calc\(var\(--trada-z-modal\) - 1\)/)

  for (const app of ['formdesk', 'platform', 'seal', 'stoka', 'expenses']) {
    const appSource = readFileSync(new URL(`../../../frontend/apps/${app}/src/App.tsx`, import.meta.url), 'utf8')
    assert.match(
      appSource,
      /\{logoutError && !sessionExpired \? \(/,
      `${app} must hide its retry banner while the session-expired hard gate is open`,
    )
  }
})

test('narrow-screen logout recovery leaves the mobile header reachable', () => {
  const rule = collectCssRules(componentCss).find(rule =>
    splitSelectorList(rule.selector).includes('.logout-error-banner')
    && rule.atRules.includes('@media (max-width: 1023px)'))
  assert.ok(rule, 'logout recovery must adapt to the shared mobile shell breakpoint')
  assert.match(rule.body, /top:\s*auto;/)
  assert.match(rule.body, /bottom:\s*calc\(12px \+ env\(safe-area-inset-bottom, 0px\)\);/)
  assert.match(rule.body, /right:\s*12px;/)
  assert.match(rule.body, /width:\s*calc\(100vw - 24px\);/)
})

test('shared single-row anchors (Button, ChoiceSelectControl, SearchField) share one control height token', () => {
  const heightRuleFor = (selectorPattern) => allRuleBodies(foundationCss, selectorPattern).find((body) => /min-height/.test(body)) ?? ''
  const primaryRule = heightRuleFor('\\.primary-button')
  const secondaryRule = heightRuleFor('\\.secondary-button,\\s*\\.danger-button')
  const blackRule = heightRuleFor('\\.black-button')
  const choiceTriggerRule = heightRuleFor('\\.choice-select-trigger')
  assert.match(foundationCss, /--trada-control-height:\s*32px;/, 'a single shared control-height token must exist so toolbar rows stay level')
  assert.match(primaryRule, /min-height:\s*var\(--trada-control-height, 32px\)/)
  assert.match(secondaryRule, /min-height:\s*var\(--trada-control-height, 32px\)/)
  assert.match(blackRule, /min-height:\s*var\(--trada-control-height, 32px\)/)
  assert.match(choiceTriggerRule, /min-height:\s*var\(--trada-control-height, 32px\)/)

  // Form inputs and derived read-only values must remain level with toolbar controls.
  const inputRule = cssRule(foundationCss, '.field input,\n.field select,\n.field textarea')
  assert.match(inputRule, /min-height:\s*var\(--trada-control-height, 32px\)/)
  assert.match(foundationCss, /@media \(max-width: 1023px\), \(pointer: coarse\)\s*\{\s*:root\s*\{\s*--trada-control-height:\s*42px;/)

  const touchRules = foundationCss.slice(foundationCss.indexOf('@media (max-width: 1023px), (pointer: coarse)'))
  for (const selector of ['.choice-select-menu__mode-button', '.choice-select-menu .choice-select-option', '.choice-select-menu__create-button', '.choice-select-check-option.trada-checkbox--with-content']) {
    assert.ok(touchRules.includes(selector), `${selector} must keep a touch-sized target after opening the menu`)
  }
  assert.match(touchRules, /min-height:\s*42px;/)

  const searchRule = cssRule(componentCss, '.trada-search-field')
  const searchCompactRule = cssRule(componentCss, '.trada-search-field--compact')
  assert.match(searchRule, /min-height:\s*var\(--trada-control-height, 32px\)/)
  assert.match(searchCompactRule, /min-height:\s*var\(--trada-control-height, 32px\)/, 'the compact SearchField variant used in toolbars must not drift from the shared height')
})

test('.page-actions defaults to bottom alignment and no app CSS silently restores center', () => {
  const pageActionsRule = cssRule(componentCss, '.page-actions')
  assert.match(pageActionsRule, /align-items:\s*flex-end/, 'mixed single-row and labeled controls must bottom-align, not center-align, to stay level')

  for (const { app, path, css } of appCssFiles()) {
    for (const body of allRuleBodies(css, '[^{}]*\\.page-actions[^{}]*')) {
      assert.doesNotMatch(
        body,
        /align-items:\s*center/,
        `${app} (${path}) must not override the shared .page-actions bottom alignment back to center`,
      )
    }
  }
})

test('Stoka weekly-arrival toolbar uses label-less ChoiceSelectControl and stays free of import implementation jargon', () => {
  const transitPanel = readFileSync(new URL('../../../frontend/apps/stoka/src/pages/entry/TransitSchedulePanel.tsx', import.meta.url), 'utf8')
  const inventoryPage = readFileSync(new URL('../../../frontend/apps/stoka/src/pages/entry/InventoryPage.tsx', import.meta.url), 'utf8')
  const jargonPattern = /Sheet\s*名|[A-Z]\s*列(?:为|同步|起)|ISO\s*周度|每周二更新/

  // TransitSchedulePanel has no data-entry form, so the whole file must stay label-less/jargon-free.
  assert.doesNotMatch(transitPanel, /<SelectField\b/, 'Stoka weekly-arrival toolbar must use ChoiceSelectControl, not a labeled SelectField, next to SearchField/Button')
  assert.doesNotMatch(transitPanel, jargonPattern, 'Stoka weekly-arrival panel must not expose Excel sheet/column/ISO implementation detail in the main workspace')
  assert.match(transitPanel, /titleHint="默认于到港周周日可入仓发货，保存延迟后按调整日期计算。每次同步新快照后延迟归零。"/, 'Stoka weekly-arrival panel hint must preserve the approved business explanation')

  // The Feishu-only inventory page is read-only; its retired import modal no longer
  // needs an exception for labeled fields or source-column implementation details.
  assert.match(inventoryPage, /<Panel\b[^>]*title="当前库存"/, 'expected the current Stoka inventory panel')
  assert.match(inventoryPage, /<SearchField\b[^>]*ariaLabel="搜索库存"/, 'the inventory panel must keep its shared search control')
  assert.doesNotMatch(inventoryPage, /<SelectField\b/, 'Stoka inventory must not mix a labeled SelectField with the unlabeled SearchField')
  assert.doesNotMatch(inventoryPage, jargonPattern, 'Stoka inventory must not expose source sheet/column/ISO implementation detail')
})

test('Platform account filters and Richer contract/order filters use label-less ChoiceSelectControl next to SearchField', () => {
  const idManager = readFileSync(new URL('../../../frontend/apps/platform/src/routes/IdManager.tsx', import.meta.url), 'utf8')
  const richerApp = appSource('richer')

  const filtersBarSection = idManager.slice(idManager.indexOf('className="filters-bar" aria-label="账号筛选"'), idManager.indexOf('</section>', idManager.indexOf('className="filters-bar" aria-label="账号筛选"')))
  assert.doesNotMatch(filtersBarSection, /<SelectField\b/, 'Platform account filter row must not mix a labeled SelectField with the unlabeled SearchField')
  assert.match(filtersBarSection, /<ChoiceSelectControl\b[\s\S]*<ChoiceSelectControl\b/, 'Platform account filter row must keep both status and module filters as ChoiceSelectControl')

  for (const marker of ['richer-filters"><SearchField ariaLabel="搜索订单"', 'richer-filters"><SearchField ariaLabel="搜索对账"']) {
    const start = richerApp.indexOf(marker)
    assert.notEqual(start, -1, `expected to find Richer filter row: ${marker}`)
    const rowEnd = richerApp.indexOf('</div>', start)
    const row = richerApp.slice(start, rowEnd)
    assert.doesNotMatch(row, /<SelectField\b/, 'Richer filter row must not mix a labeled SelectField with the unlabeled SearchField')
    assert.match(row, /<ChoiceSelectControl\b/)
  }
})

test('FileInput copy and filename styles do not use truncation ellipses', () => {
  const block = source.slice(source.indexOf('export function FileInput'), source.indexOf('type FormGridVariant'))
  const styleBlock = foundationCss.slice(
    foundationCss.indexOf('.file-input-control'),
    foundationCss.indexOf('.choice-select-field'),
  )

  assert.doesNotMatch(block, /\.\.\.|…/)
  assert.doesNotMatch(styleBlock, /text-overflow\s*:\s*ellipsis/)
  assert.match(styleBlock, /overflow-wrap\s*:\s*anywhere/)
  assert.match(styleBlock, /\.file-input-description\s*\{[\s\S]*?min-width:\s*0[\s\S]*?font-size:\s*12px[\s\S]*?overflow-wrap:\s*anywhere[\s\S]*?text-align:\s*left/)
  assert.match(styleBlock, /\.file-input-formats\s*\{[\s\S]*?border-top:\s*1px solid var\(--color-border-subtle\)/)
  assert.match(styleBlock, /\.file-input-format\s*\{[\s\S]*?background:\s*var\(--color-surface\)[\s\S]*?font-weight:\s*800/)
})
