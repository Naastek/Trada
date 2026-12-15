import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test, { afterEach, beforeEach } from 'node:test'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'
import { collectCssRules, splitSelectorList } from './css-test-utils.mjs'

const { ContextMenu } = await tsImport('../src/contextMenu.tsx', import.meta.url)
const { assertPattern } = await tsImport('../src/patternCheck.ts', import.meta.url)

const h = React.createElement
let dom, root, anchor

beforeEach(() => {
  dom = new JSDOM('<!doctype html><button id="row-anchor">Row</button><div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'KeyboardEvent']) {
    globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  }
  window.matchMedia = () => ({ matches: false })
  Object.defineProperty(window, 'innerWidth', { value: 1440 })
  Object.defineProperty(window, 'innerHeight', { value: 900 })
  Object.defineProperty(window.HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get() {
      return this.classList.contains('trada-floating-layer') ? 212 : 120
    },
  })
  Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get() {
      return this.classList.contains('trada-floating-layer') ? 260 : 28
    },
  })
  anchor = { current: document.getElementById('row-anchor') }
  anchor.current.getBoundingClientRect = () => ({
    left: 200,
    right: 320,
    top: 200,
    bottom: 232,
    width: 120,
    height: 32,
  })
  root = createRoot(document.getElementById('root'))
})

afterEach(async () => {
  await act(async () => root.unmount())
  dom.window.close()
})

async function key(keyName, target = document) {
  await act(async () => {
    target.dispatchEvent(new window.KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true }))
  })
}

test('ContextMenu renders flat legacy items without empty groups or separators and uses compact 212px default width', async () => {
  // Let FloatingPopover use its fallbackWidth (ContextMenu default = 212) near the right viewport edge.
  Object.defineProperty(window.HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get() { return 0 },
  })
  let selected = ''
  let closeArg
  await act(async () => {
    root.render(
      h(ContextMenu, {
        open: true,
        anchorPoint: { x: 1435, y: 180 },
        label: '合同操作',
        items: [
          { key: 'edit', label: '编辑合同', onSelect: () => { selected = 'edit' } },
          { key: 'delete', label: '删除合同', variant: 'danger', onSelect: () => { selected = 'delete' } },
        ],
        onClose: (restore) => { closeArg = restore },
      }),
    )
  })

  const layer = document.querySelector('.trada-floating-layer')
  // viewportWidth 1440, margin 12, fallbackWidth 212 -> maxLeft = 1440 - 212 - 12 = 1216
  assert.equal(layer.style.left, '1216px')
  assert.equal(document.querySelectorAll('[role="group"]').length, 0)
  assert.equal(document.querySelectorAll('[role="separator"]').length, 0)

  const items = Array.from(document.querySelectorAll('[role="menuitem"]'))
  assert.equal(items.length, 2)
  assert.equal(items[0].classList.contains('trada-context-menu__item'), true)
  assert.equal(items[0].classList.contains('secondary-button'), false)
  assert.equal(items[1].classList.contains('trada-context-menu__item--danger'), true)
  assert.equal(items[1].classList.contains('danger-button'), false)

  await act(async () => { items[0].click() })
  assert.equal(selected, 'edit')
  assert.equal(closeArg, false)
})

test('ContextMenu omits header DOM and leading separator when title/subtitle are omitted or blank and preserves aria-label', async () => {
  await act(async () => {
    root.render(
      h(ContextMenu, {
        open: true,
        anchorPoint: { x: 240, y: 180 },
        ariaLabel: '订单 PD-000010 操作菜单',
        title: '   ',
        subtitle: '',
        items: [
          { key: 'lineage', dividerBefore: true, label: '查看履约链路', onSelect: () => {} },
          { key: 'full', group: '签收与调度', label: '足额实收', onSelect: () => {} },
          { key: 'delete', dividerBefore: true, variant: 'danger', label: '删除订单', onSelect: () => {} },
        ],
        onClose: () => {},
      }),
    )
  })

  const menu = document.querySelector('[role="menu"]')
  assert.ok(menu)
  assert.equal(menu.getAttribute('aria-label'), '订单 PD-000010 操作菜单')
  assert.equal(menu.querySelector('.trada-context-menu__header'), null)
  const actions = menu.querySelector('.trada-context-menu__actions')
  assert.equal(actions.firstElementChild?.getAttribute('role'), 'menuitem')
  assert.equal(actions.firstElementChild?.textContent, '查看履约链路')
  assert.equal(menu.querySelectorAll('[role="separator"]').length, 2)

  // Falls back to default accessible label when neither ariaLabel nor label is supplied
  await act(async () => {
    root.render(
      h(ContextMenu, {
        open: true,
        anchorPoint: { x: 240, y: 180 },
        items: [{ key: 'view', label: '查看', onSelect: () => {} }],
        onClose: () => {},
      }),
    )
  })
  assert.equal(document.querySelector('[role="menu"]')?.getAttribute('aria-label'), '操作菜单')
  assert.equal(document.querySelector('.trada-context-menu__header'), null)
})

