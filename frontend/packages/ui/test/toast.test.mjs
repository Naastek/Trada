import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const toastUrl = new URL('../src/toast.tsx', import.meta.url)
const toastCssUrl = new URL('../src/toast.css', import.meta.url)
const repoRoot = new URL('../../../../', import.meta.url)

test('shared toast owns queue lifecycle, accessibility, and a business-neutral event adapter', async () => {
  const source = await readFile(toastUrl, 'utf8')

  assert.match(source, /export type ToastTone = 'info' \| 'loading' \| 'success' \| 'error'/)
  assert.match(source, /export const DEFAULT_TOAST_DURATION_MS = 3200/)
  assert.match(source, /export type ToastDispatcher/)
  assert.match(source, /dispatch\.update =/)
  assert.match(source, /dispatch\.dismiss =/)
  assert.match(source, /tone === 'loading' \? null : durationMs/)
  assert.match(source, /const id = options\.id\?\.trim\(\) \|\| nextToastId\(\)/)
  assert.match(source, /window\.setTimeout\(/)
  assert.match(source, /window\.clearTimeout\(timer\)/)
  assert.match(source, /window\.removeEventListener\(eventName, handleToast\)/)
  assert.match(source, /aria-live="polite"/)
  assert.match(source, /aria-busy=\{toast\.tone === 'loading' \|\| undefined\}/)
  assert.match(source, /role=\{toast\.tone === 'error' \? 'alert' : 'status'\}/)
  assert.doesNotMatch(source, /if \(toasts\.length === 0\) return null/)
  assert.match(source, /<MotionList/)
  assert.match(source, /<MotionSurface/)
  assert.match(source, /`trada-toast--\$\{toast\.tone\}`/)
  assert.match(source, /lastEmissionRef/)
  assert.match(source, /export function ToastProvider/)
  assert.match(source, /<ToastViewport toasts=\{controller\.toasts\} \/>/)
})

test('toast viewport geometry is shared while apps can retain palette variables', async () => {
  const source = await readFile(toastCssUrl, 'utf8')

  assert.match(source, /\.trada-toast-viewport\s*\{[\s\S]*z-index:\s*var\(--trada-z-popover\)/)
  assert.match(source, /\.trada-toast\s*\{[\s\S]*--trada-toast-border/)
  assert.match(source, /\.trada-toast--loading/)
  assert.match(source, /@media \(prefers-reduced-motion: reduce\)/)
  assert.match(source, /\.trada-toast--success/)
  assert.match(source, /\.trada-toast--error/)
})

test('all active apps mount one shared toast provider with an App-owned event adapter', async () => {
  const apps = [
    { name: 'platform', eventAdapter: 'components/toastEvents.ts' },
    { name: 'formdesk', eventAdapter: 'components/toastEvents.ts' },
    { name: 'stoka', eventAdapter: 'components/toastEvents.ts' },
    { name: 'seal', eventAdapter: 'components/toastEvents.ts' },
    { name: 'expenses', eventAdapter: 'components/toastEvents.ts' },
    { name: 'richer', eventAdapter: 'toast.ts' },
  ]
  const eventNames = []

  for (const app of apps) {
    const adapter = `frontend/apps/${app.name}/src`
    const main = await readFile(new URL(`${adapter}/main.tsx`, repoRoot), 'utf8')
    const events = await readFile(new URL(`${adapter}/${app.eventAdapter}`, repoRoot), 'utf8')
    const eventName = events.match(/_TOAST_EVENT\s*=\s*'([^']+)'/)?.[1]

    assert.match(main, /ToastProvider/)
    assert.match(main, /<ToastProvider eventName=\{/)
    assert.match(main, /@trada\/ui\/toast\.css/)
    assert.doesNotMatch(main, /useToast|ToastViewport/)
    assert.match(events, /createToastDispatcher/)
    assert.ok(eventName, `${app.name} must declare an App-owned toast event name`)
    eventNames.push(eventName)
  }

  assert.equal(new Set(eventNames).size, apps.length, 'App toast event names must stay isolated')
})
