import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'
import {
  consumeAppFileCleanupJobs,
  createFolioContract,
  ensureCoreSchema,
  findFolioContractByFileSha256,
  getFolioContract,
  inspectFolioContractReferences,
  listFolioContracts,
  nextFolioCode,
  purgeExpiredDeletedContracts,
  redactContractReferenceBlockers,
  restoreFolioContract,
  saveAndUpsertFolioFile,
  softDeleteFolioContract,
  syncSequencesToMax,
  updateFolioContract,
} from './index.js'

function createTestPool() {
  const db = newDb()
  const { Pool } = db.adapters.createPg()
  return new Pool()
}

async function seedBaseMasterData(pool: ReturnType<typeof createTestPool>) {
  await ensureCoreSchema(pool)
  await pool.query(`
    INSERT INTO folio.records (id, kind, code, fields) VALUES
      ('grp-1', 'groups', 'FG-000001', '{"集团名称":"示例客户集团"}'::jsonb),
      ('own-1', 'entities', 'FE-000001', '{"全名":"示例我方主体"}'::jsonb),
      ('sup-1', 'entities', 'FE-000002', '{"全名":"示例相对方"}'::jsonb),
      ('prod-1', 'products', 'FP-000001', '{"产品名称":"示例产品A"}'::jsonb)
  `)
}

