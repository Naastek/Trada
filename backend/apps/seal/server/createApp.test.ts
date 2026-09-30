import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib'

import { createApp } from './createApp.js'
import { HttpError } from './httpError.js'
import { FeishuApprovalImporter, type FeishuApiClient, type FeishuConnectionConfig } from './feishuIntegration.js'
import { createFeishuStore } from './feishuStore.js'
import { createRasterPreviewPdfRenderer } from './previewPdf.js'
import { renderSealedPdf } from './sealPdf.js'
import { createRepository, type Repository } from './repository.js'
import { createTestServerRegistry } from './testServer.js'

const pngBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAHUlEQVQ4jWM4IiLynxLMMGrA/9EwEBkNA5FhEQYAPfvrEFFuGbUAAAAASUVORK5CYII=',
  'base64',
)

describe('Seal API', () => {
  const testServers = createTestServerRegistry()
  let runtimeDir = ''
  let repository: Repository

  async function createTestApp(...args: Parameters<typeof createApp>) {
    return testServers.listen(createApp(...args))
  }

  beforeEach(async () => {
    runtimeDir = await mkdtemp(join(tmpdir(), 'seal-api-'))
    repository = createRepository({
      sqlitePath: join(runtimeDir, 'seal.sqlite'),
      storageDir: join(runtimeDir, 'files'),
    })
    repository.provisionPlatformUserProfile('auth-user-1', {
      username: 'operator',
      displayName: 'Operator',
    })
  })

  afterEach(async () => {
    await testServers.closeAll()
    repository.close()
    await rm(runtimeDir, { force: true, recursive: true })
  })

  it('returns safe 500 errors for unexpected repository failures while preserving HttpError validation', async () => {
    const actor = { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' }
    const app = await createTestApp(repository, { authOverride: actor })

    vi.spyOn(repository, 'createCase').mockImplementationOnce(() => {
      throw new Error('SQLITE_CONSTRAINT: /private/seal/cases.sqlite')
    })
    const unexpected = await request(app).post('/api/cases').send({ title: '安全回归合同', sealReason: '验证异常处理' }).expect(500)
    expect(unexpected.body).toEqual({ message: 'Seal 服务暂时不可用，请稍后重试。' })

    vi.spyOn(repository, 'createCase').mockImplementationOnce(() => {
      throw new HttpError(409, '用印任务已存在')
    })
    await request(app).post('/api/cases').send({ title: '安全回归合同', sealReason: '验证异常处理' }).expect(409, {
      message: '用印任务已存在',
    })

    await request(app)
      .post('/api/cases')
      .set('Content-Type', 'application/json')
      .send('{"title":')
      .expect(400, { message: '请求内容格式无效' })

    await request(app)
      .post('/api/assets')
      .attach('unexpectedFileField', Buffer.from('test'), { contentType: 'image/png', filename: 'test.png' })
      .expect(400, { message: '上传内容无效' })
  })

  it('rejects malformed geometry before changing persisted layers', async () => {
    const actor = { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' }
    const app = await createTestApp(repository, { authOverride: actor })
    const record = repository.createCase({ title: 'Geometry validation', sealReason: 'Synthetic regression' }, actor)
    const valid = { id: 'date', type: 'date', text: '2026-09-04', pageIndex: 0, xRatio: 0.2, yRatio: 0.3, widthRatio: 0.2, heightRatio: 0.04, rotation: 0 }
    await request(app).put(`/api/cases/${record.id}/layers`).send({ layers: [valid] }).expect(200)
    const before = repository.getCase(record.id)!
    for (const patch of [
      { clip: { xRatio: 0, widthRatio: 0 } },
      { clip: { xRatio: -0.1, widthRatio: 0.5 } },
      { clip: { xRatio: 0.7, widthRatio: 0.5 } },
      { clip: { xRatio: 0, widthRatio: '0.5' } },
      { clip: null }, { clip: [] },
      { widthRatio: 0 }, { heightRatio: -1 }, { xRatio: -0.1 },
      { pageIndex: 0.5 }, { pageIndex: -1 }, { rotation: 'NaN' },
    ]) {
      await request(app).put(`/api/cases/${record.id}/layers`).send({ layers: [{ ...valid, ...patch }] }).expect(400)
      const after = repository.getCase(record.id)!
      expect(after.layers).toEqual(before.layers)
      expect(after.layersRevision).toBe(before.layersRevision)
    }
  })

  it('requires OA proof, reason, source PDF, and layers before final archive', async () => {
    const pdf = await PDFDocument.create()
    pdf.addPage([595.28, 841.89])
    const pdfBytes = Buffer.from(await pdf.save())
    const pdfRenderer = vi.fn(async () => Buffer.from('%PDF-1.4 sealed'))
    const app = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
      pdfConverter: async (input) => input,
      pdfRenderer,
    })
    const agent = request.agent(app)

    const created = await agent
      .post('/api/cases')
      .send({ title: '客户采购合同', sealReason: '客户合同审批完成后盖章' })
      .expect(201)
    const signature = await agent
      .post('/api/assets')
      .field('kind', 'signature')
      .field('name', '经办人签名')
      .attach('file', pngBytes, {
        contentType: 'image/png',
        filename: 'signature.png',
      })
      .expect(201)

    await agent.post(`/api/cases/${created.body.case.id}/finalize`).send().expect(400, {
      message: '请先上传 OA 审批截图',
    })

    await agent
      .post(`/api/cases/${created.body.case.id}/approval-proof`)
      .attach('file', Buffer.from('fake-png'), {
        contentType: 'image/png',
        filename: 'oa.png',
      })
      .expect(200)

    const proof = await agent
      .get(`/api/cases/${created.body.case.id}/approval-proof`)
      .expect('content-type', /image\/png/)
      .expect(200)
    expect(Buffer.from(proof.body).toString()).toBe('fake-png')

    await agent.post(`/api/cases/${created.body.case.id}/finalize`).send().expect(400, {
      message: '请先上传合同文件',
    })

    await agent
      .post(`/api/cases/${created.body.case.id}/source-file`)
      .attach('file', pdfBytes, {
        contentType: 'application/pdf',
        filename: 'contract.pdf',
      })
      .expect(200)

    await agent.post(`/api/cases/${created.body.case.id}/finalize`).send().expect(400, {
      message: '请先放置至少一个印章、签名或日期',
    })

    await agent
      .put(`/api/cases/${created.body.case.id}/layers`)
      .send({
        expectedLayersRevision: repository.getCase(created.body.case.id)?.layersRevision,
        layers: [
          {
            id: 'layer-stamp',
            type: 'signature',
            assetId: signature.body.asset.assetId,
            assetName: signature.body.asset.name,
            assetVersionId: signature.body.asset.id,
            pageIndex: 0,
            xRatio: 0.66,
            yRatio: 0.78,
            widthRatio: 0.18,
            heightRatio: 0.04,
            rotation: 0,
          },
        ],
      })
      .expect(200)

    const finalized = await agent.post(`/api/cases/${created.body.case.id}/finalize`).send().expect(200)

    expect(finalized.body.case.status).toBe('archived')
    expect(pdfRenderer).toHaveBeenCalledWith(expect.objectContaining({ coordinateBox: 'crop' }))
    expect(finalized.body.case.archivedPdfPath).toMatch(/archive/)
    expect(repository.listAuditLogs()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: 'case_created', actorAuthUserId: 'auth-user-1' }),
        expect.objectContaining({ action: 'asset_created', actorAuthUserId: 'auth-user-1' }),
        expect.objectContaining({ action: 'approval_proof_uploaded', actorAuthUserId: 'auth-user-1' }),
        expect.objectContaining({ action: 'source_file_uploaded', actorAuthUserId: 'auth-user-1' }),
        expect.objectContaining({ action: 'layers_updated', actorAuthUserId: 'auth-user-1' }),
        expect.objectContaining({ action: 'case_finalized', actorAuthUserId: 'auth-user-1' }),
      ]),
    )
    expect(repository.listAuditLogs().at(-1)?.detail).toEqual(
      expect.objectContaining({
        usedAssets: [
          expect.objectContaining({
            assetName: '经办人签名',
            assetVersionId: signature.body.asset.id,
            type: 'signature',
          }),
        ],
      }),
    )
  })

  it('recovers browser document navigation to protected Seal APIs through login', async () => {
    const app = await createTestApp(repository, { platformAuthMode: 'required' })

    const browserResponse = await request(app)
      .get('/api/bootstrap')
      .set('Accept', 'text/html,application/xhtml+xml')
      .expect(302)

    expect(browserResponse.headers.location).toBe('/trada/login?next=%2Ftrada%2Fseal%2F')

    await request(app)
      .get('/api/bootstrap')
      .set('Accept', 'application/json')
      .expect(401, { message: '请先登录 PassAuth' })
  })

  it('disables user-created cases when Seal runs in Feishu-only mode', async () => {
    const app = await createTestApp(repository, {
      allowManualCases: false,
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
    })

    await request(app)
      .post('/api/cases')
      .send({ title: '手工上传', sealReason: '不应允许' })
      .expect(403, { message: 'Seal 只接受飞书审批通过后自动推送的用印任务' })

    await request(app)
      .post('/api/pdf-preview')
      .expect(403, { message: 'Seal 已停用自定义上传' })

    await request(app)
      .post('/api/cases/arbitrary-case/source-file')
      .expect(403, { message: 'Seal 已停用自定义上传' })

    await request(app)
      .post('/api/cases/arbitrary-case/approval-proof')
      .expect(403, { message: 'Seal 已停用自定义上传' })

    const bootstrap = await request(app).get('/api/bootstrap').expect(200)
    expect(bootstrap.body.manualCaseCreationEnabled).toBe(false)
  })

  it('upgrades an existing low-resolution Feishu preview before returning it', async () => {
    const actor = { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' }
    repository.setSealRole(actor.authUserId, { actor, role: 'admin' })
    const store = createFeishuStore(join(runtimeDir, 'seal.sqlite'), repository)
    try {
      const folder = repository.createAssetFolder({ name: '万汇公司' }, actor)
      const stamp = await repository.createAsset({
        buffer: pngBytes,
        originalName: 'contract-stamp.png',
        mimeType: 'image/png',
        kind: 'stamp',
        name: '合同专用章',
        folderId: folder.id,
      }, actor)
      store.upsertIdentityLink({
        connectionId: 'tenant-a',
        feishuUserId: 'user-a',
        feishuUserName: '飞书经办人',
        authUserId: actor.authUserId,
      }, actor)
      const source = await PDFDocument.create()
      source.addPage([72, 72])
      const sourceBytes = Buffer.from(await source.save())
      const imported = await store.importApproval({
        connectionId: 'tenant-a',
        approvalCode: 'approval-seal',
        instanceCode: 'instance-existing-preview',
        applicantFeishuUserId: 'user-a',
        companyName: '万汇公司',
        companyFolderId: folder.id,
        title: '已有飞书待办',
        sealReason: '验证旧预览自动升级',
        allowedStampAssetIds: [stamp.assetId],
        attachments: [{ buffer: sourceBytes, originalName: '合同.pdf', mimeType: 'application/pdf' }],
        pdfConverter: async (buffer) => buffer,
        previewPdfRenderer: async (buffer) => buffer,
      })
      const previewPdfRenderer = vi.fn(createRasterPreviewPdfRenderer())
      const app = await createTestApp(repository, {
        allowManualCases: false,
        authOverride: actor,
        previewPdfRenderer,
      })
      const caseId = imported.cases[0].id

      const firstResponse = await request(app).get(`/api/cases/${caseId}/pdf`).expect(200)
      const upgradedPreview = await PDFDocument.load(Buffer.from(firstResponse.body))
      const imageWidths = upgradedPreview.context.enumerateIndirectObjects().flatMap(([, object]) => {
        if (!(object instanceof PDFRawStream)) return []
        if (object.dict.get(PDFName.of('Subtype'))?.toString() !== '/Image') return []
        return [Number(object.dict.get(PDFName.of('Width'))?.toString())]
      })
      expect(imageWidths).toContain(1654)

      await request(app).get(`/api/cases/${caseId}/pdf`).expect(200)
      expect(previewPdfRenderer).toHaveBeenCalledTimes(1)
    } finally {
      store.close()
    }
  })

  it('keeps Feishu batch paths private and requires the batch state machine for every imported attachment', async () => {
    const actor = { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' }
    repository.setSealRole(actor.authUserId, { actor, role: 'admin' })
    const store = createFeishuStore(join(runtimeDir, 'seal.sqlite'), repository)
    try {
      const folder = repository.createAssetFolder({ name: '批次公司' }, actor)
      const stamp = await repository.createAsset({ buffer: pngBytes, originalName: 'batch.png', mimeType: 'image/png', kind: 'stamp', name: '批次章', folderId: folder.id }, actor)
      store.upsertIdentityLink({ connectionId: 'tenant-batch', feishuUserId: 'batch-user', authUserId: actor.authUserId }, actor)
      const source = await PDFDocument.create()
      source.addPage([72, 72])
      const sourceBytes = Buffer.from(await source.save())
      const imported = await store.importApproval({
        connectionId: 'tenant-batch', approvalCode: 'approval-batch', instanceCode: 'instance-batch-api', applicantFeishuUserId: 'batch-user',
        companyName: '批次公司', companyFolderId: folder.id, title: '批次用印', sealReason: '接口回归', allowedStampAssetIds: [stamp.assetId],
        attachments: [{ buffer: sourceBytes, originalName: 'A.pdf', mimeType: 'application/pdf' }, { buffer: sourceBytes, originalName: 'B.pdf', mimeType: 'application/pdf' }],
        pdfConverter: async (buffer) => buffer, previewPdfRenderer: async (buffer) => buffer,
      })
      const pdfRenderer = vi.fn(renderSealedPdf)
      const app = await createTestApp(repository, { authOverride: actor, allowManualCases: false, pdfRenderer })
      const first = imported.cases[0]
      await request(app).post(`/api/cases/${first.id}/finalize`).send().expect(409, { message: '飞书审批任务必须通过批次工作台归档' })
      const workbench = await request(app).get(`/api/feishu/batches/${imported.batch.id}`).expect(200)
      expect(workbench.body.batch.attachments.map((item: { attachmentIndex: number }) => item.attachmentIndex)).toEqual([1, 2])
      expect(JSON.stringify(workbench.body)).not.toContain(runtimeDir)
      for (const invalidRevision of ['0', false, null]) {
        await request(app)
          .put(`/api/feishu/batches/${imported.batch.id}/items/${first.id}/completion`)
          .send({ expectedLayersRevision: invalidRevision })
          .expect(400, { message: '图层版本无效' })
      }
      for (const record of imported.cases) {
        const updated = repository.setLayers(record.id, [{ id: `stamp-${record.id}`, type: 'stamp', pageIndex: 0, assetVersionId: stamp.id, xRatio: 0.4, yRatio: 0.4, widthRatio: 0.2, heightRatio: 0.2, rotation: 0 }], actor, repository.getCase(record.id)?.layersRevision)
        await request(app).put(`/api/feishu/batches/${imported.batch.id}/items/${record.id}/completion`).send({ expectedLayersRevision: updated.layersRevision }).expect(200)
      }
      const finalized = await request(app).post(`/api/feishu/batches/${imported.batch.id}/finalize`).expect(200)
      expect(finalized.body.files).toHaveLength(2)
      expect(pdfRenderer).toHaveBeenCalledTimes(2)
      expect(pdfRenderer).toHaveBeenNthCalledWith(1, expect.objectContaining({ coordinateBox: 'media' }))
      expect(pdfRenderer).toHaveBeenNthCalledWith(2, expect.objectContaining({ coordinateBox: 'media' }))
      for (const file of finalized.body.files) await request(app).get(`/api/cases/${file.caseId}/sealed-pdf`).expect(200)
      const retry = await request(app).post(`/api/feishu/batches/${imported.batch.id}/finalize`).expect(200)
      expect(retry.body.files).toEqual(finalized.body.files)
    } finally {
      store.close()
    }
  })

  it('keeps legacy manual drafts read-only after the inbox-only workflow is enabled', async () => {
    const actor = { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' }
    const legacy = repository.createCase({ title: '历史草稿', sealReason: '过往用印记录' }, actor)
    const app = await createTestApp(repository, { allowManualCases: false, authOverride: actor })

    await request(app)
      .patch(`/api/cases/${legacy.id}`)
      .send({ title: '不应修改' })
      .expect(409, { message: '只能从收件箱开始待办用印任务' })
    await request(app)
      .put(`/api/cases/${legacy.id}/layers`)
      .send({ layers: [] })
      .expect(409, { message: '只能从收件箱开始待办用印任务' })
    await request(app)
      .post(`/api/cases/${legacy.id}/finalize`)
      .send()
      .expect(409, { message: '只能从收件箱开始待办用印任务' })
    await request(app)
      .delete(`/api/cases/${legacy.id}`)
      .expect(409, { message: '历史用印记录已转入归档，不能再从工作台修改或删除' })
    expect(repository.getCase(legacy.id)).not.toBeNull()
  })

  it('exposes Feishu mapping administration only through the Seal integration permission', async () => {
    repository.setSealRole('auth-user-1', {
      role: 'admin', actor: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
    })
    const store = createFeishuStore(join(runtimeDir, 'seal.sqlite'), repository)
    const connection = {
      id: 'tenant-a', name: '租户 A', appId: 'cli-test', appSecret: 'secret', verificationToken: 'token',
      approvalCode: 'approval-1', oauthRedirectUrl: 'https://seal.test/callback',
      fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files' },
      companyOptions: {}, stampOptions: {},
    } satisfies FeishuConnectionConfig
    const importer = new FeishuApprovalImporter(
      repository, store, [connection], { subscribeApproval: vi.fn() } as unknown as FeishuApiClient,
      async (buffer) => buffer, async (buffer) => buffer,
    )
    try {
      const adminApp = await createTestApp(repository, {
        authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
        feishuImporter: importer,
      })
      const configuration = await request(adminApp).get('/api/feishu/admin/configuration').expect(200)
      expect(configuration.body.connections).toEqual([expect.objectContaining({ id: 'tenant-a', approvalCode: 'approval-1' })])
      expect(configuration.body.connectionDraft).toBeNull()
      expect(configuration.body.profiles).toEqual([expect.objectContaining({ authUserId: 'auth-user-1' })])

      const savedDraft = await request(adminApp)
        .put('/api/feishu/admin/connection-draft')
        .send({
          id: 'tenant-draft', name: '未完成租户', appId: 'cli-draft', appSecret: 'draft-secret',
          verificationToken: 'draft-token', tenantKey: '', approvalCode: '', oauthRedirectUrl: '', enabled: true,
        })
        .expect(200)
      expect(savedDraft.body.draft).toEqual(expect.objectContaining({
        id: 'tenant-draft', appSecretConfigured: true, verificationTokenConfigured: true,
      }))
      expect(savedDraft.body.draft).not.toHaveProperty('appSecret')
      expect(savedDraft.body.draft).not.toHaveProperty('verificationToken')
      const configurationWithDraft = await request(adminApp).get('/api/feishu/admin/configuration').expect(200)
      expect(configurationWithDraft.body.connectionDraft).toEqual(expect.objectContaining({ id: 'tenant-draft' }))

      const createdConnection = await request(adminApp)
        .put('/api/feishu/admin/connections/tenant-b')
        .send({
          expectedUpdatedAt: '', name: '主体 B 飞书', appId: 'cli-b', appSecret: 'strong-secret-b',
          verificationToken: 'strong-token-b', tenantKey: 'tenant-b', approvalCode: 'approval-b',
          oauthRedirectUrl: 'https://seal.test/trada/seal/api/integrations/feishu/tenant-b/oauth/callback', enabled: true,
        })
        .expect(200)
      expect(createdConnection.body.connection).toEqual(expect.objectContaining({
        id: 'tenant-b', appSecretConfigured: true, verificationTokenConfigured: true,
      }))
      expect(createdConnection.body.connection).not.toHaveProperty('appSecret')

      repository.provisionPlatformUserProfile('auth-user-2', { username: 'other', displayName: 'Other' })
      repository.setPermissionOverrides('auth-user-2', {
        actor: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
        overrides: [{ key: 'page.feishu.manage', effect: 'allow' }],
      })
      const operatorApp = await createTestApp(repository, {
        authOverride: { authUserId: 'auth-user-2', username: 'other', displayName: 'Other' },
        feishuImporter: importer,
      })
      await request(operatorApp).get('/api/feishu/admin/configuration').expect(403)
      await request(operatorApp).put('/api/feishu/admin/connection-draft').send({ id: 'forbidden' }).expect(403)
    } finally {
      store.close()
    }
  })

  it('exposes and persists the current user binding choice per Feishu connection', async () => {
    const actor = { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' }
    const store = createFeishuStore(join(runtimeDir, 'seal.sqlite'), repository)
    const connection = {
      id: 'tenant-a', name: '主体 A 飞书', appId: 'cli-test', appSecret: 'secret', verificationToken: 'token',
      approvalCode: 'approval-1', oauthRedirectUrl: 'https://seal.test/callback',
      fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files' },
      companyOptions: {}, stampOptions: {},
    } satisfies FeishuConnectionConfig
    const importer = new FeishuApprovalImporter(
      repository, store, [connection], {} as FeishuApiClient,
      async (buffer) => buffer, async (buffer) => buffer,
    )
    const app = await createTestApp(repository, { authOverride: actor, feishuImporter: importer })
    try {
      const initial = await request(app).get('/api/bootstrap').expect(200)
      expect(initial.body.feishuBindings).toEqual([
        expect.objectContaining({ connectionId: 'tenant-a', connectionName: '主体 A 飞书', status: 'pending' }),
      ])

      const choice = await request(app).post('/api/feishu/connections/tenant-a/skip-binding').expect(200)
      expect(choice.body.binding).toEqual(expect.objectContaining({
        connectionId: 'tenant-a', connectionName: '主体 A 飞书', status: 'skipped',
      }))
      const skipped = await request(app).get('/api/bootstrap').expect(200)
      expect(skipped.body.feishuBindings).toEqual([
        expect.objectContaining({ connectionId: 'tenant-a', status: 'skipped' }),
      ])
    } finally {
      store.close()
    }
  })

  it.each(['bridge', 'off'] as const)(
    'fails closed when Seal is constructed with unsupported %s authentication',
    async (platformAuthMode) => {
      const verifyPlatformAccess = vi.fn(async () => ({
        accountId: 'auth-user-1',
        username: 'operator',
        moduleKey: 'seal' as const,
      }))
      const app = await createTestApp(repository, {
        platformAuthMode,
        platformSessionCookieName: 'passauth_test',
        verifyPlatformAccess,
      })

      await request(app)
        .get('/api/bootstrap')
        .set('Cookie', 'passauth_test=session-token')
        .expect(503, { message: 'Seal 仅支持 PassAuth required 模式' })
      expect(verifyPlatformAccess).not.toHaveBeenCalled()
    },
  )

  it('treats a PassAuth platform administrator as a Seal administrator', async () => {
    const app = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-user-1',
        username: 'operator',
        displayName: 'Operator',
        moduleKey: 'seal',
        isPlatformAdmin: true,
      }),
      listTransferUsers: async () => [
        {
          authUserId: 'auth-user-1',
          displayName: 'Operator',
          isPlatformAdmin: true,
        },
      ],
    })

    const response = await request(app)
      .get('/api/bootstrap')
      .set('Cookie', 'passauth_test=admin-session')
      .expect(200)

    expect(response.body.currentUser).toMatchObject({ role: 'admin', isPlatformAdmin: true })
    expect(response.body.currentUser.effectivePermissionKeys).toContain('asset.stamp.manage')
  })

  it('preserves PassAuth denials and maps verifier network and timeout failures to gateway statuses', async () => {
    const deniedApp = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => {
        throw Object.assign(new Error('denied'), { status: 403 })
      },
    })

    await request(deniedApp)
      .get('/api/bootstrap')
      .set('Cookie', 'passauth_test=session-token')
      .expect(403)

    const networkApp = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => {
        throw new Error('upstream unavailable')
      },
    })

    await request(networkApp)
      .get('/api/bootstrap')
      .set('Cookie', 'passauth_test=session-token')
      .expect(502)

    const timeoutApp = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => {
        throw Object.assign(new Error('timed out'), { name: 'TimeoutError' })
      },
    })

    await request(timeoutApp)
      .get('/api/bootstrap')
      .set('Cookie', 'passauth_test=session-token')
      .expect(504)
  })

  it('rejects placeholder draft title and reason before final archive', async () => {
    const pdf = await PDFDocument.create()
    pdf.addPage([595.28, 841.89])
    const pdfBytes = Buffer.from(await pdf.save())
    const app = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
      pdfConverter: async (input) => input,
      pdfRenderer: async () => Buffer.from('%PDF-1.4 sealed'),
    })
    const agent = request.agent(app)

    const created = await agent
      .post('/api/cases')
      .send({ title: '未填写用印标题', sealReason: '未填写用印事由' })
      .expect(201)

    await agent
      .post(`/api/cases/${created.body.case.id}/approval-proof`)
      .attach('file', Buffer.from('fake-png'), {
        contentType: 'image/png',
        filename: 'oa.png',
      })
      .expect(200)
    await agent
      .post(`/api/cases/${created.body.case.id}/source-file`)
      .attach('file', pdfBytes, {
        contentType: 'application/pdf',
        filename: 'contract.pdf',
      })
      .expect(200)
    await agent
      .put(`/api/cases/${created.body.case.id}/layers`)
      .send({
        expectedLayersRevision: repository.getCase(created.body.case.id)?.layersRevision,
        layers: [
          {
            id: 'layer-date',
            type: 'date',
            pageIndex: 0,
            text: '2026/06/23',
            xRatio: 0.66,
            yRatio: 0.78,
            widthRatio: 0.18,
            heightRatio: 0.04,
            rotation: 0,
          },
        ],
      })
      .expect(200)

    await agent.post(`/api/cases/${created.body.case.id}/finalize`).send().expect(400, {
      message: '请先填写用印标题与事由',
    })
  })

  it('accepts Word contracts by converting them to normalized PDF before preview', async () => {
    const pdf = await PDFDocument.create()
    pdf.addPage([595.28, 841.89])
    pdf.addPage([595.28, 841.89])
    const pdfBytes = Buffer.from(await pdf.save())
    const convertedNames: string[] = []
    const app = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
      pdfConverter: async (_input, fileName) => {
        convertedNames.push(fileName)
        return pdfBytes
      },
      pdfRenderer: async () => Buffer.from('%PDF-1.4 sealed'),
    })
    const agent = request.agent(app)

    const created = await agent
      .post('/api/cases')
      .send({ title: '合同用印：客户年度采购协议', sealReason: '合同用印：客户年度采购协议' })
      .expect(201)

    const uploaded = await agent
      .post(`/api/cases/${created.body.case.id}/source-file`)
      .attach('file', Buffer.from('fake-docx'), {
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        filename: '客户年度采购协议.docx',
      })
      .expect(200)

    expect(convertedNames).toEqual(['客户年度采购协议.docx'])
    expect(uploaded.body.case.sourceFileName).toBe('客户年度采购协议.docx')
    expect(uploaded.body.case.pageCount).toBe(2)

    await agent.get(`/api/cases/${created.body.case.id}/pdf`).expect('content-type', /application\/pdf/).expect(200)
  })

  it('previews uploaded contracts as PDF without creating a draft case', async () => {
    const pdf = await PDFDocument.create()
    pdf.addPage([595.28, 841.89])
    const pdfBytes = Buffer.from(await pdf.save())
    const convertedNames: string[] = []
    const app = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
      pdfConverter: async (_input, fileName) => {
        convertedNames.push(fileName)
        return pdfBytes
      },
    })
    const agent = request.agent(app)

    const preview = await agent
      .post('/api/pdf-preview')
      .attach('file', Buffer.from('fake-docx'), {
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        filename: '客户年度采购协议.docx',
      })
      .expect('content-type', /application\/pdf/)
      .expect(200)

    expect(Buffer.from(preview.body)).toEqual(pdfBytes)
    expect(convertedNames).toEqual(['客户年度采购协议.docx'])
    expect(repository.listCases()).toEqual([])
  })

  it('previews and stores a PNG contract through the manual multipart routes', async () => {
    const app = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
    })
    const agent = request.agent(app)

    const preview = await agent
      .post('/api/pdf-preview')
      .attach('file', pngBytes, { contentType: 'image/png', filename: '扫描合同.png' })
      .expect('content-type', /application\/pdf/)
      .expect(200)
    expect((await PDFDocument.load(Buffer.from(preview.body))).getPageCount()).toBe(1)
    expect(repository.listCases()).toEqual([])

    const created = await agent
      .post('/api/cases')
      .send({ title: '扫描合同用印', sealReason: '图片合同已审批' })
      .expect(201)
    const uploaded = await agent
      .post(`/api/cases/${created.body.case.id}/source-file`)
      .attach('file', pngBytes, { contentType: 'image/png', filename: '扫描合同.png' })
      .expect(200)

    expect(uploaded.body.case).toEqual(expect.objectContaining({ sourceFileName: '扫描合同.png', pageCount: 1 }))
    await expect(access(repository.getCase(created.body.case.id)!.sourceFilePath)).resolves.toBeUndefined()
    await expect(access(repository.getCase(created.body.case.id)!.normalizedPdfPath)).resolves.toBeUndefined()
  })

  it('updates draft case title and reason before archive', async () => {
    const app = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
    })
    const agent = request.agent(app)

    const created = await agent
      .post('/api/cases')
      .send({ title: '旧合同标题', sealReason: '旧合同标题' })
      .expect(201)

    const updated = await agent
      .patch(`/api/cases/${created.body.case.id}`)
      .send({ title: '客户年度采购协议', sealReason: '客户年度采购协议\n审批完成后盖章' })
      .expect(200)

    expect(updated.body.case.title).toBe('客户年度采购协议')
    expect(updated.body.case.sealReason).toBe('客户年度采购协议\n审批完成后盖章')
    expect(repository.listAuditLogs()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: 'case_info_updated', actorAuthUserId: 'auth-user-1' }),
      ]),
    )

    await agent
      .patch(`/api/cases/${created.body.case.id}`)
      .send({ title: '', sealReason: '' })
      .expect(400, { message: '用印标题不能为空' })
  })

  it('clears uploaded OA proof and contract files so operators can re-upload', async () => {
    const pdf = await PDFDocument.create()
    pdf.addPage([595.28, 841.89])
    const pdfBytes = Buffer.from(await pdf.save())
    const app = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
      pdfConverter: async (input) => input,
      pdfRenderer: async () => Buffer.from('%PDF-1.4 sealed'),
    })
    const agent = request.agent(app)

    const created = await agent
      .post('/api/cases')
      .send({ title: '客户采购合同', sealReason: '客户合同审批完成后盖章' })
      .expect(201)
    const caseId = created.body.case.id

    await agent
      .post(`/api/cases/${caseId}/approval-proof`)
      .attach('file', Buffer.from('fake-png'), {
        contentType: 'image/png',
        filename: 'oa.png',
      })
      .expect(200)

    await agent
      .post(`/api/cases/${caseId}/source-file`)
      .attach('file', pdfBytes, {
        contentType: 'application/pdf',
        filename: 'contract.pdf',
      })
      .expect(200)

    await agent
      .put(`/api/cases/${caseId}/layers`)
      .send({
        expectedLayersRevision: repository.getCase(caseId)?.layersRevision,
        layers: [
          {
            id: 'layer-date',
            type: 'date',
            pageIndex: 0,
            text: '2026/06/18',
            xRatio: 0.66,
            yRatio: 0.78,
            widthRatio: 0.18,
            heightRatio: 0.04,
            rotation: 0,
          },
        ],
      })
      .expect(200)

    const withoutSource = await agent.delete(`/api/cases/${caseId}/source-file`).expect(200)
    expect(withoutSource.body.case.sourceFileName).toBe('')
    expect(withoutSource.body.case.pageCount).toBe(0)
    expect(withoutSource.body.case.layers).toEqual([])
    await agent.get(`/api/cases/${caseId}/pdf`).expect(404)

    const withoutProof = await agent.delete(`/api/cases/${caseId}/approval-proof`).expect(200)
    expect(withoutProof.body.case.approvalProofFileName).toBe('')
    expect(withoutProof.body.case.status).toBe('draft')
    await agent.get(`/api/cases/${caseId}/approval-proof`).expect(404)

    expect(repository.listAuditLogs()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: 'approval_proof_cleared', actorAuthUserId: 'auth-user-1' }),
        expect.objectContaining({ action: 'source_file_cleared', actorAuthUserId: 'auth-user-1' }),
      ]),
    )
  })

  it('denies non-owner Seal users from draft writes and private asset routes', async () => {
    repository.provisionPlatformUserProfile('auth-user-2', {
      username: 'other',
      displayName: 'Other',
    })
    const pdf = await PDFDocument.create()
    pdf.addPage([595.28, 841.89])
    const pdfBytes = Buffer.from(await pdf.save())
    const ownerApp = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
      pdfConverter: async (input) => input,
      pdfRenderer: async () => Buffer.from('%PDF-1.4 sealed'),
    })
    const owner = request.agent(ownerApp)
    const otherApp = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-2', username: 'other', displayName: 'Other' },
      pdfConverter: async (input) => input,
      pdfRenderer: async () => Buffer.from('%PDF-1.4 sealed'),
    })
    const other = request.agent(otherApp)

    const created = await owner
      .post('/api/cases')
      .send({ title: '客户采购合同', sealReason: '客户合同审批完成后盖章' })
      .expect(201)
    const caseId = created.body.case.id
    const sourceOnly = await owner
      .post('/api/cases')
      .send({ title: '只测越权上传', sealReason: '未授权用户不能写文件' })
      .expect(201)
    const signature = await owner
      .post('/api/assets')
      .field('kind', 'signature')
      .field('name', '经办人签名')
      .attach('file', pngBytes, {
        contentType: 'image/png',
        filename: 'signature.png',
      })
      .expect(201)

    await owner
      .post(`/api/cases/${caseId}/approval-proof`)
      .attach('file', Buffer.from('fake-png'), {
        contentType: 'image/png',
        filename: 'oa.png',
      })
      .expect(200)
    await owner
      .post(`/api/cases/${caseId}/source-file`)
      .attach('file', pdfBytes, {
        contentType: 'application/pdf',
        filename: 'contract.pdf',
      })
      .expect(200)

    const listed = await other.get('/api/cases').expect(200)
    expect(listed.body.cases).toEqual([])
    const searched = await other.get('/api/cases').query({ query: '客户采购合同' }).expect(200)
    expect(searched.body.cases).toEqual([])
    const bootstrap = await other.get('/api/bootstrap').expect(200)
    expect(bootstrap.body.cases).toEqual([])

    await other
      .patch(`/api/cases/${caseId}`)
      .send({ title: '越权改名', sealReason: '越权改名' })
      .expect(403, { message: '无权访问该用印记录' })
    await other
      .post(`/api/cases/${caseId}/approval-proof`)
      .attach('file', Buffer.from('other-png'), {
        contentType: 'image/png',
        filename: 'other-oa.png',
      })
      .expect(403, { message: '无权访问该用印记录' })
    await other
      .post(`/api/cases/${sourceOnly.body.case.id}/source-file`)
      .attach('file', pdfBytes, {
        contentType: 'application/pdf',
        filename: 'other-contract.pdf',
      })
      .expect(403, { message: '无权访问该用印记录' })
    expect(repository.getCase(sourceOnly.body.case.id)?.normalizedPdfPath).toBe('')
    await expect(access(join(runtimeDir, 'files', 'normalized', `${sourceOnly.body.case.id}.pdf`))).rejects.toThrow()

    await other
      .put(`/api/cases/${caseId}/layers`)
      .send({
        expectedLayersRevision: repository.getCase(caseId)?.layersRevision,
        layers: [
          {
            id: 'other-layer',
            type: 'signature',
            assetId: signature.body.asset.assetId,
            assetName: signature.body.asset.name,
            assetVersionId: signature.body.asset.id,
            pageIndex: 0,
            xRatio: 0.66,
            yRatio: 0.78,
            widthRatio: 0.18,
            heightRatio: 0.04,
            rotation: 0,
          },
        ],
      })
      .expect(403, { message: '无权访问该用印记录' })
    await other.post(`/api/cases/${caseId}/finalize`).send().expect(403, { message: '无权访问该用印记录' })
    await other.get(`/api/cases/${caseId}/approval-proof`).expect(403, { message: '无权访问该用印记录' })
    await other.get(`/api/cases/${caseId}/pdf`).expect(403, { message: '无权访问该用印记录' })
    await other.delete(`/api/cases/${caseId}/approval-proof`).expect(403, { message: '无权访问该用印记录' })
    await other.delete(`/api/cases/${caseId}/source-file`).expect(403, { message: '无权访问该用印记录' })
    await other.delete(`/api/cases/${caseId}`).expect(403, { message: '无权访问该用印记录' })
    await other.get(`/api/assets/${signature.body.asset.id}/image`).expect(404, { message: '印章或签名不存在' })

    await owner
      .put(`/api/cases/${caseId}/layers`)
      .send({
        expectedLayersRevision: repository.getCase(caseId)?.layersRevision,
        layers: [
          {
            id: 'owner-layer',
            type: 'signature',
            assetId: signature.body.asset.assetId,
            assetName: signature.body.asset.name,
            assetVersionId: signature.body.asset.id,
            pageIndex: 0,
            xRatio: 0.66,
            yRatio: 0.78,
            widthRatio: 0.18,
            heightRatio: 0.04,
            rotation: 0,
          },
        ],
      })
      .expect(200)
    await owner.post(`/api/cases/${caseId}/finalize`).send().expect(200)
    await other.get(`/api/cases/${caseId}/sealed-pdf`).expect(403, { message: '无权访问该用印记录' })
  })

  it('allows a Seal-local admin to see cases owned by another user', async () => {
    repository.provisionPlatformUserProfile('auth-admin', {
      username: 'seal-admin',
      displayName: 'Seal Admin',
    })
    repository.setSealRole('auth-admin', {
      role: 'admin',
      actor: { authUserId: 'platform-admin', username: 'platform-admin', displayName: 'Platform Admin' },
    })

    const owner = request.agent(await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
    }))
    const admin = request.agent(await createTestApp(repository, {
      authOverride: { authUserId: 'auth-admin', username: 'seal-admin', displayName: 'Seal Admin' },
    }))

    const created = await owner
      .post('/api/cases')
      .send({ title: '历史用印记录', sealReason: '验证管理员全局查看' })
      .expect(201)

    const listed = await admin.get('/api/cases').expect(200)
    expect(listed.body.cases).toEqual([
      expect.objectContaining({ id: created.body.case.id, title: '历史用印记录' }),
    ])

    const bootstrap = await admin.get('/api/bootstrap').expect(200)
    expect(bootstrap.body.cases).toEqual([
      expect.objectContaining({ id: created.body.case.id, title: '历史用印记录' }),
    ])

    await admin
      .patch(`/api/cases/${created.body.case.id}`)
      .send({ title: '管理员越权改名', sealReason: '仍应拒绝跨用户写入' })
      .expect(403, { message: '无权访问该用印记录' })
    await admin
      .delete(`/api/cases/${created.body.case.id}`)
      .expect(403, { message: '无权访问该用印记录' })
  })

  it('lets each operator list and download only their own archived records', async () => {
    repository.provisionPlatformUserProfile('auth-user-2', {
      username: 'reader',
      displayName: 'Reader',
    })
    repository.provisionPlatformUserProfile('auth-admin', {
      username: 'seal-admin',
      displayName: 'Seal Admin',
    })
    repository.setSealRole('auth-admin', {
      role: 'admin',
      actor: { authUserId: 'platform-admin', username: 'platform-admin', displayName: 'Platform Admin' },
    })
    const pdf = await PDFDocument.create()
    pdf.addPage([595.28, 841.89])
    const pdfBytes = Buffer.from(await pdf.save())
    const owner = request.agent(await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
      pdfConverter: async (input) => input,
      pdfRenderer: async () => Buffer.from('%PDF-1.4 sealed'),
    }))
    const reader = request.agent(await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-2', username: 'reader', displayName: 'Reader' },
    }))
    const admin = request.agent(await createTestApp(repository, {
      authOverride: { authUserId: 'auth-admin', username: 'seal-admin', displayName: 'Seal Admin' },
    }))

    const archived = await owner
      .post('/api/cases')
      .send({ title: '已归档用印记录', sealReason: '公司正式用印台账' })
      .expect(201)
    const draft = await owner
      .post('/api/cases')
      .send({ title: '他人草稿', sealReason: '未归档不应全局可见' })
      .expect(201)

    await owner
      .post(`/api/cases/${archived.body.case.id}/approval-proof`)
      .attach('file', Buffer.from('fake-png'), { contentType: 'image/png', filename: 'oa.png' })
      .expect(200)
    await owner
      .post(`/api/cases/${archived.body.case.id}/source-file`)
      .attach('file', pdfBytes, { contentType: 'application/pdf', filename: 'contract.pdf' })
      .expect(200)
    await owner
      .put(`/api/cases/${archived.body.case.id}/layers`)
      .send({
        expectedLayersRevision: repository.getCase(archived.body.case.id)?.layersRevision,
        layers: [{
          id: 'archive-date',
          type: 'date',
          pageIndex: 0,
          text: '2026/07/14',
          xRatio: 0.66,
          yRatio: 0.78,
          widthRatio: 0.18,
          heightRatio: 0.04,
          rotation: 0,
        }],
      })
      .expect(200)
    await owner.post(`/api/cases/${archived.body.case.id}/finalize`).send().expect(200)

    const ownerListed = await owner.get('/api/cases').expect(200)
    expect(ownerListed.body.cases).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: archived.body.case.id, status: 'archived' }),
      expect.objectContaining({ id: draft.body.case.id, status: 'draft' }),
    ]))
    const ownerBootstrap = await owner.get('/api/bootstrap').expect(200)
    expect(ownerBootstrap.body.cases).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: archived.body.case.id, status: 'archived' }),
    ]))
    await owner
      .get(`/api/cases/${archived.body.case.id}/sealed-pdf`)
      .expect('content-disposition', /attachment/)
      .expect(200)

    const adminListed = await admin.get('/api/cases').expect(200)
    expect(adminListed.body.cases).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: archived.body.case.id, status: 'archived' }),
    ]))
    await admin
      .get(`/api/cases/${archived.body.case.id}/sealed-pdf`)
      .expect('content-disposition', /attachment/)
      .expect(200)

    const listed = await reader.get('/api/cases').expect(200)
    expect(listed.body.cases).toEqual([])
    const bootstrap = await reader.get('/api/bootstrap').expect(200)
    expect(bootstrap.body.cases).toEqual([])
    await reader.get(`/api/cases/${archived.body.case.id}/sealed-pdf`).expect(403, { message: '无权访问该用印记录' })

    await reader
      .patch(`/api/cases/${draft.body.case.id}`)
      .send({ title: '越权改名', sealReason: '不允许跨用户写入' })
      .expect(403, { message: '无权访问该用印记录' })
    await reader
      .delete(`/api/cases/${draft.body.case.id}`)
      .expect(403, { message: '无权访问该用印记录' })
  })

  it('rejects layer assets that are missing, mismatched, disabled, or outside the actor scope', async () => {
    repository.provisionPlatformUserProfile('auth-user-2', {
      username: 'other',
      displayName: 'Other',
    })
    const pdf = await PDFDocument.create()
    pdf.addPage([595.28, 841.89])
    const pdfBytes = Buffer.from(await pdf.save())
    const ownerApp = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
      pdfConverter: async (input) => input,
      pdfRenderer: async () => Buffer.from('%PDF-1.4 sealed'),
    })
    const owner = request.agent(ownerApp)
    const otherApp = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-2', username: 'other', displayName: 'Other' },
    })
    const other = request.agent(otherApp)

    const created = await owner
      .post('/api/cases')
      .send({ title: '资产校验合同', sealReason: '验证图层资产范围' })
      .expect(201)
    const caseId = created.body.case.id
    const ownerSignature = await owner
      .post('/api/assets')
      .field('kind', 'signature')
      .field('name', '经办人签名')
      .attach('file', pngBytes, {
        contentType: 'image/png',
        filename: 'signature.png',
      })
      .expect(201)
    const otherSignature = await other
      .post('/api/assets')
      .field('kind', 'signature')
      .field('name', '其他人签名')
      .attach('file', pngBytes, {
        contentType: 'image/png',
        filename: 'other-signature.png',
      })
      .expect(201)

    await owner
      .put(`/api/cases/${caseId}/layers`)
      .send({
        expectedLayersRevision: repository.getCase(caseId)?.layersRevision,
        layers: [
          {
            id: 'missing-layer',
            type: 'signature',
            assetId: 'asset-any',
            assetName: '任意签名',
            assetVersionId: 'asset-version-missing',
            pageIndex: 0,
            xRatio: 0.66,
            yRatio: 0.78,
            widthRatio: 0.18,
            heightRatio: 0.04,
            rotation: 0,
          },
        ],
      })
      .expect(400, { message: '图层引用的印章或签名不存在' })
    await owner
      .put(`/api/cases/${caseId}/layers`)
      .send({
        expectedLayersRevision: repository.getCase(caseId)?.layersRevision,
        layers: [
          {
            id: 'other-signature-layer',
            type: 'signature',
            assetId: otherSignature.body.asset.assetId,
            assetName: otherSignature.body.asset.name,
            assetVersionId: otherSignature.body.asset.id,
            pageIndex: 0,
            xRatio: 0.66,
            yRatio: 0.78,
            widthRatio: 0.18,
            heightRatio: 0.04,
            rotation: 0,
          },
        ],
      })
      .expect(403, { message: '无权使用其他用户的签名' })
    await owner
      .put(`/api/cases/${caseId}/layers`)
      .send({
        expectedLayersRevision: repository.getCase(caseId)?.layersRevision,
        layers: [
          {
            id: 'mismatched-layer',
            type: 'stamp',
            assetId: ownerSignature.body.asset.assetId,
            assetName: ownerSignature.body.asset.name,
            assetVersionId: ownerSignature.body.asset.id,
            pageIndex: 0,
            xRatio: 0.66,
            yRatio: 0.78,
            widthRatio: 0.18,
            heightRatio: 0.04,
            rotation: 0,
          },
        ],
      })
      .expect(400, { message: '图层类型与素材类型不匹配' })

    await owner
      .put(`/api/cases/${caseId}/layers`)
      .send({
        expectedLayersRevision: repository.getCase(caseId)?.layersRevision,
        layers: [
          {
            id: 'owner-layer',
            type: 'signature',
            assetId: ownerSignature.body.asset.assetId,
            assetName: '伪造展示名',
            assetVersionId: ownerSignature.body.asset.id,
            pageIndex: 0,
            xRatio: 0.66,
            yRatio: 0.78,
            widthRatio: 0.18,
            heightRatio: 0.04,
            rotation: 0,
          },
        ],
      })
      .expect(200)
    expect(repository.getCase(caseId)?.layers[0]).toEqual(expect.objectContaining({ assetName: '经办人签名' }))

    await owner
      .post(`/api/cases/${caseId}/approval-proof`)
      .attach('file', Buffer.from('fake-png'), {
        contentType: 'image/png',
        filename: 'oa.png',
      })
      .expect(200)
    await owner
      .post(`/api/cases/${caseId}/source-file`)
      .attach('file', pdfBytes, {
        contentType: 'application/pdf',
        filename: 'contract.pdf',
      })
      .expect(200)
    await owner.patch(`/api/assets/${ownerSignature.body.asset.id}`).send({ enabled: false }).expect(200)
    await owner.post(`/api/cases/${caseId}/finalize`).send().expect(400, {
      message: '图层引用的印章或签名已停用',
    })
  })

  it('lets admins organize public stamps into folders and permanently delete a stamp', async () => {
    repository.setPermissionOverrides('auth-user-1', {
      actor: { authUserId: 'auth-admin' },
      overrides: [
        { key: 'asset.folder.manage', effect: 'allow' },
        { key: 'asset.stamp.manage', effect: 'allow' },
      ],
    })
    const nonAdminApp = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
    })
    await request(nonAdminApp)
      .post('/api/asset-folders')
      .send({ name: '普通用户公司' })
      .expect(403, { message: '仅 Seal 管理员可操作此功能' })
    await request(nonAdminApp)
      .patch('/api/asset-folders/folder-any')
      .send({ name: '普通用户改名' })
      .expect(403, { message: '仅 Seal 管理员可操作此功能' })
    await request(nonAdminApp)
      .post('/api/assets')
      .field('kind', 'stamp')
      .field('name', '普通用户印章')
      .attach('file', pngBytes, {
        contentType: 'image/png',
        filename: 'stamp.png',
      })
      .expect(403, { message: '仅 Seal 管理员可操作此功能' })

    repository.provisionPlatformUserProfile('auth-admin', {
      username: 'admin',
      displayName: 'Admin',
    })
    repository.setSealRole('auth-admin', {
      role: 'admin',
      actor: { authUserId: 'test-admin', username: 'test-admin', displayName: 'Test Admin' },
    })
    const adminApp = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-admin', username: 'admin', displayName: 'Admin' },
    })
    const agent = request.agent(adminApp)
    const folder = await agent.post('/api/asset-folders').send({ name: '万汇公司' }).expect(201)
    expect(folder.body.folder).toEqual(expect.objectContaining({ name: '万汇公司' }))
    const targetFolder = await agent.post('/api/asset-folders').send({ name: '亚太公司' }).expect(201)
    expect(targetFolder.body.folder).toEqual(expect.objectContaining({ name: '亚太公司' }))
    const renamedFolder = await agent
      .patch(`/api/asset-folders/${targetFolder.body.folder.id}`)
      .send({ name: '亚太合同归档' })
      .expect(200)
    expect(renamedFolder.body.folder).toEqual(expect.objectContaining({ id: targetFolder.body.folder.id, name: '亚太合同归档' }))
    await agent.patch(`/api/asset-folders/${targetFolder.body.folder.id}`).send({ name: '万汇公司' }).expect(409, { message: '文件夹名称已存在' })

    const created = await agent
      .post('/api/assets')
      .field('kind', 'stamp')
      .field('name', '合同专用章')
      .field('folderId', folder.body.folder.id)
      .attach('file', pngBytes, {
        contentType: 'image/png',
        filename: 'stamp.png',
      })
      .expect(201)
    const assetId = created.body.asset.id
    expect(created.body.asset.folderId).toBe(folder.body.folder.id)
    await request(nonAdminApp)
      .post(`/api/assets/${assetId}/image-settings`)
      .send({ defaultRotation: 15 })
      .expect(403, { message: '仅 Seal 管理员可操作此功能' })

    const renamed = await agent
      .patch(`/api/assets/${assetId}`)
      .send({ name: '合同专用章 A' })
      .expect(200)
    expect(renamed.body.asset.name).toBe('合同专用章 A')
    expect(renamed.body.asset.enabled).toBe(true)
    expect(renamed.body.asset.folderId).toBe(folder.body.folder.id)

    const moved = await agent
      .patch(`/api/assets/${assetId}`)
      .send({ folderId: targetFolder.body.folder.id, name: '合同专用章 A' })
      .expect(200)
    expect(moved.body.asset.name).toBe('合同专用章 A')
    expect(moved.body.asset.folderId).toBe(targetFolder.body.folder.id)

    const replacement = await agent
      .post(`/api/assets/${assetId}/replacement`)
      .attach('file', pngBytes, {
        contentType: 'image/png',
        filename: 'replacement.png',
      })
      .expect(200)

    expect(replacement.body.asset.id).not.toBe(assetId)
    expect(replacement.body.asset.assetId).toBe(created.body.asset.assetId)
    expect(replacement.body.asset.enabled).toBe(true)
    expect(replacement.body.asset.name).toBe('合同专用章 A')
    expect(replacement.body.asset.folderId).toBe(targetFolder.body.folder.id)
    expect(replacement.body.asset.defaultRotation).toBe(0)
    expect(repository.listAssetVersions([assetId])[0]).toEqual(expect.objectContaining({ enabled: false, name: '合同专用章 A' }))

    const deleted = await agent.delete(`/api/assets/${replacement.body.asset.id}`).expect(200)
    expect(deleted.body).toEqual({
      deletedAssetId: created.body.asset.assetId,
      deletedVersionIds: expect.arrayContaining([assetId, replacement.body.asset.id]),
    })
    expect(repository.listAssetVersions([assetId, replacement.body.asset.id])).toEqual([])
    expect(repository.listAssets({ authUserId: 'auth-admin', username: 'admin', displayName: 'Admin', isPlatformAdmin: true })).toEqual([])
    expect(repository.listAuditLogs()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: 'asset_folder_created', actorAuthUserId: 'auth-admin' }),
        expect.objectContaining({ action: 'asset_folder_updated', actorAuthUserId: 'auth-admin' }),
        expect.objectContaining({ action: 'asset_updated', actorAuthUserId: 'auth-admin' }),
        expect.objectContaining({ action: 'asset_image_replaced', actorAuthUserId: 'auth-admin' }),
        expect.objectContaining({ action: 'asset_permanently_deleted', actorAuthUserId: 'auth-admin' }),
      ]),
    )
  })
})
