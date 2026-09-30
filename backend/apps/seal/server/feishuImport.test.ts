import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { PDFDocument } from 'pdf-lib'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createApp } from './createApp.js'
import { createPdfConverter } from './documentConverter.js'
import { createRepository, type Repository, type SealActor } from './repository.js'
import { createFeishuStore, type FeishuStore } from './feishuStore.js'
import { createTestServerRegistry } from './testServer.js'

const pngBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHUlEQVQ4jWM4IiLynxLMMGrA/9EwEBkNA5FhEQYAPfvrEFFuGbUAAAAASUVORK5CYII=',
  'base64',
)

describe('Feishu approval imports', () => {
  const testServers = createTestServerRegistry()
  let runtimeDir = ''
  let repository: Repository
  let store: FeishuStore
  let admin: SealActor
  let operator: SealActor

  function createTestApp(...args: Parameters<typeof createApp>) {
    return testServers.listen(createApp(...args))
  }

  function setTestLayers(caseId: string, layers: Parameters<Repository['setLayers']>[1], actor: SealActor) {
    return repository.setLayers(caseId, layers, actor, repository.getCase(caseId)?.layersRevision)
  }

  beforeEach(async () => {
    runtimeDir = await mkdtemp(join(tmpdir(), 'seal-feishu-'))
    repository = createRepository({
      sqlitePath: join(runtimeDir, 'seal.sqlite'),
      storageDir: join(runtimeDir, 'files'),
    })
    store = createFeishuStore(join(runtimeDir, 'seal.sqlite'), repository)
    repository.provisionPlatformUserProfile('admin-1', { username: 'admin', displayName: '管理员' })
    repository.provisionPlatformUserProfile('operator-1', { username: 'operator', displayName: '经办人' })
    admin = { authUserId: 'admin-1', username: 'admin', displayName: '管理员' }
    repository.setSealRole('admin-1', { actor: admin, role: 'admin' })
    operator = { authUserId: 'operator-1', username: 'operator', displayName: '经办人' }
  })

  afterEach(async () => {
    await testServers.closeAll()
    store.close()
    repository.close()
    await rm(runtimeDir, { force: true, recursive: true })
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
      message: '飞书待办不能彻底删除，请使用关闭并保留文字记录',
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

  it('rejects closing one attachment in a multi-attachment batch without changing files or state', async () => {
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
      title: '仅保留文字的审批',
      sealReason: '附件无需继续存档',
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

    const adminApp = await createTestApp(repository, { allowManualCases: false, authOverride: admin })
    await request(adminApp).post(`/api/cases/${record.id}/close`).expect(409, {
      message: '多附件飞书批次不能单独关闭，请先完成并批量归档',
    })

    const ownerApp = await createTestApp(repository, { allowManualCases: false, authOverride: operator })
    await request(ownerApp).post(`/api/cases/${imported.cases[1].id}/close`).expect(409)
    expect(repository.getCase(record.id)).toEqual(expect.objectContaining({ status: 'ready', sourceFilePath: record.sourceFilePath }))
    expect(repository.getCase(imported.cases[1].id)).toEqual(expect.objectContaining({ status: 'ready' }))
    await expect(access(record.sourceFilePath)).resolves.toBeUndefined()
    await expect(access(record.normalizedPdfPath)).resolves.toBeUndefined()
    await expect(access(record.previewPdfPath)).resolves.toBeUndefined()
    expect(repository.listAuditLogs().filter((item) => item.action === 'case_closed_text_only')).toHaveLength(0)
  })

  it('rejects closing a single attachment after its batch has been claimed for finalization', async () => {
    const companyFolder = repository.createAssetFolder({ name: '归档互斥公司' }, admin)
    const requestedStamp = await repository.createAsset({
      buffer: pngBytes,
      originalName: 'finalizing-close.png',
      mimeType: 'image/png',
      kind: 'stamp',
      name: '归档互斥章',
      folderId: companyFolder.id,
    }, admin)
    store.upsertIdentityLink({ connectionId: 'tenant-finalizing-close', feishuUserId: 'finalizing-close-user', authUserId: operator.authUserId }, admin)
    const pdf = await PDFDocument.create()
    pdf.addPage([595, 842])
    const imported = await store.importApproval({
      connectionId: 'tenant-finalizing-close',
      approvalCode: 'approval-finalizing-close',
      instanceCode: 'instance-finalizing-close',
      applicantFeishuUserId: 'finalizing-close-user',
      companyName: '归档互斥公司',
      companyFolderId: companyFolder.id,
      title: '归档中的单附件',
      sealReason: '关闭不能与归档并发',
      allowedStampAssetIds: [requestedStamp.assetId],
      attachments: [{ buffer: Buffer.from(await pdf.save()), originalName: '归档中的合同.pdf', mimeType: 'application/pdf' }],
      pdfConverter: async (buffer) => buffer,
      previewPdfRenderer: async () => Buffer.from('%PDF-1.4 raster-preview'),
    })
    const record = setTestLayers(imported.cases[0].id, [{
      id: 'finalizing-close-layer', type: 'stamp', pageIndex: 0, assetVersionId: requestedStamp.id,
      xRatio: 0.4, yRatio: 0.4, widthRatio: 0.2, heightRatio: 0.2, rotation: 0,
    }], operator)
    repository.completeFeishuBatchItem(imported.batch.id, record.id, record.layersRevision, operator)
    repository.claimFeishuBatchForFinalization(imported.batch.id, operator)

    await expect(access(record.sourceFilePath)).resolves.toBeUndefined()
    await expect(access(record.normalizedPdfPath)).resolves.toBeUndefined()
    await expect(access(record.previewPdfPath)).resolves.toBeUndefined()
    expect(() => repository.closeInboxCase(record.id, operator)).toThrow('该飞书批次正在批量归档，暂不能关闭')
    expect(repository.getCase(record.id)).toEqual(expect.objectContaining({
      status: 'ready',
      operatorAuthUserId: operator.authUserId,
      sourceFilePath: record.sourceFilePath,
      normalizedPdfPath: record.normalizedPdfPath,
      previewPdfPath: record.previewPdfPath,
      layers: record.layers,
    }))
    await expect(access(record.sourceFilePath)).resolves.toBeUndefined()
    await expect(access(record.normalizedPdfPath)).resolves.toBeUndefined()
    await expect(access(record.previewPdfPath)).resolves.toBeUndefined()
    expect(repository.listAuditLogs().filter((item) => item.caseId === record.id && item.action === 'case_closed_text_only')).toHaveLength(0)
  })

  it('lets the current owner transfer an inbox task and lets an admin reassign any inbox', async () => {
    const companyFolder = repository.createAssetFolder({ name: '转交公司' }, admin)
    const requestedStamp = await repository.createAsset({
      buffer: pngBytes,
      originalName: 'transfer-stamp.png',
      mimeType: 'image/png',
      kind: 'stamp',
      name: '转交测试章',
      folderId: companyFolder.id,
    }, admin)
    repository.provisionPlatformUserProfile('operator-2', { username: 'colleague', displayName: '同事' })
    repository.provisionPlatformUserProfile('platform-admin-1', {
      username: 'platform-admin',
      displayName: '平台管理员',
    })
    store.upsertIdentityLink({
      connectionId: 'tenant-a',
      feishuUserId: 'user-a',
      feishuUserName: '飞书经办人',
      authUserId: 'operator-1',
    }, admin)
    const pdf = await PDFDocument.create()
    pdf.addPage([595, 842])
    const imported = await store.importApproval({
      connectionId: 'tenant-a',
      approvalCode: 'approval-seal',
      instanceCode: 'instance-transfer',
      applicantFeishuUserId: 'user-a',
      companyName: '转交公司',
      companyFolderId: companyFolder.id,
      title: '待转交合同',
      sealReason: '交给同事继续处理',
      allowedStampAssetIds: [requestedStamp.assetId],
      attachments: [{ buffer: Buffer.from(await pdf.save()), originalName: '待转交.pdf', mimeType: 'application/pdf' }],
      pdfConverter: async (buffer) => buffer,
      previewPdfRenderer: async () => Buffer.from('%PDF-1.4 raster-preview'),
    })
    const caseId = imported.cases[0].id
    const colleague: SealActor = { authUserId: 'operator-2', username: 'colleague', displayName: '同事' }
    const colleagueApp = await createTestApp(repository, { allowManualCases: false, authOverride: colleague })
    const eligibleUsers = [
      { authUserId: 'operator-1', displayName: '经办人', isPlatformAdmin: false },
      { authUserId: 'operator-2', displayName: '同事', isPlatformAdmin: false },
      { authUserId: 'admin-1', displayName: '管理员', isPlatformAdmin: false },
      { authUserId: 'platform-admin-1', displayName: '平台管理员', isPlatformAdmin: true },
    ]
    const ownerApp = await createTestApp(repository, {
      allowManualCases: false,
      authOverride: operator,
      listTransferUsers: async () => eligibleUsers,
    })
    const adminApp = await createTestApp(repository, {
      allowManualCases: false,
      authOverride: admin,
      listTransferUsers: async () => eligibleUsers,
    })

    const revokedGrantApp = await createTestApp(repository, {
      allowManualCases: false,
      authOverride: operator,
      listTransferUsers: async () => eligibleUsers.filter((user) => user.authUserId !== 'operator-2'),
    })
    await request(revokedGrantApp)
      .patch(`/api/cases/${caseId}/assignee`)
      .send({ authUserId: 'operator-2' })
      .expect(409, { message: '目标用户未开通或已停用 Seal' })

    const ownerBootstrap = await request(ownerApp).get('/api/bootstrap').expect(200)
    expect(ownerBootstrap.body.sealUsers).toHaveLength(2)
    expect(ownerBootstrap.body.sealUsers).toEqual(expect.arrayContaining([
      { authUserId: 'operator-1', displayName: '经办人' },
      { authUserId: 'operator-2', displayName: '同事' },
    ]))
    expect(ownerBootstrap.body.sealUsers).not.toContainEqual(
      expect.objectContaining({ authUserId: 'admin-1' }),
    )
    expect(ownerBootstrap.body.sealUsers).not.toContainEqual(
      expect.objectContaining({ authUserId: 'platform-admin-1' }),
    )
    await request(ownerApp)
      .patch(`/api/cases/${caseId}/assignee`)
      .send({ authUserId: 'admin-1' })
      .expect(403, { message: '普通用户不能将待办转交给 Seal 管理员' })
    await request(ownerApp)
      .patch(`/api/cases/${caseId}/assignee`)
      .send({ authUserId: 'platform-admin-1' })
      .expect(403, { message: '普通用户不能将待办转交给 Seal 管理员' })

    const transferred = await request(ownerApp)
      .patch(`/api/cases/${caseId}/assignee`)
      .send({ authUserId: 'operator-2' })
      .expect(200)
    expect(transferred.body.case).toEqual(expect.objectContaining({
      id: caseId,
      operatorAuthUserId: 'operator-2',
      operatorDisplayName: '同事',
    }))
    expect((await request(ownerApp).get('/api/bootstrap').expect(200)).body.cases).toEqual([])
    expect((await request(colleagueApp).get('/api/bootstrap').expect(200)).body.cases).toEqual([
      expect.objectContaining({ id: caseId, operatorAuthUserId: 'operator-2' }),
    ])
    expect((await request(adminApp).get('/api/bootstrap').expect(200)).body.sealUsers).toEqual(
      eligibleUsers.map(({ authUserId, displayName }) => ({ authUserId, displayName })),
    )

    await request(ownerApp)
      .patch(`/api/cases/${caseId}/assignee`)
      .send({ authUserId: 'operator-1' })
      .expect(403, { message: '只有待办当前负责人或 Seal 管理员可以转交' })
    await request(adminApp)
      .patch(`/api/cases/${caseId}/assignee`)
      .send({ authUserId: 'operator-1' })
      .expect(200)
    expect(repository.getCase(caseId)).toEqual(expect.objectContaining({ operatorAuthUserId: 'operator-1' }))
    await request(adminApp)
      .patch(`/api/cases/${caseId}/assignee`)
      .send({ authUserId: 'platform-admin-1' })
      .expect(200)
    expect(repository.getCase(caseId)).toEqual(expect.objectContaining({ operatorAuthUserId: 'platform-admin-1' }))
    expect(repository.listAuditLogs()).toEqual(expect.arrayContaining([
      expect.objectContaining({ caseId, action: 'case_transferred', actorAuthUserId: 'operator-1' }),
      expect.objectContaining({ caseId, action: 'case_transferred', actorAuthUserId: 'admin-1' }),
    ]))
  })

  it('does not expose imported archived cases to unrelated operators', async () => {
    repository.provisionPlatformUserProfile('operator-2', { username: 'other', displayName: '其他人' })
    const other: SealActor = { authUserId: 'operator-2', username: 'other', displayName: '其他人' }
    expect(repository.listCases({}, other)).toEqual([])
  })
})
