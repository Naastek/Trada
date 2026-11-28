import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test, { afterEach, beforeEach } from 'node:test'
import React, { act } from 'react'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'

const initial = new JSDOM('<!doctype html>')
globalThis.window = initial.window
globalThis.document = initial.window.document
const { createRoot } = await import('react-dom/client')
const { Button, CopyButton, HoldConfirmButton, copyTextToClipboard } = await tsImport('../src/controls.tsx', import.meta.url)
const { ConfirmDialog } = await tsImport('../src/surfaces.tsx', import.meta.url)
const { FullscreenState, LoadingState } = await tsImport('../src/states.tsx', import.meta.url)
const { Field, NumericControl, evaluatePasswordStrength, focusFirstInvalidField } = await tsImport('../src/form.tsx', import.meta.url)
const { DeletionNoticeCenter } = await tsImport('../src/deletionNotices.tsx', import.meta.url)

const h = React.createElement
globalThis.React = React

let dom
let root

beforeEach(() => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node']) {
    globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  }
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  root = createRoot(document.getElementById('root'))
})

afterEach(async () => {
  await act(async () => root.unmount())
  dom.window.close()
})

const render = async (node) => act(async () => root.render(node))
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('CopyButton supports dynamic getValue, vertical wheel flip layers, and exported copyTextToClipboard', async () => {
  const writes = []
  const originalClipboard = Object.getOwnPropertyDescriptor(globalThis.navigator, 'clipboard')
  Object.defineProperty(globalThis.navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text) => { writes.push(text) } },
  })
  try {
    let errorCount = 0
    assert.equal(await copyTextToClipboard('DIRECT-01'), true)
    assert.deepEqual(writes, ['DIRECT-01'])

    await render(h(CopyButton, {
      getValue: async () => 'INV-2026-009',
      label: '复制单号',
      copiedLabel: '已复制',
      timeoutMs: 80,
      onCopyError: () => { errorCount += 1 },
    }))
    const button = document.querySelector('.trada-copy-button')
    assert.equal(button.querySelectorAll('.trada-copy-button__label-viewport').length, 2)
    await act(async () => {
      button.click()
      await wait(10)
    })
    assert.deepEqual(writes, ['DIRECT-01', 'INV-2026-009'])
    assert.equal(button.getAttribute('data-copied'), 'true')
    assert.equal(document.querySelector('[role="status"]').textContent, '已复制')
    assert.equal(errorCount, 0)

    await render(h(CopyButton, {
      getValue: () => '',
      onCopyError: () => { errorCount += 1 },
    }))
    await act(async () => {
      document.querySelector('.trada-copy-button').click()
      await wait(10)
    })
    assert.equal(errorCount, 1)
  } finally {
    if (originalClipboard) Object.defineProperty(globalThis.navigator, 'clipboard', originalClipboard)
    else delete globalThis.navigator.clipboard
  }
})

test('HoldConfirmButton guards against short taps, supports pointer and keyboard hold, and integrates with ConfirmDialog hold mode', async () => {
  let confirmed = 0
  await render(h(HoldConfirmButton, {
    holdDurationMs: 260,
    variant: 'danger-subtle',
    onConfirm: () => { confirmed += 1 },
  }, '删除草稿'))

  const button = document.querySelector('.trada-hold-button')
  assert.ok(button.classList.contains('danger-subtle-button'))
  assert.equal(button.getAttribute('data-hold-state'), 'idle')

  const pointerEvent = (type, pointerId = 1) => {
    const event = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0 })
    Object.defineProperty(event, 'pointerId', { value: pointerId })
    Object.defineProperty(event, 'pointerType', { value: 'mouse' })
    return event
  }

  // Short tap (< 240ms) shows hint and does not confirm
  await act(async () => {
    button.dispatchEvent(pointerEvent('pointerdown'))
    await wait(40)
    button.dispatchEvent(pointerEvent('pointerup'))
  })
  assert.equal(confirmed, 0)
  assert.equal(button.getAttribute('data-hold-state'), 'hint')
  assert.equal(document.querySelector('[role="status"]').textContent, '按住以确认')

  // Full pointer hold confirms
  await act(async () => {
    button.dispatchEvent(pointerEvent('pointerdown', 2))
    await wait(300)
  })
  assert.equal(confirmed, 1)
  assert.equal(button.getAttribute('data-hold-state'), 'confirmed')

  // Keyboard hold (Space) confirms
  await act(async () => {
    button.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
    await wait(300)
    button.dispatchEvent(new dom.window.KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true }))
  })
  assert.equal(confirmed, 2)

  // ConfirmDialog confirmMode="hold" renders HoldConfirmButton with solid danger variant
  let dialogConfirmed = 0
  await render(h(ConfirmDialog, {
    open: true,
    title: '确认重置密码',
    message: '重置后旧密码将立即失效。',
    confirmLabel: '按住重置',
    confirmMode: 'hold',
    holdDurationMs: 260,
    onConfirm: () => { dialogConfirmed += 1 },
    onCancel: () => {},
  }))
  const dialogHoldButton = document.querySelector('.confirm-dialog .trada-hold-button')
  assert.ok(dialogHoldButton)
  assert.ok(dialogHoldButton.classList.contains('danger-button'))
  await act(async () => {
    dialogHoldButton.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await wait(300)
  })
  assert.equal(dialogConfirmed, 1)
})