test('ContextMenu groups consecutive items under aria-labelledby headings and inserts hairline separators without duplicates', async () => {
  await act(async () => {
    root.render(
      h(ContextMenu, {
        open: true,
        anchorPoint: { x: 240, y: 180 },
        title: 'PD-000010',
        subtitle: '紫维艺起酥油 · 正新销售合同',
        items: [
          { key: 'lineage', dividerBefore: true, label: '查看履约链路', onSelect: () => {} },
          { key: 'full', group: '签收与调度', label: '足额实收', onSelect: () => {} },
          { key: 'partial', group: '签收与调度', label: '部分退货', onSelect: () => {} },
          { key: 'expense', group: '费用与票据', label: '登记关联费用', onSelect: () => {} },
          { key: 'invoice', group: '费用与票据', label: '提交关联发票', onSelect: () => {} },
          { key: 'delete', dividerBefore: true, variant: 'danger', label: '删除订单（移入回收站）', onSelect: () => {} },
          { key: 'cancel', variant: 'danger', label: '作废批次', onSelect: () => {} },
        ],
        onClose: () => {},
      }),
    )
  })

  const menu = document.querySelector('[role="menu"]')
  assert.ok(menu)
  assert.equal(menu.querySelector('.trada-context-menu__header strong')?.textContent, 'PD-000010')
  assert.equal(menu.querySelector('.trada-context-menu__header span')?.textContent, '紫维艺起酥油 · 正新销售合同')

  const groups = Array.from(menu.querySelectorAll('[role="group"]'))
  assert.equal(groups.length, 2)
  const firstLabelId = groups[0].getAttribute('aria-labelledby')
  const secondLabelId = groups[1].getAttribute('aria-labelledby')
  assert.equal(document.getElementById(firstLabelId)?.textContent, '签收与调度')
  assert.equal(document.getElementById(secondLabelId)?.textContent, '费用与票据')
  assert.deepEqual(
    Array.from(groups[0].querySelectorAll('[role="menuitem"]')).map((el) => el.textContent),
    ['足额实收', '部分退货'],
  )
  assert.deepEqual(
    Array.from(groups[1].querySelectorAll('[role="menuitem"]')).map((el) => el.textContent),
    ['登记关联费用', '提交关联发票'],
  )

  // Leading dividerBefore on the very first item is suppressed; 3 separators divide 4 sections with no adjacent duplicates.
  const separators = Array.from(menu.querySelectorAll('[role="separator"]'))
  assert.equal(separators.length, 3)
  const actions = menu.querySelector('.trada-context-menu__actions')
  assert.notEqual(actions.firstElementChild?.getAttribute('role'), 'separator')
  for (let i = 1; i < actions.children.length; i += 1) {
    const prevRole = actions.children[i - 1].getAttribute('role')
    const curRole = actions.children[i].getAttribute('role')
    assert.equal(prevRole === 'separator' && curRole === 'separator', false)
  }
})

