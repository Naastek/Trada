import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test, { afterEach, beforeEach } from 'node:test'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'
import { collectCssRules, splitSelectorList } from './css-test-utils.mjs'

const { FloatingInteractionScope, FloatingPopover } = await tsImport('../src/floating.tsx', import.meta.url)
const { SyncStatusReadout } = await tsImport('../src/syncStatus.tsx', import.meta.url)
const { HelpTip, Modal } = await tsImport('../src/surfaces.tsx', import.meta.url)
let dom, root, anchor, closeCount, reducedMotion
const h = React.createElement
beforeEach(() => {
  dom = new JSDOM('<!doctype html><button id="anchor">Open</button><button id="outside">Outside</button><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'KeyboardEvent']) globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  reducedMotion = false
  window.matchMedia = () => ({ matches: reducedMotion })
  Object.defineProperty(window, 'innerWidth', { value: 800 })
  Object.defineProperty(window, 'innerHeight', { value: 600 })
  Object.defineProperty(window.HTMLElement.prototype, 'offsetWidth', { get() { return this.classList.contains('trada-floating-layer') ? 320 : 80 } })
  Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', { get() { return this.classList.contains('trada-floating-layer') ? 120 : 32 } })
  anchor = { current: document.getElementById('anchor') }
  anchor.current.getBoundingClientRect = () => ({ left: 700, right: 780, top: 540, bottom: 572, width: 80, height: 32 })
  closeCount = 0
  root = createRoot(document.getElementById('root'))
})
afterEach(async () => { await act(async () => root.unmount()); dom.window.close() })

async function render(props = {}) {
  await act(async () => root.render(h(FloatingPopover, {
    open: true, anchorRef: anchor, label: 'Tools', onClose: () => { closeCount++ },
    children: h('button', null, 'Action'), ...props,
  })))
}
async function key(keyName, target = document) {
  await act(async () => target.dispatchEvent(new window.KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true })))
}

for (const triggerText of [undefined, 'Monthly progress']) {
  test(`HelpTip ${triggerText ? 'text' : 'icon'} trigger supports pointer, keyboard and click disclosure`, async () => {
    await act(async () => root.render(h(HelpTip, { label: 'Monthly progress explanation', triggerText, content: 'Caller-owned explanation' })))
    const button = document.querySelector('.panel-title-help')
    assert.equal(button.tagName, 'BUTTON')
    assert.equal(button.type, 'button')
    assert.equal(button.textContent, triggerText ?? '')
    assert.equal(Boolean(button.querySelector('svg')), !triggerText)
    assert.equal(button.getAttribute('aria-expanded'), 'false')
    assert.equal(button.hasAttribute('aria-describedby'), false)

    await act(async () => button.dispatchEvent(new window.Event('pointerover', { bubbles: true })))
    let tooltip = document.querySelector('[role="tooltip"]')
    assert.equal(tooltip.textContent, 'Caller-owned explanation')
    assert.equal(button.getAttribute('aria-describedby'), tooltip.id)
    assert.equal(document.getElementById('root').contains(tooltip), false)
    await key('Escape')
    assert.equal(button.getAttribute('aria-expanded'), 'false')

    await act(async () => button.focus())
    assert.equal(button.getAttribute('aria-expanded'), 'true')
    assert.equal(document.activeElement, button)
    await key('Escape')
    assert.equal(button.getAttribute('aria-expanded'), 'false')
    assert.equal(document.activeElement, button)

    await act(async () => button.click())
    assert.equal(button.getAttribute('aria-expanded'), 'true')
    await act(async () => document.getElementById('outside').focus())
    assert.equal(button.getAttribute('aria-expanded'), 'false')
  })
}

test('blank HelpTip trigger text retains the discoverable icon', async () => {
  await act(async () => root.render(h(HelpTip, { label: 'Explanation', triggerText: '  ', content: 'Details' })))
  const button = document.querySelector('.panel-title-help')
  assert.ok(button.querySelector('svg'))
  assert.equal(button.classList.contains('panel-title-help--text'), false)
})

