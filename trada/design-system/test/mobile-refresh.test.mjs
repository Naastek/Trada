import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'

const { installMobileRefresh } = await tsImport('../src/mobileRefresh.ts', import.meta.url)

async function withPage(run, refresh) {
  const { window } = new JSDOM('<body><main><p>资料</p><input><button>填充柄</button></main></body>')
  const { document, Element } = window
  const globals = { window, document, Element }
  const previous = Object.fromEntries(Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]))
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, value })
  try {
    let refreshes = 0
    installMobileRefresh(() => {
      refreshes++
      return refresh?.()
    })
    const touch = (target, type, ...touches) => {
      const event = new window.Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'touches', { value: touches.map(([clientX, clientY]) => ({ clientX, clientY })) })
      target.dispatchEvent(event)
      return event.defaultPrevented
    }
    await run({ window, document, touch, refreshes: () => refreshes })
  } finally {
    window.close()
    for (const [name, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    }
  }
}

test('only a completed downward pull at the top refreshes once with rubber-band physics and haptic arming', () => withPage(async ({ document, touch, refreshes }) => {
  const vibrated = []
  const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { vibrate: (pattern) => { vibrated.push(pattern); return true } },
  })
  try {
    const surface = document.querySelector('p')
    touch(surface, 'touchstart', [100, 60])
    assert.equal(touch(surface, 'touchmove', [100, 90]), true)
    const offset30 = parseFloat(document.body.style.getPropertyValue('--trada-pull-offset'))
    assert.ok(offset30 > 0 && offset30 < 84, `expected positive damped offset, got ${offset30}`)
    assert.equal(document.body.dataset.tradaPullReady, 'false')
    assert.ok(parseFloat(document.body.style.getPropertyValue('--trada-pull-progress')) > 0)
    assert.equal(vibrated.length, 0)
    touch(surface, 'touchend')
    assert.equal(refreshes(), 0)
    assert.equal(document.body.dataset.tradaPull, 'settling')

    touch(surface, 'touchstart', [100, 60])
    touch(surface, 'touchmove', [100, 140])
    const offset80 = parseFloat(document.body.style.getPropertyValue('--trada-pull-offset'))
    assert.equal(document.body.dataset.tradaPullReady, 'true')
    assert.equal(document.body.style.getPropertyValue('--trada-pull-progress'), '1.000')
    assert.equal(vibrated.length, 1)
    assert.equal(vibrated[0], 14)

    touch(surface, 'touchmove', [100, 220])
    const offset160 = parseFloat(document.body.style.getPropertyValue('--trada-pull-offset'))
    assert.ok(offset160 > offset80 && offset160 < 84)
    assert.ok(offset160 - offset80 < offset80, 'rubber-band slope must diminish as pull grows')
    assert.equal(vibrated.length, 1, 'haptic fires once per arming crossing')
    assert.equal(document.querySelector('.trada-pull-refresh').textContent, '松开刷新')
    touch(surface, 'touchend')
    touch(surface, 'touchend')
    assert.equal(refreshes(), 1)
    assert.equal(document.querySelector('.trada-pull-refresh').textContent, '正在刷新…')
    await Promise.resolve()
    assert.equal(document.body.dataset.tradaPull, 'settling')
  } finally {
    if (prevNavigator) Object.defineProperty(globalThis, 'navigator', prevNavigator)
    else delete globalThis.navigator
  }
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
  assert.equal(document.body.dataset.tradaPull, 'settling')
}))

test('a pull back below the threshold cancels without discarding a draft', () => withPage(({ document, window, touch, refreshes }) => {
  const surface = document.querySelector('p')
  window.addEventListener('trada:before-page-refresh', event => event.preventDefault())
  const start = () => {
    touch(surface, 'touchstart', [100, 60])
    touch(surface, 'touchmove', [100, 180])
  }

  start()
  touch(surface, 'touchmove', [100, 85])
  assert.equal(document.querySelector('.trada-pull-refresh').textContent, '继续下拉刷新')
  touch(surface, 'touchend')
  assert.equal(document.body.dataset.tradaPull, 'settling')

  start()
  touch(surface, 'touchend')
  assert.equal(refreshes(), 0)
  assert.match(document.querySelector('.trada-pull-refresh').textContent, /保存或取消草稿/)
  assert.equal(document.querySelector('dialog'), null)
}))

test('a rejected refresh shows inline feedback and clears it on page exit', () => withPage(async ({ document, window, touch, refreshes }) => {
  const surface = document.querySelector('p')
  touch(surface, 'touchstart', [100, 60])
  touch(surface, 'touchmove', [100, 180])
  touch(surface, 'touchend')
  assert.equal(document.body.dataset.tradaPull, 'loading')
  assert.equal(refreshes(), 1)
  await Promise.resolve()
  assert.equal(document.body.dataset.tradaPull, 'feedback')
  assert.match(document.querySelector('.trada-pull-refresh').textContent, /刷新失败/)
  window.dispatchEvent(new window.Event('pagehide'))
  assert.equal(document.querySelector('.trada-pull-refresh'), null)
  assert.equal(document.body.style.getPropertyValue('--trada-pull-offset'), '')
}, () => Promise.reject(new Error('network'))))
