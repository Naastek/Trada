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
const { Button, ButtonGroup, CopyButton, InlineEdit, RollingNumber, SegmentedControl } = await tsImport('../src/controls.tsx', import.meta.url)
const { Checkbox, Switch } = await tsImport('../src/checkbox.tsx', import.meta.url)
const { DocumentViewportToolbar, EvidenceMarker, FieldProvenance, useDocumentTouchZoom, useEvidenceSync } = await tsImport('../src/evidence.tsx', import.meta.url)
const { Field, SearchField, TextAreaField, SelectField, FileInput, NumericField, focusFirstInvalidField } = await tsImport('../src/form.tsx', import.meta.url)
const { CollapsiblePanel, Modal, ModalActions, Drawer } = await tsImport('../src/surfaces.tsx', import.meta.url)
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

test('Drawer portals to body, focuses heading by default, supports bottom sheet props, and closes on Escape', async () => {
  let closed = false
  dom.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
  await render(h(Drawer, { open: true, side: 'bottom', maxHeight: '75dvh', title: '详情抽屉', onClose: () => { closed = true } }, h('p', null, '正文内容')))
  const backdrop = document.body.querySelector('.drawer-backdrop')
  const dialog = document.body.querySelector('.drawer-panel[role="dialog"]')
  assert.ok(backdrop)
  assert.ok(dialog)
  assert.equal(backdrop.dataset.side, 'bottom')
  assert.equal(backdrop.dataset.mobilePlacement, 'bottom')
  assert.equal(dialog.style.getPropertyValue('--drawer-max-height'), '75dvh')
  assert.ok(dialog.querySelector('.drawer-sheet-handle'))
  assert.equal(document.activeElement?.tagName, 'H2')
  assert.equal(document.activeElement?.textContent, '详情抽屉')
  await act(async () => dialog.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  assert.equal(closed, true)
})

test('Modal mobilePresentation="sheet" sets mobile sheet contract attributes and handle', async () => {
  dom.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
  await render(h(Modal, { open: true, mobilePresentation: 'sheet', title: '编辑资料', onClose: () => {} }, h('p', null, '表单')))
  const backdrop = document.querySelector('.modal-backdrop')
  const panel = document.querySelector('.modal-panel')
  assert.equal(backdrop.dataset.mobilePresentation, 'sheet')
  assert.equal(panel.dataset.mobilePresentation, 'sheet')
  assert.ok(panel.querySelector('.modal-sheet-handle'))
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

test('EvidenceMarker supports semantic tones with non-color corner badges and active pulse class', async () => {
  await render(h('div', null,
    h(EvidenceMarker, { label: '冲突税额', tone: 'conflict', active: true, onActivate() {} }, '3.14'),
    h(EvidenceMarker, { label: '一致金额', tone: 'match', showToneBadge: true, onActivate() {} }, '48.00'),
  ))
  const markers = [...document.querySelectorAll('.trada-evidence-marker')]
  assert.equal(markers[0].getAttribute('data-tone'), 'conflict')
  assert.ok(markers[0].classList.contains('trada-evidence-marker--conflict'))
  assert.ok(markers[0].classList.contains('trada-evidence-marker--active'))
  assert.ok(markers[0].querySelector('.trada-evidence-marker__badge--conflict'))
  assert.equal(markers[1].getAttribute('data-tone'), 'match')
  assert.ok(markers[1].querySelector('.trada-evidence-marker__badge--match'))
})

test('FieldProvenance opens source excerpt popover with locate and revert actions without synthetic confidence', async () => {
  dom.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
  let located = 0
  let reverted = 0
  await render(h(FieldProvenance, {
    source: 'edited',
    location: '第 2 页',
    excerpt: '含税金额合计：¥1,280.00',
    originalValue: '1280.00',
    onLocate: () => { located++ },
    onRevert: () => { reverted++ },
  }))
  const trigger = document.querySelector('.trada-field-provenance--interactive')
  assert.ok(trigger)
  assert.match(trigger.textContent, /人工已改/)
  await act(async () => { trigger.click() })
  const popover = document.querySelector('.trada-field-provenance__popover')
  assert.ok(popover)
  assert.match(popover.textContent, /第 2 页/)
  assert.match(popover.textContent, /含税金额合计：¥1,280\.00/)
  assert.match(popover.textContent, /1280\.00/)
  const locateBtn = Array.from(popover.querySelectorAll('button')).find(b => b.textContent.includes('定位原件'))
  const revertBtn = Array.from(popover.querySelectorAll('button')).find(b => b.textContent.includes('恢复原值'))
  assert.ok(locateBtn && revertBtn)
  await act(async () => { locateBtn.click() })
  assert.equal(located, 1)
  await act(async () => { trigger.click() })
  const revertBtn2 = Array.from(document.querySelectorAll('.trada-field-provenance__popover button')).find(b => b.textContent.includes('恢复原值'))
  await act(async () => { revertBtn2.click() })
  assert.equal(reverted, 1)
})

test('DocumentViewportToolbar controls page, zoom, fitHeight/fitWidth, issue jump and leaves browser zoom shortcuts untouched', async () => {
  let page = 1
  let zoom = 1
  let fitClicks = 0
  let issueIndex = 0
  const renderBar = (extraProps = {}) => render(h(DocumentViewportToolbar, {
    page,
    pageCount: 4,
    onPageChange: (next) => { page = next },
    zoom,
    onZoomChange: (next) => { zoom = next },
    onFitHeight: () => { fitClicks++ },
    issueCount: 3,
    activeIssueIndex: issueIndex,
    onPrevIssue: () => { issueIndex = Math.max(0, issueIndex - 1) },
    onNextIssue: () => { issueIndex = Math.min(2, issueIndex + 1) },
    ...extraProps,
  }))
  await renderBar()
  await act(async () => { document.querySelector('button[aria-label="下一页"]').click() })
  assert.equal(page, 2)
  await act(async () => { document.querySelector('button[aria-label="放大"]').click() })
  assert.equal(zoom, 1.25)
  const fitHeightBtn = document.querySelector('button[aria-label="适配页高"]')
  assert.ok(fitHeightBtn)
  await act(async () => { fitHeightBtn.click() })
  assert.equal(fitClicks, 1)
  await renderBar()
  // Browser native page zoom shortcuts (Cmd/Ctrl + / - / = / 0) must NEVER be intercepted
  for (const init of [
    { key: '+', ctrlKey: true },
    { key: '=', metaKey: true },
    { key: '-', ctrlKey: true },
    { key: '0', ctrlKey: true },
    { key: '0', metaKey: true },
  ]) {
    const evt = new dom.window.KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true })
    await act(async () => { dom.window.dispatchEvent(evt) })
    assert.equal(evt.defaultPrevented, false)
  }
  assert.equal(zoom, 1.25)
  await act(async () => {
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true }))
  })
  assert.equal(issueIndex, 1)
  // Legacy onFitWidth prop remains supported
  await renderBar({ onFitHeight: undefined, onFitWidth: () => { fitClicks++ } })
  const fitWidthBtn = document.querySelector('button[aria-label="适应宽度"]')
  assert.ok(fitWidthBtn)
  await act(async () => { fitWidthBtn.click() })
  assert.equal(fitClicks, 2)
})