test('LoadingState & FullscreenState support four semantic motifs and Button supports progress ring + done checkmark without resizing', async () => {
  for (const motif of ['ring', 'document', 'sync', 'stack']) {
    await render(h(LoadingState, { motif, message: `状态-${motif}`, delayMs: 0 }))
    const el = document.querySelector('.loading-state')
    assert.equal(el.getAttribute('data-motif'), motif)
    assert.ok(el.querySelector(`.loading-state__spinner.trada-loader--${motif}`))
  }

  await render(h(FullscreenState, { loading: true, motif: 'sync' }, h('span', null, '同步中')))
  assert.ok(document.querySelector('.trada-fullscreen-state--loading .trada-loader--sync'))

  let clicks = 0
  await render(h(Button, {
    variant: 'primary',
    progress: 65,
    loadingLabel: '导出中 65%',
    onClick: () => { clicks += 1 },
  }, '导出 PDF'))
  const btn = document.querySelector('button')
  assert.equal(btn.getAttribute('data-progress'), '65')
  assert.equal(btn.getAttribute('aria-busy'), 'true')
  assert.ok(btn.querySelector('.trada-button__ring-fill'))
  await act(async () => { btn.click() })
  assert.equal(clicks, 0)

  await render(h(Button, {
    variant: 'primary',
    done: true,
    doneLabel: '导出完成',
    onClick: () => { clicks += 1 },
  }, '导出 PDF'))
  assert.equal(btn.getAttribute('data-done'), 'true')
  assert.ok(btn.querySelector('.trada-button__check'))
  assert.equal(btn.getAttribute('aria-busy'), null)
})

test('NumericControl stepper accelerates on hold and stops cleanly at max boundary', async () => {
  let latest = '10'
  function Harness() {
    const [val, setVal] = React.useState('10')
    return h(NumericControl, {
      ariaLabel: '数量',
      value: val,
      integer: true,
      min: 0,
      max: 14,
      step: 1,
      showStepper: true,
      onChange: (next) => {
        latest = next
        setVal(next)
      },
    })
  }
  await render(h(Harness))
  const inc = document.querySelector('button[aria-label="增加"]')
  const down = new dom.window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })
  Object.defineProperty(down, 'pointerType', { value: 'mouse' })
  const up = new dom.window.MouseEvent('pointerup', { bubbles: true, cancelable: true, button: 0 })

  await act(async () => {
    inc.dispatchEvent(down)
    await wait(760)
    inc.dispatchEvent(up)
  })
  assert.ok(Number(latest) >= 13, `expected accelerated hold to advance from 10 to >=13, got ${latest}`)
  assert.ok(Number(latest) <= 14, `expected value to clamp at max 14, got ${latest}`)
})

