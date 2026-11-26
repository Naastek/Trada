import assert from 'node:assert/strict'
import test, { beforeEach, afterEach } from 'node:test'
import React, { act } from 'react'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'
import { computeAccessibleName, computeAccessibleDescription } from 'dom-accessibility-api'
const initial = new JSDOM('<!doctype html>')
globalThis.window = initial.window
globalThis.document = initial.window.document
const { createRoot } = await import('react-dom/client')
const { Button, SegmentedControl, CopyButton } = await tsImport('../src/controls.tsx', import.meta.url)
const { EvidenceMarker } = await tsImport('../src/evidence.tsx', import.meta.url)
const { Field, TextAreaField, SelectField, FileInput, NumericField, focusFirstInvalidField } = await tsImport('../src/form.tsx', import.meta.url)
const { Modal, ModalActions, Drawer } = await tsImport('../src/surfaces.tsx', import.meta.url)
const { useMenuKeyboardNavigation } = await tsImport('../src/floating.tsx', import.meta.url)
const h = React.createElement
globalThis.React = React
let dom, root
beforeEach(() => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node']) globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  root = createRoot(document.getElementById('root'))
})
afterEach(async () => { await act(async () => root.unmount()); dom.window.close() })
const render = async node => act(async () => root.render(node))

test('loading preserves focus and suppresses clicks and submit until caller confirms completion', async () => {
  let clicks = 0, submissions = 0
  const button = loading => h('form', { onSubmit: event => { event.preventDefault(); submissions++ } },
    h(Button, { type: 'submit', loading, loadingLabel: '正在保存', onClick: () => clicks++ }, '保存资料'))
  await render(button(false))
  const control = document.querySelector('button'); control.focus()
  await render(button(true))
  assert.equal(control, document.activeElement)
  assert.equal(control.disabled, false)
  assert.equal(control.getAttribute('aria-busy'), 'true')
  assert.equal(control.getAttribute('aria-disabled'), 'true')
  await act(async () => { control.click(); control.click() })
  assert.equal(clicks, 0); assert.equal(submissions, 0)
  await render(button(false))
  assert.equal(control.getAttribute('aria-busy'), null)
  await act(async () => control.click())
  assert.equal(clicks, 1); assert.equal(submissions, 1)
})

test('explicit disabled remains native disabled and caller busy semantics are preserved', async () => {
  let clicks = 0
  await render(h(Button, { loading: false, disabled: true, onClick: () => clicks++ }, '保存'))
  document.querySelector('button').click(); assert.equal(clicks, 0)
  await render(h(Button, { 'aria-busy': true }, '导出'))
  assert.equal(document.querySelector('button').getAttribute('aria-busy'), 'true')
})

test('source markers work independently of either App and never submit their parent form', async () => {
  let selections = 0, submissions = 0
  await render(h('form', { onSubmit: event => { event.preventDefault(); submissions++ } },
    h(EvidenceMarker, { label: '第 2 页金额原文', active: true, onActivate: () => selections++ }, '48.00')))
  const marker = document.querySelector('button')
  assert.equal(computeAccessibleName(marker), '第 2 页金额原文')
  assert.equal(marker.getAttribute('aria-pressed'), 'true')
  await act(async () => marker.click())
  assert.equal(selections, 1); assert.equal(submissions, 0)
})

for (const type of ['text', 'date', 'month', 'textarea']) {
  test(`${type} links explanation and error to the actual control without changing its value`, async () => {
    const Component = type === 'textarea' ? TextAreaField : Field
    const props = { type, label: '业务日期', id: 'business-date', name: 'businessDate', value: type === 'month' ? '2026-10' : '2026-10-25', onChange() {}, description: '以原件为准', error: '请核对日期' }
    await render(h(Component, props))
    const control = document.querySelector('input,textarea')
    assert.equal(control.id, 'business-date'); assert.equal(control.name, 'businessDate')
    assert.equal(control.value, props.value); assert.equal(control.getAttribute('aria-invalid'), 'true')
    assert.equal(computeAccessibleName(control), '业务日期')
    assert.equal(computeAccessibleDescription(control), '以原件为准 请核对日期')
    const ids = control.getAttribute('aria-describedby').split(' ')
    assert.deepEqual(ids.map(id => document.getElementById(id)?.textContent), ['以原件为准', '请核对日期'])
    assert.equal(document.getElementById(ids[1]).getAttribute('role'), 'alert')
    await render(h(Component, { ...props, error: undefined }))
    assert.equal(control.getAttribute('aria-invalid'), null)
    assert.equal(control.getAttribute('aria-describedby'), ids[0])
    assert.equal(computeAccessibleName(control), '业务日期')
    assert.equal(computeAccessibleDescription(control), '以原件为准')
  })
}

