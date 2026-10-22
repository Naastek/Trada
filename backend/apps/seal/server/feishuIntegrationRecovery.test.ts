import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import request from 'supertest'
import { createPdfConverter } from './documentConverter.js'
import { createFeishuStore } from './feishuStore.js'
import { describe, expect, it, vi } from 'vitest'
import { FeishuApprovalImporter } from './feishuIntegration.js'
import type { FeishuApiClient, FeishuConnectionConfig } from './feishuIntegration.js'
import type { SealActor, Repository } from './repository.js'
import type { FeishuStore } from './feishuStore.js'
import { pngBytes, registerFeishuImporterFixture } from '../tests/fixtures/feishuIntegrationTestFixture.js'

describe('Feishu approval importer', () => {

  let repository: Repository
  let store: FeishuStore
  let admin: SealActor
  let runtimeDir = ''
  const { createTestApp, retryFixture, legacyStampVerificationFixture } = registerFeishuImporterFixture({
    onReady: (state) => {
      repository = state.repository
      store = state.store
      admin = state.admin
      runtimeDir = state.runtimeDir
    },
    currentState: () => ({ repository, store }),
  })

  it('verifies historical multistamp proof through HTTP without downloading, reimporting or changing task data', async () => {
    const { importer, owner, cases, api, stamp, companyStamp, batch } = await legacyStampVerificationFixture()
    repository.provisionPlatformUserProfile('stranger', { username: 'stranger', displayName: 'Stranger' })
    const outsider = await createTestApp(repository, { feishuImporter: importer, authOverride: { authUserId: 'stranger', username: 'stranger', displayName: 'Stranger' } })
    const app = await createTestApp(repository, { feishuImporter: importer, authOverride: owner })
    await request(outsider).post(`/api/cases/${cases[0]!.id}/verify-stamp-requirements`).expect(403)
    const downloads = api.downloadAttachment.mock.calls.length
    const sourceReads = api.getApprovalInstance.mock.calls.length
    const response = await request(app).post(`/api/cases/${cases[0]!.id}/verify-stamp-requirements`).send({ ownerAuthUserId: 'stranger' }).expect(200)
    expect(response.body.cases).toHaveLength(2)
    expect(response.body.case.requiredStampAssetIds).toEqual([stamp.assetId, companyStamp.assetId])
    expect(api.getApprovalInstance).toHaveBeenCalledTimes(sourceReads + 1)
    expect(api.downloadAttachment).toHaveBeenCalledTimes(downloads)
    for (const before of cases) {
      const after = repository.getCase(before.id)!
      expect(after).toEqual({ ...before, summaryJson: { ...before.summaryJson, feishuStampApproval: response.body.case.summaryJson.feishuStampApproval }, requiredStampAssetIds: [stamp.assetId, companyStamp.assetId], stampRequirementStatus: 'verified' })
    }
    const saved = repository.setLayers(cases[0]!.id, [{ id: 'one', type: 'stamp', assetVersionId: stamp.id, pageIndex: 0, xRatio: 0.2, yRatio: 0.2, widthRatio: 0.2, heightRatio: 0.2, rotation: 0 }], owner, cases[0]!.layersRevision)
    expect(() => repository.completeFeishuBatchItem(batch.id, saved.id, saved.layersRevision, owner)).toThrow('盖齐')
    expect(repository.listAuditLogs().filter((item) => item.action === 'feishu_stamp_requirements_verified')).toHaveLength(2)
  })

  it.each(['allowed-set', 'company', 'source-status', 'source-applicant', 'original-radio', 'duplicate-mapping', 'binding-race', 'mapping-race'])(
    'leaves historical tasks unchanged when stamp verification finds %s', async (change) => {
      const { importer, owner, cases, instance, connection, api, stamp, definition } = await legacyStampVerificationFixture()
      if (change === 'allowed-set') instance.form = JSON.stringify([{ id: 'company', value: 'company' }, { id: 'stamps', type: 'checkboxV2', value: ['contract'] }])
      if (change === 'company') connection.companyOptions.company!.companyName = 'Another company'
      if (change === 'source-status') instance.status = 'REJECTED'
      if (change === 'source-applicant') instance.user_id = 'another-applicant'
      if (change === 'original-radio') instance.form = instance.form.replace('checkboxV2', 'radioV2')
      if (change === 'duplicate-mapping') connection.stampMappings!.company!.company!.assetId = stamp.assetId
      if (change === 'binding-race' || change === 'mapping-race') api.getApprovalDefinitionOptions.mockImplementationOnce(async () => {
        if (change === 'binding-race') {
          repository.provisionPlatformUserProfile('new-owner', { username: 'new-owner', displayName: 'New owner' })
          store.deleteIdentityLink(store.listIdentityLinks(admin).find((item) => item.feishuUserId === 'u-retry')!.id, admin)
          store.upsertIdentityLink({ connectionId: connection.id, feishuUserId: 'u-retry', authUserId: 'new-owner' }, admin)
        } else {
          connection.stampMappings!.company!.company!.assetId = stamp.assetId
        }
        return definition
      })
      const downloads = api.downloadAttachment.mock.calls.length
      await expect(importer.verifyStampRequirements(cases[0]!.id, owner)).rejects.toThrow()
      expect(cases.map((record) => repository.getCase(record.id))).toEqual(cases)
      expect(api.downloadAttachment).toHaveBeenCalledTimes(downloads)
      expect(repository.listAuditLogs().filter((item) => item.action === 'feishu_stamp_requirements_verified')).toEqual([])
    },
  )

  it('repairs pending historical attachments while preserving an already archived attachment', async () => {
    const { importer, owner, cases } = await legacyStampVerificationFixture()
    const db = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    db.prepare("update seal_cases set status = 'archived' where id = ?").run(cases[1]!.id)
    db.close()
    const archived = repository.getCase(cases[1]!.id)
    const result = await importer.verifyStampRequirements(cases[0]!.id, owner)
    expect(result.case.stampRequirementStatus).toBe('verified')
    expect(repository.getCase(cases[1]!.id)).toEqual(archived)
  })

  it('recovers a later-bound failure through the authorized route once, retaining imported and closed history', async () => {
    const fixture = await retryFixture()
    const { owner, importer, failure, api } = fixture
    repository.provisionPlatformUserProfile('other', { username: 'other', displayName: 'Other' })
    const other = await createTestApp(repository, { feishuImporter: importer, authOverride: { authUserId: 'other', username: 'other', displayName: 'Other' } })
    const app = await createTestApp(repository, { feishuImporter: importer, authOverride: owner })
    await request(other).post(`/api/feishu/import-failures/${failure.id}/retry`).send({ expectedUpdatedAt: failure.updatedAt, ownerAuthUserId: owner.authUserId }).expect(404)
    await request(app).post(`/api/feishu/import-failures/${failure.id}/retry`).send({}).expect(400)
    store.acknowledgeImportFailure(failure.id, owner)
    expect((await request(app).get('/api/feishu/import-failures').expect(200)).body.failures).toEqual([])
    expect((await request(app).get('/api/feishu/import-failures?includeAcknowledged=true').expect(200)).body.failures).toHaveLength(1)
    expect((await request(other).get('/api/feishu/import-failures?includeAcknowledged=true').expect(200)).body.failures).toEqual([])
    const [first, second] = await Promise.all([1, 2].map(() => request(app).post(`/api/feishu/import-failures/${failure.id}/retry`).send({ expectedUpdatedAt: failure.updatedAt })))
    expect([200, 202]).toContain(first.status)
    expect([200, 202]).toContain(second.status)
    await vi.waitFor(() => expect(repository.listCases({}, owner)).toHaveLength(1))
    expect(api.getApprovalInstance).toHaveBeenCalledTimes(2)
    expect(api.downloadAttachment).toHaveBeenCalledTimes(1)
    const record = repository.listCases({}, owner)[0]!
    repository.closeInboxCase(record.id, owner, 'Synthetic close')
    const result = await request(app).post(`/api/feishu/import-failures/${failure.id}/retry`).send({ expectedUpdatedAt: failure.updatedAt }).expect(200)
    expect(result.body.status).toBe('complete')
    expect(repository.getCase(record.id)?.status).toBe('closed')
    expect(repository.listAuditLogs().filter((audit) => audit.action === 'feishu_import_retry_requested')).toHaveLength(1)
  })

  it.each(['not-approved', 'wrong-definition', 'missing-definition', 'changed-applicant', 'missing-applicant', 'missing-mapping', 'disabled-stamp', 'changed-current-definition'])(
    'revalidates %s on an explicit retry before creating cases', async (change) => {
      const { importer, failure, owner, instance, connection, stamp, api } = await retryFixture()
      if (change === 'not-approved') instance.status = 'REJECTED'
      if (change === 'wrong-definition') instance.approval_code = 'another-approval'
      if (change === 'missing-definition') instance.approval_code = ''
      if (change === 'changed-applicant') instance.user_id = 'another-user'
      if (change === 'missing-applicant') instance.user_id = ''
      if (change === 'missing-mapping') delete connection.stampMappings!.company!.contract
      if (change === 'disabled-stamp') repository.setAssetEnabled(stamp.id, false, admin)
      if (change === 'changed-current-definition') {
        store.saveConnectionConfig({ ...connection, approvalCode: 'new-definition', expectedUpdatedAt: '', enabled: true }, admin)
      }
      const queued = store.retryImportFailure(failure.id, failure.updatedAt, owner)
      await expect(importer.processQueuedEvent(queued)).rejects.toThrow()
      expect(repository.listCases({}, owner)).toEqual([])
      if (change !== 'disabled-stamp') expect(api.downloadAttachment).not.toHaveBeenCalled()
    },
  )

  it('imports using corrected current mapping after a terminal mapping failure', async () => {
    const { importer, failure, owner, connection, stamp } = await retryFixture()
    const mappings = connection.stampMappings!
    connection.stampMappings = {}
    const first = store.retryImportFailure(failure.id, failure.updatedAt, owner)
    await expect(importer.processQueuedEvent(first)).rejects.toThrow('尚未完整配置映射')
    store.markEventResult(first.id, new Error('mapping failure'), { retryable: false })
    store.saveConnectionMapping({ connectionId: connection.id, expectedUpdatedAt: '', fields: connection.fields, companyOptions: connection.companyOptions, stampMappings: mappings }, admin)
    const currentFailure = store.listTerminalImportFailures(owner)[0]!
    const result = await importer.processQueuedEvent(store.retryImportFailure(currentFailure.id, currentFailure.updatedAt, owner))
    expect(result?.cases[0]?.allowedStampAssetIds).toEqual([stamp.assetId])
  })

  it('keeps legacy acknowledged unsupported-format failures hidden unless history is requested', () => {
    const owner = { authUserId: 'operator-1', username: 'operator', displayName: 'Owner' }
    store.upsertIdentityLink({ connectionId: 'tenant-a', feishuUserId: 'legacy-user', authUserId: owner.authUserId }, admin)
    const event = store.queueEvent({ connectionId: 'tenant-a', approvalCode: 'approval', instanceCode: 'legacy-failure', applicantFeishuUserId: 'legacy-user' })
    store.claimEvent(event.id)
    store.markEventResult(event.id, new Error('合同文件仅支持 PDF、Word 文档'))
    store.acknowledgeImportFailure(event.id, owner)
    expect(store.listTerminalImportFailures(owner)).toEqual([])
    expect(store.listTerminalImportFailures(owner, { includeAcknowledged: true })[0]?.canRetry).toBe(true)
  })

  it.each(['binding', 'mapping', 'connection', 'asset'])(
    'rejects %s changes while conversion is in flight', async (change) => {
      const { importer, failure, owner, connection, stamp, converter } = await retryFixture()
      converter.mockImplementationOnce(async (buffer) => {
        if (change === 'binding') {
          repository.provisionPlatformUserProfile('new-owner', { username: 'new-owner', displayName: 'New owner' })
          const link = store.listIdentityLinks(admin).find((item) => item.feishuUserId === 'u-retry')!
          store.deleteIdentityLink(link.id, admin)
          store.upsertIdentityLink({ connectionId: connection.id, feishuUserId: 'u-retry', authUserId: 'new-owner' }, admin)
        }
        if (change === 'mapping') store.saveConnectionMapping({ connectionId: connection.id, expectedUpdatedAt: '', fields: connection.fields, companyOptions: connection.companyOptions, stampMappings: {} }, admin)
        if (change === 'connection') store.saveConnectionConfig({ ...connection, approvalCode: 'changed', expectedUpdatedAt: '', enabled: true }, admin)
        if (change === 'asset') repository.setAssetEnabled(stamp.id, false, admin)
        return buffer
      })
      await expect(importer.processQueuedEvent(store.retryImportFailure(failure.id, failure.updatedAt, owner))).rejects.toThrow()
      expect(repository.listCases({}, admin)).toEqual([])
    },
  )

  it('explicitly retries terminal failures once per version and preserves the failed attempt audit', () => {
    const owner = { authUserId: 'operator-1', username: 'operator', displayName: '经办人' }
    store.upsertIdentityLink({ connectionId: 'tenant-a', feishuUserId: 'u-1', authUserId: owner.authUserId }, admin)
    const event = store.queueEvent({ connectionId: 'tenant-a', approvalCode: 'approval-1', instanceCode: 'manual-retry', applicantFeishuUserId: 'u-1' })
    store.claimEvent(event.id)
    store.markEventResult(event.id, new Error('missing contract stamp mapping'), { retryable: false })
    const failure = store.listTerminalImportFailures(owner)[0]!
    expect(failure.canRetry).toBe(true)
    store.acknowledgeImportFailure(failure.id, owner)
    expect(store.listTerminalImportFailures(owner)).toEqual([])
    expect(store.listTerminalImportFailures(owner, { includeAcknowledged: true })).toHaveLength(1)
    expect(store.listTerminalImportFailures({ authUserId: 'other', username: 'other', displayName: 'other' }, { includeAcknowledged: true })).toEqual([])
    expect(() => store.retryImportFailure(event.id, failure.updatedAt, { authUserId: 'other', username: 'other', displayName: 'other' })).toThrow()
    const queued = store.retryImportFailure(event.id, failure.updatedAt, owner)
    expect(queued.status).toBe('pending')
    expect(queued.attempts).toBe(0)
    expect(store.retryImportFailure(event.id, failure.updatedAt, owner)).toEqual(queued)
    expect(store.claimEvent(event.id)).toBe(true)
    store.markEventResult(event.id, new Error('still missing'), { retryable: false })
    expect(store.retryImportFailure(event.id, failure.updatedAt, owner).status).toBe('terminal')
    expect(store.listTerminalImportFailures(owner)).toHaveLength(1)
    store.acknowledgeImportFailure(failure.id, owner)
    expect(store.listTerminalImportFailures(owner)).toEqual([])
    const db = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    const audit = db.prepare("select detail_json from seal_audit_logs where action = 'feishu_import_retry_requested'").all() as Array<{ detail_json: string }>
    expect(audit).toHaveLength(1)
    expect(JSON.parse(audit[0]!.detail_json)).toMatchObject({ eventId: event.id, previousAttempts: 1, previousError: 'missing contract stamp mapping' })
    db.close()
  })

  it('keeps retry concurrency tokens monotonic when the clock does not advance', () => {
    const owner = { authUserId: 'operator-1', username: 'operator', displayName: 'Owner' }
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-08T12:00:00.000Z'))
    try {
      store.upsertIdentityLink({ connectionId: 'tenant-a', feishuUserId: 'fixed-clock', authUserId: owner.authUserId }, admin)
      const event = store.queueEvent({ connectionId: 'tenant-a', approvalCode: 'approval', instanceCode: 'fixed-clock', applicantFeishuUserId: 'fixed-clock' })
      store.claimEvent(event.id)
      store.markEventResult(event.id, new Error('initial'), { retryable: false })
      const failure = store.listTerminalImportFailures(owner)[0]!
      store.acknowledgeImportFailure(failure.id, owner)
      store.retryImportFailure(failure.id, failure.updatedAt, owner)
      store.claimEvent(event.id)
      store.markEventResult(event.id, new Error('second'), { retryable: false })
      const stale = store.retryImportFailure(failure.id, failure.updatedAt, owner)
      expect(stale.status).toBe('terminal')
      expect(stale.retryCount).toBe(1)
      expect(stale.updatedAt > failure.updatedAt).toBe(true)
      expect(store.listTerminalImportFailures(owner)).toHaveLength(1)
      store.acknowledgeImportFailure(failure.id, owner)
      expect(store.listTerminalImportFailures(owner)).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops retrying an unsupported attachment and exposes the failure only to its operator', async () => {
    const folder = repository.createAssetFolder({ name: '甲公司' }, admin)
    const stamp = await repository.createAsset({
      buffer: pngBytes,
      originalName: 'stamp.png',
      mimeType: 'image/png',
      kind: 'stamp',
      name: '合同专用章',
      folderId: folder.id,
    }, admin)
    store.upsertIdentityLink({ connectionId: 'tenant-a', feishuUserId: 'u-1', authUserId: 'operator-1' }, admin)
    repository.provisionPlatformUserProfile('operator-2', { username: 'other', displayName: '其他人' })
    const connection = {
      id: 'tenant-a', name: '租户 A', appId: 'cli-test', appSecret: 'secret', verificationToken: 'correct-token',
      approvalCode: 'approval-1', oauthRedirectUrl: 'https://seal.test/callback',
      fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files' },
      companyOptions: { company_a: { companyName: '甲公司', folderId: folder.id } },
      stampMappings: { company_a: { contract: { assetId: stamp.assetId, stampName: '合同专用章' } } },
    } satisfies FeishuConnectionConfig
    const api = {
      subscribeApproval: vi.fn(),
      getApprovalInstance: vi.fn(async () => ({
        approval_code: 'approval-1', instance_code: 'instance-xlsx', user_id: 'u-1', status: 'APPROVED',
        form: JSON.stringify([
          { id: 'company', value: 'company_a' },
          { id: 'stamps', value: ['contract'] },
          { id: 'reason', value: '月度对账函盖章' },
          { id: 'files', type: 'attachmentV2', ext: '202607 BRF对账函.xlsx', value: ['file-token'] },
        ]),
      })),
      downloadAttachment: vi.fn(async () => ({
        buffer: Buffer.from('xlsx'),
        originalName: '202607 BRF对账函.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      })),
    } as unknown as FeishuApiClient
    const importer = new FeishuApprovalImporter(
      repository,
      store,
      [connection],
      api,
      createPdfConverter(),
      async (buffer) => buffer,
    )

    await expect(importer.importEvent('tenant-a', {
      header: { token: 'correct-token' },
      event: { status: 'APPROVED', approval_code: 'approval-1', instance_code: 'instance-xlsx' },
    })).rejects.toThrow('附件“202607 BRF对账函.xlsx”格式不支持；仅支持 PDF、Word 或 PNG/JPEG 图片')

    expect(store.listRetryableEvents()).toEqual([])
    const ownerFailures = store.listTerminalImportFailures({
      authUserId: 'operator-1', username: 'operator', displayName: '经办人',
    })
    expect(ownerFailures).toEqual([
      expect.objectContaining({
        instanceCode: 'instance-xlsx',
        operatorAuthUserId: 'operator-1',
        errorMessage: '附件“202607 BRF对账函.xlsx”格式不支持；仅支持 PDF、Word 或 PNG/JPEG 图片',
      }),
    ])
    expect(store.listTerminalImportFailures({
      authUserId: 'operator-2', username: 'other', displayName: '其他人',
    })).toEqual([])

    const ownerApp = await createTestApp(repository, {
      allowManualCases: false,
      authOverride: { authUserId: 'operator-1', username: 'operator', displayName: '经办人' },
      feishuImporter: importer,
    })
    const otherApp = await createTestApp(repository, {
      allowManualCases: false,
      authOverride: { authUserId: 'operator-2', username: 'other', displayName: '其他人' },
      feishuImporter: importer,
    })
    expect((await request(ownerApp).get('/api/bootstrap').expect(200)).body.feishuImportFailures).toEqual([
      expect.objectContaining({ instanceCode: 'instance-xlsx', operatorAuthUserId: 'operator-1' }),
    ])
    expect((await request(otherApp).get('/api/bootstrap').expect(200)).body.feishuImportFailures).toEqual([])

    const failureId = ownerFailures[0]!.id
    await request(otherApp)
      .post(`/api/feishu/import-failures/${failureId}/acknowledge`)
      .expect(404, { message: '未找到可确认的飞书审批通知' })
    await request(ownerApp)
      .post(`/api/feishu/import-failures/${failureId}/acknowledge`)
      .expect(200, { acknowledgedFailureId: failureId })
    expect((await request(ownerApp).get('/api/bootstrap').expect(200)).body.feishuImportFailures).toEqual([])

    const reopenedStore = createFeishuStore(join(runtimeDir, 'seal.sqlite'), repository)
    expect(reopenedStore.listTerminalImportFailures({
      authUserId: 'operator-1', username: 'operator', displayName: '经办人',
    })).toEqual([])
    reopenedStore.close()

    await importer.resumeQueuedEvents()
    await expect(importer.importEvent('tenant-a', {
      header: { token: 'correct-token' },
      event: { status: 'APPROVED', approval_code: 'approval-1', instance_code: 'instance-xlsx' },
    })).resolves.toBeNull()
    expect(api.getApprovalInstance).toHaveBeenCalledTimes(1)
  })

  it('does not download attachments for an unbound applicant and reveals only the stored text after binding', async () => {
    const folder = repository.createAssetFolder({ name: '甲公司' }, admin)
    const stamp = await repository.createAsset({
      buffer: pngBytes,
      originalName: 'stamp.png',
      mimeType: 'image/png',
      kind: 'stamp',
      name: '合同专用章',
      folderId: folder.id,
    }, admin)
    repository.provisionPlatformUserProfile('operator-2', { username: 'other', displayName: '其他人' })
    const connection = {
      id: 'tenant-a', name: '租户 A', appId: 'cli-test', appSecret: 'secret', verificationToken: 'correct-token',
      approvalCode: 'approval-1', oauthRedirectUrl: 'https://seal.test/callback',
      fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files', title: 'title' },
      companyOptions: { company_a: { companyName: '甲公司', folderId: folder.id } },
      stampMappings: { company_a: { contract: { assetId: stamp.assetId, stampName: '合同专用章' } } },
    } satisfies FeishuConnectionConfig
    const api = {
      subscribeApproval: vi.fn(),
      getApprovalInstance: vi.fn(async () => ({
        approval_code: 'approval-1', instance_code: 'instance-unbound-history', user_id: 'unbound-user-id', status: 'APPROVED',
        form: JSON.stringify([
          { id: 'company', value: 'company_a' },
          { id: 'stamps', value: ['contract'] },
          { id: 'reason', value: '未绑定申请人的用印事由' },
          { id: 'title', value: '未绑定申请人的审批标题' },
          { id: 'files', type: 'attachmentV2', ext: '不应下载.pdf', value: ['file-token'] },
        ]),
      })),
      downloadAttachment: vi.fn(async () => ({
        buffer: Buffer.from('%PDF-1.4 should-not-download'),
        originalName: '不应下载.pdf',
        mimeType: 'application/pdf',
      })),
    } as unknown as FeishuApiClient
    const importer = new FeishuApprovalImporter(
      repository,
      store,
      [connection],
      api,
      async (buffer) => buffer,
      async (buffer) => buffer,
    )

    await expect(importer.importEvent('tenant-a', {
      header: { token: 'correct-token' },
      event: { status: 'APPROVED', approval_code: 'approval-1', instance_code: 'instance-unbound-history' },
    })).rejects.toThrow('飞书申请人尚未绑定 Trada 用户')

    expect(api.downloadAttachment).not.toHaveBeenCalled()
    expect(repository.listCases({}, admin)).toEqual([])
    expect(store.listRetryableEvents()).toEqual([])
    expect(store.listTerminalImportFailures({
      authUserId: 'operator-2', username: 'other', displayName: '其他人',
    })).toEqual([])
    expect(store.listTerminalImportFailures(admin)).toEqual([
      expect.objectContaining({
        instanceCode: 'instance-unbound-history',
        applicantFeishuUserId: 'unbound-user-id',
        operatorAuthUserId: '',
        tradaUsername: '',
        feishuUserName: '',
        companyName: '甲公司',
        sealReason: '未绑定申请人的用印事由',
      }),
    ])

    store.upsertIdentityLink({
      connectionId: 'tenant-a',
      feishuUserId: 'unbound-user-id',
      feishuUserName: '飞书经办人',
      authUserId: 'operator-2',
    }, admin)

    expect(store.listTerminalImportFailures({
      authUserId: 'operator-2', username: 'other', displayName: '其他人',
    })).toEqual([
      expect.objectContaining({
        instanceCode: 'instance-unbound-history',
        applicantFeishuUserId: 'unbound-user-id',
        operatorAuthUserId: 'operator-2',
        tradaUsername: 'other',
        feishuUserName: '飞书经办人',
        companyName: '甲公司',
        sealReason: '未绑定申请人的用印事由',
      }),
    ])
    expect(repository.listCases({}, {
      authUserId: 'operator-2', username: 'other', displayName: '其他人',
    })).toEqual([])
    expect(store.listRetryableEvents()).toEqual([])
  })

  it('does not reopen an event that is already processing when Feishu repeats the callback', () => {
    const input = {
      connectionId: 'tenant-a', approvalCode: 'approval-1', instanceCode: 'instance-processing',
      applicantFeishuUserId: 'u-1',
    }
    const queued = store.queueEvent(input)
    expect(store.claimEvent(queued.id)).toBe(true)

    const duplicate = store.queueEvent(input)
    expect(duplicate.status).toBe('processing')
    expect(store.claimEvent(duplicate.id)).toBe(false)
  })

  it('does not retry or reopen the legacy unsupported-format failure', () => {
    store.upsertIdentityLink({
      connectionId: 'tenant-a', feishuUserId: 'u-1', feishuUserName: '经办人', authUserId: 'operator-1',
    }, admin)
    const input = {
      connectionId: 'tenant-a', approvalCode: 'approval-1', instanceCode: 'instance-legacy-xlsx',
      applicantFeishuUserId: 'u-1',
    }
    const queued = store.queueEvent(input)
    expect(store.claimEvent(queued.id)).toBe(true)
    store.markEventResult(queued.id, new Error('合同文件仅支持 PDF、Word 文档'))

    const database = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    database.prepare(
      `insert into seal_feishu_approval_batches(
         id, connection_id, approval_code, instance_code, applicant_feishu_user_id,
         operator_auth_user_id, company_name, seal_reason, status, error_message, created_at, updated_at
       ) values('batch-legacy-xlsx', 'tenant-a', 'approval-1', 'instance-legacy-xlsx', 'u-1',
         'operator-1', '甲公司', '旧版 Excel 附件', 'failed', '合同文件仅支持 PDF、Word 文档', ?, ?)`,
    ).run(new Date().toISOString(), new Date().toISOString())
    database.close()

    expect(store.listRetryableEvents()).toEqual([])
    expect(store.listTerminalImportFailures({
      authUserId: 'operator-1', username: 'operator', displayName: '经办人',
    })).toEqual([
      expect.objectContaining({ instanceCode: 'instance-legacy-xlsx', errorMessage: '合同文件仅支持 PDF、Word 文档' }),
    ])
    const duplicate = store.queueEvent(input)
    expect(duplicate.status).toBe('failed')
    expect(store.claimEvent(duplicate.id)).toBe(false)
  })

  it('recovers interrupted events and batches together after a process restart', () => {
    const sqlitePath = join(runtimeDir, 'seal.sqlite')
    const queued = store.queueEvent({
      connectionId: 'tenant-a', approvalCode: 'approval-1', instanceCode: 'instance-crash',
      applicantFeishuUserId: 'u-1',
    })
    expect(store.claimEvent(queued.id)).toBe(true)
    store.close()

    const db = new DatabaseSync(sqlitePath)
    db.prepare(
      `insert into seal_feishu_approval_batches(
         id, connection_id, approval_code, instance_code, applicant_feishu_user_id,
         operator_auth_user_id, company_name, seal_reason, status, error_message, created_at, updated_at
       ) values('batch-crash', 'tenant-a', 'approval-1', 'instance-crash', 'u-1',
         'operator-1', '甲公司', '崩溃恢复', 'processing', '', ?, ?)`,
    ).run(new Date().toISOString(), new Date().toISOString())
    db.close()

    store = createFeishuStore(sqlitePath, repository)
    expect(store.listRetryableEvents()).toEqual([
      expect.objectContaining({ instanceCode: 'instance-crash', status: 'failed' }),
    ])
    const verification = new DatabaseSync(sqlitePath)
    const batch = verification.prepare(
      `select status, error_message from seal_feishu_approval_batches where id = 'batch-crash'`,
    ).get() as { status: string; error_message: string }
    verification.close()
    expect(batch.status).toBe('failed')
    expect(batch.error_message).toContain('进程中断')
  })
})