test('first visible placement flips at the bottom edge and uses untransformed dimensions', async () => {
  await render()
  const layer = document.querySelector('.trada-floating-layer')
  assert.equal(layer.style.left, '460px')
  assert.equal(layer.style.top, '412px')
  assert.equal(layer.dataset.placement, 'top-end')
  assert.notEqual(layer.style.visibility, 'hidden')
  assert.equal(layer.style.transform, '')
})

test('a modal popover ignores background overflow but respects clipping inside the modal', async () => {
  const background = document.createElement('div')
  background.style.overflow = 'auto'
  background.getBoundingClientRect = () => ({ left: 0, right: 800, top: 0, bottom: 100, width: 800, height: 100 })
  document.body.append(background)
  background.append(document.getElementById('root'))
  await act(async () => root.render(h(Modal, {
    open: true, title: 'Customer association', onClose: () => {},
    children: h('div', { id: 'modal-scroll', style: { overflow: 'auto' } },
      h('button', { id: 'modal-anchor' }, 'Choose customer')),
  })))
  const dialog = document.querySelector('[aria-modal="true"]')
  const scroller = document.getElementById('modal-scroll')
  dialog.style.overflow = 'auto'
  dialog.getBoundingClientRect = () => ({ left: 100, right: 790, top: 200, bottom: 590, width: 690, height: 390 })
  scroller.getBoundingClientRect = () => ({ left: 110, right: 790, top: 210, bottom: 580, width: 680, height: 370 })
  const modalAnchor = document.getElementById('modal-anchor')
  modalAnchor.getBoundingClientRect = anchor.current.getBoundingClientRect
  anchor.current.remove()
  anchor.current = modalAnchor
  const popoverRoot = createRoot(document.createElement('div'))
  const draw = async (open) => act(async () => popoverRoot.render(h(FloatingPopover, {
    open, anchorRef: anchor, label: 'Customers', onClose: () => {}, children: 'Available customer',
  })))
  try {
    await draw(true)
    assert.notEqual(document.querySelector('.trada-floating-layer').style.visibility, 'hidden')
    await draw(false)
    scroller.getBoundingClientRect = () => ({ left: 110, right: 790, top: 210, bottom: 500, width: 680, height: 290 })
    await draw(true)
    assert.equal(document.querySelector('.trada-floating-layer').style.visibility, 'hidden')
    await draw(false)
    scroller.style.overflow = 'visible'
    dialog.getBoundingClientRect = () => ({ left: 100, right: 790, top: 200, bottom: 500, width: 690, height: 300 })
    await draw(true)
    assert.equal(document.querySelector('.trada-floating-layer').style.visibility, 'hidden')
  } finally {
    await act(async () => popoverRoot.unmount())
  }
})

test('a non-modal popover still hides when its trigger leaves a scroll container', async () => {
  const scroller = document.createElement('div')
  scroller.style.overflow = 'auto'
  scroller.getBoundingClientRect = () => ({ left: 0, right: 800, top: 0, bottom: 500, width: 800, height: 500 })
  document.body.append(scroller)
  scroller.append(anchor.current)
  await render()
  assert.equal(document.querySelector('.trada-floating-layer').style.visibility, 'hidden')
})

test('a centered tooltip stays within its scroll container horizontal bounds', async () => {
  const scroller = document.createElement('div')
  scroller.style.overflow = 'auto'
  scroller.getBoundingClientRect = () => ({ left: 200, right: 750, top: 100, bottom: 500, width: 550, height: 400 })
  document.body.append(scroller)
  scroller.append(anchor.current)
  anchor.current.getBoundingClientRect = () => ({ left: 216, right: 240, top: 120, bottom: 144, width: 24, height: 24 })
  await render({ placement: 'bottom', width: 280, role: 'tooltip' })
  const layer = document.querySelector('.trada-floating-layer')
  assert.equal(layer.style.left, '212px')
  assert.notEqual(layer.style.visibility, 'hidden')
})