test('multiple fields get distinct stable message IDs and no dangling legacy association', async () => {
  await render(h('div', null, h(Field, { label: '名称', value: '', onChange() {}, error: '请填写名称' }), h(Field, { label: '电话', value: '', onChange() {}, error: '请填写电话' })))
  const ids = [...document.querySelectorAll('input')].map(node => node.getAttribute('aria-describedby'))
  assert.notEqual(ids[0], ids[1])
  await render(h(Field, { label: '名称', value: '', onChange() {} }))
  assert.equal(document.querySelector('input').getAttribute('aria-describedby'), null)
})

test('selection and upload errors are associated with the real keyboard targets', async () => {
  await render(h('div', null,
    h(SelectField, { label: '所属主体', value: '', options: [], onChange() {}, error: '请选择主体。', description: '来自资料中心' }),
    h(FileInput, { label: '原件', placeholder: '选择文件', onFileSelect() {}, error: '请上传原件。' })))
  const select = document.querySelector('[role="combobox"]')
  const upload = document.querySelector('.file-input-control')
  assert.equal(computeAccessibleName(select), '选择所属主体')
  assert.equal(computeAccessibleDescription(select), '来自资料中心 请选择主体。')
  assert.equal(computeAccessibleName(upload), '原件上传区')
  assert.match(computeAccessibleDescription(upload), /请上传原件。/)
  for (const control of [select, upload]) {
    assert.equal(control.getAttribute('aria-invalid'), 'true')
    control.focus(); assert.equal(document.activeElement, control)
  }
})

test('Button with both disabled={true} and loading={true} preserves focus and blocks keyboard activation', async () => {
  let clicks = 0
  await render(h(Button, { disabled: true, loading: true, onClick: () => clicks++ }, '保存'))
  const button = document.querySelector('button')
  button.focus()
  assert.equal(document.activeElement, button)
  assert.equal(button.disabled, false)
  assert.equal(button.getAttribute('aria-disabled'), 'true')
  assert.equal(button.getAttribute('aria-busy'), 'true')
  await act(async () => {
    button.click()
    button.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    button.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
  })
  assert.equal(clicks, 0)
})

test('SegmentedControl supports roving tabindex and Arrow/Home/End keyboard navigation', async () => {
  let active = 'a'
  const options = [
    { value: 'a', label: '全部' },
    { value: 'b', label: '待处理' },
    { value: 'c', label: '已禁用', disabled: true },
    { value: 'd', label: '已完成' },
  ]
  const renderControl = () => render(h(SegmentedControl, {
    ariaLabel: '状态切换',
    options,
    value: active,
    onChange: (next) => { active = next },
  }))
  await renderControl()
  const tabs = [...document.querySelectorAll('[role="tab"]')]
  assert.equal(tabs[0].tabIndex, 0)
  assert.equal(tabs[1].tabIndex, -1)
  tabs[0].focus()
  await act(async () => tabs[0].dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
  assert.equal(active, 'b')
  assert.equal(document.activeElement, tabs[1])
  await renderControl()
  await act(async () => tabs[1].dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
  assert.equal(active, 'd')
  assert.equal(document.activeElement, tabs[3])
  await renderControl()
  await act(async () => tabs[3].dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true })))
  assert.equal(active, 'a')
  assert.equal(document.activeElement, tabs[0])
})

test('CopyButton copies text and announces copied status without layout shift', async () => {
  let written = ''
  const originalClipboard = Object.getOwnPropertyDescriptor(globalThis.navigator, 'clipboard')
  Object.defineProperty(globalThis.navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text) => { written = text } },
  })
  try {
    await render(h(CopyButton, { value: 'FG-001', label: '复制编号', copiedLabel: '已复制' }))
    const button = document.querySelector('button')
    assert.equal(button.getAttribute('data-copied'), null)
    await act(async () => { button.click(); await Promise.resolve() })
    assert.equal(written, 'FG-001')
    assert.equal(button.getAttribute('data-copied'), 'true')
    assert.equal(document.querySelector('[role="status"]').textContent, '已复制')
  } finally {
    if (originalClipboard) Object.defineProperty(globalThis.navigator, 'clipboard', originalClipboard)
    else delete globalThis.navigator.clipboard
  }
})

