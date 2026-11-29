// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'

import { StrictMode } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToastMessage, ToastProvider, ToastViewport, createToastDispatcher, useToast, useToastEventListener } from '@trada/ui/toast'

import { ToastMessage as PassAuthToastMessage } from './Toast'
import { PASSAUTH_TOAST_EVENT, dispatchToast, type ToastNotice } from './toastEvents'

const TEST_EVENT = 'platform:test-toast'

function ToastHarness() {
  const { pushToast, toasts } = useToast()
  useToastEventListener(TEST_EVENT, pushToast)

  return (
    <>
      <button type="button" onClick={() => pushToast('手动通知', 'info')}>添加通知</button>
      <ToastViewport toasts={toasts} />
    </>
  )
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('shared toast seam', () => {
  it('keeps an empty polite live region mounted before the first dynamic announcement', () => {
    const { container } = render(<ToastViewport toasts={[]} />)

    expect(container.querySelector('.trada-toast-viewport')).toHaveAttribute('aria-live', 'polite')
    expect(container.querySelector('.trada-toast')).not.toBeInTheDocument()
  })

  it('does not replay one ToastMessage in StrictMode and does not globally suppress independent messages', () => {
    const dispatch = vi.fn()
    const first = render(
      <StrictMode>
        <ToastMessage dispatch={dispatch} message="同一条消息" tone="success" />
      </StrictMode>,
    )

    expect(dispatch).toHaveBeenCalledTimes(1)
    first.unmount()

    render(<ToastMessage dispatch={dispatch} message="同一条消息" tone="success" />)
    expect(dispatch).toHaveBeenCalledTimes(2)

    render(
      <>
        <ToastMessage dispatch={dispatch} message="两条独立消息" tone="info" />
        <ToastMessage dispatch={dispatch} message="两条独立消息" tone="info" />
      </>,
    )
    expect(dispatch).toHaveBeenCalledTimes(4)
  })

  it('dispatches typed tones, ignores blank messages, and renders a polite motion viewport', () => {
    const received: Array<{ message: string; tone?: string }> = []
    const listener = ((event: Event) => received.push((event as CustomEvent).detail)) as EventListener
    window.addEventListener(TEST_EVENT, listener)
    const dispatch = createToastDispatcher(TEST_EVENT)

    expect(dispatch('   ', 'error')).toBe(false)
    expect(dispatch('已保存', 'success')).toEqual(expect.any(String))
    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject({ action: 'show', message: '已保存', tone: 'success' })
    window.removeEventListener(TEST_EVENT, listener)

    render(<ToastHarness />)
    act(() => window.dispatchEvent(new CustomEvent(TEST_EVENT, { detail: { message: '同步成功', tone: 'success' } })))

    const toast = screen.getByText('同步成功')
    expect(toast.parentElement).toHaveAttribute('aria-live', 'polite')
    expect(toast).toHaveAttribute('data-toast-id')
    expect(toast).toHaveClass('trada-motion-surface--toast')
    expect(toast).toHaveClass('trada-toast--success')
  })

  it('uses unique ids, removes a toast after 3200ms, and clears queued timers on unmount', () => {
    vi.useFakeTimers()
    const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout')
    const view = render(<ToastHarness />)

    fireEvent.click(screen.getByRole('button', { name: '添加通知' }))
    fireEvent.click(screen.getByRole('button', { name: '添加通知' }))
    const ids = screen.getAllByText('手动通知').map((element) => element.getAttribute('data-toast-id'))
    expect(new Set(ids).size).toBe(2)

    act(() => vi.advanceTimersByTime(3200))
    expect(screen.queryByText('手动通知')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '添加通知' }))
    view.unmount()
    expect(clearTimeoutSpy).toHaveBeenCalled()
  })

  it('keeps one loading notification visible and updates that id to its terminal result', () => {
    vi.useFakeTimers()
    const dispatch = createToastDispatcher(TEST_EVENT)
    render(<ToastProvider eventName={TEST_EVENT}><div>业务页面</div></ToastProvider>)

    let toastId: string | false = false
    act(() => {
      toastId = dispatch('正在提交飞书审批…', 'loading', { durationMs: null })
    })
    expect(toastId).toEqual(expect.any(String))

    const loadingToast = screen.getByText('正在提交飞书审批…')
    expect(loadingToast).toHaveClass('trada-toast--loading')
    expect(loadingToast).toHaveAttribute('aria-busy', 'true')
    const renderedId = loadingToast.getAttribute('data-toast-id')

    act(() => vi.advanceTimersByTime(10_000))
    expect(screen.getByText('正在提交飞书审批…')).toBeInTheDocument()

    act(() => {
      if (toastId) dispatch.update(toastId, '飞书审批已提交。', 'success')
    })
    const successToast = screen.getByText('飞书审批已提交。')
    expect(successToast).toHaveAttribute('data-toast-id', renderedId)
    expect(successToast).toHaveClass('trada-toast--success')
    expect(successToast).not.toHaveAttribute('aria-busy')

    act(() => vi.advanceTimersByTime(3200))
    expect(screen.queryByText('飞书审批已提交。')).not.toBeInTheDocument()
  })

  it('cleans up the app event listener', () => {
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const view = render(<ToastHarness />)

    view.unmount()
    expect(removeSpy).toHaveBeenCalledWith(TEST_EVENT, expect.any(Function))
  })
})

describe('PassAuth toast tone', () => {
  function PassAuthHarness({ notice }: { notice: ToastNotice | null }) {
    const { pushToast, toasts } = useToast()
    useToastEventListener(PASSAUTH_TOAST_EVENT, pushToast)
    return (
      <>
        <PassAuthToastMessage notice={notice} />
        <ToastViewport toasts={toasts} />
      </>
    )
  }

  it('shows a failure message containing「已」as error instead of guessing from wording', () => {
    const view = render(<PassAuthHarness notice={null} />)
    view.rerender(<PassAuthHarness notice={{ message: '已有同名账号', tone: 'error' }} />)

    expect(screen.getByText('已有同名账号')).toHaveClass('trada-toast--error')
  })

  it('does not infer tone from wording when the caller omits it', () => {
    const received: Array<{ tone?: string }> = []
    const listener = ((event: Event) => received.push((event as CustomEvent).detail)) as EventListener
    window.addEventListener(PASSAUTH_TOAST_EVENT, listener)
    dispatchToast('保存成功')
    window.removeEventListener(PASSAUTH_TOAST_EVENT, listener)
    expect(received.map((item) => item.tone)).toEqual(['info'])
  })
})
