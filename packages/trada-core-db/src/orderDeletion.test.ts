import { newDb } from 'pg-mem'
import type { Pool } from 'pg'
import { describe, expect, it } from 'vitest'
import {
  createFolioContract,
  createPactaOrderBatch,
  ensureCoreSchema,
  getFolioContract,
  hideRicherDerivedRowsForCancelledBatch,
  inspectFolioContractReferences,
  nextPactaCode,
  purgeDeletedContractById,
  purgeDeletedContractsBatch,
  purgeDeletedDispatchBatchById,
  purgeDeletedDispatchBatchesBatch,
  restorePactaDispatchBatch,
  softDeleteFolioContract,
  softDeletePactaDispatchBatch,
  syncPactaSequencesToMax,
} from './index.js'

function createTestPool(): Pool {
  const db = newDb({ autoCreateForeignKeyIndices: true })
  const adapter = db.adapters.createPg()
  return new adapter.Pool() as unknown as Pool
}

async function seedBase(pool: Pool) {
  await ensureCoreSchema(pool)
  await pool.query(`
    INSERT INTO folio.records (id, kind, code, fields) VALUES
      ('grp-1', 'groups', 'FG-000001', '{"集团名称":"测试集团"}'::jsonb),
      ('own-1', 'entities', 'FE-000001', '{"实体名称":"我方主体","主体角色":["我方主体"]}'::jsonb),
      ('sup-1', 'entities', 'FE-000002', '{"实体名称":"供应商甲","主体角色":["供应商"]}'::jsonb),
      ('prod-1', 'products', 'FP-000001', '{"产品名称":"测试黄油"}'::jsonb)
  `)
}

