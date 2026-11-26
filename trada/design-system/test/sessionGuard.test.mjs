import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { tsImport } from 'tsx/esm/api'

const {
  SESSION_REVOKED_EVENT,
  SESSION_REVOKED_STORAGE_KEY,
  allowBeforeUnloadOnce,
  hasActiveUnsavedChanges,
  notifySessionRevoked,
  useHasUnsavedChanges,
  useIdleSessionGuard,
  useUnsavedChangesGuard,
} = await tsImport('../src/sessionGuard.ts', import.meta.url)

function setupDom() {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://127.0.0.1/trada/formdesk/' })

  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.Element = dom.window.Element
  globalThis.AbortController = dom.window.AbortController
  globalThis.AbortSignal = dom.window.AbortSignal
  globalThis.DOMException = dom.window.DOMException

  Object.defineProperty(dom.window.document, 'visibilityState', {
    configurable: true,
    value: 'visible',
  })

  dom.window.setTimeout = globalThis.setTimeout
  dom.window.clearTimeout = globalThis.clearTimeout
  dom.window.setInterval = globalThis.setInterval
  dom.window.clearInterval = globalThis.clearInterval
  dom.window.Date = globalThis.Date

  return dom
}

async function renderGuard({
  enabled = true,
  keepAliveIntervalMs = 100,
  keepAlive,
  passAuthKeepAlive,
} = {}) {
  const rootElement = document.getElementById('root')
  const root = createRoot(rootElement)

  function Harness(props) {
    const expired = useIdleSessionGuard({
      enabled: props.enabled,
      idleTimeoutMs: 10_000,
      keepAliveIntervalMs,
      sessionExpiredEventName: 'test:session-expired',
      keepAlive,
      passAuthKeepAlive,
    })
    return React.createElement('output', { 'data-expired': expired ? 'true' : 'false' })
  }

  await act(async () => {
    root.render(React.createElement(Harness, { enabled }))
  })

  return {
    rerender: async (nextEnabled) => {
      await act(async () => {
        root.render(React.createElement(Harness, { enabled: nextEnabled }))
      })
    },
    unmount: async () => {
      await act(async () => {
        root.unmount()
      })
    },
  }
}

async function advanceTimers(t, ms) {
  await act(async () => {
    t.mock.timers.tick(ms)
  })
}

function dispatchActivity() {
  window.dispatchEvent(new window.Event('pointerdown'))
}

function enableMockTimers(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 0 })
}

test('passAuthKeepAlive fires on the interval while enabled and visible', async (t) => {
  enableMockTimers(t)
  const dom = setupDom()
  const passAuthKeepAlive = t.mock.fn()

  const guard = await renderGuard({ passAuthKeepAlive })
  await advanceTimers(t, 100)
  assert.equal(passAuthKeepAlive.mock.callCount(), 0)

  await advanceTimers(t, 1)
  dispatchActivity()
  await advanceTimers(t, 100)
  assert.equal(passAuthKeepAlive.mock.callCount(), 1)

  await guard.unmount()
  dom.window.close()
})

test('activity immediately renews an overdue session instead of waiting for the next interval tick', async (t) => {
  enableMockTimers(t)
  const dom = setupDom()
  const passAuthKeepAlive = t.mock.fn()

  const guard = await renderGuard({ passAuthKeepAlive })
  await advanceTimers(t, 501)
  dispatchActivity()

  assert.equal(passAuthKeepAlive.mock.callCount(), 1)

  await guard.unmount()
  dom.window.close()
})

test('in-flight overlap guard prevents concurrent keepalive pings', async (t) => {
  enableMockTimers(t)
  const dom = setupDom()
  let resolveKeepAlive
  const passAuthKeepAlive = t.mock.fn(() => new Promise((resolve) => {
    resolveKeepAlive = resolve
  }))

  const guard = await renderGuard({ passAuthKeepAlive })
  await advanceTimers(t, 1)
  dispatchActivity()
  await advanceTimers(t, 100)
  assert.equal(passAuthKeepAlive.mock.callCount(), 1)

  await advanceTimers(t, 100)
  assert.equal(passAuthKeepAlive.mock.callCount(), 1)

  await act(async () => {
    resolveKeepAlive()
  })
  await advanceTimers(t, 1)
  dispatchActivity()
  await advanceTimers(t, 100)
  assert.equal(passAuthKeepAlive.mock.callCount(), 2)

  await guard.unmount()
  dom.window.close()
})

