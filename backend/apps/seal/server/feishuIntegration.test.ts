import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { describe, expect, it, vi } from 'vitest'
import { createFeishuApiClient, FeishuApprovalImporter } from './feishuIntegration.js'
import type { FeishuApiClient, FeishuConnectionConfig } from './feishuIntegration.js'
import type { SealActor, Repository } from './repository.js'
import type { FeishuStore } from './feishuStore.js'
import { pngBytes, registerFeishuImporterFixture } from '../tests/fixtures/feishuIntegrationTestFixture.js'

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

  let repository: Repository
  let store: FeishuStore
  let admin: SealActor
  let runtimeDir = ''
  registerFeishuImporterFixture({
    onReady: (state) => {
      repository = state.repository
      store = state.store
      admin = state.admin
      runtimeDir = state.runtimeDir
    },
    currentState: () => ({ repository, store }),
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
})