test('ContextMenu supports dividerBefore between ungrouped items and skips disabled items, headings, and separators during keyboard navigation', async () => {
  let disabledClicks = 0
  let closeCalls = []
  anchor.current.focus()

  await act(async () => {
    root.render(
      h(ContextMenu, {
        open: true,
        anchorPoint: { x: 240, y: 180 },
        initialFocus: true,
        returnFocusRef: anchor,
        items: [
          { key: 'a', label: '查看详情', onSelect: () => {} },
          { key: 'b', dividerBefore: true, label: '复制单号', onSelect: () => {} },
          { key: 'c', group: '调度', label: '禁用项', disabled: true, onSelect: () => { disabledClicks += 1 } },
          { key: 'd', group: '调度', label: '确认收货', onSelect: () => {} },
          { key: 'e', dividerBefore: true, variant: 'danger', label: '删除', onSelect: () => {} },
        ],
        onClose: (restore) => { closeCalls.push(restore) },
      }),
    )
  })

  const menu = document.querySelector('[role="menu"]')
  assert.equal(menu.querySelectorAll('[role="separator"]').length, 3)

  // Disabled item does not fire onSelect or close menu.
  const disabledBtn = Array.from(menu.querySelectorAll('[role="menuitem"]')).find((el) => el.textContent === '禁用项')
  assert.equal(disabledBtn.disabled, true)
  await act(async () => { disabledBtn.click() })
  assert.equal(disabledClicks, 0)
  assert.equal(closeCalls.length, 0)

  // Initial focus lands on first enabled item; arrows skip separators, group labels, and disabled items.
  assert.equal(document.activeElement?.textContent, '查看详情')
  await key('ArrowDown', document.activeElement)
  assert.equal(document.activeElement?.textContent, '复制单号')
  await key('ArrowDown', document.activeElement)
  assert.equal(document.activeElement?.textContent, '确认收货')
  await key('ArrowDown', document.activeElement)
  assert.equal(document.activeElement?.textContent, '删除')
  await key('ArrowDown', document.activeElement)
  assert.equal(document.activeElement?.textContent, '查看详情')
  await key('ArrowUp', document.activeElement)
  assert.equal(document.activeElement?.textContent, '删除')
  await key('Home', document.activeElement)
  assert.equal(document.activeElement?.textContent, '查看详情')
  await key('End', document.activeElement)
  assert.equal(document.activeElement?.textContent, '删除')

  assertPattern(document.body, 'menu', { probeKeyboard: true })

  await key('Escape', document.activeElement)
  assert.deepEqual(closeCalls, [true])
  assert.equal(document.activeElement, anchor.current)
})

test('ContextMenu CSS keeps compact desktop density, quiet danger states, single padding layer, and >= 42px mobileSheet touch targets', async () => {
  const css = await readFile(new URL('../src/styles/floating.css', import.meta.url), 'utf8')
  const rules = collectCssRules(css)
  const decls = (rule) =>
    Object.fromEntries(
      rule.body
        .split(';')
        .map((part) => {
          const i = part.indexOf(':')
          return i < 0 ? null : [part.slice(0, i).trim(), part.slice(i + 1).trim()]
        })
        .filter(Boolean),
    )

  const viewportRule = rules.find((r) => splitSelectorList(r.selector).includes('.trada-context-menu > .trada-floating-surface__viewport'))
  assert.ok(viewportRule)
  assert.equal(decls(viewportRule).padding, '5px')

  const itemRule = rules.find((r) => splitSelectorList(r.selector).includes('.trada-context-menu .trada-context-menu__item'))
  assert.ok(itemRule)
  const itemDecls = decls(itemRule)
  assert.equal(itemDecls.background, 'transparent')
  assert.equal(itemDecls['min-height'], '28px')
  assert.equal(itemDecls['font-size'], '13px')
  assert.equal(itemDecls['font-weight'], '400')

  const dangerRule = rules.find((r) => splitSelectorList(r.selector).includes('.trada-context-menu .trada-context-menu__item--danger'))
  assert.ok(dangerRule)
  assert.equal(decls(dangerRule).color, 'var(--color-danger)')
  assert.equal(decls(dangerRule).background, undefined)

  const dangerHoverRule = rules.find((r) =>
    splitSelectorList(r.selector).includes('.trada-context-menu .trada-context-menu__item--danger:hover:not(:disabled)'),
  )
  assert.ok(dangerHoverRule)
  assert.equal(decls(dangerHoverRule).background, 'var(--color-danger-soft)')

  const mobileItemRule = rules.find((r) =>
    splitSelectorList(r.selector).includes(".trada-floating-layer[data-mobile-sheet='true'] .trada-context-menu__item")
    && r.atRules.some((at) => at.includes('max-width: 767px')),
  )
  assert.ok(mobileItemRule)
  assert.ok(parseFloat(decls(mobileItemRule)['min-height']) >= 42)
})
