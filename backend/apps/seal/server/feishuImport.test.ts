import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { PDFDocument } from 'pdf-lib'
import request from 'supertest'
import { createPdfConverter } from './documentConverter.js'
import { createRepository } from './repository.js'
import { createFeishuStore } from './feishuStore.js'
import { describe, expect, it } from 'vitest'
import type { Repository, SealActor } from './repository.js'
import type { FeishuStore } from './feishuStore.js'
import { pngBytes, registerFeishuImportFixture } from '../tests/fixtures/feishuImportTestFixture.js'

describe('Feishu approval imports', () => {
  let runtimeDir = ''
  let repository: Repository
  let store: FeishuStore
  let admin: SealActor
  let operator: SealActor

  const { createTestApp, setTestLayers, coverageFixture } = registerFeishuImportFixture({
    onReady: (state) => {
      runtimeDir = state.runtimeDir
      repository = state.repository
      store = state.store
      admin = state.admin
      operator = state.operator
    },
    currentState: () => ({ repository, store }),
  })

  it('requires every proven electronic stamp on each attachment before completion and archive, while allowing partial saves', async () => {
    const { batch, cases, stamps, layers } = await coverageFixture('checkboxV2')
    const first = setTestLayers(cases[0]!.id, [layers[0]!, { ...layers[0]!, id: 'same-stamp-again' }], operator)
    const second = setTestLayers(cases[1]!.id, [layers[0]!], operator)
    expect(() => repository.completeFeishuBatchItem(batch.id, first.id, first.layersRevision, operator)).toThrow('盖齐')
    expect(first.requiredStampAssetIds).toEqual(stamps.map((stamp) => stamp.assetId))
    const app = await createTestApp(repository, { authOverride: operator, allowManualCases: false })
    await request(app).put(`/api/feishu/batches/${batch.id}/items/${first.id}/completion`).send({ expectedLayersRevision: first.layersRevision }).expect(409)
    const db = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    try {
      db.prepare("update seal_feishu_batch_items set completion_status = 'completed', completed_layers_revision = (select layers_revision from seal_cases where id = case_id) where batch_id = ?").run(batch.id)
      await request(app).post(`/api/feishu/batches/${batch.id}/finalize`).expect(409)
      expect(repository.getFeishuBatchWorkbench(batch.id, operator).canFinalize).toBe(false)
      expect(repository.getCase(first.id)?.feishuCompletionStatus).toBe('pending')
      const firstComplete = setTestLayers(first.id, layers, operator)
      repository.completeFeishuBatchItem(batch.id, first.id, firstComplete.layersRevision, operator)
      expect(() => repository.completeFeishuBatchItem(batch.id, second.id, second.layersRevision, operator)).toThrow('盖齐')
      const secondComplete = setTestLayers(second.id, layers, operator)
      expect(repository.completeFeishuBatchItem(batch.id, second.id, secondComplete.layersRevision, operator).allCompleted).toBe(true)
      const claimed = repository.claimFeishuBatchForFinalization(batch.id, operator)
      db.prepare('update seal_cases set layers_json = ? where id = ?').run(JSON.stringify([firstComplete.layers[0]]), first.id)
      expect(() => repository.finalizeFeishuBatch(batch.id, claimed.attemptId, [], operator)).toThrow('盖齐')
      repository.releaseFeishuBatchFinalization(batch.id, claimed.attemptId)
    } finally {
      db.close()
    }
  })

  it('blocks unproven legacy multiple allowances without inventing required stamps', async () => {
    const { batch, cases, layers } = await coverageFixture()
    const saved = setTestLayers(cases[0]!.id, [layers[0]!], operator)
    expect(() => repository.completeFeishuBatchItem(batch.id, saved.id, saved.layersRevision, operator)).toThrow('核验')
    expect(saved.stampRequirementStatus).toBe('needs_review')
    expect(saved.requiredStampAssetIds).toEqual([])
  })

  it.each(['checkboxV2', 'radioV2', undefined])('keeps a single selected electronic stamp compatible for %s', async (type) => {
    const { batch, cases, layers } = await coverageFixture(type, 1)
    const saved = setTestLayers(cases[0]!.id, [layers[0]!], operator)
    expect(repository.completeFeishuBatchItem(batch.id, saved.id, saved.layersRevision, operator).completedCount).toBe(1)
    expect(saved.requiredStampAssetIds).toEqual([])
  })

  it('validates historical task allowlists, rejects revived old versions and rechecks completion and archive publication', async () => {
    const folder = repository.createAssetFolder({ name: 'Strict stamp company' }, admin)
    const stamp = await repository.createAsset({ buffer: pngBytes, originalName: 'contract.png', mimeType: 'image/png', kind: 'stamp', name: 'Contract', folderId: folder.id }, admin)
    const other = await repository.createAsset({ buffer: pngBytes, originalName: 'company.png', mimeType: 'image/png', kind: 'stamp', name: 'Company', folderId: folder.id }, admin)
    store.upsertIdentityLink({ connectionId: 'strict', feishuUserId: 'u-strict', authUserId: operator.authUserId }, admin)
    const pdf = await PDFDocument.create()
    pdf.addPage([595, 842])
    const bytes = Buffer.from(await pdf.save())
    const input = {
      connectionId: 'strict', approvalCode: 'approval', instanceCode: 'strict-task', applicantFeishuUserId: 'u-strict',
      companyName: 'Strict stamp company', companyFolderId: folder.id, title: 'Strict task', sealReason: 'Synthetic test',
      allowedStampAssetIds: [stamp.assetId], attachments: [{ buffer: bytes, originalName: 'contract.pdf', mimeType: 'application/pdf' }],
      pdfConverter: async (buffer: Buffer) => buffer, previewPdfRenderer: async (buffer: Buffer) => buffer,
    }
    const { cases: [record], batch } = await store.importApproval(input)
    const layer = { id: 'stamp', type: 'stamp' as const, pageIndex: 0, assetVersionId: stamp.id, xRatio: 0.2, yRatio: 0.2, widthRatio: 0.2, heightRatio: 0.2, rotation: 0 }
    const db = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    try {
      // Historical server-generated allowlists are sufficient; no new metadata migration required.
      const saved = setTestLayers(record!.id, [layer], operator)
      expect(repository.completeFeishuBatchItem(batch.id, record!.id, saved.layersRevision, operator).allCompleted).toBe(true)
      // A single approved stamp remains compatible with historical tasks.
      const claimed = repository.claimFeishuBatchForFinalization(batch.id, operator)
      repository.setAssetEnabled(stamp.id, false, admin)
      expect(() => repository.finalizeFeishuBatch(batch.id, claimed.attemptId, [], operator)).toThrow('已停用')
      repository.releaseFeishuBatchFinalization(batch.id, claimed.attemptId)
      repository.setAssetEnabled(stamp.id, true, admin)
      const next = await repository.replaceAssetImage(stamp.id, { buffer: pngBytes, originalName: 'revised.png', mimeType: 'image/png' }, admin)
      // An administrator reviving a superseded row must not make a historical ID usable.
      repository.setAssetEnabled(stamp.id, true, admin)
      expect(() => setTestLayers(record!.id, [layer], operator)).toThrow('版本已失效')
      expect(() => repository.completeFeishuBatchItem(batch.id, record!.id, saved.layersRevision, operator)).toThrow('版本已失效')
      setTestLayers(record!.id, [{ ...layer, assetVersionId: next.id }], operator)
      db.prepare("update seal_cases set allowed_stamp_asset_ids_json = '[]' where id = ?").run(record!.id)
      expect(() => setTestLayers(record!.id, [], operator)).toThrow('无法核验该任务获批')
      expect(() => repository.completeFeishuBatchItem(batch.id, record!.id, repository.getCase(record!.id)!.layersRevision, operator)).toThrow('无法核验该任务获批')
      db.prepare('update seal_cases set allowed_stamp_asset_ids_json = ? where id = ?').run(JSON.stringify([stamp.assetId]), record!.id)
      const anotherTask = await store.importApproval({ ...input, instanceCode: 'other-task', allowedStampAssetIds: [other.assetId] })
      expect(() => setTestLayers(anotherTask.cases[0]!.id, [{ ...layer, assetVersionId: next.id }], operator)).toThrow('只能使用飞书审批流程指定')
      const ownerApp = await createTestApp(repository, { authOverride: operator, allowManualCases: false })
      await request(ownerApp).put(`/api/cases/${record!.id}/layers`).send({ layers: [{ ...layer, assetVersionId: other.id, assetId: stamp.assetId }], expectedLayersRevision: repository.getCase(record!.id)!.layersRevision }).expect(403)
    } finally {
      db.close()
    }
  })

  it('imports all attachments once into the bound user inbox and restricts stamps', async () => {
    const companyFolder = repository.createAssetFolder({ name: '甲公司' }, admin)
    const requestedStamp = await repository.createAsset({
      buffer: pngBytes,
      originalName: 'contract-stamp.png',
      mimeType: 'image/png',
      kind: 'stamp',
      name: '合同专用章',
      folderId: companyFolder.id,
    }, admin)
    const otherStamp = await repository.createAsset({
      buffer: pngBytes,
      originalName: 'finance-stamp.png',
      mimeType: 'image/png',
      kind: 'stamp',
      name: '财务专用章',
      folderId: companyFolder.id,
    }, admin)
    store.upsertIdentityLink({
      connectionId: 'tenant-a',
      feishuUserId: 'user-a',
      feishuUserName: '飞书经办人',
      authUserId: 'operator-1',
    }, admin)

    const pdf = await PDFDocument.create()
    pdf.addPage([595, 842])
    const pdfBytes = Buffer.from(await pdf.save())
    const input = {
      connectionId: 'tenant-a',
      approvalCode: 'approval-seal',
      instanceCode: 'instance-001',
      applicantFeishuUserId: 'user-a',
      companyName: '甲公司',
      companyFolderId: companyFolder.id,
      title: '采购合同用印',
      sealReason: '采购合同已审批',
      allowedStampAssetIds: [requestedStamp.assetId],
      attachments: [
        { buffer: pdfBytes, originalName: '合同一.pdf', mimeType: 'application/pdf' },
        { buffer: pdfBytes, originalName: '合同二.pdf', mimeType: 'application/pdf' },
      ],
      pdfConverter: async (buffer: Buffer) => buffer,
      previewPdfRenderer: async () => Buffer.from('%PDF-1.4 raster-preview'),
    }

    const first = await store.importApproval(input)
    const repeated = await store.importApproval(input)

    expect(first.cases).toHaveLength(2)
    expect(repeated.cases.map((item) => item.id)).toEqual(first.cases.map((item) => item.id))
    expect(repository.listCases({}, operator)).toHaveLength(2)
    expect(first.cases[0]).toEqual(expect.objectContaining({
      source: 'feishu',
      status: 'ready',
      companyName: '甲公司',
      operatorAuthUserId: 'operator-1',
      allowedStampAssetIds: [requestedStamp.assetId],
    }))
    expect((await repository.casePdfBytes(first.cases[0].id, operator)).toString()).toBe('%PDF-1.4 raster-preview')

    expect(() => setTestLayers(first.cases[0].id, [{
      id: 'wrong-stamp',
      type: 'stamp',
      pageIndex: 0,
      assetVersionId: otherStamp.id,
      xRatio: 0.5,
      yRatio: 0.5,
      widthRatio: 0.2,
      heightRatio: 0.2,
      rotation: 0,
    }], operator)).toThrow('只能使用飞书审批流程指定的印章')

    expect(() => setTestLayers(first.cases[0].id, [{
      id: 'requested-stamp',
      type: 'stamp',
      placement: 'consecutive',
      pageIndex: 0,
      assetVersionId: requestedStamp.id,
      xRatio: 0.5,
      yRatio: 0.5,
      widthRatio: 0.2,
      heightRatio: 0.2,
      rotation: 0,
    }], operator)).not.toThrow()

    const otherFolder = repository.createAssetFolder({ name: '乙公司' }, admin)
    repository.updateAsset(requestedStamp.id, { folderId: otherFolder.id }, admin)
    expect(() => setTestLayers(first.cases[0].id, [{
      id: 'moved-stamp', type: 'stamp', pageIndex: 0, assetVersionId: requestedStamp.id,
      xRatio: 0.5, yRatio: 0.5, widthRatio: 0.2, heightRatio: 0.2, rotation: 0,
    }], operator)).toThrow('已不在对应公司文件夹')
    repository.updateAsset(requestedStamp.id, { folderId: companyFolder.id }, admin)

    const concurrentInput = {
      ...input,
      instanceCode: 'instance-002',
      pdfConverter: async (buffer: Buffer) => {
        await new Promise((resolve) => setTimeout(resolve, 20))
        return buffer
      },
    }
    await Promise.all([store.importApproval(concurrentInput), store.importApproval(concurrentInput)])
    expect(repository.listCases({}, operator).filter((item) => item.feishuInstanceCode === 'instance-002')).toHaveLength(2)
  })

  it('keeps Feishu attachment order, reopens changed layers, and archives a completed batch together', async () => {
    const companyFolder = repository.createAssetFolder({ name: '批次公司' }, admin)
    const stamp = await repository.createAsset({ buffer: pngBytes, originalName: 'batch.png', mimeType: 'image/png', kind: 'stamp', name: '批次章', folderId: companyFolder.id }, admin)
    store.upsertIdentityLink({ connectionId: 'tenant-batch', feishuUserId: 'batch-user', authUserId: 'operator-1' }, admin)
    const pdf = await PDFDocument.create()
    pdf.addPage([595, 842])
    const pdfBytes = Buffer.from(await pdf.save())
    const imported = await store.importApproval({
      connectionId: 'tenant-batch', approvalCode: 'approval-batch', instanceCode: 'instance-batch', applicantFeishuUserId: 'batch-user',
      companyName: '批次公司', companyFolderId: companyFolder.id, title: '批量用印', sealReason: '测试', allowedStampAssetIds: [stamp.assetId],
      attachments: [{ buffer: pdfBytes, originalName: '第二份.pdf', mimeType: 'application/pdf' }, { buffer: pdfBytes, originalName: '第一份.pdf', mimeType: 'application/pdf' }],
      pdfConverter: async (buffer: Buffer) => buffer, previewPdfRenderer: async () => Buffer.from('%PDF-1.4 preview'),
    })
    const layer = (id: string) => ({ id, type: 'stamp' as const, pageIndex: 0, assetVersionId: stamp.id, xRatio: 0.4, yRatio: 0.4, widthRatio: 0.2, heightRatio: 0.2, rotation: 0 })
    const [second, first] = imported.cases
    repository.provisionPlatformUserProfile('operator-2', { username: 'other', displayName: '其他经办人' })
    const otherOperator: SealActor = { authUserId: 'operator-2', username: 'other', displayName: '其他经办人' }
    expect(repository.transferInboxCase(second.id, 'operator-2', operator).id).toBe(second.id)
    expect(imported.cases.map((item) => repository.getCase(item.id)?.operatorAuthUserId)).toEqual(['operator-2', 'operator-2'])
    repository.transferInboxCase(second.id, 'operator-1', otherOperator)
    const mixedDb = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    mixedDb.prepare(`update seal_cases set status = 'archived', archived_at = '2026-01-01T00:00:00.000Z' where id = ?`).run(second.id)
    mixedDb.close()
    const auditBeforeMixedTransfer = repository.listAuditLogs().filter((item) => item.action === 'case_transferred').length
    expect(() => repository.transferInboxCase(first.id, 'operator-2', operator)).toThrow('该飞书批次包含已归档或已关闭附件，不能只转交剩余待办')
    expect(repository.getCase(first.id)?.operatorAuthUserId).toBe('operator-1')
    expect(repository.getCase(second.id)).toEqual(expect.objectContaining({ operatorAuthUserId: 'operator-1', status: 'archived' }))
    expect(repository.listAuditLogs().filter((item) => item.action === 'case_transferred')).toHaveLength(auditBeforeMixedTransfer)
    const resetMixedDb = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    resetMixedDb.prepare(`update seal_cases set status = 'ready', archived_at = '' where id = ?`).run(second.id)
    resetMixedDb.close()
    const splitDb = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    splitDb.prepare(`update seal_cases set operator_auth_user_id = 'operator-2', operator_username = 'other', operator_display_name = '其他经办人' where id = ?`).run(second.id)
    splitDb.close()
    expect(() => repository.transferInboxCase(first.id, 'operator-2', operator)).toThrow('该批次待办已被拆分，请联系 Seal 管理员统一转交')
    repository.transferInboxCase(first.id, 'operator-2', admin)
    expect(imported.cases.map((item) => repository.getCase(item.id)?.operatorAuthUserId)).toEqual(['operator-2', 'operator-2'])
    repository.transferInboxCase(second.id, 'operator-1', otherOperator)
    const withLayers = [setTestLayers(second.id, [layer('s')], operator), setTestLayers(first.id, [layer('f')], operator)]
    const initial = repository.getFeishuBatchWorkbench(imported.batch.id, operator, 'finalize')
    expect(initial.attachments.map((item) => item.case.sourceFileName)).toEqual(['第二份.pdf', '第一份.pdf'])
    expect(() => repository.claimFeishuBatchForFinalization(imported.batch.id, operator)).toThrow('请先完成全部附件')
    repository.completeFeishuBatchItem(imported.batch.id, second.id, withLayers[0].layersRevision, operator)
    repository.completeFeishuBatchItem(imported.batch.id, first.id, withLayers[1].layersRevision, operator)
    expect(setTestLayers(second.id, [layer('s')], operator).layersRevision).toBe(withLayers[0].layersRevision)
    const changed = setTestLayers(second.id, [layer('s'), { ...layer('s2'), xRatio: 0.5 }], operator)
    expect(repository.getFeishuBatchWorkbench(imported.batch.id, operator, 'finalize').completedCount).toBe(1)
    repository.completeFeishuBatchItem(imported.batch.id, second.id, changed.layersRevision, operator)
    const failedClaim = repository.claimFeishuBatchForFinalization(imported.batch.id, operator)
    const auditsBeforeFinalizingTransfer = repository.listAuditLogs().filter((item) => item.action === 'case_transferred').length
    expect(() => repository.transferInboxCase(second.id, 'operator-2', operator)).toThrow('该飞书批次正在批量归档，暂不能转交')
    expect(imported.cases.map((item) => repository.getCase(item.id)?.operatorAuthUserId)).toEqual(['operator-1', 'operator-1'])
    expect(repository.listAuditLogs().filter((item) => item.action === 'case_transferred')).toHaveLength(auditsBeforeFinalizingTransfer)
    const failedPending = repository.storagePath('archive', '.pending', imported.batch.id, failedClaim.attemptId)
    await mkdir(failedPending, { recursive: true })
    const partial = join(failedPending, `${second.id}.pdf`)
    await writeFile(partial, Buffer.from('%PDF-1.4 sealed'))
    expect(() => repository.finalizeFeishuBatch(imported.batch.id, failedClaim.attemptId, [{ caseId: second.id, attachmentIndex: 1, path: partial }], operator)).toThrow('批量归档输出不完整')
    repository.releaseFeishuBatchFinalization(imported.batch.id, failedClaim.attemptId)
    expect(repository.getCase(second.id)?.status).toBe('ready')
    expect(repository.getCase(first.id)?.status).toBe('ready')
    await expect(access(repository.storagePath('archive', 'batches', imported.batch.id, failedClaim.attemptId))).rejects.toThrow()
    const claimed = repository.claimFeishuBatchForFinalization(imported.batch.id, operator)
    const pending = repository.storagePath('archive', '.pending', imported.batch.id, claimed.attemptId)
    await mkdir(pending, { recursive: true })
    const staged = []
    for (const item of claimed.cases) {
      const path = join(pending, `${item.record.id}.pdf`)
      await writeFile(path, Buffer.from('%PDF-1.4 sealed'))
      staged.push({ caseId: item.record.id, attachmentIndex: item.attachmentIndex, path })
    }
    const finalized = repository.finalizeFeishuBatch(imported.batch.id, claimed.attemptId, staged, operator)
    expect(finalized.batch.archiveStatus).toBe('archived')
    expect(finalized.files.map((item) => item.attachmentIndex)).toEqual([1, 2])
    expect(repository.getCase(second.id)?.status).toBe('archived')
    expect(repository.getCase(first.id)?.status).toBe('archived')
    const retry = repository.finalizeFeishuBatch(imported.batch.id, '', [], operator)
    expect(retry.files).toEqual(finalized.files)
    const driftDb = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    driftDb.prepare(`update seal_feishu_approval_batches set archive_status = 'active' where id = ?`).run(imported.batch.id)
    driftDb.close()
    expect(() => repository.claimFeishuBatchForFinalization(imported.batch.id, operator)).toThrow('飞书批次没有可归档附件')
  })

  it('keeps a failed cleanup claimed until startup removes sensitive batch output', async () => {
    store.close()
    repository.close()
    const dbPath = join(runtimeDir, 'seal.sqlite')
    repository = createRepository({
      sqlitePath: dbPath,
      storageDir: join(runtimeDir, 'files'),
      batchFinalizationFileOperations: {
        removeDirectory() {
          throw new Error('injected batch cleanup failure')
        },
      },
    })
    store = createFeishuStore(dbPath, repository)
    const companyFolder = repository.createAssetFolder({ name: '故障恢复公司' }, admin)
    const stamp = await repository.createAsset({ buffer: pngBytes, originalName: 'recovery.png', mimeType: 'image/png', kind: 'stamp', name: '故障恢复章', folderId: companyFolder.id }, admin)
    store.upsertIdentityLink({ connectionId: 'tenant-recovery', feishuUserId: 'recovery-user', authUserId: operator.authUserId }, admin)
    const pdf = await PDFDocument.create()
    pdf.addPage([72, 72])
    const pdfBytes = Buffer.from(await pdf.save())
    const imported = await store.importApproval({
      connectionId: 'tenant-recovery', approvalCode: 'approval-recovery', instanceCode: 'instance-recovery', applicantFeishuUserId: 'recovery-user',
      companyName: '故障恢复公司', companyFolderId: companyFolder.id, title: '故障恢复批次', sealReason: '测试', allowedStampAssetIds: [stamp.assetId],
      attachments: [{ buffer: pdfBytes, originalName: '敏感合同.pdf', mimeType: 'application/pdf' }],
      pdfConverter: async (buffer: Buffer) => buffer, previewPdfRenderer: async () => Buffer.from('%PDF-1.4 preview'),
    })
    const record = setTestLayers(imported.cases[0].id, [{ id: 'recovery-layer', type: 'stamp', pageIndex: 0, assetVersionId: stamp.id, xRatio: 0.4, yRatio: 0.4, widthRatio: 0.2, heightRatio: 0.2, rotation: 0 }], operator)
    repository.completeFeishuBatchItem(imported.batch.id, record.id, record.layersRevision, operator)
    const claimed = repository.claimFeishuBatchForFinalization(imported.batch.id, operator)
    const pendingDirectory = repository.storagePath('archive', '.pending', imported.batch.id, claimed.attemptId)
    await mkdir(pendingDirectory, { recursive: true })
    await writeFile(join(pendingDirectory, `${record.id}.pdf`), Buffer.from('%PDF-1.4 sensitive sealed output'))

    expect(() => repository.releaseFeishuBatchFinalization(imported.batch.id, claimed.attemptId)).toThrow('injected batch cleanup failure')
    expect(repository.getFeishuBatchWorkbench(imported.batch.id, operator, 'read').archiveStatus).toBe('finalizing')
    await expect(access(pendingDirectory)).resolves.toBeUndefined()

    store.close()
    repository.close()
    repository = createRepository({ sqlitePath: dbPath, storageDir: join(runtimeDir, 'files') })
    store = createFeishuStore(dbPath, repository)
    expect(repository.getFeishuBatchWorkbench(imported.batch.id, operator, 'read').archiveStatus).toBe('active')
    await expect(access(pendingDirectory)).rejects.toThrow()
  })

  it('upgrades a real pre-batch schema once and keeps historical Feishu backfill idempotent', async () => {
    store.close()
    repository.close()
    const dbPath = join(runtimeDir, 'seal.sqlite')
    await rm(dbPath, { force: true })
    const db = new DatabaseSync(dbPath)
    db.exec(`
      create table seal_cases (
        id text primary key,
        title text not null,
        seal_reason text not null,
        status text not null,
        operator_auth_user_id text not null,
        operator_username text not null,
        operator_display_name text not null,
        approval_proof_path text not null default '',
        approval_proof_file_name text not null default '',
        source_file_path text not null default '',
        source_file_name text not null default '',
        normalized_pdf_path text not null default '',
        preview_pdf_path text not null default '',
        archived_pdf_path text not null default '',
        page_count integer not null default 0,
        layers_json text not null default '[]',
        oa_external_ref text not null default '',
        analysis_status text not null default 'pending',
        summary_json text not null default '{}',
        created_at text not null,
        updated_at text not null,
        archived_at text not null default '',
        source text not null default 'manual',
        company_name text not null default '',
        company_folder_id text not null default '',
        feishu_connection_id text not null default '',
        feishu_instance_code text not null default '',
        feishu_batch_id text not null default '',
        allowed_stamp_asset_ids_json text not null default '[]'
      );
      create table seal_feishu_approval_batches (
        id text primary key,
        connection_id text not null,
        approval_code text not null,
        instance_code text not null,
        applicant_feishu_user_id text not null,
        operator_auth_user_id text not null,
        company_name text not null,
        seal_reason text not null,
        status text not null,
        error_message text not null default '',
        created_at text not null,
        updated_at text not null,
        unique(connection_id, instance_code)
      );
    `)
    const timestamp = '2026-01-01T00:00:00.000Z'
    const insertBatch = db.prepare(
      `insert into seal_feishu_approval_batches(id, connection_id, approval_code, instance_code, applicant_feishu_user_id, operator_auth_user_id, company_name, seal_reason, status, created_at, updated_at)
       values(?, 'tenant-legacy', 'approval', ?, 'user', 'operator-1', '公司', '事由', 'imported', ?, ?)`,
    )
    const insertCase = db.prepare(
      `insert into seal_cases(id, title, seal_reason, status, operator_auth_user_id, operator_username, operator_display_name, source, feishu_batch_id, created_at, updated_at, archived_at)
       values(?, ?, '事由', ?, 'operator-1', 'operator', '经办人', 'feishu', ?, ?, ?, ?)`,
    )
    insertBatch.run('legacy-all', 'legacy-all', timestamp, timestamp)
    insertCase.run('inserted-first', '第一份', 'archived', 'legacy-all', timestamp, timestamp, timestamp)
    insertCase.run('inserted-second', '第二份', 'archived', 'legacy-all', timestamp, timestamp, timestamp)
    insertBatch.run('legacy-mixed', 'legacy-mixed', timestamp, timestamp)
    insertCase.run('mixed-archived', '已归档', 'archived', 'legacy-mixed', timestamp, timestamp, timestamp)
    insertCase.run('mixed-active', '待处理', 'ready', 'legacy-mixed', timestamp, timestamp, '')
    db.close()

    repository = createRepository({ sqlitePath: dbPath, storageDir: join(runtimeDir, 'files') })
    store = createFeishuStore(dbPath, repository)
    const allArchived = repository.getFeishuBatchWorkbench('legacy-all', operator, 'read')
    const mixed = repository.getFeishuBatchWorkbench('legacy-mixed', operator, 'read')
    expect(allArchived.archiveStatus).toBe('archived')
    expect(allArchived.attachments.map((item) => item.case.id)).toEqual(['inserted-first', 'inserted-second'])
    expect(mixed.archiveStatus).toBe('active')

    store.close()
    repository.close()
    repository = createRepository({ sqlitePath: dbPath, storageDir: join(runtimeDir, 'files') })
    store = createFeishuStore(dbPath, repository)
    expect(repository.getFeishuBatchWorkbench('legacy-all', operator, 'read').attachments.map((item) => item.case.id)).toEqual(['inserted-first', 'inserted-second'])
    const verified = new DatabaseSync(dbPath)
    const itemCount = verified.prepare('select count(*) as count from seal_feishu_batch_items').get() as { count: number }
    const caseColumns = verified.prepare(`pragma table_info(seal_cases)`).all() as Array<{ name: string }>
    const batchColumns = verified.prepare(`pragma table_info(seal_feishu_approval_batches)`).all() as Array<{ name: string }>
    verified.close()
    expect(itemCount.count).toBe(4)
    expect(caseColumns.map((column) => column.name)).toContain('layers_revision')
    expect(batchColumns.map((column) => column.name)).toEqual(expect.arrayContaining(['archive_status', 'finalization_attempt_id', 'finalized_at']))
  })

  it('imports a PNG approval attachment as a normalized single-page PDF', async () => {
    const companyFolder = repository.createAssetFolder({ name: '甲公司' }, admin)
    const requestedStamp = await repository.createAsset({
      buffer: pngBytes,
      originalName: 'contract-stamp.png',
      mimeType: 'image/png',
      kind: 'stamp',
      name: '合同专用章',
      folderId: companyFolder.id,
    }, admin)
    store.upsertIdentityLink({
      connectionId: 'tenant-a',
      feishuUserId: 'user-a',
      authUserId: 'operator-1',
    }, admin)

    const imported = await store.importApproval({
      connectionId: 'tenant-a',
      approvalCode: 'approval-seal',
      instanceCode: 'instance-image-001',
      applicantFeishuUserId: 'user-a',
      companyName: '甲公司',
      companyFolderId: companyFolder.id,
      title: '扫描合同用印',
      sealReason: '手机扫描件已审批',
      allowedStampAssetIds: [requestedStamp.assetId],
      attachments: [{ buffer: pngBytes, originalName: '扫描合同.png', mimeType: 'image/png' }],
      pdfConverter: createPdfConverter(),
      previewPdfRenderer: async (buffer) => buffer,
    })

    expect(imported.cases).toHaveLength(1)
    expect(imported.cases[0]).toEqual(expect.objectContaining({
      sourceFileName: '扫描合同.png',
      pageCount: 1,
      status: 'ready',
    }))
    const normalized = await repository.casePdfBytes(imported.cases[0].id, operator)
    expect((await PDFDocument.load(normalized)).getPageCount()).toBe(1)
  })

  it('refuses to create cases for an unbound Feishu applicant', async () => {
    const companyFolder = repository.createAssetFolder({ name: '兜底公司' }, admin)
    const requestedStamp = await repository.createAsset({
      buffer: pngBytes,
      originalName: 'fallback-stamp.png',
      mimeType: 'image/png',
      kind: 'stamp',
      name: '兜底测试章',
      folderId: companyFolder.id,
    }, admin)
    const pdf = await PDFDocument.create()
    pdf.addPage([595, 842])

    await expect(store.importApproval({
      connectionId: 'tenant-a',
      approvalCode: 'approval-seal',
      instanceCode: 'instance-unbound-applicant',
      applicantFeishuUserId: 'unbound-feishu-user',
      companyName: '兜底公司',
      companyFolderId: companyFolder.id,
      title: '未绑定申请人的合同',
      sealReason: '交由 Seal 管理员处理',
      allowedStampAssetIds: [requestedStamp.assetId],
      attachments: [{
        buffer: Buffer.from(await pdf.save()),
        originalName: '未绑定申请人合同.pdf',
        mimeType: 'application/pdf',
      }],
      pdfConverter: async (buffer) => buffer,
      previewPdfRenderer: async () => Buffer.from('%PDF-1.4 raster-preview'),
    })).rejects.toThrow('飞书申请人尚未绑定 Trada 用户')

    expect(repository.listCases({}, admin)).toEqual([])
    expect(store.listIdentityLinks(admin)).toEqual([])
    expect(repository.listAuditLogs().filter((entry) => entry.action === 'feishu_case_imported')).toEqual([])
  })

  it('does not assign an unbound applicant even when multiple administrators exist', async () => {
    repository.provisionPlatformUserProfile('admin-2', { username: 'admin-2', displayName: '另一位管理员' })
    repository.setSealRole('admin-2', { actor: admin, role: 'admin' })

    await expect(store.importApproval({
      connectionId: 'tenant-a',
      approvalCode: 'approval-seal',
      instanceCode: 'instance-ambiguous-fallback',
      applicantFeishuUserId: 'unbound-feishu-user',
      companyName: '兜底公司',
      companyFolderId: 'unused-folder',
      title: '未绑定申请人的合同',
      sealReason: '管理员不唯一',
      allowedStampAssetIds: [],
      attachments: [],
      pdfConverter: async (buffer) => buffer,
      previewPdfRenderer: async () => Buffer.from('%PDF-1.4 raster-preview'),
    })).rejects.toThrow('飞书申请人尚未绑定 Trada 用户')
    expect(repository.listCases({}, admin)).toEqual([])
  })

  it('requires the bound Seal user to retain all task permissions', async () => {
    repository.provisionPlatformUserProfile('platform-admin-1', {
      username: 'platform-admin',
      displayName: '平台管理员',
    })
    store.upsertIdentityLink({
      connectionId: 'tenant-a',
      feishuUserId: 'platform-feishu-user',
      feishuUserName: '平台管理员飞书',
      authUserId: 'platform-admin-1',
    }, admin)
    repository.setPermissionOverrides('platform-admin-1', {
      overrides: [{ key: 'case.finalize', effect: 'deny' }],
      actor: admin,
    })
    await expect(store.importApproval({
      connectionId: 'tenant-a',
      approvalCode: 'approval-seal',
      instanceCode: 'instance-bound-permission-denied',
      applicantFeishuUserId: 'platform-feishu-user',
      companyName: '权限公司',
      companyFolderId: 'unused-folder',
      title: '权限不足的合同',
      sealReason: '验证绑定用户权限',
      allowedStampAssetIds: [],
      attachments: [],
      pdfConverter: async (buffer: Buffer) => buffer,
      previewPdfRenderer: async () => Buffer.from('%PDF-1.4 raster-preview'),
    })).rejects.toThrow('缺少接收或执行用印任务所需的权限')
  })

  it('keeps a legacy unbound failure terminal and lets its history follow a later identity binding', async () => {
    const event = store.queueEvent({
      connectionId: 'tenant-a',
      approvalCode: 'approval-seal',
      instanceCode: 'instance-legacy-unbound',
      applicantFeishuUserId: 'unbound-feishu-user',
    })
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect(store.claimEvent(event.id)).toBe(true)
      store.markEventResult(event.id, new Error('飞书申请人尚未绑定 Seal 用户'))
    }
    expect(store.listRetryableEvents()).toEqual([])
    expect(store.listTerminalImportFailures(admin)).toEqual([
      expect.objectContaining({ id: event.id }),
    ])
    expect(store.listRetryableEvents()).toEqual([])
    expect(store.listTerminalImportFailures(operator)).toEqual([])
    store.upsertIdentityLink({
      connectionId: 'tenant-a',
      feishuUserId: 'unbound-feishu-user',
      feishuUserName: '后来绑定的飞书用户',
      authUserId: 'operator-1',
    }, admin)
    expect(store.listTerminalImportFailures(operator)).toEqual([
      expect.objectContaining({
        id: event.id,
        applicantFeishuUserId: 'unbound-feishu-user',
        operatorAuthUserId: 'operator-1',
        tradaUsername: 'operator',
        feishuUserName: '后来绑定的飞书用户',
        errorMessage: '飞书申请人尚未绑定 Seal 用户',
      }),
    ])
  })

  it('rejects permanently deleting an imported task through the API', async () => {
    const companyFolder = repository.createAssetFolder({ name: '甲公司' }, admin)
    const requestedStamp = await repository.createAsset({
      buffer: pngBytes,
      originalName: 'contract-stamp.png',
      mimeType: 'image/png',
      kind: 'stamp',
      name: '合同专用章',
      folderId: companyFolder.id,
    }, admin)
    store.upsertIdentityLink({
      connectionId: 'tenant-a',
      feishuUserId: 'user-a',
      feishuUserName: '飞书经办人',
      authUserId: 'operator-1',
    }, admin)
    repository.provisionPlatformUserProfile('operator-2', { username: 'other', displayName: '其他人' })
    const other: SealActor = { authUserId: 'operator-2', username: 'other', displayName: '其他人' }
    const pdf = await PDFDocument.create()
    pdf.addPage([595, 842])
    const imported = await store.importApproval({
      connectionId: 'tenant-a',
      approvalCode: 'approval-seal',
      instanceCode: 'instance-delete',
      applicantFeishuUserId: 'user-a',
      companyName: '甲公司',
      companyFolderId: companyFolder.id,
      title: '待删除飞书任务',
      sealReason: '审批后不再需要用印',
      allowedStampAssetIds: [requestedStamp.assetId],
      attachments: [
        { buffer: Buffer.from(await pdf.save()), originalName: '待删除合同.pdf', mimeType: 'application/pdf' },
        { buffer: Buffer.from(await pdf.save()), originalName: '待归档合同.pdf', mimeType: 'application/pdf' },
      ],
      pdfConverter: async (buffer) => buffer,
      previewPdfRenderer: async () => Buffer.from('%PDF-1.4 raster-preview'),
    })
    const caseId = imported.cases[0].id
    const importedRecord = repository.getCase(caseId)
    expect(importedRecord).not.toBeNull()
    await expect(access(importedRecord!.sourceFilePath)).resolves.toBeUndefined()
    await expect(access(importedRecord!.normalizedPdfPath)).resolves.toBeUndefined()
    await expect(access(importedRecord!.previewPdfPath)).resolves.toBeUndefined()

    const otherApp = await createTestApp(repository, { allowManualCases: false, authOverride: other })
    await request(otherApp).delete(`/api/cases/${caseId}`).expect(403, { message: '无权访问该用印记录' })
    const ownerApp = await createTestApp(repository, { allowManualCases: false, authOverride: operator })
    await request(ownerApp).delete(`/api/cases/${caseId}`).expect(409, {
      message: '飞书待办不能彻底删除，请关闭任务或将已完成任务移出收件箱',
    })
    expect(repository.getCase(caseId)).not.toBeNull()
    await expect(access(importedRecord!.sourceFilePath)).resolves.toBeUndefined()
    await expect(access(importedRecord!.normalizedPdfPath)).resolves.toBeUndefined()
    await expect(access(importedRecord!.previewPdfPath)).resolves.toBeUndefined()
    expect(repository.listAuditLogs()).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ caseId, action: 'case_deleted' }),
    ]))

    const archivedId = imported.cases[1].id
    setTestLayers(archivedId, [{
      id: 'stamp-layer', type: 'stamp', pageIndex: 0, assetVersionId: requestedStamp.id,
      xRatio: 0.5, yRatio: 0.5, widthRatio: 0.2, heightRatio: 0.2, rotation: 0,
    }], operator)
    repository.finalizeCase(archivedId, repository.storagePath('archive', `${archivedId}.pdf`), operator)
    await request(ownerApp).delete(`/api/cases/${archivedId}`).expect(403, { message: '无权访问该用印记录' })
    expect(repository.getCase(archivedId)?.status).toBe('archived')
  })

  it('closes every batch attachment through HTTP and retains files, layers and owner history', async () => {
    const companyFolder = repository.createAssetFolder({ name: '关闭测试公司' }, admin)
    const requestedStamp = await repository.createAsset({
      buffer: pngBytes,
      originalName: 'close-stamp.png',
      mimeType: 'image/png',
      kind: 'stamp',
      name: '关闭测试章',
      folderId: companyFolder.id,
    }, admin)
    store.upsertIdentityLink({
      connectionId: 'tenant-a',
      feishuUserId: 'close-user',
      feishuUserName: '待关闭经办人',
      authUserId: 'operator-1',
    }, admin)
    const pdf = await PDFDocument.create()
    pdf.addPage([595, 842])
    const imported = await store.importApproval({
      connectionId: 'tenant-a',
      approvalCode: 'approval-seal',
      instanceCode: 'instance-close',
      applicantFeishuUserId: 'close-user',
      companyName: '关闭测试公司',
      companyFolderId: companyFolder.id,
      title: '线下完成的审批',
      sealReason: '文件已线下用印',
      allowedStampAssetIds: [requestedStamp.assetId],
      attachments: [
        { buffer: Buffer.from(await pdf.save()), originalName: '管理员关闭.pdf', mimeType: 'application/pdf' },
        { buffer: Buffer.from(await pdf.save()), originalName: '负责人关闭.pdf', mimeType: 'application/pdf' },
      ],
      pdfConverter: async (buffer) => buffer,
      previewPdfRenderer: async () => Buffer.from('%PDF-1.4 raster-preview'),
    })
    const record = imported.cases[0]
    repository.provisionPlatformUserProfile('operator-2', { username: 'collaborator', displayName: '协作者' })
    const collaborator: SealActor = { authUserId: 'operator-2', username: 'collaborator', displayName: '协作者' }
    const grantDb = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    grantDb.prepare(
      `insert into seal_case_grants(id, case_id, grantee_auth_user_id, can_read, can_write, created_at)
       values(?, ?, ?, 1, 0, ?)`,
    ).run('grant-close-test', record.id, collaborator.authUserId, new Date().toISOString())
    grantDb.close()
    expect(repository.listCases({}, collaborator)).toEqual([expect.objectContaining({ id: record.id })])
    await expect(access(record.sourceFilePath)).resolves.toBeUndefined()
    await expect(access(record.normalizedPdfPath)).resolves.toBeUndefined()
    await expect(access(record.previewPdfPath)).resolves.toBeUndefined()

    const collaboratorApp = await createTestApp(repository, { allowManualCases: false, authOverride: collaborator })
    await request(collaboratorApp).post(`/api/cases/${record.id}/close`).expect(403, {
      message: '只有待办当前负责人或 Seal 管理员可以关闭该用印任务',
    })

    const ownerApp = await createTestApp(repository, { allowManualCases: false, authOverride: operator })
    await request(ownerApp).post(`/api/cases/${record.id}/close`).expect(400, { message: '请填写关闭原因' })
    await request(ownerApp).post(`/api/cases/${record.id}/close`).send({ reason: 123 }).expect(400)
    const layered = setTestLayers(record.id, [{ id: 'close-stamp', type: 'stamp', assetVersionId: requestedStamp.id, pageIndex: 0, xRatio: 0.2, yRatio: 0.2, widthRatio: 0.2, heightRatio: 0.1, rotation: 0 }], operator)
    const historicalArchive = repository.storagePath('archive', 'historical-evidence.pdf')
    const proof = repository.storagePath('approval', 'historical-proof.png')
    await mkdir(join(runtimeDir, 'files', 'archive'), { recursive: true })
    await mkdir(join(runtimeDir, 'files', 'approval'), { recursive: true })
    await writeFile(historicalArchive, 'historical archive evidence')
    await writeFile(proof, pngBytes)
    const evidenceDb = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    evidenceDb.prepare('update seal_cases set archived_pdf_path = ?, approval_proof_path = ?, approval_proof_file_name = ? where id = ?').run(historicalArchive, proof, 'historical-proof.png', record.id)
    evidenceDb.close()
    const before = imported.cases.map((item) => repository.getCase(item.id)!)
    const fileSnapshots = await Promise.all(before.flatMap((item) => [item.sourceFilePath, item.normalizedPdfPath, item.previewPdfPath, item.archivedPdfPath, item.approvalProofPath]).filter(Boolean).map(async (path) => ({ path, bytes: await readFile(path) })))
    const response = await request(ownerApp).post(`/api/cases/${record.id}/close`).send({ reason: ' 已在线下用印 ' }).expect(200)
    expect(response.body.case.id).toBe(record.id)
    expect(response.body.cases.map((item: { id: string }) => item.id)).toEqual(imported.cases.map((item) => item.id))
    for (const original of before) {
      const updated = repository.getCase(original.id)!
      expect(updated).toEqual({ ...original, status: 'closed', updatedAt: expect.any(String), summaryJson: { ...original.summaryJson, closeReason: '已在线下用印', closedAt: expect.any(String), closedBy: operator.authUserId } })
      for (const path of [original.sourceFilePath, original.normalizedPdfPath, original.previewPdfPath]) await expect(access(path)).resolves.toBeUndefined()
    }
    for (const file of fileSnapshots) expect(await readFile(file.path)).toEqual(file.bytes)
    expect(repository.getCase(record.id)?.layers).toEqual(layered.layers)
    expect(repository.listCases({}, operator).filter((item) => item.status !== 'closed')).toHaveLength(0)
    const logs = repository.listAuditLogs().filter((item) => item.action === 'case_closed')
    expect(logs).toHaveLength(2)
    expect(logs.every((item) => item.actorAuthUserId === operator.authUserId && item.detail.closeReason === '已在线下用印')).toBe(true)
    await request(ownerApp).post(`/api/cases/${record.id}/close`).send({ reason: '再次关闭' }).expect(409)
    expect(() => setTestLayers(record.id, [], operator)).toThrow()
    expect(() => repository.completeFeishuBatchItem(imported.batch.id, record.id, layered.layersRevision, operator)).toThrow()
    expect(() => repository.claimFeishuBatchForFinalization(imported.batch.id, operator)).toThrow()
    const readOnly = repository.getFeishuBatchWorkbench(imported.batch.id, operator)
    expect(readOnly.canFinalize).toBe(false)
  })
})
