import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  get: vi.fn(), list: vi.fn(), create: vi.fn(), update: vi.fn(), archive: vi.fn(), uploadAttachment: vi.fn(), removeAttachment: vi.fn(), previewAttachment: vi.fn(), downloadAttachment: vi.fn(), submit: vi.fn(),
}))

vi.mock('./inputDraftApi', () => ({ inputDraftApi: api, createInputDraftIdempotencyKey: () => 'request-key' }))

import { useInputDraft } from './useInputDraft'

const draft = (fields: Record<string, unknown>, version = 1) => ({
  id: 'draft-1', formKind: 'legal_contract' as const, dealId: 'deal-1', targetId: null, schemaVersion: 1, version, baseVersion: null, status: 'editing' as const, fields, attachments: [], completedResourceType: null, completedResourceId: null, createdAt: '2026-09-05T00:00:00.000Z', updatedAt: '2026-09-05T00:00:00.000Z',
})

describe('useInputDraft', () => {
  afterEach(() => { vi.useRealTimers(); vi.clearAllMocks() })

  it('does not create a draft on open, then saves an edited flattened snapshot after two seconds', async () => {
    vi.useFakeTimers()
    api.create.mockResolvedValue({ draft: draft({ notes: '已填写' }), replayed: false })
    const { result, rerender } = renderHook(({ fields, editRevision }) => useInputDraft({ contextKey: 'contract:deal-1', formKind: 'legal_contract', dealId: 'deal-1', fields, editRevision }), { initialProps: { fields: { notes: '' }, editRevision: '{"notes":""}' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(2_100) })
    expect(api.create).not.toHaveBeenCalled()

    rerender({ fields: { notes: '已填写' }, editRevision: '{"notes":"已填写"}' })
    await act(async () => { await vi.advanceTimersByTimeAsync(2_100) })
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ fields: { notes: '已填写' }, formKind: 'legal_contract' }), expect.anything())
    expect(result.current.saveState).toBe('saved')
  })

  it('creates an intentionally blank draft only after an explicit save', async () => {
    api.create.mockResolvedValue({ draft: draft({}), replayed: false })
    const { result } = renderHook(() => useInputDraft({ contextKey: 'contract:blank', formKind: 'legal_contract', fields: {}, editRevision: '{}' }))
    await act(async () => { await result.current.save() })
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ fields: {} }), expect.anything())
  })

  it('hydrates only a requested persisted draft and never calls hydration for a save acknowledgement', async () => {
    const hydrate = vi.fn()
    api.get.mockResolvedValue(draft({ notes: '服务端内容' }, 4))
    const { result } = renderHook(() => useInputDraft({ contextKey: 'contract:deal-1:draft-1', draftId: 'draft-1', formKind: 'legal_contract', dealId: 'deal-1', fields: { notes: '' }, editRevision: 'initial', onHydrate: hydrate }))
    await waitFor(() => expect(hydrate).toHaveBeenCalledWith(expect.objectContaining({ id: 'draft-1', version: 4 })))
    expect(result.current.draft?.fields).toEqual({ notes: '服务端内容' })
    expect(api.create).not.toHaveBeenCalled()
    expect(api.update).not.toHaveBeenCalled()
  })

  it('stays inert for modal kinds that do not support persisted input drafts', async () => {
    const { result } = renderHook(() => useInputDraft({ enabled: false, contextKey: 'party:new', draftId: 'draft-1', formKind: 'legal_contract', fields: { notes: '不应保存' }, editRevision: 'changed' }))
    expect(api.get).not.toHaveBeenCalled()
    await expect(result.current.save()).rejects.toThrow('当前录入类型不支持保存草稿')
    expect(api.create).not.toHaveBeenCalled()
  })

  it('never creates a replacement draft while an explicit draft is loading or after that load fails', async () => {
    api.get.mockRejectedValue(new Error('草稿不存在'))
    const { result } = renderHook(() => useInputDraft({ contextKey: 'contract:missing', draftId: 'missing', formKind: 'legal_contract', fields: { notes: '旧表单值' }, editRevision: 'old' }))
    await expect(result.current.save()).rejects.toThrow('草稿正在恢复')
    await waitFor(() => expect(result.current.saveState).toBe('failed'))
    await expect(result.current.save()).rejects.toThrow('草稿未能恢复')
    expect(api.create).not.toHaveBeenCalled()
  })

  it('serializes saving and attachment upload against the returned draft version', async () => {
    api.create.mockResolvedValue({ draft: draft({ notes: '附件先保存' }, 1), replayed: false })
    const savedAttachment = { id: 'file-1', rootAttachmentId: 'file-1', generation: 1, role: 'supporting' as const, fileName: 'evidence.pdf', mimeType: 'application/pdf' as const, byteSize: 4, isCurrent: true, createdAt: '2026-09-05T00:00:00.000Z' }
    api.uploadAttachment.mockResolvedValue({ draft: { ...draft({ notes: '附件先保存' }, 2), attachments: [savedAttachment] }, attachment: savedAttachment, replayed: false })
    const { result } = renderHook(() => useInputDraft({ contextKey: 'contract:deal-1', formKind: 'legal_contract', dealId: 'deal-1', fields: { notes: '附件先保存' }, editRevision: 'changed' }))
    const file = new File(['test'], 'evidence.pdf', { type: 'application/pdf' })
    await act(async () => { await expect(result.current.uploadAttachment(file, 'supporting')).resolves.toMatchObject({ id: 'file-1' }) })
    expect(api.create).toHaveBeenCalledOnce()
    expect(api.uploadAttachment).toHaveBeenCalledWith('draft-1', expect.objectContaining({ expectedVersion: 1, file, role: 'supporting' }), expect.anything())
    expect(result.current.attachments).toHaveLength(1)
  })

  it('keeps a queued save bound to the fields and business context selected when save was requested', async () => {
    let completeCreate: ((value: unknown) => void) | undefined
    api.create.mockImplementation(() => new Promise((resolve) => { completeCreate = resolve }))
    const { result, rerender } = renderHook(({ dealId, fields }) => useInputDraft({
      contextKey: 'execution:new', formKind: 'execution', dealId, fields, editRevision: JSON.stringify(fields),
    }), { initialProps: { dealId: 'deal-a', fields: { dealId: 'deal-a', reference: '订单 A' } } })

    let saving: Promise<unknown> | undefined
    await act(async () => {
      saving = result.current.save()
      rerender({ dealId: 'deal-b', fields: { dealId: 'deal-b', reference: '订单 B' } })
      await Promise.resolve()
    })

    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({
      formKind: 'execution', dealId: 'deal-a', fields: { dealId: 'deal-a', reference: '订单 A' },
    }), expect.anything())
    await act(async () => {
      completeCreate?.({ draft: { ...draft({ dealId: 'deal-a', reference: '订单 A' }), formKind: 'execution', dealId: 'deal-a' }, replayed: false })
      await saving
    })
  })

  it('retries an uncertain submission with the same version and idempotency key without autosaving a later edit', async () => {
    vi.useFakeTimers()
    api.create.mockResolvedValue({ draft: draft({ notes: 'first' }, 7), replayed: false })
    api.submit.mockRejectedValueOnce(new TypeError('network unavailable')).mockResolvedValueOnce({ draft: { ...draft({ notes: 'first' }, 8), status: 'completed' as const }, replayed: true, result: { resourceType: 'legal_contract', resourceId: 'contract-1' } })
    const { result, rerender } = renderHook(({ fields, editRevision }) => useInputDraft({ contextKey: 'contract:submit', formKind: 'legal_contract', fields, editRevision }), { initialProps: { fields: { notes: 'first' }, editRevision: 'first' } })
    await act(async () => { await expect(result.current.submit('create_legal_contract')).rejects.toThrow('network unavailable') })
    rerender({ fields: { notes: 'later edit' }, editRevision: 'later' })
    await act(async () => { await vi.advanceTimersByTimeAsync(2_100) })
    expect(api.update).not.toHaveBeenCalled()
    await act(async () => { await result.current.submit('create_legal_contract') })
    expect(api.submit).toHaveBeenCalledTimes(2)
    expect(api.submit.mock.calls[0][0]).toBe('draft-1')
    expect(api.submit.mock.calls[1][0]).toBe('draft-1')
    expect(api.submit.mock.calls[0][1]).toEqual(api.submit.mock.calls[1][1])
  })

  it('protects unsynced default-enabled input on beforeunload and never autosaves a completed draft', async () => {
    vi.useFakeTimers()
    api.get.mockResolvedValue({ ...draft({ notes: 'server' }, 3), status: 'completed' as const })
    const { rerender } = renderHook(({ fields, editRevision }) => useInputDraft({ contextKey: 'contract:complete', draftId: 'draft-1', formKind: 'legal_contract', fields, editRevision }), { initialProps: { fields: { notes: 'server' }, editRevision: 'same' } })
    await act(async () => { await Promise.resolve() })
    rerender({ fields: { notes: 'later edit' }, editRevision: 'later' })
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(2_100) })
    expect(api.update).not.toHaveBeenCalled()
  })

  it('recovers from a 409 version conflict during removeAttachment by refreshing and retrying', async () => {
    const { ApiError } = await import('./api')
    const file = { id: 'file-1', rootAttachmentId: 'file-1', generation: 1, role: 'main_contract' as const, fileName: 'contract.pdf', mimeType: 'application/pdf' as const, byteSize: 128, isCurrent: true, createdAt: '2026-09-05T00:00:00.000Z' }
    api.get
      .mockResolvedValueOnce({ ...draft({ notes: 'v2' }, 2), attachments: [file] })
      .mockResolvedValueOnce({ ...draft({ notes: 'v3' }, 3), attachments: [file] })
    api.removeAttachment
      .mockRejectedValueOnce(new ApiError('草稿已被更新，请重新加载后再保存', 409))
      .mockResolvedValueOnce({ draft: { ...draft({ notes: 'v3' }, 4), attachments: [] }, replayed: false })

    const { result } = renderHook(() => useInputDraft({ contextKey: 'contract:remove-retry', draftId: 'draft-1', formKind: 'legal_contract', fields: { notes: 'v2' }, editRevision: 'v2' }))
    await waitFor(() => expect(result.current.attachments).toHaveLength(1))

    await act(async () => { await result.current.removeAttachment('file-1') })
    expect(api.removeAttachment).toHaveBeenNthCalledWith(1, 'draft-1', 'file-1', expect.objectContaining({ expectedVersion: 2 }), expect.anything())
    expect(api.removeAttachment).toHaveBeenNthCalledWith(2, 'draft-1', 'file-1', expect.objectContaining({ expectedVersion: 3 }), expect.anything())
    expect(result.current.attachments).toHaveLength(0)
  })
})