test('pointer position stays inside a narrow viewport and closing hides stale actions immediately', async () => {
  await render({ anchorPoint: { x: 795, y: 595 } })
  const layer = document.querySelector('.trada-floating-layer')
  assert.equal(layer.style.left, '468px')
  assert.equal(layer.style.top, '468px')
  await render({ open: false, children: null })
  assert.equal(layer.dataset.state, 'closed')
  assert.equal(layer.getAttribute('aria-hidden'), 'true')
  assert.equal(layer.hasAttribute('inert'), true)
  assert.match(layer.textContent, /Action/)
  await act(async () => new Promise((resolve) => window.setTimeout(resolve, 150)))
  assert.equal(document.querySelector('.trada-floating-layer'), null)
})

test('pointer open does not steal focus; keyboard open focuses content and Escape restores the trigger', async () => {
  anchor.current.focus()
  await render()
  assert.equal(document.activeElement, anchor.current)
  await render({ open: false })
  await render({ initialFocus: true })
  assert.equal(document.activeElement.textContent, 'Action')
  await key('Escape')
  assert.equal(closeCount, 1)
  assert.equal(document.activeElement, anchor.current)
})

test('sync readout preserves caller status and reveals its caller-owned detail on demand', async () => {
  await act(async () => root.render(h(SyncStatusReadout, {
    icon: h('span', null, 'Source'), label: 'Source failed', value: 'Failed', detail: 'Caller-owned failure detail',
  })))
  const trigger = document.querySelector('.trada-sync-status-readout')
  assert.match(trigger.textContent, /Failed/)
  assert.doesNotMatch(trigger.textContent, /Caller-owned failure detail/)
  await act(async () => trigger.dispatchEvent(new window.Event('click', { bubbles: true })))
  assert.equal(document.querySelector('[role="tooltip"]').textContent, 'Caller-owned failure detail')
})

test('sync readout does not open details while they are suspended', async () => {
  await act(async () => root.render(h(SyncStatusReadout, {
    icon: h('span', null, 'Source'), label: 'Source ok', value: '10:40', detail: 'hidden detail', detailsSuspended: true,
  })))
  const trigger = document.querySelector('.trada-sync-status-readout')
  await act(async () => trigger.dispatchEvent(new window.Event('click', { bubbles: true })))
  assert.equal(document.querySelector('[role="tooltip"]'), null)
})

test('sync readouts keep a touch-sized target on narrow or coarse-pointer screens', async () => {
  const css = await readFile(new URL('../src/styles/floating.css', import.meta.url), 'utf8')
  const rule = collectCssRules(css).find(item => splitSelectorList(item.selector).includes('.trada-sync-status-readout') && item.atRules.some(at => at.includes('pointer: coarse') && /max-width:\s*(\d+)px/.test(at) && Number(at.match(/max-width:\s*(\d+)px/)[1]) >= 1023))
  assert.ok(rule)
  assert.ok(splitSelectorList(rule.selector).includes('.trada-floating-action'))
  const conditions = rule.atRules[0].split(',')
  assert.ok(conditions.some(condition => condition.includes('pointer: coarse')))
  assert.ok(conditions.some(condition => /max-width:\s*(\d+)px/.test(condition) && Number(condition.match(/max-width:\s*(\d+)px/)[1]) >= 1023))
  const height = rule.body.split(';').map(part => part.split(':').map(value => value.trim())).find(([name]) => name === 'min-height')?.[1]
  assert.ok(height?.endsWith('px') && parseFloat(height) >= 44)
})

