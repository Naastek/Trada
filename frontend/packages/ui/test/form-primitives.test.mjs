import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const source = readFileSync(new URL('../src/form.tsx', import.meta.url), 'utf8')
const foundationCss = readFileSync(new URL('../src/styles/foundation.css', import.meta.url), 'utf8')
const componentCss = readFileSync(new URL('../src/styles/components.css', import.meta.url), 'utf8')

test('@trada/ui/form is exported and exposes the shared primitive set', () => {
  assert.deepEqual(packageJson.exports?.['./form'], {
    types: './src/form.tsx',
    default: './src/form.tsx',
  })

  for (const symbol of [
    'FieldFrame',
    'DateInput',
    'Field',
    'SelectField',
    'NativeSelectField',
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

test('FieldFrame owns the .field wrapper + missing/optional state classes', () => {
  assert.match(source, /'field'/)
  assert.match(source, /field--missing/)
  assert.match(source, /field--optional/)
  // Historical DOM preserved: label.field > span(label) > control
  assert.match(source, /<label className=\{fieldStateClassName/)
})

test('NativeSelectField renders a native <select> (NOT the ChoiceSelect popover)', () => {
  // SelectField delegates to the custom ChoiceSelect; NativeSelectField must stay native
  // so migrated native selects keep keyboard / form-submit / option semantics.
  assert.match(source, /export function SelectField[\s\S]*?ChoiceSelectField/)
  const nativeBlock = source.slice(source.indexOf('export function NativeSelectField'))
  assert.match(nativeBlock, /<select/)
  assert.ok(!nativeBlock.slice(0, nativeBlock.indexOf('export function TextAreaField')).includes('ChoiceSelectField'))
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
  assert.match(block, /multiple=\{multiple\}/)
  assert.match(block, /selectedText \? <span aria-live="polite" className="file-input-name" id=\{statusId\}>/)
  assert.doesNotMatch(block, /selectedText \|\| placeholder\}\s*<\/span>/)
  assert.match(block, /onClick=\{\(event\) => event\.stopPropagation\(\)\}/)
  assert.match(block, /localError \? <span className="field-error" role="alert">/)
  assert.match(block, /aria-describedby=\{statusId\}/)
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

  for (const app of ['formdesk', 'platform', 'seal', 'stoka', 'fapiaorule']) {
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
})
