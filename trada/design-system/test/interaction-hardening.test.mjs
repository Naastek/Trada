import assert from 'node:assert/strict'
import test, { afterEach, beforeEach } from 'node:test'
import React, { act, useState } from 'react'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'

const initialDom = new JSDOM('<!doctype html><div></div>')
globalThis.window = initialDom.window
globalThis.document = initialDom.window.document
const { createRoot } = await import('react-dom/client')

const { isComposingEvent } = await tsImport('../src/ime.ts', import.meta.url)
const {
  FloatingPopover,
  createOverlayHandle,
  getOverlayStackIds,
  useOverlayHandle,
} = await tsImport('../src/floating.tsx', import.meta.url)
const { Drawer, HelpTip, Modal } = await tsImport('../src/surfaces.tsx', import.meta.url)
const { ChoiceSelectControl } = await tsImport('../src/choiceSelect.tsx', import.meta.url)
const { SearchField } = await tsImport('../src/form.tsx', import.meta.url)
const { InlineEdit, SegmentedControl } = await tsImport('../src/controls.tsx', import.meta.url)
const { resolveGridKeyAction } = await tsImport('../src/table.tsx', import.meta.url)
const { assertPattern, checkPattern } = await tsImport('../src/patternCheck.ts', import.meta.url)

const h = React.createElement
let dom
let root

beforeEach(() => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'Element', 'Node', 'KeyboardEvent', 'MouseEvent', 'Event']) {
    globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  }
  window.matchMedia = () => ({ matches: true })
  Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: 768, configurable: true })
  Object.defineProperty(window.HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get() { return this.classList.contains('trada-floating-layer') ? 240 : 96 },
  })
  Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get() { return this.classList.contains('trada-floating-layer') ? 120 : 32 },
  })
  root = createRoot(document.getElementById('root'))
})

afterEach(async () => {
  await act(async () => root.unmount())
  dom.window.close()
})

function makeKeyEvent(key, { isComposing = false, keyCode } = {}) {
  const event = new window.KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    isComposing,
  })
  if (keyCode !== undefined) {
    Object.defineProperty(event, 'keyCode', { value: keyCode })
  }
  return event
}

test('isComposingEvent detects standard composition, Process key, and macOS Safari keyCode 229 fallback', () => {
  assert.equal(isComposingEvent({ key: 'Enter', isComposing: true }), true)
  assert.equal(isComposingEvent({ key: 'Process', isComposing: false }), true)
  assert.equal(isComposingEvent({ key: 'Enter', isComposing: false, keyCode: 229 }), true)
  assert.equal(isComposingEvent({ key: 'Enter', nativeEvent: { isComposing: false, key: 'Enter', keyCode: 229 } }), true)
  assert.equal(isComposingEvent({ key: 'Enter', isComposing: false, keyCode: 13 }), false)
  assert.equal(isComposingEvent(null), false)
})

test('SearchField blocks Enter submit during IME composition including Safari keyCode 229, and submits normally otherwise', async () => {
  let submittedValue = null
  let formSubmits = 0
  function Demo() {
    const [value, setValue] = useState('上海')
    return h('form', { onSubmit: (e) => { e.preventDefault(); formSubmits += 1 } },
      h(SearchField, {
        ariaLabel: '搜索客户',
        value,
        onValueChange: setValue,
        onSubmit: (v) => { submittedValue = v },
      }),
    )
  }
  await act(async () => root.render(h(Demo)))
  const input = document.querySelector('input[type="search"]')

  const composingEnter = makeKeyEvent('Enter', { isComposing: false, keyCode: 229 })
  await act(async () => { input.dispatchEvent(composingEnter) })
  assert.equal(composingEnter.defaultPrevented, true)
  assert.equal(submittedValue, null)
  assert.equal(formSubmits, 0)

  const normalEnter = makeKeyEvent('Enter', { isComposing: false, keyCode: 13 })
  await act(async () => { input.dispatchEvent(normalEnter) })
  assert.equal(submittedValue, '上海')
})

