import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import RecognitionProgress from './RecognitionProgress'
import { BUTTERCHECK_TOAST_EVENT, type Material, type Task } from './api'

function task(statuses: Material['status'][]): Task {
  return { id: 't', name: 'fixture', ownerId: 'u', revision: 1, createdAt: '', updatedAt: '', status: statuses.includes('processing') ? 'processing' : 'review', materials: statuses.map((status, i) => ({ id: String(i), name: 'fixture', digest: String(i), mimeType: 'text/plain', kind: 'other', status, pages: 0, rows: [], observations: [], originalUrl: '/original' })), batches: [], checks: [], associations: [], corrections: [], audit: [], blockers: [] }
}
afterEach(() => { cleanup(); vi.useRealTimers() })
describe('floating recognition progress', () => {
  it('uses real processed counts, not elapsed time', () => {
    const view = render(<RecognitionProgress task={task(['processing', 'processing'])} />)
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0')
    view.rerender(<RecognitionProgress task={task(['ready', 'processing'])} />)
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50')
  })
  it('notifies once on completion and removes the fading bar', () => {
    vi.useFakeTimers()
    const listener = vi.fn(); window.addEventListener(BUTTERCHECK_TOAST_EVENT, listener)
    try {
      const view = render(<RecognitionProgress task={task(['processing'])} />)
      view.rerender(<RecognitionProgress task={task(['ready'])} />)
      expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100')
      expect(screen.getByLabelText('资料识别进度')).toHaveClass('butter-recognition-progress--complete')
      expect(listener).toHaveBeenCalledTimes(1)
      expect((listener.mock.calls[0][0] as CustomEvent).detail).toMatchObject({ message: '完成，请检查', tone: 'success' })
      view.rerender(<RecognitionProgress task={task(['ready'])} />)
      expect(listener).toHaveBeenCalledTimes(1)
      act(() => vi.advanceTimersByTime(1000))
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    } finally { window.removeEventListener(BUTTERCHECK_TOAST_EVENT, listener) }
  })
  it('does not announce completion when merely opening existing results', () => {
    const view = render(<RecognitionProgress task={task(['ready'])} />)
    expect(view.container).toBeEmptyDOMElement()
  })
  it('cancels fade when another upload starts, and cleans up on exit', () => {
    vi.useFakeTimers()
    const view = render(<RecognitionProgress task={task(['processing'])} />)
    view.rerender(<RecognitionProgress task={task(['ready'])} />)
    act(() => vi.advanceTimersByTime(500))
    view.rerender(<RecognitionProgress task={task(['ready', 'processing'])} />)
    act(() => vi.advanceTimersByTime(1000))
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50')
    expect(screen.getByLabelText('资料识别进度')).not.toHaveClass('butter-recognition-progress--complete')
    view.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
  it('reports processing failures instead of a success notification', () => {
    const listener = vi.fn(); window.addEventListener(BUTTERCHECK_TOAST_EVENT, listener)
    try {
      const view = render(<RecognitionProgress task={task(['processing', 'ready'])} />)
      view.rerender(<RecognitionProgress task={task(['failed', 'ready'])} />)
      expect(screen.getByText('1 份处理失败')).toBeInTheDocument()
      expect((listener.mock.calls[0][0] as CustomEvent).detail).toMatchObject({ tone: 'error', message: '识别结束，1 份资料处理失败，请检查' })
    } finally { window.removeEventListener(BUTTERCHECK_TOAST_EVENT, listener) }
  })
})