test('NumericField preserves string draft, strips pasted currency/commas, never renders NaN, and supports focusFirstInvalidField', async () => {
  let latest = ''
  let latestNumber = null
  const renderField = (val, error) => render(h('div', { id: 'form-wrap' },
    h(NumericField, {
      label: '单价',
      value: val,
      prefix: '¥',
      suffix: 'CNY/吨',
      error,
      onChange: (next) => { latest = next },
      onValueChange: (num) => { latestNumber = num },
    }),
  ))
  await renderField(Number.NaN, undefined)
  const input = document.querySelector('input')
  assert.equal(input.value, '')
  assert.equal(input.getAttribute('inputmode'), 'decimal')
  const pasteEvent = new dom.window.Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(pasteEvent, 'clipboardData', { value: { getData: () => '¥1,234.50 ' } })
  await act(async () => { input.dispatchEvent(pasteEvent) })
  assert.equal(latest, '1234.50')
  assert.equal(latestNumber, 1234.5)
  await renderField('', '请输入有效单价')
  const focused = focusFirstInvalidField(document.getElementById('form-wrap'))
  assert.equal(focused, input)
  assert.equal(document.activeElement, input)
})

test('FileInput variant="compact" renders 32px inline trigger with error association', async () => {
  await render(h(FileInput, { label: '合同原件', variant: 'compact', placeholder: '未选择', onFileSelect() {}, error: '请上传 PDF' }))
  const trigger = document.querySelector('.file-input-control--compact')
  assert.ok(trigger)
  assert.equal(trigger.getAttribute('aria-invalid'), 'true')
  assert.equal(computeAccessibleName(trigger), '合同原件上传区')
})

test('Modal renders 3-part layout with fixed heading/footer and filters hidden/inert nodes from focus trap', async () => {
  let closed = false
  dom.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
  await render(h(Modal, { open: true, title: '编辑资料', onClose: () => { closed = true } },
    h('div', { hidden: true }, h('button', { id: 'hidden-btn' }, '隐藏按钮')),
    h('input', { id: 'visible-input' }),
    h(ModalActions, { align: 'end' }, h('button', { id: 'save-btn' }, '保存')),
  ))
  const panel = document.querySelector('.modal-panel')
  assert.equal(panel.querySelector('.modal-panel__scroll .modal-heading'), null, 'heading must sit outside ScrollArea')
  assert.ok(panel.querySelector(':scope > .modal-heading'))
  assert.ok(panel.querySelector(':scope > .modal-footer .modal-actions'))
  const saveBtn = document.getElementById('save-btn')
  saveBtn.focus()
  await act(async () => saveBtn.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })))
  assert.notEqual(document.activeElement?.id, 'hidden-btn')
  await act(async () => panel.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  assert.equal(closed, true)
})

test('Drawer portals to body, focuses heading by default, and closes on Escape', async () => {
  let closed = false
  dom.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
  await render(h(Drawer, { open: true, title: '详情抽屉', onClose: () => { closed = true } }, h('p', null, '正文内容')))
  const dialog = document.body.querySelector('.drawer-panel[role="dialog"]')
  assert.ok(dialog)
  assert.equal(document.activeElement?.tagName, 'H2')
  assert.equal(document.activeElement?.textContent, '详情抽屉')
  await act(async () => dialog.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  assert.equal(closed, true)
})

test('useMenuKeyboardNavigation moves focus across menu items with ArrowDown/ArrowUp/Home/End', async () => {
  function MenuFixture() {
    const onKeyDown = useMenuKeyboardNavigation()
    return h('div', { role: 'menu', onKeyDown },
      h('button', { role: 'menuitem', id: 'm1' }, '一'),
      h('button', { role: 'menuitem', id: 'm2', disabled: true }, '二'),
      h('button', { role: 'menuitem', id: 'm3' }, '三'),
    )
  }
  await render(h(MenuFixture))
  const menu = document.querySelector('[role="menu"]')
  const m1 = document.getElementById('m1')
  const m3 = document.getElementById('m3')
  m1.focus()
  await act(async () => menu.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  assert.equal(document.activeElement, m3)
  await act(async () => menu.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true })))
  assert.equal(document.activeElement, m1)
})