describe('order & contract 30-day recycle bin, instant unblocking & manual immediate purge', () => {
  it('immediately unblocks contract deletion once order enters recycle bin, allows immediate contract purge without FK error, and restores order as pending_attribution', async () => {
    const pool = createTestPool()
    await seedBase(pool)

    const contract = await createFolioContract(pool, {
      title: '测试采购合同',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      customerGroupId: 'grp-1',
      actorAuthUserId: 'user-1',
    })

    const order = await createPactaOrderBatch(pool, {
      customerGroupId: 'grp-1',
      orderDate: '2026-06-01',
      lines: [
        {
          productId: 'prod-1',
          orderedBoxQty: 100,
          allocations: [
            {
              contractDirection: 'purchase',
              folioContractId: contract.id,
              allocatedOrderedBoxQty: 100,
            },
          ],
        },
      ],
    })

    // Active order blocks contract deletion
    const checkBefore = await inspectFolioContractReferences(pool, contract.id)
    expect(checkBefore.deletable).toBe(false)
    expect(checkBefore.blockers.some((b) => b.category === 'pacta_allocations')).toBe(true)

    // Soft-delete order -> contract deletion blocker is released immediately
    const delOrder = await softDeletePactaDispatchBatch(pool, {
      id: order.dispatchBatchId,
      actorAuthUserId: 'user-1',
      actorDisplayName: '业务员A',
    })
    expect(delOrder.outcome).toBe('deleted')

    const checkAfter = await inspectFolioContractReferences(pool, contract.id)
    expect(checkAfter.deletable).toBe(true)

    // Soft-delete contract and immediately purge it physically (bypassRetentionWindow=true)
    const delContract = await softDeleteFolioContract(pool, {
      id: contract.id,
      actorAuthUserId: 'user-1',
      actorDisplayName: '业务员A',
    })
    expect(delContract.outcome).toBe('deleted')

    const purgeContractRes = await purgeDeletedContractById(pool, contract.id, {
      bypassRetentionWindow: true,
    })
    expect(purgeContractRes.outcome).toBe('purged')
    expect(await getFolioContract(pool, contract.id, { includeDeleted: true, includeExpiredDeleted: true })).toBeNull()

    // Allocation snapshot preserved and FK cleared cleanly
    const allocRow = (
      await pool.query<{ folio_contract_id: string | null; contract_code_snapshot: string | null }>(
        `SELECT folio_contract_id, contract_code_snapshot FROM pacta.contract_allocations WHERE id = $1`,
        [order.allocationIds[0]],
      )
    ).rows[0]
    expect(allocRow?.folio_contract_id).toBeNull()
    expect(allocRow?.contract_code_snapshot).toBe(contract.code)

    // Restoring order reports purged contract, then restores cleanly as pending_attribution
    const restoreDefault = await restorePactaDispatchBatch(pool, {
      id: order.dispatchBatchId,
      actorAuthUserId: 'user-1',
    })
    expect(restoreDefault.outcome).toBe('contracts_missing')
    if (restoreDefault.outcome === 'contracts_missing') {
      expect(restoreDefault.missingContracts[0]?.state).toBe('purged_or_expired')
      expect(restoreDefault.missingContracts[0]?.code).toBe(contract.code)
    }

    const restorePending = await restorePactaDispatchBatch(pool, {
      id: order.dispatchBatchId,
      actorAuthUserId: 'user-1',
      mode: 'restore_as_pending_attribution',
    })
    expect(restorePending.outcome).toBe('restored')
    if (restorePending.outcome === 'restored') {
      expect(restorePending.detachedToPendingAttribution).toBe(true)
    }

    const batchRow = (
      await pool.query<{ deleted_at: string | null; attribution_status: string }>(
        `SELECT deleted_at, attribution_status FROM pacta.dispatch_batches WHERE id = $1`,
        [order.dispatchBatchId],
      )
    ).rows[0]
    expect(batchRow?.deleted_at).toBeNull()
    expect(batchRow?.attribution_status).toBe('pending_attribution')
  })

  it('supports co-restoring a recycled contract together with its order', async () => {
    const pool = createTestPool()
    await seedBase(pool)

    const contract = await createFolioContract(pool, {
      title: '可联同恢复合同',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      customerGroupId: 'grp-1',
      actorAuthUserId: 'user-1',
    })
    const order = await createPactaOrderBatch(pool, {
      customerGroupId: 'grp-1',
      lines: [
        {
          productId: 'prod-1',
          orderedBoxQty: 50,
          allocations: [
            {
              contractDirection: 'sale',
              folioContractId: contract.id,
              allocatedOrderedBoxQty: 50,
            },
          ],
        },
      ],
    })

    await softDeletePactaDispatchBatch(pool, { id: order.dispatchBatchId, actorAuthUserId: 'user-1' })
    await softDeleteFolioContract(pool, { id: contract.id, actorAuthUserId: 'user-1' })

    const checkRestore = await restorePactaDispatchBatch(pool, { id: order.dispatchBatchId, actorAuthUserId: 'user-1' })
    expect(checkRestore.outcome).toBe('contracts_missing')
    if (checkRestore.outcome === 'contracts_missing') {
      expect(checkRestore.missingContracts[0]?.state).toBe('in_recycle_bin')
      expect(checkRestore.missingContracts[0]?.canRestore).toBe(true)
    }

    const coRestore = await restorePactaDispatchBatch(pool, {
      id: order.dispatchBatchId,
      actorAuthUserId: 'user-1',
      mode: 'restore_with_contracts',
    })
    expect(coRestore.outcome).toBe('restored')
    if (coRestore.outcome === 'restored') {
      expect(coRestore.restoredContractIds).toEqual([contract.id])
    }

    const restoredContract = await getFolioContract(pool, contract.id)
    expect(restoredContract?.status).toBe('active')
  })

  it('purges recycled orders immediately, enqueues PDF cleanup, empties recycle bin, and never rolls back PD sequences', async () => {
    const pool = createTestPool()
    await seedBase(pool)

    const order1 = await createPactaOrderBatch(pool, {
      customerGroupId: 'grp-1',
      lines: [{ productId: 'prod-1', orderedBoxQty: 10 }],
    })
    const order2 = await createPactaOrderBatch(pool, {
      customerGroupId: 'grp-1',
      lines: [{ productId: 'prod-1', orderedBoxQty: 20 }],
    })

    await pool.query(
      `INSERT INTO pacta.dispatch_documents (id, dispatch_batch_id, side, file_name, storage_key)
       VALUES ('doc-1', $1, 'pickup', 'pickup.pdf', 'exports/exp-1-pickup.pdf')`,
      [order1.dispatchBatchId],
    )

    // Cannot purge before soft-delete
    const notDeleted = await purgeDeletedDispatchBatchById(pool, order1.dispatchBatchId, {
      bypassRetentionWindow: true,
    })
    expect(notDeleted.outcome).toBe('not_deleted')

    await softDeletePactaDispatchBatch(pool, { id: order1.dispatchBatchId, actorAuthUserId: 'user-1' })
    await softDeletePactaDispatchBatch(pool, { id: order2.dispatchBatchId, actorAuthUserId: 'user-1' })

    const batchPurge = await purgeDeletedDispatchBatchesBatch(pool, [order1.dispatchBatchId, order2.dispatchBatchId])
    expect(batchPurge.purged).toBe(2)
    expect(batchPurge.enqueuedFiles).toBe(1)

    const jobs = (
      await pool.query<{ storage_key: string; artifact_kind: string; folio_cleaned: boolean; pacta_cleaned: boolean }>(
        `SELECT storage_key, artifact_kind, folio_cleaned, pacta_cleaned FROM folio.file_cleanup_jobs`,
      )
    ).rows
    expect(jobs).toHaveLength(1)
    expect(jobs[0]?.storage_key).toBe('exports/exp-1-pickup.pdf')
    expect(jobs[0]?.artifact_kind).toBe('pacta_export_pdf')
    expect(jobs[0]?.folio_cleaned).toBe(true)
    expect(jobs[0]?.pacta_cleaned).toBe(false)

    // Syncing sequences after full purge must NOT roll back PD sequence
    await syncPactaSequencesToMax(pool)
    const nextCode = await nextPactaCode(pool, 'batches')
    expect(nextCode).toBe('PD-000003')

    // Also verify batch contract recycle-bin purge
    const c1 = await createFolioContract(pool, {
      title: '批量清空合同1',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      actorAuthUserId: 'user-1',
    })
    await softDeleteFolioContract(pool, { id: c1.id, actorAuthUserId: 'user-1' })
    const cPurge = await purgeDeletedContractsBatch(pool, [c1.id])
    expect(cPurge.purged).toBe(1)
  })

  it('keeps Richer derived executions hidden when a cancelled batch is deleted and restored', async () => {
    const pool = createTestPool()
    await seedBase(pool)

    await pool.query(`
      CREATE TABLE public.executions (
        id text PRIMARY KEY,
        pacta_fulfillment_line_id text,
        deleted_at timestamptz,
        deleted_reason text
      )
    `)

    const order = await createPactaOrderBatch(pool, {
      customerGroupId: 'grp-1',
      lines: [{ productId: 'prod-1', orderedBoxQty: 30 }],
    })
    await pool.query(
      `INSERT INTO public.executions (id, pacta_fulfillment_line_id) VALUES ('exec-1', $1)`,
      [order.lineIds[0]],
    )

    // Cancel batch -> hides execution with batch_cancelled
    await pool.query(`UPDATE pacta.dispatch_batches SET fulfillment_status = 'cancelled' WHERE id = $1`, [
      order.dispatchBatchId,
    ])
    await hideRicherDerivedRowsForCancelledBatch(pool, order.dispatchBatchId)

    // Soft-delete then restore -> execution must remain hidden with batch_cancelled
    await softDeletePactaDispatchBatch(pool, { id: order.dispatchBatchId, actorAuthUserId: 'user-1' })
    const res = await restorePactaDispatchBatch(pool, { id: order.dispatchBatchId, actorAuthUserId: 'user-1' })
    expect(res.outcome).toBe('restored')

    const execRow = (
      await pool.query<{ deleted_at: string | null; deleted_reason: string | null }>(
        `SELECT deleted_at, deleted_reason FROM public.executions WHERE id = 'exec-1'`,
      )
    ).rows[0]
    expect(execRow?.deleted_at).not.toBeNull()
    expect(execRow?.deleted_reason).toBe('batch_cancelled')
  })
})