test('useEvidenceSync scrolls only the preview container and never calls scrollIntoView', async () => {
  dom.window.matchMedia = () => ({ matches: true })
  let pageChangedTo = null
  let scrollCalls = []
  let scrollIntoViewCalls = 0
  let api
  function SyncFixture() {
    api = useEvidenceSync({ onPageChange: (p) => { pageChangedTo = p } })
    return h('div', {
      id: 'preview-container',
      ref: (node) => {
        api.containerRef.current = node
        if (node) {
          node.getBoundingClientRect = () => ({ top: 100, left: 50, width: 400, height: 300, right: 450, bottom: 400 })
          Object.defineProperty(node, 'clientHeight', { configurable: true, value: 300 })
          Object.defineProperty(node, 'clientWidth', { configurable: true, value: 400 })
          node.scrollTo = (options) => { scrollCalls.push(options) }
        }
      },
    },
    h(EvidenceMarker, {
      label: '税额',
      active: api.activeId === 'tax',
      onActivate: () => api.focusEvidence('tax'),
      ref: (node) => {
        if (node) {
          node.getBoundingClientRect = () => ({ top: 520, left: 180, width: 80, height: 24, right: 260, bottom: 544 })
          node.scrollIntoView = () => { scrollIntoViewCalls++ }
        }
        api.registerAnchor('tax')(node)
      },
    }, '¥3.14'))
  }
  await render(h(SyncFixture))
  await act(async () => { api.focusEvidence({ id: 'tax', page: 2 }) })
  assert.equal(pageChangedTo, 2)
  assert.equal(api.activeId, 'tax')
  assert.equal(scrollCalls.length, 1)
  assert.ok(scrollCalls[0].top > 0)
  assert.equal(scrollIntoViewCalls, 0, 'useEvidenceSync must never call scrollIntoView')
})

