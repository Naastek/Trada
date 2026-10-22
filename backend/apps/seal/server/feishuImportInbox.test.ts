import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { PDFDocument } from 'pdf-lib'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import type { Repository, SealActor } from './repository.js'
import type { FeishuStore } from './feishuStore.js'
import { pngBytes, registerFeishuImportFixture } from '../tests/fixtures/feishuImportTestFixture.js'

describe('Feishu approval imports', () => {
  let runtimeDir = ''
  let repository: Repository
  let store: FeishuStore
  let admin: SealActor
  let operator: SealActor

  const { createTestApp, setTestLayers, inboxLifecycleFixture } = registerFeishuImportFixture({
    onReady: (state) => {
      runtimeDir = state.runtimeDir
      repository = state.repository
      store = state.store
      admin = state.admin
      operator = state.operator
    },
    currentState: () => ({ repository, store }),
  })

  it('dismisses only an entire completed batch and exposes revision-aware completion in bootstrap, search and case DTOs', async () => {
    const { imported, records } = await inboxLifecycleFixture()
    const app = await createTestApp(repository, { allowManualCases: false, authOverride: operator })
    const id = records[0].id
    await request(app).post(`/api/cases/${id}/dismiss`).expect(409)
    repository.completeFeishuBatchItem(imported.batch.id, id, records[0].layersRevision, operator)
    await request(app).post(`/api/cases/${id}/dismiss`).expect(409)
    const firstBootstrap = await request(app).get('/api/bootstrap').expect(200)
    expect(firstBootstrap.body.cases.find((item: { id: string }) => item.id === id)).toEqual(expect.objectContaining({ feishuAttachmentIndex: 1, feishuCompletionStatus: 'completed', feishuBatchAttachmentCount: 2, feishuBatchHasSplitOwners: false }))
    expect(firstBootstrap.body.cases.find((item: { id: string }) => item.id === records[1].id)).toEqual(expect.objectContaining({ feishuAttachmentIndex: 2, feishuCompletionStatus: 'pending' }))
    repository.completeFeishuBatchItem(imported.batch.id, records[1].id, records[1].layersRevision, operator)
    const db = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    db.prepare('update seal_feishu_batch_items set completed_layers_revision = completed_layers_revision - 1 where case_id = ?').run(id)
    expect(repository.getCase(id)?.feishuCompletionStatus).toBe('pending')
    expect(repository.getFeishuBatchWorkbench(imported.batch.id, operator).allCompleted).toBe(false)
    expect(repository.listCases({ query: '生命周期' }, operator).find((item) => item.id === id)?.feishuCompletionStatus).toBe('pending')
    await request(app).post(`/api/cases/${id}/dismiss`).expect(409)
    expect(records.map((item) => repository.getCase(item.id)?.status)).toEqual(['ready', 'ready'])
    db.close()
    repository.completeFeishuBatchItem(imported.batch.id, id, records[0].layersRevision, operator)
    const before = records.map((item) => repository.getCase(item.id)!)
    const dismissed = await request(app).post(`/api/cases/${records[1].id}/dismiss`).send({ reason: '忽略客户端原因' }).expect(200)
    expect(dismissed.body.cases).toHaveLength(2)
    expect(dismissed.body.case.id).toBe(records[1].id)
    for (const original of before) {
      expect(repository.getCase(original.id)).toEqual({ ...original, status: 'closed', updatedAt: expect.any(String), summaryJson: { ...original.summaryJson, closeReason: '已完成，移出收件箱', closedAt: expect.any(String), closedBy: operator.authUserId } })
      await expect(access(original.sourceFilePath)).resolves.toBeUndefined()
    }
    expect(repository.listAuditLogs().filter((item) => item.action === 'case_dismissed')).toHaveLength(2)
    await request(app).post(`/api/cases/${id}/dismiss`).expect(409)
  })

  it('aggregates batch metadata once for a large list instead of rescanning cases per record', () => {
    const db = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    const insert = db.prepare(`insert into seal_cases(id, title, seal_reason, status, operator_auth_user_id, operator_username, operator_display_name, source, feishu_batch_id, created_at, updated_at)
      values(?, '合成批次', '查询计划验收', 'ready', ?, 'synthetic', '合成账号', 'feishu', ?, '2026-09-30', '2026-09-30')`)
    db.exec('begin')
    for (let index = 0; index < 2000; index += 1) insert.run(`synthetic-${index}`, index % 2 === 0 ? operator.authUserId : 'hidden-owner', `synthetic-batch-${Math.floor(index / 5)}`)
    db.exec('commit')
    const prepareSpy = vi.spyOn(DatabaseSync.prototype, 'prepare')
    let sql = ''
    try {
      const cases = repository.listCases({}, admin)
      expect(cases).toHaveLength(2000)
      expect(cases.every((record) => record.feishuBatchAttachmentCount === 5 && record.feishuBatchHasSplitOwners === true)).toBe(true)
      sql = prepareSpy.mock.calls.find(([statement]) => statement.includes('batch_summary'))?.[0] ?? ''
    } finally {
      prepareSpy.mockRestore()
    }
    expect(sql).not.toBe('')
    const plan = db.prepare(`explain query plan ${sql}`).all('', '') as Array<{ detail: string }>
    const details = plan.map((step) => step.detail)
    expect(details.filter((detail) => detail.includes('MATERIALIZE batch_summary'))).toHaveLength(1)
    expect(details.filter((detail) => detail === 'SCAN batch_case')).toHaveLength(1)
    expect(details.some((detail) => detail.includes('CORRELATED'))).toBe(false)
    const visible = repository.listCases({}, operator)
    expect(visible).toHaveLength(1000)
    expect(visible.every((record) => record.operatorAuthUserId === operator.authUserId && record.feishuBatchAttachmentCount === 5 && record.feishuBatchHasSplitOwners === true)).toBe(true)
    db.close()
  })

  it.each(['close', 'dismiss'])('serves preserved PDF bytes after %s without refreshing or editing the closed document', async (action) => {
    const { imported, records } = await inboxLifecycleFixture()
    if (action === 'dismiss') for (const record of records) repository.completeFeishuBatchItem(imported.batch.id, record.id, record.layersRevision, operator)
    const previewPdfRenderer = vi.fn(async () => Buffer.from('%PDF-1.4 unintended-refresh'))
    const app = await createTestApp(repository, { allowManualCases: false, authOverride: operator, previewPdfRenderer })
    await request(app).post(`/api/cases/${records[0].id}/${action}`).send({ reason: '线下用印' }).expect(200)
    const before = records.map((record) => repository.getCase(record.id))
    const auditsBefore = repository.listAuditLogs()
    for (const record of records) {
      const expected = await readFile(record.previewPdfPath)
      const response = await request(app).get(`/api/cases/${record.id}/pdf`).expect(200).expect('content-type', /application\/pdf/)
      expect(response.body).toEqual(expected)
      expect(await readFile(record.previewPdfPath)).toEqual(expected)
      await request(app).post(`/api/cases/${record.id}/workspace`).expect(403)
    }
    expect(previewPdfRenderer).not.toHaveBeenCalled()
    expect(records.map((record) => repository.getCase(record.id))).toEqual(before)
    expect(repository.listAuditLogs()).toEqual(auditsBefore)
  })

  it('protects split owners and permission overrides while letting an active administrator close the entire batch', async () => {
    const { imported, records } = await inboxLifecycleFixture()
    repository.provisionPlatformUserProfile('other-owner', { username: 'other', displayName: '其他负责人' })
    const db = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    db.prepare('update seal_cases set operator_auth_user_id = ? where id = ?').run('other-owner', records[1].id)
    db.close()
    const app = await createTestApp(repository, { allowManualCases: false, authOverride: operator })
    const bootstrap = await request(app).get('/api/bootstrap').expect(200)
    expect(bootstrap.body.cases).toHaveLength(1)
    expect(bootstrap.body.cases[0]).toEqual(expect.objectContaining({ id: records[0].id, feishuBatchAttachmentCount: 2, feishuBatchHasSplitOwners: true }))
    const privateCases = JSON.stringify(bootstrap.body.cases)
    for (const hidden of [records[1].id, records[1].sourceFileName, 'other-owner']) expect(privateCases).not.toContain(hidden)
    const listed = await request(app).get('/api/cases').expect(200)
    expect(listed.body.cases).toHaveLength(1)
    expect(listed.body.cases[0].feishuBatchAttachmentCount).toBe(2)
    expect(listed.body.cases[0].feishuBatchHasSplitOwners).toBe(true)
    expect(repository.listCases({ query: '生命周期' }, operator)).toEqual([expect.objectContaining({ id: records[0].id, feishuBatchAttachmentCount: 2, feishuBatchHasSplitOwners: true })])
    expect(repository.getCase(records[0].id)).toEqual(expect.objectContaining({ feishuBatchAttachmentCount: 2, feishuBatchHasSplitOwners: true }))
    await request(app).get(`/api/feishu/batches/${imported.batch.id}`).expect(403)
    await request(app).get(`/api/cases/${records[1].id}/pdf`).expect(403)
    await request(app).post(`/api/cases/${records[0].id}/close`).send({ reason: '线下用印' }).expect(403)
    await request(app).post(`/api/cases/${records[0].id}/dismiss`).expect(403)
    expect(imported.cases.map((item) => repository.getCase(item.id)?.status)).toEqual(['ready', 'ready'])
    repository.setPermissionOverrides(operator.authUserId, { actor: admin, overrides: [{ key: 'page.drafts', effect: 'deny' }] })
    await request(app).post(`/api/cases/${records[0].id}/close`).send({ reason: '线下用印' }).expect(403)
    repository.setPermissionOverrides(operator.authUserId, { actor: admin, overrides: [{ key: 'case.delete_draft', effect: 'deny' }] })
    await request(app).post(`/api/cases/${records[0].id}/close`).send({ reason: '线下用印' }).expect(403)
    const adminApp = await createTestApp(repository, { allowManualCases: false, authOverride: admin })
    repository.setProfileStatus(admin.authUserId, { actor: admin, status: 'inactive' })
    await request(adminApp).post(`/api/cases/${records[0].id}/close`).send({ reason: '线下用印' }).expect(403)
    repository.setProfileStatus(admin.authUserId, { actor: admin, status: 'active' })
    await request(adminApp).post(`/api/cases/${records[0].id}/close`).send({ reason: '统一线下用印' }).expect(200)
    expect(repository.listAuditLogs().filter((item) => item.action === 'case_closed').every((item) => item.actorAuthUserId === admin.authUserId)).toBe(true)
    expect(repository.getCase(records[1].id)?.operatorAuthUserId).toBe('other-owner')
  })

  it.each(['archived', 'closed', 'item-archived'])('rejects closing a mixed historical batch containing a %s attachment', async (status) => {
    const { records } = await inboxLifecycleFixture()
    const db = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    if (status === 'item-archived') db.prepare("update seal_feishu_batch_items set completion_status = 'archived' where case_id = ?").run(records[1].id)
    else db.prepare('update seal_cases set status = ? where id = ?').run(status, records[1].id)
    db.close()
    const app = await createTestApp(repository, { allowManualCases: false, authOverride: operator })
    await request(app).post(`/api/cases/${records[0].id}/close`).send({ reason: '线下用印' }).expect(409)
    await request(app).post(`/api/cases/${records[0].id}/dismiss`).expect(409)
    expect(repository.getCase(records[0].id)?.status).toBe('ready')
    expect(repository.getCase(records[1].id)?.status).toBe(status === 'item-archived' ? 'ready' : status)
    expect(repository.listAuditLogs().filter((item) => item.action === 'case_closed' || item.action === 'case_dismissed')).toHaveLength(0)
  })

  it('refuses an incomplete batch-item projection rather than leaving an attachment in the inbox', async () => {
    const { imported, records } = await inboxLifecycleFixture()
    const db = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    db.prepare('delete from seal_feishu_batch_items where batch_id = ? and case_id = ?').run(imported.batch.id, records[1].id)
    db.close()
    const app = await createTestApp(repository, { allowManualCases: false, authOverride: operator })
    await request(app).post(`/api/cases/${records[0].id}/close`).send({ reason: '线下用印' }).expect(409)
    expect(records.map((item) => repository.getCase(item.id)?.status)).toEqual(['ready', 'ready'])
    expect(repository.listAuditLogs().filter((item) => item.action === 'case_closed')).toHaveLength(0)
  })

  it('rolls back the entire close, search index and audit when a later batch item cannot be written', async () => {
    const { records } = await inboxLifecycleFixture()
    const db = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    db.exec(`create trigger block_second_close before update of status on seal_cases when old.source_file_name = '附件二.pdf' and new.status = 'closed' begin select raise(abort, 'injected write failure'); end`)
    db.close()
    const before = records.map((item) => repository.getCase(item.id))
    const audits = repository.listAuditLogs()
    const app = await createTestApp(repository, { allowManualCases: false, authOverride: operator })
    await request(app).post(`/api/cases/${records[0].id}/close`).send({ reason: '线下用印' }).expect(500)
    expect(records.map((item) => repository.getCase(item.id))).toEqual(before)
    expect(repository.listAuditLogs()).toEqual(audits)
    expect(repository.listCases({ query: '生命周期' }, operator).map((item) => item.status)).toEqual(['ready', 'ready'])
    for (const item of records) for (const path of [item.sourceFilePath, item.normalizedPdfPath, item.previewPdfPath]) await expect(access(path)).resolves.toBeUndefined()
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
    expect(() => repository.closeInboxCase(record.id, operator, '线下用印')).toThrow('该飞书批次正在批量归档，暂不能关闭')
    expect(() => repository.dismissInboxCase(record.id, operator)).toThrow('该飞书批次正在批量归档，暂不能关闭')
    const finalizingApp = await createTestApp(repository, { allowManualCases: false, authOverride: operator })
    await request(finalizingApp).post(`/api/cases/${record.id}/close`).send({ reason: '线下用印' }).expect(409)
    await request(finalizingApp).post(`/api/cases/${record.id}/dismiss`).expect(409)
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
    expect(repository.listAuditLogs().filter((item) => item.caseId === record.id && item.action === 'case_closed')).toHaveLength(0)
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