test('dialog fields support Tab and menu navigation skips disabled items', async () => {
  await render({ initialFocus: true })
  await key('Tab', document.activeElement)
  assert.equal(closeCount, 0)
  await render({ role: 'menu', initialFocus: true, children: [
    h('button', { key: 1, role: 'menuitem', disabled: true }, 'Disabled'),
    h('button', { key: 2, role: 'menuitem' }, 'First'),
    h('button', { key: 3, role: 'menuitem' }, 'Last'),
  ] })
  assert.equal(document.activeElement.textContent, 'First')
  await key('ArrowDown', document.activeElement)
  assert.equal(document.activeElement.textContent, 'Last')
  await key('Home', document.activeElement)
  assert.equal(document.activeElement.textContent, 'First')
  await key('Tab', document.activeElement)
  assert.equal(closeCount, 1)
})

test('keyboard entry waits for the first visible placement before focusing content', async () => {
  const focus = window.HTMLElement.prototype.focus
  let hiddenFocusAttempts = 0
  window.HTMLElement.prototype.focus = function (options) {
    if (this.closest('.trada-floating-layer')?.style.visibility === 'hidden') { hiddenFocusAttempts++; return }
    focus.call(this, options)
  }
  anchor.current.focus()
  await render({ initialFocus: true })
  assert.equal(hiddenFocusAttempts, 0)
  assert.equal(document.activeElement.textContent, 'Action')
})

test('a session hard gate keeps focus when a keyboard popover completes its first measurement', async () => {
  const gate = document.createElement('div')
  gate.className = 'session-expired-backdrop'
  const login = document.createElement('button')
  login.textContent = '重新登录'
  gate.append(login); document.body.append(gate); login.focus()
  await render({ initialFocus: true })
  assert.notEqual(document.querySelector('.trada-floating-layer').style.visibility, 'hidden')
  assert.equal(document.activeElement, login)
})

test('reopening during exit cancels pending removal and reduced motion removes immediately', async () => {
  await render()
  await render({ open: false })
  await render()
  await act(async () => new Promise((resolve) => window.setTimeout(resolve, 150)))
  assert.equal(document.querySelector('.trada-floating-layer').dataset.state, 'open')
  reducedMotion = true
  await render({ open: false })
  assert.equal(document.querySelector('.trada-floating-layer'), null)
})

test('outside pointer closes without stealing the destination focus', async () => {
  const outside = document.getElementById('outside')
  outside.focus()
  await render()
  await act(async () => outside.dispatchEvent(new window.Event('pointerdown', { bubbles: true })))
  assert.equal(closeCount, 1)
  assert.equal(document.activeElement, outside)
})

test('Escape returns a pointer menu with no focus to its row but preserves a separately focused control', async () => {
  await render({ role: 'menu', returnFocusRef: anchor })
  assert.equal(document.activeElement, document.body)
  await key('Escape')
  assert.equal(document.activeElement, anchor.current)
  const outside = document.getElementById('outside')
  outside.focus()
  await key('Escape')
  assert.equal(document.activeElement, outside)
})

test('nested portal clicks remain inside the parent and Escape closes only the last opened layer', async () => {
  let childClosed = 0
  await render({ children: h(FloatingPopover, { open: true, anchorRef: anchor, label: 'Child',
    onClose: () => childClosed++, children: h('button', { id: 'nested-action' }, 'Nested') }) })
  await act(async () => document.getElementById('nested-action').dispatchEvent(new window.Event('pointerdown', { bubbles: true })))
  assert.equal(closeCount, 0)
  assert.equal(childClosed, 0)
  await key('Escape')
  assert.equal(childClosed, 1)
  assert.equal(closeCount, 0)
})

test('only layers in the same explicit group replace each other', async () => {
  let firstClosed = 0
  await act(async () => root.render(h(React.Fragment, null,
    h(FloatingPopover, { open: true, anchorRef: anchor, label: 'First', exclusiveGroup: 'tools', onClose: () => firstClosed++, children: 'One' }),
    h(FloatingPopover, { open: true, anchorRef: anchor, label: 'Second', exclusiveGroup: 'tools', onClose: () => {}, children: 'Two' }),
  )))
  assert.equal(firstClosed, 1)
})

