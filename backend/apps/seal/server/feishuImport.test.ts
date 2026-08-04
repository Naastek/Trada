import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { PDFDocument } from 'pdf-lib'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createApp } from './createApp.js'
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

  it('falls back an unbound Feishu applicant to the only eligible Seal administrator without creating an identity link', async () => {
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

    const imported = await store.importApproval({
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
    })

    expect(imported.batch.operatorAuthUserId).toBe('admin-1')
    expect(imported.cases).toEqual([
      expect.objectContaining({
        operatorAuthUserId: 'admin-1',
        operatorDisplayName: '管理员',
      }),
    ])
    expect(repository.listCases({}, admin)).toEqual([
      expect.objectContaining({ id: imported.cases[0].id }),
    ])
    expect(store.listIdentityLinks(admin)).toEqual([])
    expect(repository.listAuditLogs()).toEqual(expect.arrayContaining([
      expect.objectContaining({
        caseId: imported.cases[0].id,
        action: 'feishu_case_imported',
        detail: expect.objectContaining({
          assignment: 'fallback_administrator',
          applicantFeishuUserId: 'unbound-feishu-user',
        }),
      }),
    ]))
  })

  it('does not choose an arbitrary fallback when multiple eligible Seal administrators exist', async () => {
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
    })).rejects.toThrow('存在多个 Seal 管理员；请配置唯一兜底账户')

    store.close()
    store = createFeishuStore(
      join(runtimeDir, 'seal.sqlite'),
      repository,
      'seal-feishu-local-development-key',
      { fallbackAuthUserId: 'admin-1' },
    )
    await expect(store.importApproval({
      connectionId: 'tenant-a',
      approvalCode: 'approval-seal',
      instanceCode: 'instance-configured-fallback',
      applicantFeishuUserId: 'unbound-feishu-user',
      companyName: '兜底公司',
      companyFolderId: 'unused-folder',
      title: '未绑定申请人的合同',
      sealReason: '配置指定管理员',
      allowedStampAssetIds: [],
      attachments: [],
      pdfConverter: async (buffer) => buffer,
      previewPdfRenderer: async () => Buffer.from('%PDF-1.4 raster-preview'),
    })).rejects.toThrow('飞书审批没有可导入的附件')
  })

  it('uses current PassAuth eligibility and platform-admin status for fallback selection', async () => {
    repository.provisionPlatformUserProfile('platform-admin-1', {
      username: 'platform-admin',
      displayName: '平台管理员',
    })
    repository.setPermissionOverrides('platform-admin-1', {
      overrides: [{ key: 'case.finalize', effect: 'deny' }],
      actor: admin,
    })
    const input = {
      connectionId: 'tenant-a',
      approvalCode: 'approval-seal',
      instanceCode: 'instance-platform-fallback',
      applicantFeishuUserId: 'unbound-feishu-user',
      companyName: '兜底公司',
      companyFolderId: 'unused-folder',
      title: '未绑定申请人的合同',
      sealReason: '平台管理员兜底',
      allowedStampAssetIds: [],
      attachments: [],
      pdfConverter: async (buffer: Buffer) => buffer,
      previewPdfRenderer: async () => Buffer.from('%PDF-1.4 raster-preview'),
    }

    store.close()
    store = createFeishuStore(
      join(runtimeDir, 'seal.sqlite'),
      repository,
      'seal-feishu-local-development-key',
      {
        listEligibleUsers: async () => [{ authUserId: 'platform-admin-1', isPlatformAdmin: true }],
      },
    )
    await expect(store.importApproval(input)).rejects.toThrow('飞书审批没有可导入的附件')

    store.close()
    store = createFeishuStore(
      join(runtimeDir, 'seal.sqlite'),
      repository,
      'seal-feishu-local-development-key',
      {
        fallbackAuthUserId: 'admin-1',
        listEligibleUsers: async () => [{ authUserId: 'platform-admin-1', isPlatformAdmin: true }],
      },
    )
    await expect(store.importApproval({ ...input, instanceCode: 'instance-revoked-fallback' }))
      .rejects.toThrow('配置的 Seal 兜底管理员不可用')
  })

  it('keeps the batch and created cases on the same fallback administrator when a failed import is retried', async () => {
    repository.provisionPlatformUserProfile('admin-2', { username: 'admin-2', displayName: '另一位管理员' })
    repository.setSealRole('admin-2', { actor: admin, role: 'admin' })
    const companyFolder = repository.createAssetFolder({ name: '重试公司' }, admin)
    const requestedStamp = await repository.createAsset({
      buffer: pngBytes,
      originalName: 'retry-stamp.png',
      mimeType: 'image/png',
      kind: 'stamp',
      name: '重试测试章',
      folderId: companyFolder.id,
    }, admin)
    const pdf = await PDFDocument.create()
    pdf.addPage([595, 842])
    const input = {
      connectionId: 'tenant-a',
      approvalCode: 'approval-seal',
      instanceCode: 'instance-fallback-retry',
      applicantFeishuUserId: 'unbound-feishu-user',
      companyName: '重试公司',
      companyFolderId: companyFolder.id,
      title: '兜底重试合同',
      sealReason: '验证负责人一致性',
      allowedStampAssetIds: [requestedStamp.assetId],
      attachments: [{
        buffer: Buffer.from(await pdf.save()),
        originalName: '兜底重试合同.pdf',
        mimeType: 'application/pdf',
      }],
      previewPdfRenderer: async () => Buffer.from('%PDF-1.4 raster-preview'),
    }

    store.close()
    store = createFeishuStore(
      join(runtimeDir, 'seal.sqlite'), repository, 'seal-feishu-local-development-key',
      { fallbackAuthUserId: 'admin-1' },
    )
    await expect(store.importApproval({
      ...input,
      pdfConverter: async () => { throw new Error('模拟首次转换失败') },
    })).rejects.toThrow('模拟首次转换失败')

    store.close()
    store = createFeishuStore(
      join(runtimeDir, 'seal.sqlite'), repository, 'seal-feishu-local-development-key',
      { fallbackAuthUserId: 'admin-2' },
    )
    const retried = await store.importApproval({ ...input, pdfConverter: async (buffer) => buffer })

    expect(retried.batch.operatorAuthUserId).toBe('admin-2')
    expect(retried.cases).toEqual([
      expect.objectContaining({ operatorAuthUserId: 'admin-2', operatorDisplayName: '另一位管理员' }),
    ])
  })

  it('requeues a legacy terminal unbound-applicant event and clears its stale acknowledgement', async () => {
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
    store.acknowledgeImportFailure(event.id, admin)
    expect(store.listTerminalImportFailures(admin)).toEqual([])

    store.close()
    store = createFeishuStore(join(runtimeDir, 'seal.sqlite'), repository)
    await store.recoverLegacyUnboundApplicantEvents()

    expect(store.listRetryableEvents()).toEqual([
      expect.objectContaining({
        id: event.id,
        attempts: 0,
        status: 'failed',
      }),
    ])
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect(store.claimEvent(event.id)).toBe(true)
      store.markEventResult(event.id, new Error('仍然无法导入'))
    }
    expect(store.listTerminalImportFailures(admin)).toEqual([
      expect.objectContaining({ id: event.id, errorMessage: '仍然无法导入' }),
    ])
  })

  it('allows only the assigned operator to delete an unfinished imported task through the API', async () => {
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
    await request(ownerApp).delete(`/api/cases/${caseId}`).expect(200, { deletedCaseId: caseId })
    expect(repository.getCase(caseId)).toBeNull()
    await expect(access(importedRecord!.sourceFilePath)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(access(importedRecord!.normalizedPdfPath)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(access(importedRecord!.previewPdfPath)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(repository.listAuditLogs()).toEqual(expect.arrayContaining([
      expect.objectContaining({ caseId, action: 'case_deleted', actorAuthUserId: 'operator-1' }),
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