test('RollingNumber renders exact sr-only text and independent digit columns', async () => {
  await render(h(RollingNumber, { value: 1234.5, prefix: '¥', suffix: ' 元', decimals: 2 }))
  assert.equal(document.querySelector('.sr-only')?.textContent, '¥1,234.50 元')
  assert.equal(document.querySelectorAll('.trada-rolling-number__col').length, 6)
  await render(h(RollingNumber, { value: 2345.75, prefix: '¥', suffix: ' 元', decimals: 2 }))
  assert.equal(document.querySelector('.sr-only')?.textContent, '¥2,345.75 元')
})

test('InlineEdit enters edit mode, commits on Enter, and cancels on Escape', async () => {
  let committed = '上海洋山保税仓'
  await render(h(InlineEdit, {
    ariaLabel: '仓库简称',
    value: committed,
    onCommit: (next) => { committed = next },
  }))
  const trigger = document.querySelector('.trada-inline-edit__display')
  assert.equal(trigger?.textContent, '上海洋山保税仓')
  await act(async () => trigger.click())
  const input = document.querySelector('.trada-inline-edit__input')
  assert.ok(input)
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
    setter.call(input, '天津港冷链一库')
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  assert.equal(committed, '天津港冷链一库')
})

test('ButtonGroup renders dividers and hides adjacent dividers when a slot receives focus', async () => {
  await render(h(ButtonGroup, { ariaLabel: '工具组' },
    h('button', { type: 'button' }, '缩小'),
    h('button', { type: 'button' }, '100%'),
    h('button', { type: 'button' }, '放大'),
  ))
  const dividers = [...document.querySelectorAll('.trada-button-group__divider')]
  assert.equal(dividers.length, 2)
  assert.equal(dividers[0].getAttribute('data-hidden'), null)
  const buttons = [...document.querySelectorAll('.trada-button-group__slot button')]
  await act(async () => { buttons[1].focus() })
  assert.equal(dividers[0].getAttribute('data-hidden'), 'true')
  assert.equal(dividers[1].getAttribute('data-hidden'), 'true')
})

test('NumericField stepper clamps to min/max and announces boundary limit without losing focus', async () => {
  let current = '0'
  const renderStep = () => render(h(NumericField, {
    label: '安全库存',
    value: current,
    integer: true,
    min: 0,
    max: 2,
    step: 1,
    showStepper: true,
    onChange: (next) => { current = next },
  }))
  await renderStep()
  const dec = document.querySelector('button[aria-label="减少"]')
  const inc = document.querySelector('button[aria-label="增加"]')
  assert.equal(dec.getAttribute('aria-disabled'), 'true')
  await act(async () => { dec.click() })
  assert.equal(current, '0')
  assert.equal(document.querySelector('.numeric-control__limit-hint')?.textContent, '最低为 0')
  await act(async () => { inc.click() })
  assert.equal(current, '1')
})

test('CollapsiblePanel keeps smooth grid wrapper and marks collapsed region inert', async () => {
  await render(h(CollapsiblePanel, { title: '明细区域' }, h('button', { type: 'button' }, '内部按钮')))
  const toggle = document.querySelector('.collapse-title')
  const grid = document.querySelector('.collapsible-panel__grid')
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(grid.getAttribute('data-open'), 'false')
  assert.equal(grid.hasAttribute('inert'), true)
  await act(async () => { toggle.click() })
  assert.equal(toggle.getAttribute('aria-expanded'), 'true')
  assert.equal(grid.getAttribute('data-open'), 'true')
  assert.equal(grid.hasAttribute('inert'), false)
})