test('a closed parent immediately makes every nested portal inert', async () => {
  const child = h(FloatingPopover, { open: true, anchorRef: anchor, label: 'Child', onClose: () => {}, children: 'Nested action' })
  await render({ children: child })
  await render({ open: false, children: child })
  for (const layer of document.querySelectorAll('.trada-floating-layer')) {
    assert.equal(layer.dataset.state, 'closed')
    assert.equal(layer.hasAttribute('inert'), true)
  }
})

test('closing a modal interaction scope closes its body-ported descendants', async () => {
  let closed = 0
  const content = (active) => h(FloatingInteractionScope, { active }, h(FloatingPopover, {
    open: true, anchorRef: anchor, label: 'Calendar', onClose: () => closed++, children: 'Day',
  }))
  await act(async () => root.render(content(true)))
  await act(async () => root.render(content(false)))
  assert.equal(document.querySelector('.trada-floating-layer').hasAttribute('inert'), true)
  await act(async () => root.render(content(true)))
  assert.equal(document.querySelector('.trada-floating-layer').hasAttribute('inert'), true)
  assert.equal(closed, 1)
})

test('Escape from the session hard gate never steals focus into a stale floating layer', async () => {
  await render()
  const gate = document.createElement('div')
  gate.className = 'session-expired-backdrop'
  const login = document.createElement('button')
  login.textContent = 'Re-login'
  gate.append(login); document.body.append(gate); login.focus()
  await key('Escape', login)
  assert.equal(document.activeElement, login)
  assert.equal(closeCount, 0)
})

test('a closing modal retains a coherent last-open heading and content', async () => {
  await act(async () => root.render(h(Modal, { open: true, title: 'Edit existing', onClose: () => {}, children: 'Existing content' })))
  await act(async () => root.render(h(Modal, { open: false, title: 'Create new', onClose: () => {}, children: null })))
  const closing = document.querySelector('.modal-backdrop')
  assert.equal(closing.hasAttribute('inert'), true)
  assert.match(closing.textContent, /Edit existing/)
  assert.match(closing.textContent, /Existing content/)
  assert.doesNotMatch(closing.textContent, /Create new/)
})

test('scrolling locks placement direction, tracks anchor synchronously without viewport clamping, and resets on reopen', async () => {
  let rect = { left: 100, right: 260, top: 100, bottom: 132, width: 160, height: 32 }
  anchor.current.getBoundingClientRect = () => rect
  await render({ placement: 'bottom-start' })
  const layer = document.querySelector('.trada-floating-layer')
  assert.equal(layer.dataset.placement, 'bottom-start')
  assert.equal(layer.style.top, '140px')

  // Scroll anchor near bottom where bottom space < height: direction stays bottom-start and top is not clamped to viewport edge.
  rect = { left: 100, right: 260, top: 520, bottom: 552, width: 160, height: 32 }
  await act(async () => {
    window.dispatchEvent(new window.Event('scroll'))
    assert.equal(layer.dataset.placement, 'bottom-start')
    assert.equal(layer.style.top, '560px')
  })
  assert.equal(closeCount, 0)

  // Close and reopen while near bottom: direction should now pick top-start.
  await render({ open: false })
  await render({ open: true, placement: 'bottom-start' })
  const reopenedLayer = document.querySelector('.trada-floating-layer')
  assert.equal(reopenedLayer.dataset.placement, 'top-start')
  assert.equal(reopenedLayer.style.top, '392px')

  // Scroll anchor near top where top space < height: direction stays top-start and top follows anchor above viewport edge.
  rect = { left: 100, right: 260, top: 40, bottom: 72, width: 160, height: 32 }
  await act(async () => {
    window.dispatchEvent(new window.Event('scroll'))
    assert.equal(reopenedLayer.dataset.placement, 'top-start')
    assert.equal(reopenedLayer.style.top, '-88px')
  })
  assert.equal(closeCount, 0)
})

