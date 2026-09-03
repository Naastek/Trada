import { act, renderHook, waitFor } from '@testing-library/react'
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

const xlsxFile = (name: string, contents = name) => new File([contents], name, {
  type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
})

describe('useXlsxImport', () => {
  afterEach(() => {
    vi.mocked(requestJson).mockReset()
  })

  it('auto-previews after a file is selected and does not confirm until asked', async () => {
    vi.mocked(requestJson).mockImplementation((url: string) => {
      if (url === '/preview') {
        return Promise.resolve({
          summary: { errorRows: 0 },
          errors: [],
          confirmationToken: 'preview-token',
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
    const file = xlsxFile('inventory.xlsx')

    await act(async () => {
      result.current.selectFile(file)
    })
    await waitFor(() => expect(result.current.preview?.confirmationToken).toBe('preview-token'))
    expect(result.current.previewStatus).toBe('ready')
    expect(vi.mocked(requestJson)).toHaveBeenCalledWith('/preview', expect.objectContaining({ method: 'POST' }))
    expect(vi.mocked(requestJson)).not.toHaveBeenCalledWith('/confirm', expect.anything())

    await act(async () => {
      await result.current.runConfirm<{ ok: boolean }>()
    })
    expect(vi.mocked(requestJson)).toHaveBeenCalledWith('/confirm', expect.objectContaining({
      method: 'POST',
      headers: { 'X-Import-Preview-Token': 'preview-token' },
    }))
  })

  it('does not let a stale zero-error preview confirm a newer selected file', async () => {
    const firstPreview = deferred<{ summary: { errorRows: number }; errors: [] }>()
    const secondPreview = deferred<{ summary: { errorRows: number }; errors: []; confirmationToken: string }>()
    let previewCalls = 0
    vi.mocked(requestJson).mockImplementation((url: string) => {
      if (url === '/preview') {
        previewCalls += 1
        return previewCalls === 1 ? firstPreview.promise : secondPreview.promise
      }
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
    const previewedFile = xlsxFile('previewed.xlsx', 'previewed')
    const currentFile = xlsxFile('current.xlsx', 'current')

    await act(async () => {
      result.current.selectFile(previewedFile)
    })
    await act(async () => {
      result.current.selectFile(currentFile)
    })
    await act(async () => {
      firstPreview.resolve({ summary: { errorRows: 0 }, errors: [] })
    })

    expect(result.current.file).toBe(currentFile)
    expect(result.current.preview).toBeNull()
    let confirmResult: { ok: boolean } | null = { ok: false }
    await act(async () => {
      confirmResult = await result.current.runConfirm<{ ok: boolean }>()
    })
    expect(confirmResult).toBeNull()
    expect(vi.mocked(requestJson)).not.toHaveBeenCalledWith('/confirm', expect.anything())

    await act(async () => {
      secondPreview.resolve({ summary: { errorRows: 0 }, errors: [], confirmationToken: 'current-token' })
    })
    await waitFor(() => expect(result.current.preview?.confirmationToken).toBe('current-token'))
    expect(messages.filter(Boolean)).toEqual([])
  })

  it('re-previews when canPreview becomes true and rejects confirm after a failed preview', async () => {
    vi.mocked(requestJson).mockRejectedValue(new Error('文件无法核对'))
    const { result, rerender } = renderHook(
      ({ canPreview }) => useXlsxImport<{ errorRows: number }>({
        previewEndpoint: () => '/preview',
        confirmEndpoint: () => '/confirm',
        previewErrorFallback: '预检失败',
        confirmErrorFallback: '导入失败',
        onMessage: () => undefined,
        canPreview,
      }),
      { initialProps: { canPreview: false } },
    )
    const file = xlsxFile('blocked.xlsx')

    await act(async () => {
      result.current.selectFile(file)
    })
    expect(vi.mocked(requestJson)).not.toHaveBeenCalled()

    rerender({ canPreview: true })
    await waitFor(() => expect(result.current.previewStatus).toBe('error'))
    expect(result.current.preview).toBeNull()

    let confirmResult: { ok: boolean } | null = { ok: false }
    await act(async () => {
      confirmResult = await result.current.runConfirm<{ ok: boolean }>()
    })
    expect(confirmResult).toBeNull()
    expect(vi.mocked(requestJson)).not.toHaveBeenCalledWith('/confirm', expect.anything())
  })

  it('re-previews when the binding key changes and keeps confirm bound to the latest token', async () => {
    vi.mocked(requestJson).mockImplementation((url: string) => {
      if (url === '/preview') {
        return Promise.resolve({
          summary: { errorRows: 0 },
          errors: [],
          confirmationToken: 'latest-token',
        })
      }
      if (url === '/confirm') return Promise.resolve({ ok: true })
      return Promise.reject(new Error(`unexpected request ${url}`))
    })
    const { result, rerender } = renderHook(
      ({ bindingKey }) => useXlsxImport<{ errorRows: number }>({
        previewEndpoint: () => '/preview',
        confirmEndpoint: () => '/confirm',
        previewErrorFallback: '预检失败',
        confirmErrorFallback: '导入失败',
        onMessage: () => undefined,
        bindingKey,
      }),
      { initialProps: { bindingKey: '2026-09-01' } },
    )
    await act(async () => {
      result.current.selectFile(xlsxFile('inventory.xlsx'))
    })
    await waitFor(() => expect(result.current.preview?.confirmationToken).toBe('latest-token'))

    rerender({ bindingKey: '2026-09-02' })
    await waitFor(() => expect(vi.mocked(requestJson).mock.calls.filter(([url]) => url === '/preview')).toHaveLength(2))
    await waitFor(() => expect(result.current.preview?.confirmationToken).toBe('latest-token'))

    await act(async () => {
      await result.current.runConfirm<{ ok: boolean }>()
    })
    expect(vi.mocked(requestJson)).toHaveBeenCalledWith('/confirm', expect.objectContaining({
      headers: { 'X-Import-Preview-Token': 'latest-token' },
    }))
  })
})