test('Checkbox renders morphing SVG path and Switch tracks tactile held state', async () => {
  let checked = true
  await render(h('div', null,
    h(Checkbox, { ariaLabel: '全选', checked: 'mixed', onCheckedChange: () => undefined }),
    h(Switch, { ariaLabel: '启用', checked, onCheckedChange: (next) => { checked = next } }),
  ))
  const path = document.querySelector('.trada-checkbox__path')
  assert.ok(path?.getAttribute('d')?.includes('8.2'))
  const sw = document.querySelector('[role="switch"]')
  await act(async () => { sw.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true })) })
  assert.equal(sw.getAttribute('data-held'), 'true')
  await act(async () => { sw.dispatchEvent(new dom.window.Event('pointerup', { bubbles: true })) })
  assert.equal(sw.getAttribute('data-held'), null)
})

test('Drawer bottom sheet and Modal sheet support drag-to-dismiss while respecting closeOnBackdrop={false}', async () => {
  let drawerClosed = 0
  let modalClosed = 0
  dom.window.matchMedia = (query) => ({ matches: query.includes('max-width: 767px'), addEventListener() {}, removeEventListener() {} })
  const fire = (target, type, clientY, pointerId = 3) => {
    const event = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: 180, clientY })
    Object.defineProperty(event, 'pointerId', { value: pointerId })
    target.dispatchEvent(event)
  }

  await render(h(Drawer, { open: true, side: 'bottom', title: '筛选抽屉', onClose: () => { drawerClosed++ } }, h('p', null, '正文')))
  const handle = document.body.querySelector('.drawer-panel .trada-sheet-handle-zone')
  assert.ok(handle)
  await act(async () => { fire(handle, 'pointerdown', 100) })
  await act(async () => { fire(dom.window, 'pointermove', 250) })
  await act(async () => { fire(dom.window, 'pointerup', 250) })
  assert.equal(drawerClosed, 1)

  await render(h(Modal, { open: true, mobilePresentation: 'sheet', closeOnBackdrop: false, title: '锁定弹窗', onClose: () => { modalClosed++ } }, h('p', null, '内容')))
  const lockedHandle = document.querySelector('.modal-panel .trada-sheet-handle-zone')
  await act(async () => { fire(lockedHandle, 'pointerdown', 100) })
  await act(async () => { fire(dom.window, 'pointermove', 260) })
  await act(async () => { fire(dom.window, 'pointerup', 260) })
  assert.equal(modalClosed, 0)
})

test('Switch, CopyButton, and NumericField boundary trigger subtle haptics and degrade silently under reduced motion', async () => {
  const vibrated = []
  const origVibrate = Object.getOwnPropertyDescriptor(globalThis.navigator, 'vibrate')
  const origClipboard = Object.getOwnPropertyDescriptor(globalThis.navigator, 'clipboard')
  Object.defineProperty(globalThis.navigator, 'vibrate', { configurable: true, value: (pattern) => { vibrated.push(pattern); return true } })
  Object.defineProperty(globalThis.navigator, 'clipboard', { configurable: true, value: { writeText: async () => undefined } })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  try {
    await render(h('div', null,
      h(Switch, { ariaLabel: '开关', checked: false, onCheckedChange: () => {} }),
      h(CopyButton, { value: 'INV-001' }),
      h(NumericField, { label: '数量', value: '0', min: 0, showStepper: true, onChange: () => {} }),
    ))
    await act(async () => { document.querySelector('[role="switch"]').click() })
    await act(async () => { document.querySelector('.trada-copy-button').click(); await Promise.resolve() })
    await act(async () => { document.querySelector('button[aria-label="减少"]').click() })
    assert.deepEqual(vibrated, [8, 12, [10, 28, 10]])

    dom.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
    await act(async () => { document.querySelector('[role="switch"]').click() })
    assert.equal(vibrated.length, 3, 'haptics must be suppressed when prefers-reduced-motion is active')
  } finally {
    if (origVibrate) Object.defineProperty(globalThis.navigator, 'vibrate', origVibrate)
    else delete globalThis.navigator.vibrate
    if (origClipboard) Object.defineProperty(globalThis.navigator, 'clipboard', origClipboard)
    else delete globalThis.navigator.clipboard
  }
})