test('scrolling trigger out of viewport or scroll container invokes onClose', async () => {
  let rect = { left: 100, right: 260, top: 100, bottom: 132, width: 160, height: 32 }
  anchor.current.getBoundingClientRect = () => rect
  await render({ placement: 'bottom-start' })
  assert.equal(closeCount, 0)

  // Scroll trigger above viewport.
  rect = { left: 100, right: 260, top: -40, bottom: -8, width: 160, height: 32 }
  await act(async () => { window.dispatchEvent(new window.Event('scroll')) })
  assert.equal(closeCount, 1)

  // Reset and test inside a scrollable container (non-bubbling scroll event captured on window).
  await render({ open: false })
  closeCount = 0
  const scroller = document.createElement('div')
  scroller.style.overflow = 'auto'
  scroller.getBoundingClientRect = () => ({ left: 0, right: 800, top: 50, bottom: 400, width: 800, height: 350 })
  document.body.append(scroller)
  scroller.append(anchor.current)
  rect = { left: 100, right: 260, top: 350, bottom: 382, width: 160, height: 32 }
  await render({ open: true, placement: 'bottom-start' })
  assert.equal(closeCount, 0)

  rect = { left: 100, right: 260, top: 410, bottom: 442, width: 160, height: 32 }
  await act(async () => { scroller.dispatchEvent(new window.Event('scroll', { bubbles: false })) })
  assert.equal(closeCount, 1)
})

test('FloatingPopover mobileSheet renders bottom-sheet header, backdrop and available height token', async () => {
  await render({ mobileSheet: true, label: '筛选条件' })
  const layer = document.querySelector('.trada-floating-layer')
  const backdrop = document.querySelector('.trada-floating-sheet-backdrop')
  const closeButton = document.querySelector('button[aria-label="关闭筛选条件"]')
  assert.equal(layer.dataset.mobileSheet, 'true')
  assert.ok(layer.style.getPropertyValue('--trada-floating-available-height'))
  assert.ok(backdrop)
  assert.ok(closeButton)
  await act(async () => { closeButton.click() })
  assert.equal(closeCount, 1)
  await act(async () => { backdrop.click() })
  assert.equal(closeCount, 2)
})

test('FloatingPopover mobileSheet tracks downward drag, fades backdrop, snaps back below threshold, and dismisses past threshold', async () => {
  window.matchMedia = (query) => ({ matches: query.includes('max-width: 767px') })
  await render({ mobileSheet: true, label: '筛选条件' })
  const header = document.querySelector('.trada-floating-sheet-header')
  const surface = document.querySelector('.trada-floating-surface')
  const backdrop = document.querySelector('.trada-floating-sheet-backdrop')
  const fire = (target, type, clientY, pointerId = 7) => {
    const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: 160, clientY })
    Object.defineProperty(event, 'pointerId', { value: pointerId })
    target.dispatchEvent(event)
  }

  // Drag below threshold: tracks finger and fades backdrop, then snaps back
  await act(async () => { fire(header, 'pointerdown', 200) })
  await act(async () => { fire(window, 'pointermove', 240) })
  assert.equal(surface.style.getPropertyValue('--trada-sheet-drag-y'), '40px')
  assert.ok(parseFloat(backdrop.style.getPropertyValue('--trada-sheet-backdrop-opacity')) < 1)
  await act(async () => { fire(window, 'pointerup', 240) })
  assert.equal(closeCount, 0)
  assert.equal(surface.dataset.sheetSettling, 'true')

  // Drag past threshold: dismisses sheet
  await act(async () => { fire(header, 'pointerdown', 200) })
  await act(async () => { fire(window, 'pointermove', 350) })
  await act(async () => { fire(window, 'pointerup', 350) })
  assert.equal(closeCount, 1)
})