test('InlineEdit and resolveGridKeyAction ignore Enter/Escape during IME composition (keyCode 229)', async () => {
  let committed = null
  await act(async () => root.render(h(InlineEdit, {
    value: '原始名称',
    ariaLabel: '编辑名称',
    onCommit: (next) => { committed = next },
  })))
  await act(async () => { document.querySelector('.trada-inline-edit__display').click() })
  const input = document.querySelector('.trada-inline-edit__input')
  assert.ok(input)

  await act(async () => { input.dispatchEvent(makeKeyEvent('Enter', { isComposing: false, keyCode: 229 })) })
  assert.ok(document.querySelector('.trada-inline-edit__input'), 'Safari 229 Enter must not commit inline edit')
  assert.equal(committed, null)

  await act(async () => { input.dispatchEvent(makeKeyEvent('Escape', { isComposing: false, keyCode: 229 })) })
  assert.ok(document.querySelector('.trada-inline-edit__input'), 'Safari 229 Escape must not cancel inline edit')

  assert.deepEqual(resolveGridKeyAction({ key: 'Enter', keyCode: 229, isComposing: false, editing: true }), { type: 'none' })
  assert.deepEqual(resolveGridKeyAction({ key: 'Escape', isComposing: true, editing: true }), { type: 'none' })
  assert.deepEqual(resolveGridKeyAction({ key: 'Process', editing: false }), { type: 'none' })
})

test('ChoiceSelectControl ignores Escape during IME composition (keyCode 229) and closes on normal Escape', async () => {
  const options = Array.from({ length: 9 }, (_, i) => ({ value: `v${i}`, label: `选项${i}` }))
  await act(async () => root.render(h(ChoiceSelectControl, {
    label: '渠道',
    selectedValues: [],
    onSelectedValuesChange: () => {},
    options,
  })))
  const trigger = document.querySelector('[role="combobox"]')
  await act(async () => { trigger.click() })
  assert.equal(trigger.getAttribute('aria-expanded'), 'true')
  const search = document.querySelector('.choice-select-popover input[type="search"]')
  assert.ok(search)

  await act(async () => { search.dispatchEvent(makeKeyEvent('Escape', { isComposing: false, keyCode: 229 })) })
  assert.equal(trigger.getAttribute('aria-expanded'), 'true')

  await act(async () => { search.dispatchEvent(makeKeyEvent('Escape', { isComposing: false, keyCode: 27 })) })
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')
})

test('nested Modal -> FloatingPopover and Drawer -> Modal unwind strictly top-most on Escape', async () => {
  const closedEvents = []
  function NestedDemo() {
    const [modalOpen, setModalOpen] = useState(true)
    const [popoverOpen, setPopoverOpen] = useState(true)
    const anchorRef = React.useRef(null)
    return h(Modal, {
      open: modalOpen,
      title: '外层编辑弹窗',
      onBeforeClose: (event) => {
        closedEvents.push({ target: 'modal', reason: event.reason, source: event.source })
      },
      onClose: () => {
        setModalOpen(false)
      },
    },
      h('button', { ref: anchorRef, type: 'button' }, '打开菜单'),
      h(FloatingPopover, {
        open: popoverOpen,
        anchorRef,
        label: '内层浮层',
        onBeforeClose: (event) => {
          closedEvents.push({ target: 'popover', reason: event.reason, source: event.source })
        },
        onClose: () => {
          setPopoverOpen(false)
        },
      }, h('button', { type: 'button' }, '子项')),
    )
  }

  await act(async () => root.render(h(NestedDemo)))
  assert.equal(getOverlayStackIds().length, 2)

  // Safari 229 Escape must close neither
  await act(async () => { document.dispatchEvent(makeKeyEvent('Escape', { isComposing: false, keyCode: 229 })) })
  assert.equal(closedEvents.length, 0)

  // First Escape closes only the inner popover
  await act(async () => { document.dispatchEvent(makeKeyEvent('Escape')) })
  assert.deepEqual(closedEvents, [{ target: 'popover', reason: 'escape-key', source: 'keyboard' }])
  assert.equal(getOverlayStackIds().length, 1)

  // Second Escape closes the outer modal
  await act(async () => { document.dispatchEvent(makeKeyEvent('Escape')) })
  assert.deepEqual(closedEvents, [
    { target: 'popover', reason: 'escape-key', source: 'keyboard' },
    { target: 'modal', reason: 'escape-key', source: 'keyboard' },
  ])
  assert.equal(getOverlayStackIds().length, 0)
})

