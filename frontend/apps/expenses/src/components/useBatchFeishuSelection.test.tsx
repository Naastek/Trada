import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Batch } from '../api/client'
import { useBatchFeishuSelection } from './useBatchFeishuSelection'

const api = vi.hoisted(() => ({ createBatch: vi.fn(), updateBatchFeishuTarget: vi.fn() }))
vi.mock('../api/client', () => api)

const batch: Batch = {
  id: 'original-batch', owner_auth_user_id: 'user-1', title: '原批次', status: 'draft',
  feishu_target_connection_id: 'primary', feishu_target_approval_code: 'approval-primary',
  pdf_corner_config: { top_left: 'sequence', top_right: 'reimbursement_person', bottom_left: 'category', bottom_right: 'amount' },
  created_at: '2026-10-24T00:00:00.000Z', updated_at: '2026-10-24T00:00:00.000Z',
}

function setup() {
  const activeBatchId = { current: batch.id as string | null }
  const uploadInFlight = { current: false }
  const onSaved = vi.fn()
  const onFailure = vi.fn(async () => {})
  const view = renderHook(() => useBatchFeishuSelection({ batch, activeBatchId, uploadInFlight, blocked: () => false, onSaved, onFailure }))
  return { ...view, activeBatchId, uploadInFlight, onSaved, onFailure }
}

describe('useBatchFeishuSelection response ownership', () => {
  beforeEach(() => vi.resetAllMocks())

  it('does not apply a late target response after the active batch changes externally', async () => {
    let complete!: (value: { batch: Batch }) => void
    api.updateBatchFeishuTarget.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve }))
    const view = setup()
    let pending!: Promise<void>
    act(() => { pending = view.result.current.select('south') })
    expect(view.result.current.saving).toBe(true)
    expect(api.updateBatchFeishuTarget).toHaveBeenCalledWith(batch.id, 'south', batch.updated_at)

    view.activeBatchId.current = 'new-active-batch'
    view.rerender()
    await act(async () => { complete({ batch: { ...batch, feishu_target_connection_id: 'south' } }); await pending })

    expect(view.activeBatchId.current).toBe('new-active-batch')
    expect(view.onSaved).not.toHaveBeenCalled()
    expect(view.onFailure).not.toHaveBeenCalled()
    expect(view.uploadInFlight.current).toBe(false)
    expect(view.result.current.saving).toBe(false)
  })

  it.each(['unmounted', 'active-changed'] as const)('does not recover an obsolete batch after a late failure when %s', async (condition) => {
    let reject!: (cause: Error) => void
    api.updateBatchFeishuTarget.mockImplementationOnce(() => new Promise((_resolve, rejectRequest) => { reject = rejectRequest }))
    const view = setup()
    let pending!: Promise<void>
    act(() => { pending = view.result.current.select('south') })
    const completion = pending.catch((cause: unknown) => cause)
    if (condition === 'unmounted') view.unmount()
    else { view.activeBatchId.current = 'new-active-batch'; view.rerender() }
    const failure = new Error('旧流程保存响应失败')
    await act(async () => { reject(failure); expect(await completion).toBe(failure) })

    expect(view.onSaved).not.toHaveBeenCalled()
    expect(view.onFailure).not.toHaveBeenCalled()
    expect(view.activeBatchId.current).toBe(condition === 'unmounted' ? batch.id : 'new-active-batch')
    expect(view.uploadInFlight.current).toBe(false)
    expect(api.createBatch).not.toHaveBeenCalled()
  })

  it('still reports a failed write for the currently owned batch', async () => {
    const failure = new Error('当前批次保存失败')
    api.updateBatchFeishuTarget.mockRejectedValueOnce(failure)
    const view = setup()
    await act(async () => { await expect(view.result.current.select('south')).rejects.toBe(failure) })
    expect(view.onFailure).toHaveBeenCalledExactlyOnceWith(batch, false)
    expect(view.onSaved).not.toHaveBeenCalled()
    expect(view.result.current.saving).toBe(false)
  })
})