test('mobile inputs emit semantic inputMode/enterKeyHint and SegmentedControl tracks horizontal overflow state', async () => {
  await render(h('div', null,
    h(Field, { label: '邮箱', type: 'email', value: '', onChange: () => {} }),
    h(Field, { label: '电话', type: 'tel', value: '', onChange: () => {} }),
    h(SearchField, { ariaLabel: '搜索单号', value: '', onValueChange: () => {} }),
    h(NumericField, { label: '金额', value: '10', onChange: () => {} }),
    h(SegmentedControl, {
      ariaLabel: '视图',
      options: [{ value: 'a', label: '第一项' }, { value: 'b', label: '第二项' }, { value: 'c', label: '第三项' }],
      value: 'a',
      onChange: () => {},
    }),
  ))
  const inputs = [...document.querySelectorAll('input')]
  assert.equal(inputs[0].getAttribute('inputmode'), 'email')
  assert.equal(inputs[1].getAttribute('inputmode'), 'tel')
  assert.equal(inputs[2].getAttribute('inputmode'), 'search')
  assert.equal(inputs[2].getAttribute('enterkeyhint'), 'search')
  assert.equal(inputs[3].getAttribute('enterkeyhint'), 'done')

  const seg = document.querySelector('.trada-segmented-control')
  Object.defineProperties(seg, { clientWidth: { configurable: true, value: 120 }, scrollWidth: { configurable: true, value: 260 } })
  seg.scrollLeft = 0
  await act(async () => { seg.dispatchEvent(new dom.window.Event('scroll')) })
  assert.equal(seg.dataset.canScrollX, 'true')
  assert.equal(seg.dataset.scrolledX, 'false')
  assert.equal(seg.dataset.scrolledXEnd, 'true')
  seg.scrollLeft = 40
  await act(async () => { seg.dispatchEvent(new dom.window.Event('scroll')) })
  assert.equal(seg.dataset.scrolledX, 'true')
  assert.equal(seg.dataset.scrolledXEnd, 'true')
})

test('useDocumentTouchZoom handles two-finger pinch zoom and double-tap zoom toggle', async () => {
  let zoom = 1
  let hook
  function ZoomFixture() {
    hook = useDocumentTouchZoom({ zoom, onZoomChange: (next) => { zoom = next }, minZoom: 0.5, maxZoom: 2.5 })
    return h('div', {
      id: 'zoom-viewport',
      ...hook.touchHandlers,
      ref: (node) => {
        hook.viewportRef.current = node
        if (node) node.getBoundingClientRect = () => ({ left: 0, top: 0, width: 320, height: 480, right: 320, bottom: 480 })
      },
    })
  }
  await render(h(ZoomFixture))
  const vp = document.getElementById('zoom-viewport')
  const dispatchTouch = (type, touches, changedTouches = touches) => {
    const event = new dom.window.Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'touches', { value: touches.map(([clientX, clientY]) => ({ clientX, clientY })) })
    Object.defineProperty(event, 'changedTouches', { value: changedTouches.map(([clientX, clientY]) => ({ clientX, clientY })) })
    vp.dispatchEvent(event)
  }
  // Pinch out 100px -> 160px => 1.6x
  await act(async () => {
    dispatchTouch('touchstart', [[100, 200], [200, 200]])
    dispatchTouch('touchmove', [[70, 200], [230, 200]])
    dispatchTouch('touchend', [])
  })
  assert.equal(zoom, 1.6)
  await render(h(ZoomFixture))
  // Double-tap resets from > 1x back to 1x
  await act(async () => {
    dispatchTouch('touchstart', [[150, 200]])
    dispatchTouch('touchend', [], [[150, 200]])
    dispatchTouch('touchstart', [[150, 200]])
    dispatchTouch('touchend', [], [[150, 200]])
  })
  assert.equal(zoom, 1)
})