test('top Modal with closeOnEscape=false blocks Escape from leaking to an underlying Drawer', async () => {
  let drawerClosed = 0
  let modalClosed = 0
  await act(async () => root.render(h(Drawer, {
    open: true,
    title: '底层抽屉',
    onClose: () => { drawerClosed += 1 },
  }, h(Modal, {
    open: true,
    title: '阻塞确认',
    closeOnEscape: false,
    onClose: () => { modalClosed += 1 },
  }, '请先处理'))))

  await act(async () => { document.dispatchEvent(makeKeyEvent('Escape')) })
  assert.equal(modalClosed, 0)
  assert.equal(drawerClosed, 0)
})

test('Modal, Drawer and FloatingPopover expose structured close reasons and support cancellation via onBeforeClose', async () => {
  const seen = []
  let allowDismiss = false
  function DirtyModalDemo() {
    const [open, setOpen] = useState(true)
    return h(Modal, {
      open,
      title: '未保存表单',
      onBeforeClose: (event) => {
        seen.push({ phase: 'before', reason: event.reason, source: event.source })
        if (!allowDismiss && (event.reason === 'backdrop-press' || event.reason === 'escape-key')) {
          event.cancel()
        }
      },
      onClose: () => {
        seen.push({ phase: 'close' })
        setOpen(false)
      },
    }, h('input', { 'aria-label': '备注' }))
  }

  await act(async () => root.render(h(DirtyModalDemo)))
  const backdrop = document.querySelector('.modal-backdrop')
  await act(async () => { backdrop.click() })
  await act(async () => { document.dispatchEvent(makeKeyEvent('Escape')) })
  assert.ok(document.querySelector('[role="dialog"]'), 'Dirty modal stays open when backdrop/Escape is canceled')
  assert.deepEqual(seen, [
    { phase: 'before', reason: 'backdrop-press', source: 'pointer' },
    { phase: 'before', reason: 'escape-key', source: 'keyboard' },
  ])

  // Explicit close button is allowed through
  await act(async () => { document.querySelector('button[aria-label="关闭弹窗"]').click() })
  assert.equal(document.querySelector('[role="dialog"]'), null)
  assert.deepEqual(seen.slice(-2), [
    { phase: 'before', reason: 'close-button', source: 'pointer' },
    { phase: 'close' },
  ])
})

test('single-overlay multi-trigger controller switches payload and anchor in place across table rows', async () => {
  const sharedStore = createOverlayHandle()
  const rows = [
    { id: 'r1', name: '批次 A', top: 80 },
    { id: 'r2', name: '批次 B', top: 140 },
    { id: 'r3', name: '批次 C', top: 200 },
  ]

  function TableRowTriggers() {
    const handle = useOverlayHandle(sharedStore)
    return h('div', null, rows.map((row) => {
      const triggerProps = handle.getTriggerProps(row.id, row, { ariaHaspopup: 'menu', controlsId: 'row-actions-menu' })
      return h('button', {
        key: row.id,
        type: 'button',
        ...triggerProps,
        ref: (node) => {
          triggerProps.ref(node)
          if (node) {
            node.getBoundingClientRect = () => ({ left: 100, right: 180, top: row.top, bottom: row.top + 32, width: 80, height: 32 })
          }
        },
      }, `操作 ${row.name}`)
    }))
  }

  function SharedRowPopover() {
    const handle = useOverlayHandle(sharedStore)
    return h(FloatingPopover, {
      id: 'row-actions-menu',
      handle,
      label: '行操作菜单',
      role: 'menu',
      placement: 'bottom-start',
    }, handle.payload ? h('button', { role: 'menuitem', type: 'button' }, `编辑 ${handle.payload.name}`) : null)
  }

  await act(async () => root.render(h(React.Fragment, null, h(TableRowTriggers), h(SharedRowPopover))))
  const buttons = document.querySelectorAll('[data-overlay-trigger-id]')
  assert.equal(buttons.length, 3)
  assert.equal(document.querySelectorAll('.trada-floating-layer').length, 0)

  // Click row 1
  await act(async () => { buttons[0].click() })
  assert.equal(document.querySelectorAll('.trada-floating-layer').length, 1)
  assert.equal(buttons[0].getAttribute('aria-expanded'), 'true')
  assert.equal(buttons[1].getAttribute('aria-expanded'), 'false')
  assert.match(document.querySelector('[role="menu"]').textContent, /编辑 批次 A/)
  assert.equal(document.querySelector('.trada-floating-layer').style.top, '120px')

  // Pointerdown + click on row 2 switches payload and repositions without closing
  await act(async () => {
    buttons[1].dispatchEvent(new window.Event('pointerdown', { bubbles: true }))
    buttons[1].click()
  })
  assert.equal(document.querySelectorAll('.trada-floating-layer').length, 1)
  assert.equal(buttons[0].getAttribute('aria-expanded'), 'false')
  assert.equal(buttons[1].getAttribute('aria-expanded'), 'true')
  assert.match(document.querySelector('[role="menu"]').textContent, /编辑 批次 B/)
  assert.equal(document.querySelector('.trada-floating-layer').style.top, '180px')

  // Clicking active row 2 again toggles closed
  await act(async () => { buttons[1].click() })
  assert.equal(document.querySelectorAll('.trada-floating-layer').length, 0)
  assert.equal(buttons[1].getAttribute('aria-expanded'), 'false')
})

