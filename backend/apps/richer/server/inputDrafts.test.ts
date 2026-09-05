import { describe, expect, it } from 'vitest'

import { HttpError } from './httpError.js'
import {
  MAX_INPUT_DRAFT_FIELDS_BYTES,
  inputDraftFingerprint,
  validateInputDraftFields,
} from './inputDrafts.js'
import { MemoryInputDraftRepository } from './inputDraftRepository.js'

describe('Richer input draft contract', () => {
  it('allows incomplete raw input but rejects unknown, mistyped, and oversized fields', () => {
    expect(validateInputDraftFields('legal_contract', {
      workflowKind: 'legalContract',
      contractNumber: '',
      quantity: '1.',
      productIds: [],
      directCostsText: '仓储费：待确认\n保险费：',
      recognitionDocumentType: 'addendum',
      directCosts: [{ label: '待确认费用', amount: '' }],
    })).toEqual(expect.objectContaining({ contractNumber: '', quantity: '1.' }))

    expect(() => validateInputDraftFields('legal_contract', { secretServerValue: 'x' })).toThrowError(HttpError)
    expect(() => validateInputDraftFields('freight', { executionIds: 'not-an-array' })).toThrowError('fields.executionIds 必须是受限字符串数组')
    expect(() => validateInputDraftFields('trade_deal', { notes: 'x'.repeat(MAX_INPUT_DRAFT_FIELDS_BYTES) })).toThrowError()
    expect(inputDraftFingerprint({ fields: { b: '2', a: '1' }, version: 1 })).toBe(inputDraftFingerprint({ version: 1, fields: { a: '1', b: '2' } }))
  })

  it('keeps memory writes versioned, owner-private, and idempotent', async () => {
    const repository = new MemoryInputDraftRepository()
    const create = {
      formKind: 'legal_contract' as const,
      dealId: null,
      targetId: null,
      schemaVersion: 1,
      baseVersion: null,
      fields: { contractNumber: '' },
      idempotencyKey: 'create-1',
      requestFingerprint: inputDraftFingerprint({ contractNumber: '' }),
    }
    const first = await repository.create(create, 'owner-1')
    const replayed = await repository.create(create, 'owner-1')
    expect(replayed).toMatchObject({ replayed: true, draft: { id: first.draft.id, version: 1 } })
    expect(await repository.get(first.draft.id, 'owner-2')).toBeNull()

    const update = {
      dealId: null,
      targetId: null,
      baseVersion: null,
      fields: { contractNumber: 'HT-001' },
      expectedVersion: 1,
      idempotencyKey: 'update-1',
      requestFingerprint: inputDraftFingerprint({ contractNumber: 'HT-001' }),
    }
    await expect(repository.update(first.draft.id, update, 'owner-1')).resolves.toMatchObject({ draft: { version: 2 } })
    await expect(repository.update(first.draft.id, { ...update, idempotencyKey: 'update-2' }, 'owner-1')).rejects.toMatchObject({ status: 409 })
    await expect(repository.update(first.draft.id, { ...update, requestFingerprint: 'different' }, 'owner-1')).rejects.toMatchObject({ status: 409 })
  })

  it('lists every active draft alongside only the most recent fifty completed results', async () => {
    const repository = new MemoryInputDraftRepository()
    const owner = 'owner-completed-results'
    const create = async (index: number) => repository.create({
      formKind: 'trade_deal' as const, dealId: null, targetId: null, schemaVersion: 1, baseVersion: null, fields: { workflowKind: 'deal' },
      idempotencyKey: `completed-create-${index}`, requestFingerprint: inputDraftFingerprint({ index, operation: 'create' }),
    }, owner)
    for (let index = 0; index < 51; index += 1) {
      const draft = await create(index)
      await repository.submit(draft.draft.id, {
        expectedVersion: 1, action: 'create_trade_deal', consumedAttachmentIds: [], idempotencyKey: `completed-submit-${index}`, requestFingerprint: inputDraftFingerprint({ index, operation: 'submit' }),
      }, owner, async () => ({ resourceType: 'trade_deal', resourceId: `deal-${index}` }))
    }
    const active = await create(99)
    const listed = await repository.list(owner, { includeCompleted: true })
    expect(listed).toHaveLength(51)
    expect(listed).toEqual(expect.arrayContaining([expect.objectContaining({ id: active.draft.id, status: 'editing' })]))
    expect(listed.filter(draft => draft.status === 'completed')).toHaveLength(50)
  })
})
