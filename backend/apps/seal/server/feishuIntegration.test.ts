import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { PDFDocument } from 'pdf-lib'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createApp } from './createApp.js'
import { createPdfConverter } from './documentConverter.js'
import { createFeishuApiClient, FeishuApprovalImporter, type FeishuApiClient, type FeishuConnectionConfig } from './feishuIntegration.js'
import { createRepository, type Repository, type SealActor } from './repository.js'
import { createFeishuStore, type FeishuStore } from './feishuStore.js'
import { createTestServerRegistry } from './testServer.js'

const pngBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHUlEQVQ4jWM4IiLynxLMMGrA/9EwEBkNA5FhEQYAPfvrEFFuGbUAAAAASUVORK5CYII=',
  'base64',
)

it('subscribes to the Feishu approval definition endpoint', async () => {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = String(input)
    if (url.endsWith('/auth/v3/tenant_access_token/internal')) {
      return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response(JSON.stringify({ code: 0, msg: 'success', data: {} }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  })
  const connection = {
    id: 'tenant-a', name: '租户 A', appId: 'cli-test', appSecret: 'secret', verificationToken: 'token',
    approvalCode: 'approval/code', oauthRedirectUrl: 'https://seal.test/callback',
    fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files' },
    companyOptions: {}, stampOptions: {},
  } satisfies FeishuConnectionConfig

  await createFeishuApiClient(fetchMock as typeof fetch).subscribeApproval(connection)

  expect(fetchMock).toHaveBeenLastCalledWith(
    'https://open.feishu.cn/open-apis/approval/v4/approvals/approval%2Fcode/subscribe',
    expect.objectContaining({ method: 'POST' }),
  )
})

it('loads current option ids and labels from the Feishu approval definition', async () => {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    if (String(input).endsWith('/auth/v3/tenant_access_token/internal')) {
      return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response(JSON.stringify({
      code: 0,
      msg: 'success',
      data: {
        form: JSON.stringify([
          {
            id: 'company',
            name: '公司主体',
            type: 'radioV2',
            option: [{ key: 'company_a', text: '万汇公司' }],
          },
          {
            id: 'stamps',
            name: '印章类型',
            type: 'checkboxV2',
            value: [
              { key: 'contract', text: '合同专用章' },
              { key: 'company', text: '公章' },
            ],
          },
          { id: 'reason', name: '用印事由', type: 'textarea' },
          { id: 'files', name: '附件', type: 'attachmentV2' },
        ]),
      },
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  })
  const connection = {
    id: 'tenant-a', name: '租户 A', appId: 'cli-test', appSecret: 'secret', verificationToken: 'token',
    approvalCode: 'approval/code', oauthRedirectUrl: 'https://seal.test/callback',
    fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files' },
    companyOptions: {}, stampOptions: {},
  } satisfies FeishuConnectionConfig

  const controls = await createFeishuApiClient(fetchMock as typeof fetch).getApprovalDefinitionOptions(connection)

  expect(fetchMock).toHaveBeenLastCalledWith(
    'https://open.feishu.cn/open-apis/approval/v4/approvals/approval%2Fcode?locale=zh-CN&user_id_type=user_id',
    expect.objectContaining({ headers: expect.objectContaining({ authorization: 'Bearer tenant-token' }) }),
  )
  expect(controls).toEqual([
    {
      id: 'company',
      name: '公司主体',
      type: 'radioV2',
      options: [{ id: 'company_a', label: '万汇公司' }],
    },
    {
      id: 'stamps',
      name: '印章类型',
      type: 'checkboxV2',
      options: [
        { id: 'contract', label: '合同专用章' },
        { id: 'company', label: '公章' },
      ],
    },
    { id: 'reason', name: '用印事由', type: 'textarea', options: [] },
    { id: 'files', name: '附件', type: 'attachmentV2', options: [] },
  ])
})

it('uses the Feishu download response filename when attachment metadata omits it', async () => {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    if (String(input).endsWith('/auth/v3/tenant_access_token/internal')) {
      return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response('pdf-bytes', {
      status: 200,
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': "attachment; filename*=UTF-8''%E5%8E%9F%E5%A7%8B%E5%90%88%E5%90%8C.pdf",
      },
    })
  })
  const connection = {
    id: 'tenant-a', name: '租户 A', appId: 'cli-test', appSecret: 'secret', verificationToken: 'token',
    approvalCode: 'approval-1', oauthRedirectUrl: 'https://seal.test/callback',
    fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files' },
    companyOptions: {}, stampOptions: {},
  } satisfies FeishuConnectionConfig

  const file = await createFeishuApiClient(fetchMock as typeof fetch).downloadAttachment(connection, 'file-token')

  expect(file.originalName).toBe('原始合同.pdf')
})

describe('Feishu approval importer', () => {
  const testServers = createTestServerRegistry()
  let runtimeDir = ''
  let repository: Repository
  let admin: SealActor
  let store: FeishuStore

  function createTestApp(...args: Parameters<typeof createApp>) {
    return testServers.listen(createApp(...args))
  }

  beforeEach(async () => {
    runtimeDir = await mkdtemp(join(tmpdir(), 'seal-feishu-integration-'))
    repository = createRepository({ sqlitePath: join(runtimeDir, 'seal.sqlite'), storageDir: join(runtimeDir, 'files') })
    store = createFeishuStore(join(runtimeDir, 'seal.sqlite'), repository)
    repository.provisionPlatformUserProfile('admin-1', { username: 'admin', displayName: '管理员' })
    repository.provisionPlatformUserProfile('operator-1', { username: 'operator', displayName: '经办人' })
    admin = { authUserId: 'admin-1', username: 'admin', displayName: '管理员' }
    repository.setSealRole('admin-1', { actor: admin, role: 'admin' })
  })

  afterEach(async () => {
    await testServers.closeAll()
    store.close()
    repository.close()
    await rm(runtimeDir, { force: true, recursive: true })
  })

  it('parses configured widget ids and maps one approved flow to multiple cases', async () => {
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
    const pdf = await PDFDocument.create()
    pdf.addPage([595, 842])
    const pdfBytes = Buffer.from(await pdf.save())
    const connection: FeishuConnectionConfig = {
      id: 'tenant-a',
      name: '租户 A',
      appId: 'cli-test',
      appSecret: 'a-strong-test-app-secret-value',
      verificationToken: 'a-strong-test-verification-token',
      approvalCode: 'approval-1',
      oauthRedirectUrl: 'https://seal.test/callback',
      fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files', title: 'title' },
      companyOptions: { company_a: { companyName: '甲公司', folderId: folder.id } },
      stampOptions: { contract: { assetId: stamp.assetId } },
    }
    const api: FeishuApiClient = {
      subscribeApproval: vi.fn(),
      getApprovalDefinitionOptions: vi.fn(async () => []),
      getApprovalInstance: vi.fn(async () => ({
        approval_code: 'approval-1',
        instance_code: 'instance-1',
        user_id: 'u-1',
        status: 'APPROVED',
        form: JSON.stringify([
          { id: 'company', value: 'company_a' },
          { id: 'stamps', value: ['contract'] },
          { id: 'reason', value: '年度采购合同' },
          { id: 'title', value: '采购合同用印' },
          { id: 'files', value: [{ name: '一.pdf', url: 'https://open.feishu.cn/one' }, { name: '二.pdf', url: 'https://open.feishu.cn/two' }] },
        ]),
      })),
      downloadAttachment: vi.fn(async (_connection, value) => ({
        buffer: pdfBytes,
        originalName: (value as { name: string }).name,
        mimeType: 'application/pdf',
      })),
      exchangeOauthCode: vi.fn(),
      getUserInfo: vi.fn(),
    }
    const importer = new FeishuApprovalImporter(repository, store, [connection], api, async (buffer) => buffer, async (buffer) => buffer)

    const imported = await importer.importEvent('tenant-a', {
      header: { token: connection.verificationToken },
      event: { status: 'APPROVED', approval_code: 'approval-1', instance_code: 'instance-1', user_id: 'u-1' },
    })

    expect(imported?.cases).toHaveLength(2)
    expect(imported?.cases[0]).toEqual(expect.objectContaining({
      companyName: '甲公司',
      companyFolderId: folder.id,
      allowedStampAssetIds: [stamp.assetId],
      source: 'feishu',
    }))
  })

  it('matches Feishu display text when mappings use approval option ids', async () => {
    const folder = repository.createAssetFolder({ name: '广荟（广州）食品有限公司' }, admin)
    const stamp = await repository.createAsset({
      buffer: pngBytes,
      originalName: 'contract-stamp.png',
      mimeType: 'image/png',
      kind: 'stamp',
      name: '合同专用章',
      folderId: folder.id,
    }, admin)
    store.upsertIdentityLink({ connectionId: 'tenant-a', feishuUserId: 'u-1', authUserId: 'operator-1' }, admin)
    const pdf = await PDFDocument.create()
    pdf.addPage([595, 842])
    const pdfBytes = Buffer.from(await pdf.save())
    const connection: FeishuConnectionConfig = {
      id: 'tenant-a',
      name: '租户 A',
      appId: 'cli-test',
      appSecret: 'a-strong-test-app-secret-value',
      verificationToken: 'a-strong-test-verification-token',
      approvalCode: 'approval-1',
      oauthRedirectUrl: 'https://seal.test/callback',
      fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files', title: 'title' },
      companyOptions: {
        'company-option-id': { companyName: '广荟（广州）食品有限公司', folderId: folder.id },
      },
      stampMappings: {
        'company-option-id': {
          'stamp-option-id': { assetId: stamp.assetId, stampName: '合同专用章' },
        },
      },
    }
    const api: FeishuApiClient = {
      subscribeApproval: vi.fn(),
      getApprovalDefinitionOptions: vi.fn(async () => [{
        id: 'stamps', name: '印章类型', type: 'checkboxV2', options: [
          { id: 'finance', label: '财务专用章' }, { id: 'legal', label: '法定代表人章' }, { id: 'invoice', label: '发票专用章' },
        ],
      }]),
      getApprovalInstance: vi.fn(async () => ({
        approval_code: 'approval-1',
        instance_code: 'instance-display-text',
        user_id: 'u-1',
        status: 'APPROVED',
        form: JSON.stringify([
          { id: 'company', value: '广荟（广州）食品有限公司' },
          { id: 'stamps', value: ['合同专用章'] },
          { id: 'reason', value: '合同测试' },
          { id: 'title', value: '测试合同' },
          {
            id: 'files',
            type: 'attachmentV2',
            ext: 'Python、VSCode安装指引（Win10, Win11）- v1.1.pdf',
            value: ['https://open.feishu.cn/file'],
          },
        ]),
      })),
      downloadAttachment: vi.fn(async (_connection, value) => {
        const attachment = value as { name?: string }
        return { buffer: pdfBytes, originalName: attachment.name ?? '飞书审批附件.pdf', mimeType: 'application/pdf' }
      }),
      exchangeOauthCode: vi.fn(),
      getUserInfo: vi.fn(),
    }
    const importer = new FeishuApprovalImporter(repository, store, [connection], api, async (buffer) => buffer, async (buffer) => buffer)

    const result = await importer.importInstance(connection, 'instance-display-text')

    expect(result.cases[0]).toEqual(expect.objectContaining({
      companyName: '广荟（广州）食品有限公司',
      companyFolderId: folder.id,
      allowedStampAssetIds: [stamp.assetId],
      sourceFileName: 'Python、VSCode安装指引（Win10, Win11）- v1.1.pdf',
    }))
  })

  it('commits offline notices with their audit atomically and leaves historical completed events unnotified', () => {
    const db = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    const event = store.queueEvent({ connectionId: 'atomic-tenant', approvalCode: 'synthetic', instanceCode: 'atomic-offline', applicantFeishuUserId: 'synthetic' })
    expect(store.claimEvent(event.id)).toBe(true)
    db.exec("create trigger reject_offline_audit before insert on seal_audit_logs when new.action='feishu_offline_stamp_skipped' begin select raise(abort, 'synthetic audit failure'); end")
    expect(() => store.markEventSkipped(event.id, { connectionId: 'atomic-tenant', instanceCode: 'atomic-offline', stampOptionIds: ['offline'] })).toThrow('synthetic audit failure')
    expect(db.prepare('select status,outcome_code from seal_feishu_events where id=?').get(event.id)).toMatchObject({ status: 'processing', outcome_code: '' })
    expect(store.listTerminalImportFailures(admin)).toEqual([])
    db.exec('drop trigger reject_offline_audit')
    store.markEventResult(event.id)
    db.close()
    expect(store.listTerminalImportFailures(admin, { includeAcknowledged: true })).toEqual([])
  })

  it('skips a connection-local all-offline stamp approval without importing files or retrying', async () => {
    let attachmentDownloads = 0
    const connection: FeishuConnectionConfig = {
      id: 'guanghui', name: '广荟飞书', appId: 'cli-test', appSecret: 'secret', verificationToken: 'token',
      approvalCode: 'approval-guanghui', oauthRedirectUrl: 'https://seal.test/callback',
      fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files' },
      companyOptions: {}, stampMappings: {},
      ignoredStampOptionIds: ['finance', 'legal', 'invoice'],
      ignoredStampOptionLabels: { finance: '财务专用章', legal: '法定代表人章', invoice: '发票专用章' },
    }
    const api: FeishuApiClient = {
      subscribeApproval: vi.fn(),
      getApprovalDefinitionOptions: vi.fn(async () => [{
        id: 'stamps', name: '印章类型', type: 'checkboxV2', options: [
          { id: 'finance', label: '财务专用章' }, { id: 'legal', label: '法定代表人章' }, { id: 'invoice', label: '发票专用章' },
        ],
      }]),
      getApprovalInstance: vi.fn(async () => ({
        approval_code: 'approval-guanghui', instance_code: 'offline-only', user_id: 'not-bound', status: 'APPROVED',
        form: JSON.stringify([
          { id: 'company', value: 'unmapped-company' },
          { id: 'stamps', value: ['财务专用章', '法定代表人章', '发票专用章'] },
          { id: 'reason', value: '仅线下用章' },
          { id: 'files', value: [{ name: '不应下载.pdf', url: 'https://open.feishu.cn/file' }] },
        ]),
      })),
      exchangeOauthCode: vi.fn(),
      getUserInfo: vi.fn(),
      downloadAttachment: vi.fn(async () => {
        attachmentDownloads += 1
        throw new Error('不应下载线下用章附件')
      }),
    }
    const importer = new FeishuApprovalImporter(repository, store, [connection], api, async (buffer) => buffer, async (buffer) => buffer)

    await expect(importer.importEvent('guanghui', {
      header: { token: 'token' },
      event: { status: 'APPROVED', approval_code: 'approval-guanghui', instance_code: 'offline-only' },
    })).resolves.toBeNull()
    await expect(importer.importEvent('guanghui', {
      header: { token: 'token' },
      event: { status: 'APPROVED', approval_code: 'approval-guanghui', instance_code: 'offline-only' },
    })).resolves.toBeNull()

    const notice = store.listTerminalImportFailures(admin)[0]!
    expect(notice).toMatchObject({ outcomeCode: 'offline_only', status: 'complete', canRetry: false, sealReason: '仅线下用章', offlineStampNames: ['财务专用章', '法定代表人章', '发票专用章'] })
    expect(store.listTerminalImportFailures(admin)).toHaveLength(1)
    const owner = { authUserId: 'operator-1', username: 'operator', displayName: '经办人' }
    const other = { authUserId: 'other', username: 'other', displayName: '其他用户' }
    expect(store.listTerminalImportFailures(owner)).toEqual([])
    expect(() => store.acknowledgeImportFailure(notice.id, other)).toThrow()
    store.upsertIdentityLink({ connectionId: 'different-tenant', feishuUserId: 'not-bound', authUserId: owner.authUserId }, admin)
    expect(store.listTerminalImportFailures(owner)).toEqual([])
    store.upsertIdentityLink({ connectionId: 'guanghui', feishuUserId: 'not-bound', authUserId: owner.authUserId }, admin)
    expect(store.listTerminalImportFailures(owner)).toHaveLength(1)
    store.acknowledgeImportFailure(notice.id, admin)
    expect(store.listTerminalImportFailures(owner)).toHaveLength(1)
    expect(store.listTerminalImportFailures(owner)[0]?.acknowledged).toBe(false)
    store.acknowledgeImportFailure(notice.id, owner)
    expect(store.listTerminalImportFailures(owner)).toEqual([])
    expect(store.listTerminalImportFailures(owner, { includeAcknowledged: true })).toHaveLength(1)
    expect(store.listTerminalImportFailures(owner, { includeAcknowledged: true })[0]?.acknowledged).toBe(true)
    await importer.importEvent('guanghui', { header: { token: 'token' }, event: { status: 'APPROVED', approval_code: 'approval-guanghui', instance_code: 'offline-only' } })
    expect(store.listTerminalImportFailures(owner)).toEqual([])
    const db = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    db.prepare("update seal_feishu_events set outcome_code='',outcome_detail_json='{}' where instance_code='offline-only'").run()
    db.close()
    expect(store.listTerminalImportFailures(admin, { includeAcknowledged: true })).toEqual([])

    expect(attachmentDownloads).toBe(0)
    expect(repository.listCases(admin)).toEqual([])
    expect(store.listRetryableEvents()).toEqual([])
    expect(repository.listAuditLogs().filter((log) => log.action === 'feishu_offline_stamp_skipped')).toEqual([
      expect.objectContaining({ detail: expect.objectContaining({ connectionId: 'guanghui', stampOptionIds: ['finance', 'invoice', 'legal'] }) }),
    ])
  })

  it('imports only mapped electronic stamps for a mixed request and keeps other connections fail-closed', async () => {
    const guanghuiFolder = repository.createAssetFolder({ name: '广荟公司' }, admin)
    const shanghaiFolder = repository.createAssetFolder({ name: '上海实创' }, admin)
    const guanghuiStamp = await repository.createAsset({ buffer: pngBytes, originalName: 'guanghui.png', mimeType: 'image/png', kind: 'stamp', name: '广荟合同章', folderId: guanghuiFolder.id }, admin)
    const shanghaiStamp = await repository.createAsset({ buffer: pngBytes, originalName: 'shanghai.png', mimeType: 'image/png', kind: 'stamp', name: '上海财务章', folderId: shanghaiFolder.id }, admin)
    store.upsertIdentityLink({ connectionId: 'guanghui', feishuUserId: 'gh-user', authUserId: 'operator-1' }, admin)
    store.upsertIdentityLink({ connectionId: 'shanghai', feishuUserId: 'sh-user', authUserId: 'operator-1' }, admin)
    const pdf = await PDFDocument.create()
    pdf.addPage([595, 842])
    const pdfBytes = Buffer.from(await pdf.save())
    const guanghui: FeishuConnectionConfig = {
      id: 'guanghui', name: '广荟飞书', appId: 'cli-test', appSecret: 'secret', verificationToken: 'token-gh',
      approvalCode: 'approval-gh', oauthRedirectUrl: 'https://seal.test/callback',
      fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files' },
      companyOptions: { company: { companyName: '广荟公司', folderId: guanghuiFolder.id } },
      stampMappings: { company: { contract: { assetId: guanghuiStamp.assetId, stampName: '合同专用章' } } },
      ignoredStampOptionIds: ['finance'],
      ignoredStampOptionLabels: { finance: '财务专用章' },
    }
    const shanghai: FeishuConnectionConfig = {
      id: 'shanghai', name: '上海实创飞书', appId: 'cli-test', appSecret: 'secret', verificationToken: 'token-sh',
      approvalCode: 'approval-sh', oauthRedirectUrl: 'https://seal.test/callback',
      fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files' },
      companyOptions: { company: { companyName: '上海实创', folderId: shanghaiFolder.id } },
      stampMappings: { company: { finance: { assetId: shanghaiStamp.assetId, stampName: '财务专用章' } } },
    }
    const api: FeishuApiClient = {
      subscribeApproval: vi.fn(),
      getApprovalDefinitionOptions: vi.fn(async () => [{
        id: 'stamps', name: '印章类型', type: 'checkboxV2', options: [
          { id: 'contract', label: '合同专用章' }, { id: 'finance', label: '财务专用章' }, { id: 'new-stamp', label: '新增未知章' },
        ],
      }]),
      getApprovalInstance: vi.fn(async (connection, instanceCode) => ({
        approval_code: connection.approvalCode, instance_code: instanceCode, user_id: connection.id === 'guanghui' ? 'gh-user' : 'sh-user', status: 'APPROVED',
        form: JSON.stringify([
          { id: 'company', value: 'company' },
          { id: 'stamps', value: instanceCode === 'mixed' ? ['合同专用章', '财务专用章'] : instanceCode === 'mixed-id' ? ['contract', 'finance'] : instanceCode === 'unknown' ? ['new-stamp'] : ['finance'] },
          { id: 'reason', value: '原始飞书事由' },
          { id: 'files', value: [{ name: '合同.pdf', url: 'https://open.feishu.cn/file' }] },
        ]),
      })),
      exchangeOauthCode: vi.fn(), getUserInfo: vi.fn(),
      downloadAttachment: vi.fn(async () => ({ buffer: pdfBytes, originalName: '合同.pdf', mimeType: 'application/pdf' })),
    }
    const importer = new FeishuApprovalImporter(repository, store, [guanghui, shanghai], api, async (buffer) => buffer, async (buffer) => buffer)

    const mixed = await importer.importInstance(importer.connection('guanghui'), 'mixed')
    expect(mixed.cases[0]).toEqual(expect.objectContaining({
      sealReason: '原始飞书事由', allowedStampAssetIds: [guanghuiStamp.assetId],
      summaryJson: expect.objectContaining({ offlineStampOptionIds: ['finance'], workingPaperVersion: 'Trada Seal A4 working paper v1', feishuStampApproval: expect.objectContaining({ controlType: 'checkboxV2', selectedElectronicOptions: [{ optionId: 'contract', assetId: guanghuiStamp.assetId }] }) }),
    }))
    const mixedId = await importer.importInstance(importer.connection('guanghui'), 'mixed-id')
    expect(mixedId.cases[0]).toEqual(expect.objectContaining({ allowedStampAssetIds: [guanghuiStamp.assetId] }))
    await expect(importer.importEvent('guanghui', {
      header: { token: 'token-gh' }, event: { status: 'APPROVED', approval_code: 'approval-gh', instance_code: 'unknown' },
    })).rejects.toThrow('飞书审批中的印章类型选项尚未配置映射')
    expect(store.listRetryableEvents()).toEqual([expect.objectContaining({ instanceCode: 'unknown' })])

    const shanghaiImported = await importer.importInstance(importer.connection('shanghai'), 'shanghai-finance')
    expect(shanghaiImported.cases[0]).toEqual(expect.objectContaining({ allowedStampAssetIds: [shanghaiStamp.assetId] }))
  })

  it('requires Guanghui to re-save mappings when a configured offline or electronic option is renamed', async () => {
    const folder = repository.createAssetFolder({ name: '广荟公司' }, admin)
    const stamp = await repository.createAsset({
      buffer: pngBytes, originalName: 'contract.png', mimeType: 'image/png', kind: 'stamp', name: '广荟合同章', folderId: folder.id,
    }, admin)
    let labels = { contract: '合同专用章', finance: '财务专用章' }
    const connection: FeishuConnectionConfig = {
      id: 'guanghui', name: '广荟飞书', appId: 'cli-test', appSecret: 'secret', verificationToken: 'token',
      approvalCode: 'approval-guanghui', oauthRedirectUrl: 'https://seal.test/callback',
      fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files' },
      companyOptions: { company: { companyName: '广荟公司', folderId: folder.id } },
      stampMappings: { company: { contract: { assetId: stamp.assetId, stampName: '合同专用章' } } },
      ignoredStampOptionIds: ['finance'],
      ignoredStampOptionLabels: { finance: '财务专用章' },
    }
    const api: FeishuApiClient = {
      subscribeApproval: vi.fn(),
      getApprovalDefinitionOptions: vi.fn(async () => [{
        id: 'stamps', name: '印章类型', type: 'checkboxV2', options: [
          { id: 'contract', label: labels.contract }, { id: 'finance', label: labels.finance },
        ],
      }]),
      getApprovalInstance: vi.fn(async (_connection, instanceCode) => ({
        approval_code: 'approval-guanghui', instance_code: instanceCode, status: 'APPROVED',
        form: JSON.stringify([
          { id: 'company', value: 'company' },
          { id: 'stamps', value: [instanceCode === 'offline-renamed' ? 'finance' : 'contract'] },
          { id: 'reason', value: '名称漂移' }, { id: 'files', value: [] },
        ]),
      })),
      exchangeOauthCode: vi.fn(), getUserInfo: vi.fn(), downloadAttachment: vi.fn(),
    }
    const importer = new FeishuApprovalImporter(repository, store, [connection], api, async (buffer) => buffer, async (buffer) => buffer)

    labels = { ...labels, finance: '公章' }
    await expect(importer.importInstance(importer.connection('guanghui'), 'offline-renamed')).rejects.toThrow('线下用章选项已变更')

    labels = { ...labels, finance: '财务专用章', contract: '财务专用章' }
    await expect(importer.importInstance(importer.connection('guanghui'), 'electronic-renamed')).rejects.toThrow('电子用章选项已变更')
    expect(repository.listCases(admin)).toEqual([])
  })

  it('rejects an ambiguous current display name instead of treating it as an offline stamp', async () => {
    const connection: FeishuConnectionConfig = {
      id: 'guanghui', name: '广荟飞书', appId: 'cli-test', appSecret: 'secret', verificationToken: 'token',
      approvalCode: 'approval-guanghui', oauthRedirectUrl: 'https://seal.test/callback',
      fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files' },
      companyOptions: {}, stampMappings: {}, ignoredStampOptionIds: ['finance'],
      ignoredStampOptionLabels: { finance: '财务专用章' },
    }
    const api: FeishuApiClient = {
      subscribeApproval: vi.fn(),
      getApprovalDefinitionOptions: vi.fn(async () => [{
        id: 'stamps', name: '印章类型', type: 'checkboxV2', options: [
          { id: 'finance', label: '财务专用章' }, { id: 'new-finance', label: '财务专用章' },
        ],
      }]),
      getApprovalInstance: vi.fn(async () => ({
        approval_code: 'approval-guanghui', instance_code: 'ambiguous-offline', status: 'APPROVED',
        form: JSON.stringify([{ id: 'company', value: 'company' }, { id: 'stamps', value: ['财务专用章'] }, { id: 'reason', value: '测试' }, { id: 'files', value: [] }]),
      })),
      exchangeOauthCode: vi.fn(), getUserInfo: vi.fn(), downloadAttachment: vi.fn(),
    }
    const importer = new FeishuApprovalImporter(repository, store, [connection], api, async (buffer) => buffer, async (buffer) => buffer)
    await expect(importer.importEvent('guanghui', {
      header: { token: 'token' }, event: { status: 'APPROVED', approval_code: 'approval-guanghui', instance_code: 'ambiguous-offline' },
    })).rejects.toThrow('飞书审批中的印章类型选项无法唯一识别')
    expect(repository.listCases(admin)).toEqual([])
  })

  it('rejects event callbacks with the wrong verification token', () => {
    const connection = {
      id: 'tenant-a', name: '租户 A', appId: 'cli-test', appSecret: 'secret', verificationToken: 'correct-token',
      approvalCode: 'approval-1', oauthRedirectUrl: 'https://seal.test/callback',
      fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files' },
      companyOptions: {}, stampOptions: {},
    } satisfies FeishuConnectionConfig
    const importer = new FeishuApprovalImporter(repository, store, [connection], {} as FeishuApiClient, async (buffer) => buffer, async (buffer) => buffer)
    expect(() => importer.verifyEvent(connection, { header: { token: 'wrong-token' } })).toThrow('飞书事件校验失败')
  })

  it('binds OAuth state to the current PassAuth user', async () => {
    const connection = {
      id: 'tenant-a', name: '租户 A', appId: 'cli-test', appSecret: 'secret', verificationToken: 'correct-token',
      approvalCode: 'approval-1', oauthRedirectUrl: 'https://seal.test/callback',
      fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files' },
      companyOptions: {}, stampOptions: {},
    } satisfies FeishuConnectionConfig
    const importer = new FeishuApprovalImporter(repository, store, [connection], {} as FeishuApiClient, async (buffer) => buffer, async (buffer) => buffer)
    const authorizeUrl = new URL(importer.authorizeUrl('tenant-a', {
      authUserId: 'operator-1', username: 'operator', displayName: '经办人',
    }))

    await expect(importer.completeBinding(
      'tenant-a',
      'oauth-code',
      authorizeUrl.searchParams.get('state') ?? '',
      admin,
    )).rejects.toThrow('与当前 Seal 登录用户不匹配')
  })

  it('tracks each user binding decision independently for every enabled Feishu connection', async () => {
    const actor = { authUserId: 'operator-1', username: 'operator', displayName: '经办人' }
    const connections = [
      {
        id: 'tenant-a', name: '租户 A', appId: 'cli-a', appSecret: 'secret-a', verificationToken: 'token-a',
        approvalCode: 'approval-a', oauthRedirectUrl: 'https://seal.test/a/callback',
        fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files' },
        companyOptions: {}, stampOptions: {},
      },
      {
        id: 'tenant-b', name: '租户 B', appId: 'cli-b', appSecret: 'secret-a', verificationToken: 'token-b',
        approvalCode: 'approval-b', oauthRedirectUrl: 'https://seal.test/b/callback',
        fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files' },
        companyOptions: {}, stampOptions: {},
      },
    ] satisfies FeishuConnectionConfig[]
    const api = {
      exchangeOauthCode: vi.fn(async () => 'user-access-token'),
      getUserInfo: vi.fn(async () => ({ user_id: 'feishu-a', name: '飞书经办人' })),
    } as unknown as FeishuApiClient
    const importer = new FeishuApprovalImporter(repository, store, connections, api, async (buffer) => buffer, async (buffer) => buffer)

    expect(importer.bindingStatuses(actor)).toEqual([
      expect.objectContaining({ connectionId: 'tenant-a', status: 'pending' }),
      expect.objectContaining({ connectionId: 'tenant-b', status: 'pending' }),
    ])

    importer.skipIdentityBinding('tenant-b', actor)
    const authorizeUrl = new URL(importer.authorizeUrl('tenant-a', actor))
    await expect(importer.completeBinding(
      'tenant-b', 'wrong-connection-code', authorizeUrl.searchParams.get('state') ?? '', actor,
    )).rejects.toThrow('当前主体不匹配')
    await importer.completeBinding('tenant-a', 'oauth-code', authorizeUrl.searchParams.get('state') ?? '', actor)

    expect(importer.bindingStatuses(actor)).toEqual([
      expect.objectContaining({ connectionId: 'tenant-a', status: 'bound', feishuUserName: '飞书经办人' }),
      expect.objectContaining({ connectionId: 'tenant-b', status: 'skipped' }),
    ])
    expect(importer.bindingStatuses(admin)).toEqual([
      expect.objectContaining({ connectionId: 'tenant-a', status: 'pending' }),
      expect.objectContaining({ connectionId: 'tenant-b', status: 'pending' }),
    ])
    const adminAuthorizeUrl = new URL(importer.authorizeUrl('tenant-a', admin))
    await expect(importer.completeBinding(
      'tenant-a', 'admin-oauth-code', adminAuthorizeUrl.searchParams.get('state') ?? '', admin,
    )).rejects.toThrow('已经绑定其他 Seal 用户')
    expect(() => importer.skipIdentityBinding('tenant-a', actor)).toThrow('已经绑定')
  })

  it('keeps an acknowledged approval event retryable when Feishu fetching fails', async () => {
    const connection = {
      id: 'tenant-a', name: '租户 A', appId: 'cli-test', appSecret: 'secret', verificationToken: 'correct-token',
      approvalCode: 'approval-1', oauthRedirectUrl: 'https://seal.test/callback',
      fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files' },
      companyOptions: {}, stampOptions: {},
    } satisfies FeishuConnectionConfig
    const api = {
      subscribeApproval: vi.fn(),
      getApprovalInstance: vi.fn(async () => { throw new Error('temporary Feishu failure') }),
    } as unknown as FeishuApiClient
    const importer = new FeishuApprovalImporter(repository, store, [connection], api, async (buffer) => buffer, async (buffer) => buffer)

    await expect(importer.importEvent('tenant-a', {
      header: { token: 'correct-token' },
      event: { status: 'APPROVED', approval_code: 'approval-1', instance_code: 'instance-retry' },
    })).rejects.toThrow('temporary Feishu failure')

    expect(store.listRetryableEvents()).toEqual([
      expect.objectContaining({ instanceCode: 'instance-retry', status: 'failed', attempts: 1 }),
    ])
  })

  it('keeps a repairable approval form error retryable', async () => {
    const connection = {
      id: 'tenant-a', name: '租户 A', appId: 'cli-test', appSecret: 'secret', verificationToken: 'correct-token',
      approvalCode: 'approval-1', oauthRedirectUrl: 'https://seal.test/callback',
      fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files' },
      companyOptions: {}, stampOptions: {},
    } satisfies FeishuConnectionConfig
    const api = {
      subscribeApproval: vi.fn(),
      getApprovalDefinitionOptions: vi.fn(async () => [{
        id: 'stamp-widget',
        name: '印章类型',
        type: 'checkboxV2',
        options: [{ id: 'contract', label: '合同专用章' }],
      }]),
      getApprovalInstance: vi.fn(async () => ({
        approval_code: 'approval-1', instance_code: 'instance-bad-form', user_id: 'u-1', status: 'APPROVED',
        form: '{not-json',
      })),
    } as unknown as FeishuApiClient
    const importer = new FeishuApprovalImporter(repository, store, [connection], api, async (buffer) => buffer, async (buffer) => buffer)

    await expect(importer.importEvent('tenant-a', {
      header: { token: 'correct-token' },
      event: { status: 'APPROVED', approval_code: 'approval-1', instance_code: 'instance-bad-form' },
    })).rejects.toThrow('飞书审批表单 JSON 无法解析')

    expect(store.listRetryableEvents()).toEqual([
      expect.objectContaining({ instanceCode: 'instance-bad-form', status: 'failed', attempts: 1 }),
    ])
  })

  it('stops a repairable failure after ten attempts and exposes it to the owner and an administrator', () => {
    store.upsertIdentityLink({
      connectionId: 'tenant-a',
      feishuUserId: 'u-1',
      feishuUserName: '经办人',
      authUserId: 'operator-1',
    }, admin)
    const event = store.queueEvent({
      connectionId: 'tenant-a',
      approvalCode: 'approval-1',
      instanceCode: 'instance-retry-limit',
      applicantFeishuUserId: 'u-1',
    })

    for (let attempt = 1; attempt <= 10; attempt += 1) {
      expect(store.claimEvent(event.id)).toBe(true)
      store.markEventResult(event.id, new Error('飞书审批中的印章类型尚未完整配置映射'))
    }

    expect(store.listRetryableEvents()).toEqual([])
    const ownerFailure = store.listTerminalImportFailures({
      authUserId: 'operator-1', username: 'operator', displayName: '经办人',
    })
    const adminFailure = store.listTerminalImportFailures(admin)
    expect(ownerFailure).toEqual([
      expect.objectContaining({
        id: event.id,
        instanceCode: 'instance-retry-limit',
        operatorAuthUserId: 'operator-1',
        attempts: 10,
        errorMessage: '飞书审批中的印章类型尚未完整配置映射',
      }),
    ])
    expect(adminFailure).toEqual(ownerFailure)

    expect(store.acknowledgeImportFailure(event.id, admin)).toEqual({ acknowledgedFailureId: event.id })
    expect(store.listTerminalImportFailures(admin)).toEqual([])
    expect(store.listTerminalImportFailures({
      authUserId: 'operator-1', username: 'operator', displayName: '经办人',
    })).toEqual(ownerFailure)
  })

  async function retryFixture() {
    const owner = { authUserId: 'operator-1', username: 'operator', displayName: '经办人' }
    const folder = repository.createAssetFolder({ name: 'Retry company' }, admin)
    const stamp = await repository.createAsset({ buffer: pngBytes, originalName: 'stamp.png', mimeType: 'image/png', kind: 'stamp', name: 'Contract', folderId: folder.id }, admin)
    const pdf = await PDFDocument.create()
    pdf.addPage([595, 842])
    const bytes = Buffer.from(await pdf.save())
    const connection: FeishuConnectionConfig = {
      id: 'tenant-a', name: 'Tenant', appId: 'cli-test', appSecret: 'secret', verificationToken: 'token',
      approvalCode: 'approval-1', oauthRedirectUrl: 'https://seal.test/callback',
      fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files' },
      companyOptions: { company: { companyName: 'Retry company', folderId: folder.id } },
      stampMappings: { company: { contract: { assetId: stamp.assetId, stampName: 'Contract' } } },
    }
    const instance = {
      status: 'APPROVED', approval_code: 'approval-1', user_id: 'u-retry',
      form: JSON.stringify([{ id: 'company', value: 'company' }, { id: 'stamps', value: ['contract'] }, { id: 'files', value: [{ name: 'contract.pdf', url: 'https://example.test/file' }] }]),
    }
    const api = {
      getApprovalInstance: vi.fn(async () => instance),
      downloadAttachment: vi.fn(async () => ({ buffer: bytes, originalName: 'contract.pdf', mimeType: 'application/pdf' })),
    }
    const converter = vi.fn(async (buffer: Buffer) => buffer)
    const importer = new FeishuApprovalImporter(repository, store, [connection], api as unknown as FeishuApiClient, converter, async (buffer) => buffer)
    const event = store.queueEvent({ connectionId: connection.id, approvalCode: connection.approvalCode, instanceCode: 'retry-instance', applicantFeishuUserId: 'u-retry' })
    await expect(importer.processQueuedEvent(event)).rejects.toThrow('尚未绑定')
    const beforeBinding = store.listTerminalImportFailures(admin)[0]!
    expect(beforeBinding.canRetry).toBe(false)
    expect(() => store.retryImportFailure(beforeBinding.id, beforeBinding.updatedAt, admin)).toThrow('请先绑定')
    expect(api.downloadAttachment).not.toHaveBeenCalled()
    store.upsertIdentityLink({ connectionId: connection.id, feishuUserId: 'u-retry', authUserId: owner.authUserId }, admin)
    expect(store.listRetryableEvents()).toEqual([])
    return { owner, folder, stamp, connection, instance, api, converter, importer, event, failure: store.listTerminalImportFailures(owner)[0]! }
  }

  async function legacyStampVerificationFixture() {
    const fixture = await retryFixture()
    const { owner, folder, connection, instance, importer, api, stamp } = fixture
    const companyStamp = await repository.createAsset({ buffer: pngBytes, originalName: 'company.png', mimeType: 'image/png', kind: 'stamp', name: 'Company', folderId: folder.id }, admin)
    connection.stampMappings!.company!.company = { assetId: companyStamp.assetId, stampName: 'Company' }
    connection.ignoredStampOptionIds = ['offline']
    connection.ignoredStampOptionLabels = { offline: 'Offline' }
    const definition = [{ id: 'stamps', name: 'Stamps', type: 'checkboxV2', options: [{ id: 'contract', label: 'Contract' }, { id: 'company', label: 'Company' }, { id: 'offline', label: 'Offline' }] }]
    const definitionApi = Object.assign(api, { getApprovalDefinitionOptions: vi.fn(async () => definition) })
    instance.form = JSON.stringify([{ id: 'company', value: 'company' }, { id: 'stamps', type: 'checkboxV2', value: ['contract', 'company', 'offline'] }, { id: 'files', value: [{ name: 'one.pdf', url: 'https://example.test/one' }, { name: 'two.pdf', url: 'https://example.test/two' }] }])
    const imported = await importer.importInstance(importer.connection(connection.id), 'retry-instance', 'u-retry')
    expect(imported.cases[0]?.requiredStampAssetIds).toEqual([stamp.assetId, companyStamp.assetId])
    expect(imported.cases[0]?.summaryJson.feishuStampApproval).toMatchObject({ selectedElectronicOptions: [{ optionId: 'contract', assetId: stamp.assetId }, { optionId: 'company', assetId: companyStamp.assetId }] })
    const db = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    db.prepare("update seal_cases set summary_json = json_remove(summary_json, '$.feishuStampApproval') where feishu_batch_id = ?").run(imported.batch.id)
    db.close()
    const cases = imported.cases.map((record) => repository.getCase(record.id)!)
    expect(cases[0]?.stampRequirementStatus).toBe('needs_review')
    return { ...fixture, api: definitionApi, definition, companyStamp, owner, batch: imported.batch, cases }
  }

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

  it('persists admin mappings and resolves the same stamp option by company', async () => {
    const folderA = repository.createAssetFolder({ name: '甲公司' }, admin)
    const folderB = repository.createAssetFolder({ name: '乙公司' }, admin)
    const stampA = await repository.createAsset({
      buffer: pngBytes, originalName: 'a.png', mimeType: 'image/png', kind: 'stamp', name: '甲公司合同章', folderId: folderA.id,
    }, admin)
    const stampB = await repository.createAsset({
      buffer: pngBytes, originalName: 'b.png', mimeType: 'image/png', kind: 'stamp', name: '乙公司合同章', folderId: folderB.id,
    }, admin)
    store.upsertIdentityLink({ connectionId: 'tenant-a', feishuUserId: 'u-company-b', authUserId: 'operator-1' }, admin)
    const pdf = await PDFDocument.create()
    pdf.addPage([595, 842])
    const pdfBytes = Buffer.from(await pdf.save())
    const connection: FeishuConnectionConfig = {
      id: 'tenant-a', name: '租户 A', appId: 'cli-test', appSecret: 'secret', verificationToken: 'token',
      approvalCode: 'approval-1', oauthRedirectUrl: 'https://seal.test/callback',
      fields: { company: 'old-company', stampTypes: 'old-stamp', reason: 'old-reason', attachments: 'old-files' },
      companyOptions: { company_a: { companyName: '甲公司', folderId: folderA.id } },
      stampOptions: { contract: { assetId: stampA.assetId } },
    }
    const api = {
      subscribeApproval: vi.fn(),
      getApprovalDefinitionOptions: vi.fn(async () => [
        { id: 'company-widget', name: '公司主体', type: 'radioV2', options: [
          { id: 'company_a', label: '飞书甲公司' },
          { id: 'company_b', label: '飞书乙公司' },
        ] },
        { id: 'stamp-widget', name: '印章类型', type: 'checkboxV2', options: [{ id: 'contract', label: '合同专用章' }, { id: 'finance', label: '财务专用章' }] },
        { id: 'reason-widget', name: '用印事由', type: 'textarea', options: [] },
        { id: 'files-widget', name: '附件', type: 'attachmentV2', options: [] },
      ]),
      getApprovalInstance: vi.fn(async () => ({
        approval_code: 'approval-1', instance_code: 'instance-company-b', user_id: 'u-company-b', status: 'APPROVED',
        form: JSON.stringify([
          { id: 'company-widget', value: 'company_b' },
          { id: 'stamp-widget', value: ['contract'] },
          { id: 'reason-widget', value: '乙公司合同' },
          { id: 'files-widget', value: [{ name: '合同.pdf', url: 'https://open.feishu.cn/file' }] },
        ]),
      })),
      downloadAttachment: vi.fn(async () => ({ buffer: pdfBytes, originalName: '合同.pdf', mimeType: 'application/pdf' })),
    } as unknown as FeishuApiClient
    const importer = new FeishuApprovalImporter(repository, store, [connection], api, async (buffer) => buffer, async (buffer) => buffer)

    await importer.updateConnectionMapping('tenant-a', {
      expectedUpdatedAt: '',
      fields: { company: 'company-widget', stampTypes: 'stamp-widget', reason: 'reason-widget', attachments: 'files-widget' },
      companyOptions: {
        company_a: { companyName: '甲公司', folderId: folderA.id },
        company_b: { companyName: '乙公司', folderId: folderB.id },
      },
      stampMappings: {
        company_a: { contract: { assetId: stampA.assetId } },
        company_b: { contract: { assetId: stampB.assetId } },
      },
      ignoredStampOptionIds: ['finance'],
    }, admin)
    const savedMapping = importer.adminConnections()[0]
    expect(savedMapping.companyOptions).toEqual({
      company_a: { companyName: '飞书甲公司', folderId: folderA.id },
      company_b: { companyName: '飞书乙公司', folderId: folderB.id },
    })
    await expect(importer.updateConnectionMapping('tenant-a', {
      expectedUpdatedAt: '',
      fields: savedMapping.fields,
      companyOptions: savedMapping.companyOptions as Record<string, { companyName: string; folderId: string }>,
      stampMappings: savedMapping.stampMappings,
    }, admin)).rejects.toThrow('已被其他管理员更新')

    const restored = new FeishuApprovalImporter(repository, store, [connection], api, async (buffer) => buffer, async (buffer) => buffer)
    expect(restored.adminConnections()[0]).toEqual(expect.objectContaining({
      fields: expect.objectContaining({ company: 'company-widget' }),
      stampMappings: expect.objectContaining({ company_b: { contract: expect.objectContaining({ assetId: stampB.assetId }) } }),
      ignoredStampOptionIds: ['finance'],
    }))
    expect(restored.connection('tenant-a').ignoredStampOptionLabels).toEqual({ finance: '财务专用章' })
    const result = await restored.importInstance(restored.connection('tenant-a'), 'instance-company-b')
    expect(result.cases[0]).toEqual(expect.objectContaining({
      companyName: '飞书乙公司', companyFolderId: folderB.id, allowedStampAssetIds: [stampB.assetId],
    }))
  })

  it('rejects Feishu links to inactive users or users without sealing permissions', () => {
    repository.setPermissionOverrides('operator-1', {
      overrides: [{ key: 'case.finalize', effect: 'deny' }],
      actor: admin,
    })
    expect(() => store.upsertIdentityLink({
      connectionId: 'tenant-a', feishuUserId: 'viewer-user', authUserId: 'operator-1',
    }, admin)).toThrow('缺少接收和执行飞书用印任务所需的权限')

    repository.provisionPlatformUserProfile('inactive-1', { username: 'inactive', displayName: '停用用户' })
    const db = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    db.prepare("update seal_profiles set status = 'inactive' where auth_user_id = 'inactive-1'").run()
    db.close()
    expect(() => store.upsertIdentityLink({
      connectionId: 'tenant-a', feishuUserId: 'inactive-user', authUserId: 'inactive-1',
    }, admin)).toThrow('不能绑定已停用的 Seal 用户')
  })

  it('rechecks the linked user permissions before importing a later approval', async () => {
    const folder = repository.createAssetFolder({ name: '甲公司' }, admin)
    const stamp = await repository.createAsset({
      buffer: pngBytes,
      originalName: 'stamp.png',
      mimeType: 'image/png',
      kind: 'stamp',
      name: '合同专用章',
      folderId: folder.id,
    }, admin)
    store.upsertIdentityLink({
      connectionId: 'tenant-a', feishuUserId: 'u-1', authUserId: 'operator-1',
    }, admin)
    repository.setPermissionOverrides('operator-1', {
      overrides: [{ key: 'case.finalize', effect: 'deny' }],
      actor: admin,
    })

    await expect(store.importApproval({
      connectionId: 'tenant-a',
      approvalCode: 'approval-1',
      instanceCode: 'instance-after-role-change',
      applicantFeishuUserId: 'u-1',
      companyName: '甲公司',
      companyFolderId: folder.id,
      title: '采购合同用印',
      sealReason: '年度采购合同',
      allowedStampAssetIds: [stamp.assetId],
      attachments: [{ buffer: Buffer.from('not-used'), originalName: 'one.pdf', mimeType: 'application/pdf' }],
      pdfConverter: async (buffer) => buffer,
      previewPdfRenderer: async (buffer) => buffer,
    })).rejects.toThrow('已缺少接收或执行用印任务所需的权限')
  })

  it('validates and encrypts an explicitly configured Feishu connection without returning secrets', async () => {
    const api = { subscribeApproval: vi.fn(async () => undefined) } as unknown as FeishuApiClient
    const importer = new FeishuApprovalImporter(
      repository, store, [], api, async (buffer) => buffer, async (buffer) => buffer,
    )
    const saved = await importer.updateConnection({
      id: 'tenant-a',
      expectedUpdatedAt: '',
      name: '主体 A 飞书',
      appId: 'cli-test-a',
      appSecret: 'app-secret-that-must-stay-private',
      verificationToken: 'verification-token-that-must-stay-private',
      tenantKey: 'tenant-key-a',
      approvalCode: 'approval-1',
      oauthRedirectUrl: 'https://seal.test/trada/seal/api/integrations/feishu/tenant-a/oauth/callback',
      enabled: true,
    }, admin)

    expect(api.subscribeApproval).toHaveBeenCalledOnce()
    expect(saved).toEqual(expect.objectContaining({
      id: 'tenant-a', appId: 'cli-test-a', appSecretConfigured: true, verificationTokenConfigured: true,
    }))
    expect(saved).not.toHaveProperty('appSecret')
    expect(saved).not.toHaveProperty('verificationToken')

    const db = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    const row = db.prepare(
      'select app_secret_ciphertext, verification_token_ciphertext from seal_feishu_connections where id = ?',
    ).get('tenant-a') as { app_secret_ciphertext: string; verification_token_ciphertext: string }
    db.close()
    expect(row.app_secret_ciphertext).not.toContain('app-secret-that-must-stay-private')
    expect(row.verification_token_ciphertext).not.toContain('verification-token-that-must-stay-private')

    const restored = new FeishuApprovalImporter(
      repository, store, [], api, async (buffer) => buffer, async (buffer) => buffer,
    )
    expect(restored.connection('tenant-a')).toEqual(expect.objectContaining({
      appSecret: 'app-secret-that-must-stay-private',
      verificationToken: 'verification-token-that-must-stay-private',
    }))

    const bootstrappedConnection: FeishuConnectionConfig = {
      ...restored.connection('tenant-a'),
      fields: { company: 'company-widget', stampTypes: 'stamp-widget', reason: 'reason-widget', attachments: 'files-widget' },
      companyOptions: { company_a: { companyName: '甲公司', folderId: 'folder-a' } },
      stampMappings: { company_a: { contract: { assetId: 'stamp-a' } } },
    }
    const restoredWithBootstrapMapping = new FeishuApprovalImporter(
      repository, store, [bootstrappedConnection], api, async (buffer) => buffer, async (buffer) => buffer,
    )
    expect(restoredWithBootstrapMapping.adminConnections()[0]).toEqual(expect.objectContaining({
      fields: bootstrappedConnection.fields,
      companyOptions: bootstrappedConnection.companyOptions,
      stampMappings: bootstrappedConnection.stampMappings,
    }))
  })

  it('keeps an incomplete per-admin connection draft encrypted and consumes it after validation', async () => {
    const api = { subscribeApproval: vi.fn(async () => undefined) } as unknown as FeishuApiClient
    const importer = new FeishuApprovalImporter(
      repository, store, [], api, async (buffer) => buffer, async (buffer) => buffer,
    )

    const draft = importer.saveConnectionDraft({
      id: 'tenant-draft',
      name: '草稿租户',
      appId: 'cli-draft',
      appSecret: 'draft-app-secret',
      verificationToken: 'draft-verification-token',
      tenantKey: '',
      approvalCode: '',
      oauthRedirectUrl: '',
      enabled: true,
    }, admin)

    expect(draft).toEqual(expect.objectContaining({
      id: 'tenant-draft',
      appSecretConfigured: true,
      verificationTokenConfigured: true,
    }))
    expect(draft).not.toHaveProperty('appSecret')
    expect(draft).not.toHaveProperty('verificationToken')
    expect(importer.adminConnections()).toHaveLength(0)
    repository.provisionPlatformUserProfile('admin-2', { username: 'admin2', displayName: '另一位管理员' })
    const otherAdmin = { authUserId: 'admin-2', username: 'admin2', displayName: '另一位管理员' }
    repository.setSealRole('admin-2', { actor: admin, role: 'admin' })
    expect(importer.adminConnectionDraft(otherAdmin)).toBeNull()

    const db = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    const storedDraft = db.prepare(
      'select app_secret_ciphertext, verification_token_ciphertext from seal_feishu_connection_drafts where auth_user_id = ?',
    ).get(admin.authUserId) as { app_secret_ciphertext: string; verification_token_ciphertext: string }
    db.close()
    expect(storedDraft.app_secret_ciphertext).not.toContain('draft-app-secret')
    expect(storedDraft.verification_token_ciphertext).not.toContain('draft-verification-token')

    const finalInput = {
      id: 'tenant-draft',
      expectedUpdatedAt: '',
      name: '草稿租户',
      appId: 'cli-draft',
      appSecret: '',
      verificationToken: '',
      tenantKey: '',
      approvalCode: 'approval-draft',
      oauthRedirectUrl: 'https://seal.test/trada/seal/api/integrations/feishu/tenant-draft/oauth/callback',
      enabled: true,
    }
    const failureDb = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    failureDb.exec(`
      create trigger reject_draft_consumption
      before delete on seal_feishu_connection_drafts
      begin
        select raise(abort, 'draft delete failed');
      end;
    `)
    failureDb.close()

    await expect(importer.updateConnection(finalInput, admin)).rejects.toThrow('draft delete failed')
    expect(store.getConnectionConfig('tenant-draft')).toBeNull()
    expect(importer.adminConnectionDraft(admin)).toEqual(expect.objectContaining({ id: 'tenant-draft' }))

    const recoveryDb = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    recoveryDb.exec('drop trigger reject_draft_consumption')
    recoveryDb.close()
    const saved = await importer.updateConnection(finalInput, admin)

    expect(saved).toEqual(expect.objectContaining({ id: 'tenant-draft', appSecretConfigured: true }))
    expect(importer.adminConnectionDraft(admin)).toBeNull()
  })
})
