import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'

const { installMobileRefresh } = await tsImport('../src/mobileRefresh.ts', import.meta.url)

function withPage(run) {
  const { window } = new JSDOM('<body><main><p>资料</p><input><button>填充柄</button></main></body>')
  const { document, Element } = window
  const globals = { window, document, Element }
  const previous = Object.fromEntries(Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]))
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, value })
  try {
    let refreshes = 0
    installMobileRefresh(() => refreshes++)
    const touch = (target, type, ...touches) => {
      const event = new window.Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'touches', { value: touches.map(([clientX, clientY]) => ({ clientX, clientY })) })
      target.dispatchEvent(event)
      return event.defaultPrevented
    }
    run({ window, document, touch, refreshes: () => refreshes })
  } finally {
    window.close()
    for (const [name, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    }
  }
}

test('only a completed downward pull at the top refreshes once', () => withPage(({ document, touch, refreshes }) => {
  const surface = document.querySelector('p')
  touch(surface, 'touchstart', [100, 60])
  assert.equal(touch(surface, 'touchmove', [100, 90]), true)
  touch(surface, 'touchend')
  assert.equal(refreshes(), 0)
  assert.equal(document.querySelector('.trada-pull-refresh'), null)

  touch(surface, 'touchstart', [100, 60])
  touch(surface, 'touchmove', [100, 160])
  assert.equal(document.querySelector('.trada-pull-refresh').textContent, '松开刷新')
  touch(surface, 'touchend')
  touch(surface, 'touchend')
  assert.equal(refreshes(), 1)
  assert.equal(document.querySelector('.trada-pull-refresh'), null)
}))

test('nested scrolling, editing controls, horizontal swipes and pinch remain available', () => withPage(({ document, touch, refreshes }) => {
  const scroll = document.querySelector('main')
  const surface = document.querySelector('p')
  scroll.scrollTop = 10
  touch(surface, 'touchstart', [100, 60])
  assert.equal(touch(surface, 'touchmove', [100, 180]), false)
  touch(surface, 'touchend')
  scroll.scrollTop = 0

  for (const control of document.querySelectorAll('input, button')) {
    touch(control, 'touchstart', [100, 60])
    assert.equal(touch(control, 'touchmove', [100, 180]), false)
    touch(control, 'touchend')
  }

  touch(surface, 'touchstart', [100, 60])
  assert.equal(touch(surface, 'touchmove', [210, 65]), false)
  touch(surface, 'touchend')

  touch(surface, 'touchstart', [100, 60], [170, 90])
  assert.equal(touch(surface, 'touchmove', [70, 60], [200, 90]), false)
  touch(surface, 'touchend')

  touch(surface, 'touchstart', [100, 60])
  touch(surface, 'touchmove', [100, 180])
  touch(surface, 'touchcancel')
  touch(surface, 'touchend')
  assert.equal(refreshes(), 0)
  assert.equal(document.querySelector('.trada-pull-refresh'), null)
}))