test('Field password revealable toggle, four-segment strength meter, focusFirstInvalidField shake, and DeletionNoticeCenter bell ring', async () => {
  assert.equal(evaluatePasswordStrength('').score, 0)
  assert.equal(evaluatePasswordStrength('12345').tone, 'danger')
  assert.equal(evaluatePasswordStrength('abcdefgh').tone, 'danger')
  assert.equal(evaluatePasswordStrength('abcdef12').tone, 'warning')
  assert.equal(evaluatePasswordStrength('Abcd1234!@#').tone, 'ok')
  assert.equal(evaluatePasswordStrength('Abcd1234!@#').score, 4)

  function PasswordHarness() {
    const [pw, setPw] = React.useState('Abcd1234!@#')
    return h('div', { id: 'pw-wrap' },
      h(Field, {
        label: '新密码',
        type: 'password',
        value: pw,
        onChange: setPw,
        revealable: true,
        showStrength: true,
        error: pw ? undefined : '请输入新密码',
      }),
    )
  }
  await render(h(PasswordHarness))
  const input = document.querySelector('#pw-wrap input')
  const toggle = document.querySelector('.trada-password-toggle')
  assert.equal(input.type, 'password')
  assert.equal(toggle.getAttribute('aria-pressed'), 'false')
  assert.equal(document.querySelector('.trada-password-strength')?.getAttribute('data-strength-score'), '4')

  await act(async () => { toggle.click() })
  assert.equal(input.type, 'text')
  assert.equal(toggle.getAttribute('aria-pressed'), 'true')

  // focusFirstInvalidField adds shake class under normal motion and skips under reduced motion
  await render(h('div', { id: 'err-wrap', key: 'err-normal' },
    h(Field, { label: '账号', value: '', onChange: () => {}, error: '必填' }),
  ))
  const errWrap = document.getElementById('err-wrap')
  focusFirstInvalidField(errWrap)
  assert.ok(errWrap.querySelector('.field')?.classList.contains('trada-field--shake'))

  dom.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
  await render(h('div', { id: 'err-wrap-reduced', key: 'err-reduced' },
    h(Field, { label: '账号', value: '', onChange: () => {}, error: '必填' }),
  ))
  const reducedWrap = document.getElementById('err-wrap-reduced')
  focusFirstInvalidField(reducedWrap)
  assert.equal(reducedWrap.querySelector('.field')?.classList.contains('trada-field--shake'), false)

  // DeletionNoticeCenter triggers single bell ring when unread notices arrive
  const adapter = {
    load: async () => ({
      canRestore: false,
      notices: [{
        id: 'n1',
        recordId: 'r1',
        kind: 'entity',
        code: 'FE-001',
        label: '示例主体',
        action: 'deleted',
        actorName: '管理员',
        occurredAt: '2026-11-28T10:00:00.000Z',
        detectedAt: '2026-11-28T10:00:00.000Z',
        readAt: null,
        affectedApps: ['folio'],
        impact: [],
        status: 'deleted',
        needsRestoreBinding: false,
        version: 1,
        error: null,
      }],
    }),
    markRead: async () => {},
    restore: async () => {},
  }
  await act(async () => {
    root.render(h(DeletionNoticeCenter, { identityKey: 'user-1', adapter }))
    await wait(20)
  })
  const trigger = document.querySelector('.trada-deletion-notice-trigger')
  assert.equal(trigger?.getAttribute('data-bell-ringing'), 'true')
})

test('CSS defines ink-switch clip-path and static reduced-motion fallbacks for all new motifs', () => {
  const controlsCss = readFileSync(new URL('../src/styles/components/controls.css', import.meta.url), 'utf8')
  const surfacesCss = readFileSync(new URL('../src/styles/components/surfaces.css', import.meta.url), 'utf8')
  const inputsCss = readFileSync(new URL('../src/styles/inputs.css', import.meta.url), 'utf8')
  const noticesCss = readFileSync(new URL('../src/styles/deletionNotices.css', import.meta.url), 'utf8')

  assert.match(controlsCss, /clip-path:\s*circle\(/)
  assert.match(controlsCss, /\.trada-hold-button__fill/)
  assert.match(controlsCss, /@media \(prefers-reduced-motion: reduce\)/)
  assert.match(surfacesCss, /\.trada-loader--document/)
  assert.match(surfacesCss, /\.trada-loader__sync-pulse/)
  assert.match(surfacesCss, /\.trada-loader--stack/)
  assert.match(surfacesCss, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.trada-loader/)
  assert.match(inputsCss, /\.trada-password-strength__segment/)
  assert.match(inputsCss, /\.trada-field--shake/)
  assert.match(noticesCss, /trada-bell-pendulum/)
})
