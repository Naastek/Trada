import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { requestJson } from '../api/client'
import { useXlsxImport } from './useXlsxImport'

vi.mock('../api/client', () => ({
  requestJson: vi.fn(),
}))

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

describe('useXlsxImport', () => {
  afterEach(() => {
    vi.mocked(requestJson).mockReset()
  })

  it('does not let a stale zero-error preview confirm a newer selected file', async () => {
    const previewRequest = deferred<{ summary: { errorRows: number }; errors: [] }>()
    vi.mocked(requestJson).mockImplementation((url: string) => {
      if (url === '/preview') return previewRequest.promise
      if (url === '/confirm') return Promise.resolve({ ok: true })
      return Promise.reject(new Error(`unexpected request ${url}`))
    })
    const messages: string[] = []
    const { result } = renderHook(() => useXlsxImport<{ errorRows: number }>({
      previewEndpoint: () => '/preview',
      confirmEndpoint: () => '/confirm',
      previewErrorFallback: '预检失败',
      confirmErrorFallback: '导入失败',
      onMessage: (message) => messages.push(message),
    }))
    const previewedFile = new File(['previewed'], 'previewed.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })
    const currentFile = new File(['current'], 'current.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })

    act(() => {
      result.current.selectFile(previewedFile)
    })
    let runPreview!: Promise<void>
    act(() => {
      runPreview = result.current.runPreview()
    })
    act(() => {
      result.current.selectFile(currentFile)
    })
    await act(async () => {
      previewRequest.resolve({ summary: { errorRows: 0 }, errors: [] })
      await runPreview
    })

    expect(result.current.file).toBe(currentFile)
    expect(result.current.preview).toBeNull()
    let confirmResult: { ok: boolean } | null = { ok: false }
    await act(async () => {
      confirmResult = await result.current.runConfirm<{ ok: boolean }>()
    })

    expect(confirmResult).toBeNull()
    expect(vi.mocked(requestJson)).not.toHaveBeenCalledWith('/confirm', expect.anything())
    expect(messages).toEqual([''])
  })

  it('binds confirmation to the token returned by the current preview', async () => {
    vi.mocked(requestJson).mockImplementation((url: string) => {
      if (url === '/preview') {
        return Promise.resolve({
          summary: { errorRows: 0 },
          errors: [],
          confirmationToken: 'single-use-preview-token',
        })
      }
      if (url === '/confirm') return Promise.resolve({ ok: true })
      return Promise.reject(new Error(`unexpected request ${url}`))
    })
    const { result } = renderHook(() => useXlsxImport<{ errorRows: number }>({
      previewEndpoint: () => '/preview',
      confirmEndpoint: () => '/confirm',
      previewErrorFallback: '预检失败',
      confirmErrorFallback: '导入失败',
      onMessage: () => undefined,
    }))
    const file = new File(['inventory'], 'inventory.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })

    act(() => result.current.selectFile(file))
    await act(async () => result.current.runPreview())
    await act(async () => result.current.runConfirm<{ ok: boolean }>())

    expect(vi.mocked(requestJson)).toHaveBeenCalledWith('/confirm', expect.objectContaining({
      method: 'POST',
      headers: { 'X-Import-Preview-Token': 'single-use-preview-token' },
    }))
  })
})
