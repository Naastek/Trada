import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'

import { PDFDocument } from 'pdf-lib'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createApp } from './createApp.js'
import { createPdfConverter } from './documentConverter.js'
import { createRepository, type Repository, type SealActor } from './repository.js'
import { createFeishuStore, type FeishuStore } from './feishuStore.js'

const pngBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHUlEQVQ4jWM4IiLynxLMMGrA/9EwEBkNA5FhEQYAPfvrEFFuGbUAAAAASUVORK5CYII=',
  'base64',
)

describe('Feishu approval imports', () => {
  let runtimeDir = ''
  let repository: Repository
  let store: FeishuStore
  let admin: SealActor
  let operator: SealActor

  beforeEach(async () => {
    runtimeDir = await mkdtemp(join(tmpdir(), 'seal-feishu-'))
    repository = createRepository({
      sqlitePath: join(runtimeDir, 'seal.sqlite'),
      storageDir: join(runtimeDir, 'files'),
      busyTimeoutMs: 1_000,
    })
    store = createFeishuStore(join(runtimeDir, 'seal.sqlite'), repository)
    repository.provisionPlatformUserProfile('admin-1', { username: 'admin', displayName: '管理员' })
    repository.provisionPlatformUserProfile('operator-1', { username: 'operator', displayName: '经办人' })
    admin = { authUserId: 'admin-1', username: 'admin', displayName: '管理员' }
    repository.setSealRole('admin-1', { actor: admin, role: 'admin' })
    operator = { authUserId: 'operator-1', username: 'operator', displayName: '经办人' }
  })

  afterEach(async () => {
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

    expect(() => repository.setLayers(first.cases[0].id, [{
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

    expect(() => repository.setLayers(first.cases[0].id, [{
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
    expect(() => repository.setLayers(first.cases[0].id, [{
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

    const otherApp = createApp(repository, { allowManualCases: false, authOverride: other })
    await request(otherApp).delete(`/api/cases/${caseId}`).expect(403, { message: '无权访问该用印记录' })
    const ownerApp = createApp(repository, { allowManualCases: false, authOverride: operator })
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
    repository.setLayers(archivedId, [{
      id: 'stamp-layer', type: 'stamp', pageIndex: 0, assetVersionId: requestedStamp.id,
      xRatio: 0.5, yRatio: 0.5, widthRatio: 0.2, heightRatio: 0.2, rotation: 0,
    }], operator)
    repository.finalizeCase(archivedId, repository.storagePath('archive', `${archivedId}.pdf`), operator)
    await request(ownerApp).delete(`/api/cases/${archivedId}`).expect(403, { message: '无权访问该用印记录' })
    expect(repository.getCase(archivedId)?.status).toBe('archived')
  })

  it('lets the assigned operator or a Seal admin close an inbox task as a text-only record', async () => {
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

    const collaboratorApp = createApp(repository, { allowManualCases: false, authOverride: collaborator })
    await request(collaboratorApp).post(`/api/cases/${record.id}/close`).expect(403, {
      message: '只有待办当前负责人或 Seal 管理员可以关闭该用印任务',
    })

    const adminApp = createApp(repository, { allowManualCases: false, authOverride: admin })
    const response = await request(adminApp).post(`/api/cases/${record.id}/close`).expect(200)

    const ownerApp = createApp(repository, { allowManualCases: false, authOverride: operator })
    await request(ownerApp).post(`/api/cases/${imported.cases[1].id}/close`).expect(200)
    expect(response.body.case).toEqual(expect.objectContaining({
      id: record.id,
      status: 'closed',
      title: '仅保留文字的审批',
      sealReason: '附件无需继续存档',
      companyName: '关闭测试公司',
      feishuInstanceCode: 'instance-close',
      sourceFileName: '',
      sourceFilePath: '',
      normalizedPdfPath: '',
      previewPdfPath: '',
      pageCount: 0,
      layers: [],
      allowedStampAssetIds: [],
    }))
    await expect(access(record.sourceFilePath)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(access(record.normalizedPdfPath)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(access(record.previewPdfPath)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(repository.listCases({}, operator)).toEqual(expect.arrayContaining([expect.objectContaining({ id: record.id, status: 'closed' })]))
    expect(repository.listCases({}, admin)).toEqual(expect.arrayContaining([expect.objectContaining({ id: record.id, status: 'closed' })]))
    expect(repository.listCases({}, collaborator)).toEqual([])
    expect(repository.listCases({ query: '仅保留文字' }, collaborator)).toEqual([])
    expect(() => repository.setLayers(record.id, [], operator)).toThrow('无权访问该用印记录')
    expect(() => repository.transferInboxCase(record.id, collaborator.authUserId, admin)).toThrow(
      '只有收件箱内未归档的飞书待办可以转交',
    )
    expect(repository.listAuditLogs()).toEqual(expect.arrayContaining([
      expect.objectContaining({ caseId: record.id, action: 'case_closed_text_only', actorAuthUserId: 'admin-1' }),
      expect.objectContaining({ caseId: imported.cases[1].id, action: 'case_closed_text_only', actorAuthUserId: 'operator-1' }),
    ]))
  })

  it('revalidates a task inside the transfer transaction after a concurrent close', async () => {
    const companyFolder = repository.createAssetFolder({ name: '并发关闭公司' }, admin)
    const requestedStamp = await repository.createAsset({
      buffer: pngBytes,
      originalName: 'concurrent-close-stamp.png',
      mimeType: 'image/png',
      kind: 'stamp',
      name: '并发关闭测试章',
      folderId: companyFolder.id,
    }, admin)
    repository.provisionPlatformUserProfile('operator-2', { username: 'colleague', displayName: '同事' })
    store.upsertIdentityLink({
      connectionId: 'tenant-a',
      feishuUserId: 'concurrent-close-user',
      authUserId: operator.authUserId,
    }, admin)
    const pdf = await PDFDocument.create()
    pdf.addPage([595, 842])
    const imported = await store.importApproval({
      connectionId: 'tenant-a',
      approvalCode: 'approval-seal',
      instanceCode: 'instance-concurrent-close',
      applicantFeishuUserId: 'concurrent-close-user',
      companyName: '并发关闭公司',
      companyFolderId: companyFolder.id,
      title: '并发关闭测试',
      sealReason: '关闭与转交同时发生',
      allowedStampAssetIds: [requestedStamp.assetId],
      attachments: [{ buffer: Buffer.from(await pdf.save()), originalName: '并发关闭.pdf', mimeType: 'application/pdf' }],
      pdfConverter: async (buffer) => buffer,
      previewPdfRenderer: async () => Buffer.from('%PDF-1.4 raster-preview'),
    })
    const record = imported.cases[0]
    const worker = new Worker(`
      const { parentPort, workerData } = require('node:worker_threads')
      const { DatabaseSync } = require('node:sqlite')
      const db = new DatabaseSync(workerData.sqlitePath)
      db.exec('begin immediate')
      parentPort.postMessage('locked')
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 75)
      db.prepare("update seal_cases set status = 'closed' where id = ?").run(workerData.caseId)
      db.exec('commit')
      db.close()
      parentPort.close()
    `, {
      eval: true,
      workerData: { sqlitePath: join(runtimeDir, 'seal.sqlite'), caseId: record.id },
    })
    await new Promise<void>((resolve, reject) => {
      worker.once('message', (message) => message === 'locked' && resolve())
      worker.once('error', reject)
    })

    expect(() => repository.transferInboxCase(record.id, 'operator-2', admin)).toThrow(
      '待办状态已变更，请刷新收件箱后重试',
    )
    await new Promise<void>((resolve, reject) => {
      worker.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`并发测试 worker 退出码 ${code}`)))
      worker.once('error', reject)
    })
    expect(repository.getCase(record.id)).toEqual(expect.objectContaining({
      status: 'closed',
      operatorAuthUserId: operator.authUserId,
    }))
    expect(repository.listAuditLogs()).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ caseId: record.id, action: 'case_transferred' }),
    ]))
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
    const colleagueApp = createApp(repository, { allowManualCases: false, authOverride: colleague })
    const eligibleUsers = [
      { authUserId: 'operator-1', displayName: '经办人', isPlatformAdmin: false },
      { authUserId: 'operator-2', displayName: '同事', isPlatformAdmin: false },
      { authUserId: 'admin-1', displayName: '管理员', isPlatformAdmin: false },
      { authUserId: 'platform-admin-1', displayName: '平台管理员', isPlatformAdmin: true },
    ]
    const ownerApp = createApp(repository, {
      allowManualCases: false,
      authOverride: operator,
      listTransferUsers: async () => eligibleUsers,
    })
    const adminApp = createApp(repository, {
      allowManualCases: false,
      authOverride: admin,
      listTransferUsers: async () => eligibleUsers,
    })

    const revokedGrantApp = createApp(repository, {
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