describe('contract deletion, 30-day restore, reference protection, file mutex & auto-purge', () => {
  it('enforces idempotent soft-delete, restore of pre_delete_status, and strict 30-day hard cutoff', async () => {
    const pool = createTestPool()
    await seedBaseMasterData(pool)

    const archivedContract = await createFolioContract(pool, {
      title: '示例归档合同',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      status: 'archived',
      actorAuthUserId: 'user-1',
    })

    // First soft delete
    const del1 = await softDeleteFolioContract(pool, {
      id: archivedContract.id,
      expectedVersion: 1,
      actorAuthUserId: 'user-1',
      actorDisplayName: '操作员A',
    })
    expect(del1.outcome).toBe('deleted')
    if (del1.outcome !== 'deleted') throw new Error('expected deleted')
    expect(del1.contract.status).toBe('deleted')
    expect(del1.contract.preDeleteStatus).toBe('archived')
    expect(del1.contract.version).toBe(2)

    // Idempotent repeat delete never resets deleted_at, pre_delete_status, or version
    const del2 = await softDeleteFolioContract(pool, {
      id: archivedContract.id,
      actorAuthUserId: 'user-2',
      actorDisplayName: '操作员B',
    })
    expect(del2.outcome).toBe('already_deleted')
    if (del2.outcome !== 'already_deleted') throw new Error('expected already_deleted')
    expect(del2.deletedAt).toBe(del1.deletedAt)
    expect(del2.purgeAt).toBe(del1.purgeAt)
    expect(del2.contract.preDeleteStatus).toBe('archived')
    expect(del2.contract.version).toBe(2)

    // Hidden from default queries, visible when explicitly querying deleted
    expect(await listFolioContracts(pool)).toHaveLength(0)
    expect(await getFolioContract(pool, archivedContract.id)).toBeNull()
    expect(await listFolioContracts(pool, { status: 'deleted' })).toHaveLength(1)

    // Restore brings back pre_delete_status = 'archived'
    const res1 = await restoreFolioContract(pool, {
      id: archivedContract.id,
      actorAuthUserId: 'user-1',
      actorDisplayName: '操作员A',
    })
    expect(res1.outcome).toBe('restored')
    if (res1.outcome !== 'restored') throw new Error('expected restored')
    expect(res1.contract.status).toBe('archived')
    expect(res1.contract.deletedAt).toBeNull()
    expect(res1.contract.preDeleteStatus).toBeNull()

    // Idempotent repeat restore
    const res2 = await restoreFolioContract(pool, {
      id: archivedContract.id,
      actorAuthUserId: 'user-1',
    })
    expect(res2.outcome).toBe('already_restored')

    // Soft delete again and simulate crossing 30-day deadline (before purge worker runs)
    await softDeleteFolioContract(pool, { id: archivedContract.id, actorAuthUserId: 'user-1' })
    await pool.query(
      `UPDATE folio.contracts SET deleted_at = now() - interval '30 days' - interval '1 minute' WHERE id = $1`,
      [archivedContract.id],
    )

    // Immediately hidden from recycle bin and rejected with expired on both restore & delete
    expect(await listFolioContracts(pool, { status: 'deleted' })).toHaveLength(0)
    expect(await getFolioContract(pool, archivedContract.id, { includeDeleted: true })).toBeNull()
    expect((await restoreFolioContract(pool, { id: archivedContract.id, actorAuthUserId: 'user-1' })).outcome).toBe('expired')
    expect((await softDeleteFolioContract(pool, { id: archivedContract.id, actorAuthUserId: 'user-1' })).outcome).toBe('expired')
  })

  it('blocks deletion on active child contracts and active Pacta allocations, releases when recycled/cancelled, and redacts downstream IDs by scope', async () => {
    const pool = createTestPool()
    await seedBaseMasterData(pool)

    const parent = await createFolioContract(pool, {
      title: '示例父合同',
      contractKind: 'purchase',
      documentNature: 'framework',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      customerGroupId: 'grp-1',
      actorAuthUserId: 'user-1',
    })
    const child = await createFolioContract(pool, {
      title: '示例补充协议',
      contractKind: 'purchase',
      documentNature: 'addendum',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      parentContractId: parent.id,
      actorAuthUserId: 'user-1',
    })

    // Active child blocks parent deletion
    const parentCheckBefore = await inspectFolioContractReferences(pool, parent.id)
    expect(parentCheckBefore.deletable).toBe(false)
    expect(parentCheckBefore.blockers[0]?.category).toBe('child_contracts')

    // Soft-delete child: parent blocker is immediately released
    expect((await softDeleteFolioContract(pool, { id: child.id, actorAuthUserId: 'user-1' })).outcome).toBe('deleted')
    const parentCheckAfter = await inspectFolioContractReferences(pool, parent.id)
    expect(parentCheckAfter.deletable).toBe(true)

    // Reject creating or updating a contract with parentContractId pointing to a deleted contract
    await expect(
      createFolioContract(pool, {
        title: '非法指向已删前序合同',
        contractKind: 'purchase',
        documentNature: 'addendum',
        ownEntityIds: ['own-1'],
        counterpartyEntityIds: ['sup-1'],
        parentContractId: child.id,
        actorAuthUserId: 'user-1',
      }),
    ).rejects.toThrow(/前序合同不存在或已删除/)

    await expect(
      updateFolioContract(pool, parent.id, {
        expectedVersion: parent.version,
        title: parent.title,
        contractKind: parent.contractKind,
        documentNature: parent.documentNature,
        ownEntityIds: ['own-1'],
        counterpartyEntityIds: ['sup-1'],
        parentContractId: child.id,
        status: 'active',
        actorAuthUserId: 'user-1',
      }),
    ).rejects.toThrow(/前序合同不存在或已删除/)

    // Add one active Pacta allocation + one cancelled Pacta batch
    await pool.query(`
      INSERT INTO pacta.dispatch_batches (id, code, customer_group_id, fulfillment_status, attribution_status)
      VALUES
        ('batch-1', 'PD-000901', 'grp-1', 'ordered', 'matched'),
        ('batch-2', 'PD-000902', 'grp-1', 'cancelled', 'matched');
      INSERT INTO pacta.fulfillment_lines (id, dispatch_batch_id, product_id, ordered_box_qty)
      VALUES
        ('line-1', 'batch-1', 'prod-1', 100),
        ('line-2', 'batch-2', 'prod-1', 50);
      INSERT INTO pacta.contract_allocations (id, fulfillment_line_id, contract_direction, folio_contract_id, product_id, allocated_ordered_box_qty, allocation_status)
      VALUES
        ('alloc-1', 'line-1', 'purchase', $1, 'prod-1', 100, 'confirmed'),
        ('alloc-2', 'line-2', 'purchase', $1, 'prod-1', 50, 'confirmed');
    `, [parent.id])

    const inspectWithPacta = await inspectFolioContractReferences(pool, parent.id)
    const pactaBlocker = inspectWithPacta.blockers.find((b) => b.category === 'pacta_allocations')
    expect(pactaBlocker).toBeDefined()
    expect(pactaBlocker?.count).toBe(1)

    // Restricted user without Pacta access gets redacted references (no PD-xxxxxx leaked)
    const redactedForRestricted = redactContractReferenceBlockers(inspectWithPacta.blockers, {
      isPlatformAdmin: false,
      pacta: { allowed: false, canReadFulfillment: false, allCustomerGroups: false, customerGroupIds: [] },
      richer: { allowed: false, globalScope: false, visibleOwnerAuthUserIds: [] },
    })
    const redactedPacta = redactedForRestricted.find((b) => b.category === 'pacta_allocations')
    expect(redactedPacta?.references).toEqual([])
    expect(redactedPacta?.redactedCount).toBe(1)

    // Platform admin sees full active PD-xxxxxx reference only (cancelled batch excluded)
    const redactedForAdmin = redactContractReferenceBlockers(inspectWithPacta.blockers, {
      isPlatformAdmin: true,
      pacta: { allowed: true, canReadFulfillment: true, allCustomerGroups: true, customerGroupIds: [] },
      richer: { allowed: true, globalScope: true, visibleOwnerAuthUserIds: [] },
    })
    expect(redactedForAdmin.find((b) => b.category === 'pacta_allocations')?.references.map((r) => r.code)).toEqual([
      'PD-000901',
    ])
  })

  it('prevents sequence collision on uncalled sequence and prevents rollback after physical purge', async () => {
    const pool = createTestPool()
    await seedBaseMasterData(pool)

    // Pre-insert FC-000001 while folio_seq_fc is still uncalled
    await pool.query(`
      INSERT INTO folio.contracts (id, code, title, contract_kind, document_nature, status)
      VALUES ('c-pre', 'FC-000001', '预置合同', 'purchase', 'formal', 'active')
    `)
    await syncSequencesToMax(pool)
    expect(await nextFolioCode(pool, 'contracts')).toBe('FC-000002')

    // Advance further, then physically delete highest code and re-sync -> must NOT roll back
    expect(await nextFolioCode(pool, 'contracts')).toBe('FC-000003')
    await pool.query(`DELETE FROM folio.contracts WHERE id = 'c-pre'`)
    await syncSequencesToMax(pool)
    expect(await nextFolioCode(pool, 'contracts')).toBe('FC-000004')
  })

  it('purges expired contracts completely (including audit & Richer empty mirror) and protects re-uploaded attachments via cleanup job mutex', async () => {
    const pool = createTestPool()
    await seedBaseMasterData(pool)

    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'trada-contract-purge-'))
    const folioDir = path.join(tmpRoot, 'folio')
    const pactaDir = path.join(tmpRoot, 'pacta')
    const richerDir = path.join(tmpRoot, 'richer')

    try {
      const exclusiveBytes = Buffer.from('%PDF-1.4 exclusive-contract-content')
      const exclusiveSha = createHash('sha256').update(exclusiveBytes).digest('hex')
      const reuploadBytes = Buffer.from('%PDF-1.4 reuploaded-contract-content')
      const reuploadSha = createHash('sha256').update(reuploadBytes).digest('hex')

      const f1 = await saveAndUpsertFolioFile(pool, {
        bytes: exclusiveBytes,
        storageDir: folioDir,
        mirrorStorageDirs: [pactaDir, richerDir],
        fileName: 'exclusive.pdf',
        mimeType: 'application/pdf',
        byteSize: exclusiveBytes.length,
        sha256: exclusiveSha,
        storageKey: `${exclusiveSha}.pdf`,
        ownerAuthUserId: 'user-1',
      })
      const f2 = await saveAndUpsertFolioFile(pool, {
        bytes: reuploadBytes,
        storageDir: folioDir,
        mirrorStorageDirs: [pactaDir, richerDir],
        fileName: 'reupload.pdf',
        mimeType: 'application/pdf',
        byteSize: reuploadBytes.length,
        sha256: reuploadSha,
        storageKey: `${reuploadSha}.pdf`,
        ownerAuthUserId: 'user-1',
      })

      const c = await createFolioContract(pool, {
        title: '到期清理测试合同',
        contractKind: 'purchase',
        documentNature: 'formal',
        ownEntityIds: ['own-1'],
        counterpartyEntityIds: ['sup-1'],
        fileIds: [f1.id, f2.id],
        actorAuthUserId: 'user-1',
      })

      // Soft delete -> verify SHA-256 isolation (default false vs Folio true)
      await softDeleteFolioContract(pool, { id: c.id, actorAuthUserId: 'user-1' })
      expect(await findFolioContractByFileSha256(pool, exclusiveSha)).toBeNull()
      expect((await findFolioContractByFileSha256(pool, exclusiveSha, { includeDeleted: true }))?.id).toBe(c.id)

      // Unexpired -> purge does nothing
      const dryPurge = await purgeExpiredDeletedContracts(pool)
      expect(dryPurge.purged).toBe(0)

      // Expire contract past 30 days and run purge
      await pool.query(
        `UPDATE folio.contracts SET deleted_at = now() - interval '31 days' WHERE id = $1`,
        [c.id],
      )
      const purgeRes = await purgeExpiredDeletedContracts(pool)
      expect(purgeRes.purged).toBe(1)
      expect(purgeRes.enqueuedFiles).toBe(2)

      // Zero DB residue across contracts, record_changes, audit_logs, and folio.files
      expect((await pool.query(`SELECT 1 FROM folio.contracts WHERE id = $1`, [c.id])).rowCount).toBe(0)
      expect((await pool.query(`SELECT 1 FROM folio.record_changes WHERE record_id = $1`, [c.id])).rowCount).toBe(0)
      expect((await pool.query(`SELECT 1 FROM folio.audit_logs WHERE target_id = $1`, [c.id])).rowCount).toBe(0)
      expect((await pool.query(`SELECT 1 FROM folio.files WHERE id IN ($1, $2)`, [f1.id, f2.id])).rowCount).toBe(0)

      // Before consumers run, user re-uploads f2's exact same bytes for a brand-new contract!
      await saveAndUpsertFolioFile(pool, {
        bytes: reuploadBytes,
        storageDir: folioDir,
        mirrorStorageDirs: [pactaDir, richerDir],
        fileName: 'reupload-new.pdf',
        mimeType: 'application/pdf',
        byteSize: reuploadBytes.length,
        sha256: reuploadSha,
        storageKey: `${reuploadSha}.pdf`,
        ownerAuthUserId: 'user-2',
      })

      // Now run all 3 app file cleanup consumers
      const cFolio = await consumeAppFileCleanupJobs(pool, { app: 'folio', storageDir: folioDir })
      const cPacta = await consumeAppFileCleanupJobs(pool, { app: 'pacta', storageDir: pactaDir })
      const cRicher = await consumeAppFileCleanupJobs(pool, { app: 'richer', storageDir: richerDir })

      expect(cFolio.deletedFiles).toBe(1)
      expect(cPacta.deletedFiles).toBe(1)
      expect(cRicher.deletedFiles).toBe(1)

      // Exclusive file is removed from all 3 dirs; re-uploaded file is intact & readable in all 3 dirs!
      expect(existsSync(path.join(folioDir, `${exclusiveSha}.pdf`))).toBe(false)
      expect(existsSync(path.join(pactaDir, `${exclusiveSha}.pdf`))).toBe(false)
      expect(existsSync(path.join(richerDir, `${exclusiveSha}.pdf`))).toBe(false)

      expect(readFileSync(path.join(folioDir, `${reuploadSha}.pdf`))).toEqual(reuploadBytes)
      expect(readFileSync(path.join(pactaDir, `${reuploadSha}.pdf`))).toEqual(reuploadBytes)
      expect(readFileSync(path.join(richerDir, `${reuploadSha}.pdf`))).toEqual(reuploadBytes)

      // Completed cleanup job row is removed once all 3 apps cleaned
      expect((await pool.query(`SELECT 1 FROM folio.file_cleanup_jobs`)).rowCount).toBe(0)
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true })
    }
  })
})
