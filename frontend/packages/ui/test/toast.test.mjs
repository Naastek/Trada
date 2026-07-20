import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const toastUrl = new URL('../src/toast.tsx', import.meta.url)
const toastCssUrl = new URL('../src/toast.css', import.meta.url)
const repoRoot = new URL('../../../../', import.meta.url)

test('shared toast owns queue lifecycle, accessibility, and a business-neutral event adapter', async () => {
  const source = await readFile(toastUrl, 'utf8')

  assert.match(source, /export type ToastTone = 'info' \| 'success' \| 'error'/)
  assert.match(source, /export const DEFAULT_TOAST_DURATION_MS = 3200/)
  assert.match(source, /if \(typeof window === 'undefined' \|\| !normalizedMessage\) return false/)
  assert.match(source, /id = `toast-\$\{Date\.now\(\)\}-\$\{\+\+toastSequence\}`/)
  assert.match(source, /window\.setTimeout\([\s\S]*?durationMs\)/)
  assert.match(source, /window\.clearTimeout\(timer\)/)
  assert.match(source, /window\.removeEventListener\(eventName, handleToast\)/)
  assert.match(source, /aria-live="polite"/)
  assert.doesNotMatch(source, /if \(toasts\.length === 0\) return null/)
  assert.match(source, /<MotionList/)
  assert.match(source, /<MotionSurface/)
  assert.match(source, /`trada-toast--\$\{toast\.tone\}`/)
  assert.match(source, /lastEmissionRef/)
})

test('toast viewport geometry is shared while apps can retain palette variables', async () => {
  const source = await readFile(toastCssUrl, 'utf8')

  assert.match(source, /\.trada-toast-viewport\s*\{[\s\S]*z-index:\s*var\(--trada-z-popover\)/)
  assert.match(source, /\.trada-toast\s*\{[\s\S]*--trada-toast-border/)
  assert.match(source, /\.trada-toast--success/)
  assert.match(source, /\.trada-toast--error/)
})

test('Platform and Stoka adopt the shared toast seam without sharing their event names or wording policy', async () => {
  const adapters = [
    'frontend/apps/platform/src',
    'frontend/apps/stoka/src',
  ]

  for (const adapter of adapters) {
    const toast = await readFile(new URL(`${adapter}/components/Toast.tsx`, repoRoot), 'utf8')
    const hook = await readFile(new URL(`${adapter}/hooks/useToast.ts`, repoRoot), 'utf8')
    const events = await readFile(new URL(`${adapter}/components/toastEvents.ts`, repoRoot), 'utf8')

    assert.match(toast, /ToastViewport/)
    assert.doesNotMatch(toast, /if \(toasts\.length === 0\) return null/)
    assert.doesNotMatch(toast, /MotionList|MotionSurface/)
    assert.match(hook, /export \{ useToast \} from '@trada\/ui\/toast'/)
    assert.doesNotMatch(hook, /window\.setTimeout|useState/)
    assert.match(events, /createToastDispatcher/)
  }

  const platformEvents = await readFile(new URL('frontend/apps/platform/src/components/toastEvents.ts', repoRoot), 'utf8')
  const stokaEvents = await readFile(new URL('frontend/apps/stoka/src/components/toastEvents.ts', repoRoot), 'utf8')
  assert.match(platformEvents, /PASSAUTH_TOAST_EVENT = 'passauth:toast'/)
  assert.match(platformEvents, /function messageTone/)
  assert.match(stokaEvents, /STOKA_TOAST_EVENT = 'stoka:toast'/)
})
