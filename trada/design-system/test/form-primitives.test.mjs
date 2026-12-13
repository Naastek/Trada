import { collectCssRules, readCssBundle, selectorTargetsClass, splitSelectorList } from './css-test-utils.mjs'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { tsImport } from 'tsx/esm/api'
import ts from 'typescript'
import React, { act } from 'react'
import { JSDOM } from 'jsdom'

const initialDom = new JSDOM('<!doctype html>')
globalThis.window = initialDom.window
globalThis.document = initialDom.window.document
const { createRoot } = await import('react-dom/client')
const checkboxExports = await tsImport('../src/checkbox.tsx', import.meta.url)
const { Checkbox, Switch } = checkboxExports
const { HelpTip, Panel } = await tsImport('../src/surfaces.tsx', import.meta.url)
const { ChoiceSelectControl } = await tsImport('../src/choiceSelect.tsx', import.meta.url)
const h = React.createElement
async function withDom(run) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
  dom.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Element', 'Node', 'File']) globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  const root = createRoot(document.getElementById('root'))
  const render = async element => act(async () => root.render(element))
  // A regressed floating layer can leave act() pending forever, which would hang the
  // whole file instead of failing the one test. Bound both the body and the unmount.
  const bounded = async (work, ms, stage) => {
    let timer
    try {
      return await Promise.race([
        work,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${stage} did not settle in ${ms}ms`)), ms) }),
      ])
    } finally { clearTimeout(timer) }
  }
  try { await bounded(run(render, dom.window), 10000, 'test body') } finally {
    try { await bounded(act(async () => root.unmount()), 2000, 'unmount') }
    finally { dom.window.close() }
  }
}

const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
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

function parsedRule(css, selector) {
  const rule = collectCssRules(css).find(item => splitSelectorList(item.selector).includes(selector) && item.atRules.length === 0)
  assert.ok(rule, `missing CSS rule for ${selector}`)
  return Object.fromEntries(rule.body.split(';').map(declaration => {
    const colon = declaration.indexOf(':')
    return colon < 0 ? null : [declaration.slice(0, colon).trim(), declaration.slice(colon + 1).trim()]
  }).filter(Boolean))
}

function cssRule(css, selector) {
  const rule = collectCssRules(css).find(item => splitSelectorList(item.selector).includes(selector) && item.atRules.length === 0)
  return rule?.body ?? ''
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

function nodes(text, predicate) {
  const ast = ts.createSourceFile('fixture.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const result = []
  function visit(node) { if (predicate(node)) result.push(node); ts.forEachChild(node, visit) }
  visit(ast)
  return result
}
function jsx(text, name) {
  return nodes(text, node => (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText() === name)
}
function attr(node, name) {
  return node.attributes.properties.find(item => ts.isJsxAttribute(item) && item.name.getText() === name)?.initializer
}
function attrText(node, name) { const value = attr(node, name); return value && ts.isStringLiteral(value) ? value.text : undefined }
function imports(text, module) {
  return nodes(text, node => ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === module)
}
function checkboxInput(text) { return jsx(text, 'input').filter(node => attrText(node, 'type') === 'checkbox') }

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
  // Type exports and prop shapes are enforced by tsc and app compilation.
  assert.equal(typeof formExports.CheckboxField, 'function')
  assert.equal(packageJson.exports?.['./checkbox']?.default, './src/checkbox.tsx')
  for (const name of ['Checkbox', 'CheckboxField', 'Switch', 'SwitchField']) assert.equal(typeof checkboxExports[name], 'function')
})

test('HelpTip exposes a business-neutral body-ported disclosure contract', async () => {
  assert.deepEqual(packageJson.exports?.['./surfaces'], { types: './src/surfaces.tsx', default: './src/surfaces.tsx' })
  // Export and prop shapes are enforced by tsc and app compilation.
  await withDom(async (render, window) => {
    await render(h(HelpTip, { label: '说明', content: '帮助内容' }))
    const trigger = document.querySelector('button')
    await act(async () => trigger.focus())
    let tip = document.querySelector('[role="tooltip"]')
    assert.equal(tip.textContent, '帮助内容'); assert.ok(document.body.contains(tip) && !document.getElementById('root').contains(tip))
    assert.equal(trigger.getAttribute('aria-describedby'), tip.id)
    // Escape closing belongs to FloatingPopover and is covered by floating.test.mjs;
    // HelpTip owns pointer/focus disclosure only.
    await act(async () => { trigger.blur(); trigger.parentElement.dispatchEvent(new window.MouseEvent('pointerover', { bubbles: true })) })
    tip = document.querySelector('[role="tooltip"]'); assert.ok(tip)
    await act(async () => { tip.dispatchEvent(new window.MouseEvent('pointerout', { bubbles: true })); await new Promise(resolve => setTimeout(resolve, 130)) })
    assert.equal(document.querySelector('[role="tooltip"]'), null)
    await render(h(Panel, { title: '标题', titleHint: '提示内容' }))
    await act(async () => document.querySelector('button[aria-label="标题说明"]').click())
    assert.equal(document.querySelector('[role="tooltip"]').textContent, '提示内容')
  })
})

test('Panel exposes a named region, optional id, caller layout class, ref and attention tone', async () => {
  await withDom(async (render) => {
    const ref = React.createRef()
    await render(h(Panel, { title: '登录记录', id: 'seal-pdf-workspace', className: 'account-grid', tone: 'attention', ref }, h('p', null, '内容')))
    const section = document.querySelector('section.panel')
    assert.equal(ref.current, section)
    assert.equal(section.id, 'seal-pdf-workspace')
    assert.ok(section.classList.contains('account-grid') && section.classList.contains('panel--attention'))
    assert.equal(document.getElementById(section.getAttribute('aria-labelledby')).textContent, '登录记录')
    await render(h(Panel, { title: '默认' }, null))
    assert.equal(document.querySelector('section.panel').className, 'panel')
  })
})

test('Field hidden label stays accessible and IconButton danger uses the shared variant', async () => {
  const { Field } = await tsImport('../src/form.tsx', import.meta.url)
  const { IconButton } = await tsImport('../src/controls.tsx', import.meta.url)
  await withDom(async (render) => {
    await render(h(React.Fragment, null,
      h(Field, { label: '品名', labelVisibility: 'hidden', value: '', onChange() {}, error: '必填' }),
      h(IconButton, { label: '删除图层', icon: null, danger: true }),
    ))
    const input = document.querySelector('input')
    const label = document.getElementById(input.getAttribute('aria-labelledby'))
    assert.equal(label.textContent, '品名')
    assert.ok(label.classList.contains('sr-only'))
    assert.ok(input.getAttribute('aria-describedby'))
    assert.ok(document.querySelector('button[aria-label="删除图层"]').classList.contains('icon-button--danger'))
  })
})

test('ordinary search and checkbox seams are adopted without absorbing business semantics', () => {
  const sourceFor = (path) => readFileSync(new URL(`../../../frontend/apps/${path}`, import.meta.url), 'utf8')
  const platformIdentityManager = sourceFor('platform/src/routes/IdManager.tsx')
  const sealApp = appSource('seal')
  const customerCenter = sourceFor('stoka/src/pages/config/CustomerCenterPage.tsx')
  const inventoryMatrix = sourceFor('stoka/src/pages/entry/InventoryMatrixWorkspace.tsx')
  const customerOrders = sourceFor('stoka/src/pages/entry/CustomerOrdersPage.tsx')
  const fullMatrix = sourceFor('stoka/src/pages/workbench/FullMatrixPage.tsx')
  const formdeskApp = appSource('formdesk')
  const expensesRules = sourceFor('expenses/src/components/RuleWorkspace.tsx')
  const folioCatalogTable = readFileSync(new URL('../../../frontend/integrations/folioCatalog/FolioCatalogTable.tsx', import.meta.url), 'utf8')

  for (const [name, text] of [
    ['PassAuth account search', platformIdentityManager], ['Seal draft/archive search', sealApp],
    ['Stoka inventory search', inventoryMatrix], ['Stoka order search', customerOrders], ['Folio catalog search', folioCatalogTable],
  ]) assert.ok(jsx(text, 'SearchField').length, `${name} must use the shared search seam`)
  const customerSearch = jsx(customerCenter, 'input').some(node => attrText(node, 'type') === 'search' || ['aria-label', 'placeholder'].some(key => attrText(node, key)?.includes('搜索')))
  if (customerSearch) assert.ok(jsx(customerCenter, 'SearchField').length)
  assert.ok(jsx(sealApp, 'CheckboxField').length)
  assert.ok(imports(formdeskApp, '@trada/ui/checkbox').length); assert.ok(jsx(formdeskApp, 'CheckboxField').length)
  assert.ok(jsx(expensesRules, 'CheckboxField').length)
  const accountTable = sourceFor('platform/src/components/AccountTable.tsx')
  const tableSystem = sourceFor('stoka/src/components/TableSystem.tsx')
  const systemSettings = sourceFor('stoka/src/pages/system/SystemSettingsPage.tsx')
  const stokaRedesignCss = sourceFor('stoka/src/styles/trada-redesign.css')
  for (const path of ['platform/src/App.tsx', 'platform/src/routes/AccountDetail.tsx', 'platform/src/routes/AccountAccessSections.tsx', 'platform/src/routes/BusinessPermissionPanel.tsx']) {
    const text = sourceFor(path)
    assert.ok(imports(text, '@trada/ui/checkbox').length, path)
    assert.ok(jsx(text, 'Checkbox').length, path)
    assert.equal(checkboxInput(text).length, 0, path)
  }
  assert.equal(jsx(accountTable, 'Checkbox').length, 0); assert.equal(checkboxInput(accountTable).length, 0)
  const sharedDataTable = readFileSync(new URL('../src/table/DataTable.tsx', import.meta.url), 'utf8')
  assert.ok(imports(tableSystem, '@trada/ui/table').length || tableSystem.includes('@trada/ui/table'))
  assert.ok(jsx(sharedDataTable, 'Checkbox').length)
  const booleanKeys = nodes(systemSettings, node => ts.isVariableDeclaration(node) && node.name.getText() === 'BOOLEAN_PARAMETER_KEYS')[0]
  if (booleanKeys && nodes(booleanKeys.getText(), node => ts.isStringLiteral(node)).length) assert.ok(jsx(systemSettings, 'SwitchField').length)
  assert.ok(jsx(fullMatrix, 'SwitchField').length)
  assert.ok(!collectCssRules(stokaRedesignCss).some(rule => splitSelectorList(rule.selector).includes('.full-matrix-toggle input')))
  // CheckedState is enforced by tsc; checkbox and switch behavior is exercised below.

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

test('ChoiceSelect uses the shared checkbox instead of native checkbox inputs', async () => {
  await withDom(async render => {
    await render(h(ChoiceSelectControl, { label: '分类', selectedValues: ['a'], onSelectedValuesChange: () => {}, options: [{ value: 'a', label: '甲' }, { value: 'b', label: '乙' }], allowMultiSelect: true }))
    await act(async () => document.querySelector('button').click())
    const dialog = document.querySelector('[role="dialog"]')
    await act(async () => dialog.querySelector('button[aria-label="启用分类多选"]').click())
    assert.ok(dialog.querySelector('[data-trada-checkbox="true"][aria-checked="true"]'))
    assert.equal(dialog.querySelector('input[type="checkbox"]'), null)
  })
})

test('shared checkbox and switch require an explicit editable or inactive contract', async () => {
  // Editable, read-only and disabled prop shapes are enforced by tsc.
  await withDom(async render => {
    const changes = []
    await render(h(Checkbox, { checked: 'mixed', onCheckedChange: value => changes.push(value), ariaLabel: '选择' }))
    let control = document.querySelector('[role="checkbox"]')
    assert.equal(control.type, 'button'); assert.equal(control.getAttribute('aria-checked'), 'mixed')
    assert.ok(control.querySelector('svg')); await act(async () => control.click())
    assert.deepEqual(changes, [true])
    await render(h(Checkbox, { checked: true, onCheckedChange: value => changes.push(value) }))
    control = document.querySelector('[role="checkbox"]'); assert.equal(control.getAttribute('aria-checked'), 'true')
    await act(async () => control.click()); assert.deepEqual(changes, [true, false])
    await render(h(Checkbox, { checked: false, readOnly: true, onCheckedChange: value => changes.push(value) }))
    control = document.querySelector('[role="checkbox"]'); assert.equal(control.getAttribute('aria-readonly'), 'true')
    await act(async () => control.click()); assert.deepEqual(changes, [true, false])
    await render(h(Switch, { checked: true, onCheckedChange: value => changes.push(value) }))
    control = document.querySelector('[role="switch"]'); assert.equal(control.type, 'button'); assert.equal(control.getAttribute('aria-checked'), 'true')
    await act(async () => control.click()); assert.deepEqual(changes, [true, false, false])
    await render(h(Switch, { checked: false, disabled: true, onCheckedChange: value => changes.push(value) }))
    control = document.querySelector('[role="switch"]'); assert.equal(control.disabled, true)
    await act(async () => control.click()); assert.deepEqual(changes, [true, false, false])
  })
})

test('FieldFrame owns the .field wrapper + missing/optional state classes', async () => {
  await withDom(async render => {
    await render(h(formExports.FieldFrame, { label: '名称', highlight: 'required' }, h('input')))
    let label = document.querySelector('label.field')
    assert.ok(label.classList.contains('field--missing')); assert.equal(label.querySelector('span').textContent, '名称'); assert.ok(label.querySelector('input'))
    await render(h(formExports.FieldFrame, { label: '名称', highlight: 'optional' }, h('input')))
    label = document.querySelector('label.field'); assert.ok(label.classList.contains('field--optional')); assert.equal(label.classList.contains('field--missing'), false)
  })
})

test('DisplayField expresses derived or preselected values without impersonating an input', async () => {
  // DisplayField prop shapes are enforced by tsc; its rendered output is checked below.
  await withDom(async render => {
    for (const value of [undefined, null, '']) {
      await render(h(formExports.DisplayField, { label: '合计', value }))
      const output = document.querySelector('output')
      assert.equal(output.textContent, '—'); assert.equal(document.getElementById(output.getAttribute('aria-labelledby')).textContent, '合计')
      assert.equal(document.querySelector('input, textarea, select'), null)
    }
    await render(h(formExports.DisplayField, { label: '合计', value: 0, emptyText: '空' }))
    assert.equal(document.querySelector('output').textContent, '0')
    await render(h(formExports.DisplayField, { label: '合计', value: '', emptyText: '空' }))
    assert.equal(document.querySelector('output').textContent, '空')
  })
  const displayRule = parsedRule(foundationCss, '.display-field__value')
  assert.ok(displayRule['min-height']?.includes('var(--trada-control-height'))
  assert.equal(displayRule.background, 'var(--color-surface-subtle)')
  assert.equal(displayRule['overflow-wrap'], 'anywhere')
  assert.equal(displayRule['white-space'], 'pre-wrap')
  assert.equal(displayRule.opacity, undefined)
})

test('SelectField renders the shared ChoiceSelect popover instead of a native select', async () => {
  await withDom(async render => {
    await render(h(formExports.SelectField, { label: '分类', value: '', onChange: () => {}, options: [{ value: 'a', label: '甲' }] }))
    assert.equal(document.querySelector('select'), null)
    await act(async () => document.querySelector('button').click())
    assert.ok(document.querySelector('[role="dialog"]'))
  })
})

test('ChoiceSelect owns shared option styling and supports long ordered form choices', async () => {
  // Option prop shapes are enforced by tsc.
  await withDom(async render => {
    await render(h(ChoiceSelectControl, { label: '分类', selectedValues: [], onSelectedValuesChange: () => {}, options: [{ value: 'b', label: '乙' }, { value: 'a', label: '甲' }], sortOptions: false, wrapOptionLabels: true }))
    await act(async () => document.querySelector('button').click())
    const menu = document.querySelector('.choice-select-menu--wrap-labels')
    assert.ok(menu); assert.deepEqual([...menu.querySelectorAll('.choice-select-option')].map(node => node.textContent), ['全部', '乙', '甲'])
  })
  for (const selector of ['.choice-select-option', '.choice-select-menu--wrap-labels .choice-select-option', '.choice-select--wrap-labels .choice-select-trigger span']) assert.ok(Object.keys(parsedRule(foundationCss, selector)).length)
})

test('ChoiceSelect exposes an accessible in-menu create action', async () => {
  await withDom(async render => {
    let created = 0
    await render(h(ChoiceSelectControl, { label: '分类', selectedValues: [], onSelectedValuesChange: () => {}, options: [{ value: 'a', label: '甲' }], createAction: { label: '新建分类', onSelect: () => created++ } }))
    const trigger = document.querySelector('button[aria-label="选择分类"]')
    await act(async () => trigger.click())
    const dialog = document.querySelector('[role="dialog"]'); assert.ok(dialog)
    const create = [...dialog.querySelectorAll('button')].find(button => button.textContent.includes('新建分类'))
    assert.ok(create); assert.equal(create.type, 'button'); assert.equal(create.querySelector('svg').getAttribute('aria-hidden'), 'true')
    await act(async () => create.click()); assert.equal(created, 1)
    assert.equal(trigger.getAttribute('aria-expanded'), 'false')
  })
  const normal = parsedRule(foundationCss, '.choice-select-menu__create-button')
  const disabled = parsedRule(foundationCss, '.choice-select-menu__create-button:disabled')
  assert.ok(Object.keys(normal).length); assert.ok(Object.keys(disabled).length)
})

test('inputs support readOnly + invalid + native passthrough props', async () => {
  // Prop types are enforced by tsc and app compilation.
  await withDom(async render => {
    const commits = []; const changes = []
    await render(h(formExports.DateInput, { value: '2026-11-06', onChange: value => changes.push(value), onCommit: value => commits.push(value), ariaInvalid: true, readOnly: true }))
    let input = document.querySelector('input'); assert.equal(input.type, 'text'); assert.equal(input.readOnly, true); assert.equal(input.getAttribute('aria-invalid'), 'true')
    await act(async () => input.focus()); assert.equal(document.querySelector('[role="dialog"]'), null)
    await render(h(formExports.DateInput, { value: '2026-11-06', onChange: value => changes.push(value), onCommit: value => commits.push(value) }))
    input = document.querySelector('input'); await act(async () => input.click())
    const day = document.querySelector('.date-input-day[aria-pressed="true"]'); assert.ok(day)
    await act(async () => day.click()); assert.deepEqual(changes, ['2026-11-06']); assert.deepEqual(commits, ['2026-11-06'])
    await render(h(formExports.Field, { label: '名称', value: '', onChange: () => {}, readOnly: true, name: 'n', id: 'i', autoComplete: 'off', maxLength: 12, inputMode: 'text', highlight: 'required' }))
    input = document.querySelector('input'); assert.equal(input.readOnly, true); assert.equal(input.name, 'n'); assert.equal(input.id, 'i'); assert.equal(input.autocomplete, 'off'); assert.equal(input.maxLength, 12); assert.equal(input.inputMode, 'text'); assert.equal(input.getAttribute('aria-invalid'), 'true')
    await render(h(formExports.Field, { label: '日期', type: 'date', value: '', onChange: () => {}, highlight: 'required' }))
    assert.equal(document.querySelector('input').getAttribute('aria-invalid'), 'true')
  })
})

test('DateInput and ChoiceSelect use the shared stable floating popover layer', async () => {
  await withDom(async render => {
    await render(h(formExports.DateInput, { value: '', onChange: () => {} }))
    await act(async () => document.querySelector('input').click())
    let dialog = document.querySelector('[role="dialog"]'); assert.ok(dialog); assert.ok(document.body.contains(dialog) && !document.getElementById('root').contains(dialog))
    await render(h(formExports.DateInput, { value: '', onChange: () => {}, disabled: true }))
    assert.equal(document.querySelector('[role="dialog"]'), null)
    const props = { label: '分类', selectedValues: [], onSelectedValuesChange: () => {}, options: [{ value: 'a', label: '甲' }] }
    await render(h(ChoiceSelectControl, props)); await act(async () => document.querySelector('button').click())
    dialog = document.querySelector('[role="dialog"]'); assert.ok(dialog); assert.ok(document.body.contains(dialog) && !document.getElementById('root').contains(dialog))
    await render(h(ChoiceSelectControl, { ...props, disabled: true })); assert.equal(document.querySelector('[role="dialog"]'), null)
  })
  for (const selector of ['.date-input-popover__calendar', '.month-input-popover > .trada-floating-surface__viewport', '.choice-select-popover > .trada-floating-surface__viewport']) {
    const rule = parsedRule(foundationCss, selector)
    for (const property of ['z-index', 'position', 'box-shadow', 'animation', 'transform-origin']) assert.equal(rule[property], undefined)
  }
})

test('FileInput owns click, keyboard, drag, and paste while hiding native browser chrome', async () => {
  // FileInput prop shapes are enforced by tsc.
  await withDom(async (render, window) => {
    const selected = []; const rejected = []
    await render(h(formExports.FileInput, { label: '附件', placeholder: '请选择文件', accept: 'image/*', description: '上传图片', formats: ['PNG'], onFileSelect: file => selected.push(file), onReject: message => rejected.push(message) }))
    const zone = document.querySelector('[role="button"]'); const input = document.querySelector('input[type="file"]')
    assert.equal(zone.getAttribute('aria-label'), '附件上传区'); assert.equal(zone.tabIndex, 0); assert.equal(input.getAttribute('aria-hidden'), 'true')
    assert.ok(zone.textContent.includes('选择、拖拽或粘贴文件')); assert.doesNotMatch(zone.textContent, /\.\.\.|…/); assert.ok(zone.textContent.includes('上传图片')); assert.ok(zone.textContent.includes('PNG'))
    const described = zone.getAttribute('aria-describedby').split(' ').map(id => document.getElementById(id)?.textContent).join(' ')
    assert.ok(described.includes('上传图片')); assert.ok(described.includes('PNG')); assert.ok(described.includes('请选择文件'))
    let clicks = 0; input.click = () => clicks++
    await act(async () => { zone.click(); zone.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); zone.dispatchEvent(new window.KeyboardEvent('keydown', { key: ' ', bubbles: true })) })
    assert.equal(clicks, 3)
    const image = new window.File(['image'], 'long-name.png', { type: 'image/png' })
    const drop = new window.Event('drop', { bubbles: true, cancelable: true }); Object.defineProperty(drop, 'dataTransfer', { value: { files: [image] } })
    await act(async () => zone.dispatchEvent(drop)); assert.equal(selected[0], image)
    const paste = new window.Event('paste', { bubbles: true, cancelable: true }); Object.defineProperty(paste, 'clipboardData', { value: { items: [{ kind: 'file', getAsFile: () => image }] } })
    await act(async () => zone.dispatchEvent(paste)); assert.equal(selected[1], image)
    const bad = new window.File(['bad'], 'bad.txt', { type: 'text/plain' })
    const badDrop = new window.Event('drop', { bubbles: true, cancelable: true }); Object.defineProperty(badDrop, 'dataTransfer', { value: { files: [bad] } })
    await act(async () => zone.dispatchEvent(badDrop)); assert.deepEqual(rejected, ['文件格式不支持。']); assert.equal(selected.length, 2)
    const unnamed = new window.File(['image'], '', { type: 'image/jpeg' })
    const unnamedPaste = new window.Event('paste', { bubbles: true, cancelable: true }); Object.defineProperty(unnamedPaste, 'clipboardData', { value: { items: [{ kind: 'file', getAsFile: () => unnamed }] } })
    await act(async () => zone.dispatchEvent(unnamedPaste)); assert.equal(selected[2].name, '粘贴的图片.jpg')
    await render(h(formExports.FileInput, { label: '附件', placeholder: '请选择文件', accept: 'image/*', error: '外部错误', onFileSelect: () => {} }))
    const error = document.querySelector('.field__error[role="alert"]')
    assert.equal(error.textContent, '外部错误')
    assert.ok(error.closest('.field--invalid'))
    await act(async () => document.querySelector('[role="button"]').dispatchEvent(badDrop))
    assert.equal(document.querySelector('[role="alert"]').textContent, '文件格式不支持。')
    await render(h(formExports.FileInput, { label: '附件', placeholder: '请选择文件', file: image, onFileSelect: file => selected.push(file) }))
    assert.equal(document.querySelector('[aria-live="polite"]').textContent, 'long-name.png')
  })
  const hiddenRule = parsedRule(foundationCss, '.file-input-native')
  for (const property of ['position', 'width', 'height', 'min-width', 'min-height', 'margin', 'padding', 'overflow', 'clip-path', 'white-space', 'border']) {
    assert.ok(hiddenRule[property]?.endsWith('!important'), `${property} must resist later field input rules`)
  }
  assert.ok(hiddenRule.position.startsWith('absolute'))
  assert.ok(hiddenRule.overflow.startsWith('hidden'))
  for (const property of ['width', 'height']) assert.ok(parseFloat(hiddenRule[property]) > 0 && parseFloat(hiddenRule[property]) <= 1)
  for (const property of ['min-width', 'min-height', 'padding', 'border']) assert.equal(parseFloat(hiddenRule[property]), 0)
  assert.ok(parseFloat(hiddenRule.margin) < 0); assert.ok(hiddenRule['clip-path'].startsWith('inset(') && parseFloat(hiddenRule['clip-path'].slice(6)) >= 50); assert.ok(hiddenRule['white-space'].startsWith('nowrap'))
  assert.notEqual(hiddenRule.display, 'none'); assert.notEqual(hiddenRule.visibility, 'hidden')
})

test('TextAreaField is a native textarea with blur-commit + readOnly support', async () => {
  await withDom(async (render, window) => {
    let blurs = 0
    await render(h(formExports.TextAreaField, { label: '备注', value: '原文', onChange: () => {}, onBlur: () => blurs++, readOnly: true }))
    const textarea = document.querySelector('textarea')
    assert.ok(textarea); assert.equal(textarea.value, '原文'); assert.equal(textarea.readOnly, true)
    assert.equal(document.getElementById(textarea.getAttribute('aria-labelledby')).textContent, '备注')
    await act(async () => { textarea.focus(); textarea.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true })) })
    assert.equal(blurs, 1)
  })
})

test('logout errors stay below hard dialogs and every app suppresses them after session expiry', () => {
  const bannerRule = componentCss.match(/\.logout-error-banner\s*\{(?<body>[\s\S]*?)\}/)?.groups?.body ?? ''
  assert.notEqual(bannerRule, '', 'shared logout error banner rule must exist')
  assert.doesNotMatch(bannerRule, /z-index\s*:\s*var\(--trada-z-popover\)/)
  assert.match(bannerRule, /z-index\s*:\s*calc\(var\(--trada-z-modal\) - 1\)/)

  for (const app of ['formdesk', 'platform', 'seal', 'stoka', 'expenses']) {
    const appSource = readFileSync(new URL(`../../../frontend/apps/${app}/src/App.tsx`, import.meta.url), 'utf8')
    const gates = nodes(appSource, node => ts.isConditionalExpression(node) && ts.isBinaryExpression(node.condition)
      && node.condition.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
      && node.condition.left.getText() === 'logoutError' && ts.isPrefixUnaryExpression(node.condition.right)
      && node.condition.right.operator === ts.SyntaxKind.ExclamationToken && node.condition.right.operand.getText() === 'sessionExpired')
    assert.ok(gates.length, `${app} must hide its retry banner while session expired`)
  }
})

test('narrow-screen logout recovery leaves the mobile header reachable', () => {
  const rule = collectCssRules(componentCss).find(rule =>
    splitSelectorList(rule.selector).includes('.logout-error-banner')
    && rule.atRules.includes('@media (max-width: 1023px)'))
  assert.ok(rule, 'logout recovery must adapt to the shared mobile shell breakpoint')
  assert.match(rule.body, /top:\s*auto;/)
  assert.match(rule.body, /bottom:\s*calc\(12px \+ max\(env\(safe-area-inset-bottom, 0px\), var\(--trada-viewport-bottom, 0px\)\)\);/)
  assert.match(rule.body, /right:\s*12px;/)
  assert.match(rule.body, /width:\s*calc\(100vw - 24px\);/)
})

test('shared single-row anchors (Button, ChoiceSelectControl, SearchField) share one control height token', () => {
  const heightRuleFor = selector => collectCssRules(foundationCss)
    .filter(rule => splitSelectorList(rule.selector).includes(selector))
    .map(rule => rule.body.split(';').map(part => part.split(':').map(value => value.trim())).find(([name]) => name === 'min-height')?.[1])
    .find(Boolean) ?? ''
  const primaryRule = heightRuleFor('.primary-button')
  const secondaryRule = heightRuleFor('.secondary-button')
  const blackRule = heightRuleFor('.black-button')
  const choiceTriggerRule = heightRuleFor('.choice-select-trigger')
  assert.equal(parsedRule(readCssBundle(new URL('../src/styles/tokens.css', import.meta.url)), ':root')['--trada-control-height'], '32px', 'a single shared control-height token must exist so toolbar rows stay level')
  assert.equal(primaryRule, 'var(--trada-control-height, 32px)')
  assert.equal(secondaryRule, 'var(--trada-control-height, 32px)')
  assert.equal(blackRule, 'var(--trada-control-height, 32px)')
  assert.equal(choiceTriggerRule, 'var(--trada-control-height, 32px)')

  // Form inputs and derived read-only values must remain level with toolbar controls.
  const inputRule = cssRule(foundationCss, '.field input')
  assert.match(inputRule, /min-height:\s*var\(--trada-control-height, 32px\)/)
  const touchRules = collectCssRules(foundationCss).filter(rule => rule.atRules.includes('@media (max-width: 1023px), (pointer: coarse)'))
  const touchRoot = touchRules.find(rule => splitSelectorList(rule.selector).includes(':root'))
  const declarations = rule => Object.fromEntries((rule?.body ?? '').split(';').map(declaration => {
    const colon = declaration.indexOf(':')
    return colon < 0 ? null : [declaration.slice(0, colon).trim(), declaration.slice(colon + 1).trim()]
  }).filter(Boolean))
  assert.equal(declarations(touchRoot)['--trada-control-height'], '42px')
  for (const selector of ['.choice-select-menu .choice-select-menu__mode-button', '.choice-select-menu .choice-select-option', '.choice-select-menu__create-button', '.choice-select-check-option.trada-checkbox--with-content']) {
    const rule = touchRules.find(item => splitSelectorList(item.selector).includes(selector))
    assert.ok(rule, `${selector} must keep a touch-sized target after opening the menu`)
    assert.equal(declarations(rule)['min-height'], '42px')
  }

  const searchRule = cssRule(componentCss, '.trada-search-field')
  const searchCompactRule = cssRule(componentCss, '.trada-search-field--compact')
  assert.match(searchRule, /min-height:\s*var\(--trada-control-height, 32px\)/)
  assert.match(searchCompactRule, /min-height:\s*var\(--trada-control-height, 32px\)/, 'the compact SearchField variant used in toolbars must not drift from the shared height')
})

test('.page-actions anchors to the single-row rail center alignment and no app CSS overrides it', () => {
  const pageActionsRule = cssRule(componentCss, '.page-actions')
  assert.match(pageActionsRule, /align-items:\s*center/, 'single-row rail controls in .page-actions must center-align on --trada-rail-height')
  assert.match(pageActionsRule, /min-height:\s*var\(--trada-rail-height,\s*32px\)/)

  for (const { app, path, css } of appCssFiles()) {
    for (const rule of collectCssRules(css).filter(item => selectorTargetsClass(item.selector, '.page-actions'))) {
      assert.doesNotMatch(
        rule.body,
        /align-items:\s*(?:flex-end|end|flex-start|start)/,
        `${app} (${path}) must not override the shared .page-actions single-row center alignment`,
      )
    }
  }
})

test('Stoka inventory and matrix toolbars use label-less ChoiceSelectControl and stay free of import implementation jargon', () => {
  const inventory = readFileSync(new URL('../../../frontend/apps/stoka/src/pages/entry/InventoryPage.tsx', import.meta.url), 'utf8')
  const inventoryMatrix = readFileSync(new URL('../../../frontend/apps/stoka/src/pages/entry/InventoryMatrixWorkspace.tsx', import.meta.url), 'utf8')
  const customerOrders = readFileSync(new URL('../../../frontend/apps/stoka/src/pages/entry/CustomerOrdersPage.tsx', import.meta.url), 'utf8')
  const fullMatrix = readFileSync(new URL('../../../frontend/apps/stoka/src/pages/workbench/FullMatrixPage.tsx', import.meta.url), 'utf8')
  for (const text of [inventory, inventoryMatrix, customerOrders, fullMatrix]) {
    assert.equal(jsx(text, 'SelectField').length, 0)
    const visibleText = nodes(text, node => ts.isJsxText(node) || ts.isStringLiteral(node)).map(node => node.text).join(' ')
    assert.doesNotMatch(visibleText, /Sheet\s*名|[A-Z]\s*列(?:为|同步|起)|ISO\s*周度|每周二更新/)
  }
  assert.ok(jsx(inventoryMatrix, 'ChoiceSelectControl').length)
  assert.ok(jsx(customerOrders, 'ChoiceSelectControl').length)
  assert.ok(jsx(fullMatrix, 'ChoiceSelectControl').length)
  assert.ok(jsx(inventoryMatrix, 'SearchField').some(node => attrText(node, 'ariaLabel') === '筛选可选仓库'))
})

test('Platform account filters use TableToolbar + header column filters and Richer/CustomerBusiness filters use label-less ChoiceSelectControl', () => {
  const idManager = readFileSync(new URL('../../../frontend/apps/platform/src/routes/IdManager.tsx', import.meta.url), 'utf8')
  const accountTable = readFileSync(new URL('../../../frontend/apps/platform/src/components/AccountTable.tsx', import.meta.url), 'utf8')
  const richerContracts = readFileSync(new URL('../../../frontend/apps/richer/src/views/ContractsView.tsx', import.meta.url), 'utf8')
  const richerStatements = readFileSync(new URL('../../../frontend/apps/richer/src/views/arAp/ArApStatementsTab.tsx', import.meta.url), 'utf8')
  const customerBusiness = readFileSync(new URL('../../../frontend/integrations/customerBusiness/CustomerBusinessWorkbench.tsx', import.meta.url), 'utf8')
  function filterRow(text, tag, predicate) {
    return nodes(text, node => ts.isJsxElement(node) && node.openingElement.tagName.getText() === tag && predicate(node.openingElement)).find(Boolean)
  }
  const platform = filterRow(idManager, 'TableToolbar', node => attrText(node, 'label') === '账号筛选')
  assert.ok(platform); assert.equal(jsx(platform.getText(), 'SelectField').length, 0); assert.ok(jsx(platform.getText(), 'SearchField').length >= 1)
  assert.ok(jsx(accountTable, 'DataTable').length >= 1)
  assert.ok(jsx(accountTable, 'TableFilterOptions').length >= 2)
  for (const [name, source, toolbarLabel, searchLabel] of [
    ['Richer contracts filter', richerContracts, '筛选合同', '搜索合同'],
    ['Richer statements filter', richerStatements, '筛选账期对账单', '搜索对账单'],
  ]) {
    const toolbar = filterRow(source, 'TableToolbar', node => attrText(node, 'label') === toolbarLabel)
    assert.ok(toolbar, name)
    const toolbarSource = toolbar.getText()
    assert.equal(jsx(toolbarSource, 'SelectField').length, 0, name)
    assert.ok(jsx(toolbarSource, 'SearchField').some(node => attrText(node, 'ariaLabel') === searchLabel), name)
    assert.ok(jsx(toolbarSource, 'ChoiceSelectControl').length >= 1, name)
  }
  assert.equal(jsx(customerBusiness, 'SelectField').length, 0)
  assert.ok(jsx(customerBusiness, 'SearchField').some(node => attrText(node, 'ariaLabel') === '搜索客户'))
  assert.ok(jsx(customerBusiness, 'ChoiceSelectControl').length >= 1)
})

test('FileInput copy and filename styles do not use truncation ellipses', () => {
  const fileRules = collectCssRules(foundationCss).filter(rule => rule.selector.includes('.file-input-'))
  assert.ok(fileRules.length)
  for (const rule of fileRules) assert.doesNotMatch(rule.body, /text-overflow\s*:\s*ellipsis/)
  const description = parsedRule(foundationCss, '.file-input-description')
  assert.equal(description['min-width'], '0'); assert.equal(description['font-size'], '12px')
  assert.equal(description['overflow-wrap'], 'anywhere'); assert.equal(description['text-align'], 'left')
  assert.equal(parsedRule(foundationCss, '.file-input-formats')['border-top'], '1px solid var(--color-border-subtle)')
  const format = parsedRule(foundationCss, '.file-input-format')
  assert.equal(format.background, 'var(--color-surface)'); assert.equal(format['font-weight'], '600')
})

test('ChoiceSelect enables search above 7 options with Chinese pinyin initials and English initials', async () => {
  await withDom(async (render, win) => {
    const sevenOptions = Array.from({ length: 7 }, (_, index) => ({ value: `v${index}`, label: `选项${index + 1}` }))
    await render(h(ChoiceSelectControl, { label: '客户', selectedValues: [], onSelectedValuesChange: () => {}, options: sevenOptions }))
    await act(async () => document.querySelector('button[aria-label="选择客户"]').click())
    assert.equal(document.querySelector('[role="dialog"] input[type="search"]'), null)

    const eightOptions = [
      { value: 'ali', label: '阿里巴巴' },
      { value: 'zs', label: '张三' },
      { value: 'ab', label: 'Apple Banana' },
      { value: 'sf', label: '顺丰SF' },
      { value: 'ca', label: '擦' },
      { value: 'zjhw', label: '镇江恒伟' },
      { value: 'jwn', label: '吉维尼' },
      { value: 'awk', label: '爱味客' },
    ]
    await render(h(ChoiceSelectControl, { label: '客户', selectedValues: [], onSelectedValuesChange: () => {}, options: eightOptions, sortOptions: false }))
    const search = document.querySelector('[role="dialog"] input[type="search"]')
    assert.ok(search)

    const setSearch = async value => {
      const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value').set
      await act(async () => {
        setter.call(search, value)
        search.dispatchEvent(new win.Event('input', { bubbles: true }))
      })
    }
    const labels = () => [...document.querySelectorAll('[role="dialog"] [role="option"]')].map(node => node.textContent)

    await setSearch('albb')
    assert.deepEqual(labels(), ['阿里巴巴'])
    await setSearch('zs')
    assert.deepEqual(labels(), ['张三'])
    await setSearch('ab')
    assert.deepEqual(labels(), ['Apple Banana'])
    await setSearch('sfsf')
    assert.deepEqual(labels(), ['顺丰SF'])
    await setSearch('c')
    assert.deepEqual(labels(), ['擦'])
    await setSearch('zjhw')
    assert.deepEqual(labels(), ['镇江恒伟'])
    await setSearch('jwn')
    assert.deepEqual(labels(), ['吉维尼'])
    await setSearch('awk')
    assert.deepEqual(labels(), ['爱味客'])
    await setSearch('阿里')
    assert.deepEqual(labels(), ['阿里巴巴'])
  })
})

test('SelectField and ChoiceSelect omit redundant 请选择 options inside menus while keeping trigger prompts and real empty choices', async () => {
  await withDom(async render => {
    await render(h(formExports.SelectField, {
      label: '报销流程',
      value: '',
      onChange: () => {},
      options: [{ value: '', label: '请选择' }, { value: 'p1', label: '日常报销' }],
    }))
    const trigger = document.querySelector('button[aria-label="选择报销流程"]')
    assert.equal(trigger.textContent.trim(), '请选择')
    await act(async () => trigger.click())
    assert.equal(document.querySelector('[role="dialog"] .choice-select-menu__top-row'), null)
    const menuButtons = [...document.querySelectorAll('[role="dialog"] .choice-select-option')].map(node => node.textContent)
    assert.deepEqual(menuButtons, ['日常报销'])

    await render(h(ChoiceSelectControl, {
      label: '印章',
      selectedValues: [],
      onSelectedValuesChange: () => {},
      allLabel: '请选择',
      options: [{ value: 's1', label: '公章' }],
    }))
    const stampTrigger = document.querySelector('button[aria-label="选择印章"]')
    assert.equal(stampTrigger.textContent.trim(), '请选择')
    await act(async () => stampTrigger.click())
    assert.deepEqual([...document.querySelectorAll('[role="dialog"] .choice-select-option')].map(node => node.textContent), ['公章'])

    await render(h(formExports.SelectField, {
      label: '仓库',
      value: '',
      onChange: () => {},
      emptyLabel: '全部仓库',
      options: [{ value: 'w1', label: '一号仓' }],
    }))
    const warehouseTrigger = document.querySelector('button[aria-label="选择仓库"]')
    await act(async () => warehouseTrigger.click())
    assert.deepEqual([...document.querySelectorAll('[role="dialog"] .choice-select-option')].map(node => node.textContent), ['全部仓库', '一号仓'])
  })
})