test('checkPattern and assertPattern validate real @trada/ui components and flag broken ARIA', async () => {
  // 1. Modal dialog pattern with live Tab wrap probe
  await act(async () => root.render(h(Modal, { open: true, title: '核对单据', onClose: () => {} },
    h('button', { type: 'button' }, '第一步'),
    h('button', { type: 'button' }, '第二步'),
  )))
  const dialogResult = assertPattern(document.body, 'dialog', { probeKeyboard: true })
  assert.equal(dialogResult.passed, true)
  assert.ok(dialogResult.checkedRules.includes('dialog.tab-wrap'))

  // 2. FloatingPopover menu pattern with Arrow/Home/End probe
  const anchor = document.createElement('button')
  document.body.append(anchor)
  anchor.getBoundingClientRect = () => ({ left: 100, right: 180, top: 100, bottom: 132, width: 80, height: 32 })
  await act(async () => root.render(h(FloatingPopover, {
    open: true,
    anchorRef: { current: anchor },
    label: '批量菜单',
    role: 'menu',
    onClose: () => {},
  },
    h('button', { role: 'menuitem', type: 'button' }, '导出'),
    h('button', { role: 'menuitem', type: 'button' }, '归档'),
  )))
  assertPattern(document.body, 'menu', { probeKeyboard: true })

  // 3. ChoiceSelectControl combobox + listbox
  await act(async () => root.render(h(ChoiceSelectControl, {
    label: '仓库',
    selectedValues: ['wh1'],
    onSelectedValuesChange: () => {},
    options: [
      { value: 'wh1', label: '一号仓' },
      { value: 'wh2', label: '二号仓' },
    ],
  })))
  const combobox = document.querySelector('[role="combobox"]')
  assertPattern(document.body, 'combobox', { trigger: combobox })
  await act(async () => { combobox.click() })
  assertPattern(document.body, 'combobox', { trigger: combobox })
  assertPattern(document.body, 'listbox', { probeKeyboard: true })

  // 4. HelpTip tooltip
  await act(async () => root.render(h(HelpTip, { label: '口径说明', content: '按含税金额统计' })))
  const tipTrigger = document.querySelector('.panel-title-help')
  await act(async () => { tipTrigger.click() })
  assertPattern(document.body, 'tooltip', { trigger: tipTrigger })

  // 5. SegmentedControl tabs with roving tabindex + ArrowRight probe
  await act(async () => root.render(h(SegmentedControl, {
    ariaLabel: '视图切换',
    value: 'list',
    onChange: () => {},
    options: [
      { value: 'list', label: '列表' },
      { value: 'board', label: '看板' },
    ],
  })))
  assertPattern(document.body, 'tabs', { probeKeyboard: true })

  // 6. RadioGroup ARIA + arrow contract
  const radioGroup = document.createElement('div')
  radioGroup.setAttribute('role', 'radiogroup')
  radioGroup.setAttribute('aria-label', '审批方式')
  const r1 = document.createElement('button')
  r1.setAttribute('role', 'radio')
  r1.setAttribute('aria-checked', 'true')
  r1.textContent = '单人审批'
  const r2 = document.createElement('button')
  r2.setAttribute('role', 'radio')
  r2.setAttribute('aria-checked', 'false')
  r2.textContent = '会签审批'
  radioGroup.append(r1, r2)
  document.body.append(radioGroup)
  assertPattern(radioGroup, 'radiogroup')
  radioGroup.remove()

  // 7. Negative case: broken dialog missing aria-modal and accessible name
  const broken = document.createElement('div')
  broken.setAttribute('role', 'dialog')
  const brokenResult = checkPattern(broken, 'dialog')
  assert.equal(brokenResult.passed, false)
  assert.ok(brokenResult.violations.some((v) => v.rule === 'dialog.accessible-name'))
  assert.ok(brokenResult.violations.some((v) => v.rule === 'dialog.aria-modal'))
  assert.throws(() => assertPattern(broken, 'dialog'), /Pattern "dialog" failed/)
})