test('disabling the guard stops pings and aborts in-flight keepalive work', async (t) => {
  enableMockTimers(t)
  const dom = setupDom()
  const signals = []
  const passAuthKeepAlive = t.mock.fn((signal) => {
    signals.push(signal)
    return new Promise(() => undefined)
  })

  const guard = await renderGuard({ passAuthKeepAlive })
  await advanceTimers(t, 1)
  dispatchActivity()
  await advanceTimers(t, 100)
  assert.equal(passAuthKeepAlive.mock.callCount(), 1)
  assert.equal(signals[0].aborted, false)

  await guard.rerender(false)
  assert.equal(signals[0].aborted, true)

  await advanceTimers(t, 1)
  dispatchActivity()
  await advanceTimers(t, 100)
  assert.equal(passAuthKeepAlive.mock.callCount(), 1)

  await guard.unmount()
  dom.window.close()
})

test('cleanup on unmount removes timers and activity listeners', async (t) => {
  enableMockTimers(t)
  const dom = setupDom()
  const passAuthKeepAlive = t.mock.fn()

  const guard = await renderGuard({ passAuthKeepAlive })
  await guard.unmount()

  await advanceTimers(t, 1)
  dispatchActivity()
  await advanceTimers(t, 100)
  assert.equal(passAuthKeepAlive.mock.callCount(), 0)

  dom.window.close()
})

test('a successful logout notification hard-locks the current tab and records a cross-tab signal', async (t) => {
  enableMockTimers(t)
  const dom = setupDom()
  const guard = await renderGuard()

  await act(async () => {
    notifySessionRevoked()
  })

  assert.equal(document.querySelector('output')?.dataset.expired, 'true')
  assert.match(window.localStorage.getItem(SESSION_REVOKED_STORAGE_KEY) ?? '', /^0:/)

  await guard.unmount()
  dom.window.close()
})

test('a revocation storage event from another tab hard-locks this tab', async (t) => {
  enableMockTimers(t)
  const dom = setupDom()
  const guard = await renderGuard()

  await act(async () => {
    window.dispatchEvent(new window.StorageEvent('storage', {
      key: SESSION_REVOKED_STORAGE_KEY,
      newValue: 'other-tab',
    }))
  })

  assert.equal(document.querySelector('output')?.dataset.expired, 'true')

  await guard.unmount()
  dom.window.close()
})

test('an app-level 401 broadcasts the shared revocation protocol', async (t) => {
  enableMockTimers(t)
  const dom = setupDom()
  const sharedListener = t.mock.fn()
  window.addEventListener(SESSION_REVOKED_EVENT, sharedListener)
  const guard = await renderGuard()

  await act(async () => {
    window.dispatchEvent(new window.Event('test:session-expired'))
  })

  assert.equal(sharedListener.mock.callCount(), 1)
  assert.equal(document.querySelector('output')?.dataset.expired, 'true')

  window.removeEventListener(SESSION_REVOKED_EVENT, sharedListener)
  await guard.unmount()
  dom.window.close()
})

test('useUnsavedChangesGuard syncs dirty state to useHasUnsavedChanges and supports one-shot beforeunload bypass', async () => {
  const dom = setupDom()
  const root = createRoot(document.getElementById('root'))

  function Probe({ dirty, callbackDirty }) {
    useUnsavedChangesGuard(dirty)
    useUnsavedChangesGuard(() => callbackDirty)
    const activeDirty = useHasUnsavedChanges()
    return React.createElement('output', { 'data-dirty': activeDirty ? 'true' : 'false' })
  }

  await act(async () => {
    root.render(React.createElement(Probe, { dirty: false, callbackDirty: false }))
  })
  assert.equal(document.querySelector('output')?.dataset.dirty, 'false')
  assert.equal(hasActiveUnsavedChanges(), false)

  await act(async () => {
    root.render(React.createElement(Probe, { dirty: true, callbackDirty: true }))
  })
  assert.equal(document.querySelector('output')?.dataset.dirty, 'true')
  assert.equal(hasActiveUnsavedChanges(), true)

  const blockedUnload = new window.Event('beforeunload', { cancelable: true })
  window.dispatchEvent(blockedUnload)
  assert.equal(blockedUnload.defaultPrevented, true)

  allowBeforeUnloadOnce(50)
  const allowedUnload = new window.Event('beforeunload', { cancelable: true })
  window.dispatchEvent(allowedUnload)
  assert.equal(allowedUnload.defaultPrevented, false)

  await new Promise((resolve) => setTimeout(resolve, 70))
  const rearmedUnload = new window.Event('beforeunload', { cancelable: true })
  window.dispatchEvent(rearmedUnload)
  assert.equal(rearmedUnload.defaultPrevented, true)

  await act(async () => {
    root.render(React.createElement(Probe, { dirty: false, callbackDirty: false }))
  })
  assert.equal(document.querySelector('output')?.dataset.dirty, 'false')
  assert.equal(hasActiveUnsavedChanges(), false)

  await act(async () => {
    root.unmount()
  })
  dom.window.close()
})