test('Modal portals to document.body above sibling Drawer, layers nested Modals, and ignores text-selection drags onto backdrop', async () => {
  function DrawerAndModalDemo() {
    const [drawerOpen, setDrawerOpen] = useState(true)
    const [modalOpen, setModalOpen] = useState(false)
    const [nestedOpen, setNestedOpen] = useState(false)
    return h(React.Fragment, null,
      h(Drawer, {
        open: drawerOpen,
        title: '成员详情抽屉',
        onClose: () => setDrawerOpen(false),
      }, h('button', { type: 'button', id: 'open-modal-btn', onClick: () => setModalOpen(true) }, '打开弹窗')),
      h(Modal, {
        open: modalOpen,
        title: '一次性临时密码已生成',
        onClose: () => setModalOpen(false),
      },
        h('code', { id: 'temp-pwd-code' }, 'Aa1-temp-secret'),
        h('button', { type: 'button', id: 'open-nested-btn', onClick: () => setNestedOpen(true) }, '打开内层'),
        h(Modal, {
          open: nestedOpen,
          title: '二级确认',
          onClose: () => setNestedOpen(false),
        }, h('p', null, '二级内容')),
      ),
    )
  }

  await act(async () => root.render(h(DrawerAndModalDemo)))
  const drawerBackdrop = document.body.querySelector('.drawer-backdrop')
  assert.equal(drawerBackdrop?.parentElement, document.body)

  await act(async () => { document.getElementById('open-modal-btn').click() })
  const modalBackdrop = document.body.querySelector('.modal-backdrop')
  assert.equal(modalBackdrop?.parentElement, document.body, 'Modal must portal to document.body rather than staying inside #root')
  assert.equal(document.getElementById('root').querySelector('.modal-backdrop'), null)
  assert.ok(
    Boolean(drawerBackdrop.compareDocumentPosition(modalBackdrop) & window.Node.DOCUMENT_POSITION_FOLLOWING),
    'Modal opened after Drawer must follow Drawer in document.body',
  )

  // Dragging text selection from inside the modal panel onto the backdrop must not dismiss the modal
  const codeNode = document.getElementById('temp-pwd-code')
  await act(async () => {
    codeNode.dispatchEvent(new window.Event('pointerdown', { bubbles: true }))
    modalBackdrop.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  })
  assert.ok(document.querySelector('[role="dialog"][aria-label="一次性临时密码已生成"]'), 'selection drag ending on backdrop must keep modal open')

  // Nested modal gets elevated z-index over outer modal
  await act(async () => { document.getElementById('open-nested-btn').click() })
  const nestedBackdrop = document.querySelector('[role="dialog"][aria-label="二级确认"]')?.closest('.modal-backdrop')
  assert.equal(nestedBackdrop?.parentElement, document.body)
  assert.equal(nestedBackdrop?.style.zIndex, 'calc(var(--trada-z-modal) + 1)')

  // Escape unwinds strictly top-most: nested -> outer modal -> drawer
  await act(async () => { document.dispatchEvent(makeKeyEvent('Escape')) })
  assert.equal(document.querySelector('[role="dialog"][aria-label="二级确认"]'), null)
  assert.ok(document.querySelector('[role="dialog"][aria-label="一次性临时密码已生成"]'))
  assert.ok(document.querySelector('[role="dialog"][aria-label="成员详情抽屉"]'))

  await act(async () => { document.dispatchEvent(makeKeyEvent('Escape')) })
  assert.equal(document.querySelector('[role="dialog"][aria-label="一次性临时密码已生成"]'), null)
  assert.ok(document.querySelector('[role="dialog"][aria-label="成员详情抽屉"]'), 'closing Modal must not close underlying Drawer')

  await act(async () => { document.dispatchEvent(makeKeyEvent('Escape')) })
  assert.equal(document.querySelector('[role="dialog"][aria-label="成员详情抽屉"]'), null)
})
