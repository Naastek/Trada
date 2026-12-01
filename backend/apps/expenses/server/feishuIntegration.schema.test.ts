import ExcelJS from 'exceljs'
import request from 'supertest'
import { join, resolve } from 'node:path'
import { createApp } from './createApp.js'
import { createRepository } from './repository.js'
import { ExpensesFeishuIntegration } from './feishuIntegration.js'
import { readFileSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { PDFDocument } from 'pdf-lib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFeishuIntegrationFixture } from '../tests/fixtures/feishuIntegrationFixture.js'

const { directories, testServers, actor, admin, config, nativeAccountDefinition, textAccountDefinition, conditionalTextAccountDefinition, connectDefinition, mixedExpenseConnectDefinition, guanghuiDefinition, activityInstance, travelInstance, tripGroupTravelInstance, fixture } = createFeishuIntegrationFixture()
afterEach(async () => { await testServers.closeAll(); await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))) })

describe('Expenses Feishu integration', () => {

  it('persists two same-category groups and submits their own scoped approvals in separate detail rows', async () => {
    const { api, integration: fixtureIntegration, directory, sourcePath } = await fixture()
    fixtureIntegration.close()
    const sqlitePath = join(directory, 'groups.sqlite')
    const now = () => new Date('2026-07-19T08:00:00+08:00')
    const storageDir = join(directory, 'uploads')
    let repository = createRepository({ sqlitePath })
    const openIntegration = () => new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', api, { now, storageDir, pdfFontPath: resolve('server/assets/NotoSansCJKsc-Regular.otf') })
    let integration = openIntegration()
    let server: Awaited<ReturnType<typeof testServers.listen>> | undefined
    try {
      const categoryOptions = Object.fromEntries(repository.effectiveRules().categories.map(({ name }) => [name, config().categoryOptions[name] ?? name]))
      const definition = mixedExpenseConnectDefinition()
      const details = definition.form.find((widget) => widget.id === config().fields.details)!
      const categoryWidget = details.children!.find((widget) => widget.id === config().fields.detailType)!
      categoryOptions['招待费'] = 'entertainment-option'
      categoryOptions['团建费'] = 'team-building-option'
      categoryWidget.option = Object.entries(categoryOptions).map(([text, value]) => ({ text, value }))
      const approvalWidget = details.children!.find((widget) => widget.id === 'activity-connect')!
      Object.assign(approvalWidget, { option: { definitionIds: ['activity-approval'] } })
      api.getApprovalDefinition.mockResolvedValue(definition)
      const candidate = (instanceCode: string, approvalCode: string, definitionId: string, userId = 'feishu-user-1') => ({
        approval: { code: approvalCode, approval_id: definitionId, name: '活动经费申请' },
        instance: { code: instanceCode, user_id: userId, serial_id: instanceCode, status: 'APPROVED', start_time: '1784851200000' },
      })
      api.queryApprovalInstances.mockResolvedValue([
        candidate('activity-A', 'activity-approval', '9000000000000000001'),
        candidate('activity-B', 'activity-approval', '9000000000000000001'),
        candidate('wrong-flow', 'another-approval', '9000000000000000002'),
        candidate('wrong-owner', 'activity-approval', '9000000000000000001', 'another-user'),
      ])
      api.getApprovalInstance.mockResolvedValue(activityInstance('交际应酬（招待）', '测试招待'))
      integration.saveConnection({ ...config(), categoryOptions }, admin)
      await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '测试用户', accountOptionId: 'bank-option-1' }, admin)
      const batch = repository.createBatch('分组验收', actor, { connectionId: 'primary', approvalCode: 'approval-1' })
      const invoices = ['a', 'b', 'c'].map((id, index) => ({
        id, kind: 'invoice' as const, originalFilename: `${id}.pdf`, storedPath: sourcePath, storedSizeBytes: readFileSync(sourcePath).length, classificationCategory: '招待费',
        classificationStatus: 'confirmed' as const, extractedTextExcerpt: '', matchedItemTypeKeys: [], recognitionMethod: 'pdf_text' as const,
        amountCents: (index + 1) * 100, amountVerificationStatus: 'verified' as const,
      }))
      repository.addBatchItems(batch.id, actor.authUserId, invoices, actor)
      const path = `/api/batches/${batch.id}`
      const startServer = async () => {
        server = await testServers.listen(createApp(repository, { authOverride: actor, feishuIntegration: integration, storageDir, now }))
        return request(server)
      }
      let http = await startServer()
      let draft = (await http.get(path).expect(200)).body.batch
      const groups = [{ id: 'group-a', category: '招待费', itemIds: ['a', 'c'] }, { id: 'group-b', category: '招待费', itemIds: ['b'] }]
      await http.patch(`${path}/invoice-groups`).send({ expectedUpdatedAt: draft.updated_at, groups: [...groups, { ...groups[1], id: 'duplicate' }] }).expect(400)
      draft = (await http.patch(`${path}/invoice-groups`).send({ expectedUpdatedAt: draft.updated_at, groups }).expect(200)).body.batch
      const options = (await http.get(`${path}/feishu/invoice-group-options?connectionId=primary&groupId=group-a`).expect(200)).body.connectFields
      expect(options).toHaveLength(1)
      expect(options[0].options.map((option: { instanceCode: string }) => option.instanceCode)).toEqual(['activity-A', 'activity-B'])
      expect(api.getApprovalInstance).not.toHaveBeenCalledWith(expect.anything(), 'wrong-flow')
      const bind = (groupId: string, instanceCode: string) => http.patch(`${path}/invoice-groups`).send({
        expectedUpdatedAt: draft.updated_at, selection: { groupId, widgetId: 'activity-connect', instanceCode },
      })
      await bind('group-a', 'wrong-flow').expect(409)
      draft = (await bind('group-a', 'activity-A').expect(200)).body.batch
      draft = (await bind('group-b', 'activity-B').expect(200)).body.batch

      await testServers.closeAll()
      integration.close()
      repository.close()
      repository = createRepository({ sqlitePath })
      integration = openIntegration()
      http = await startServer()
      const reopened = (await http.get(path).expect(200)).body.batch
      expect(reopened.invoiceApprovalGroups).toEqual(draft.invoiceApprovalGroups)
      const preview = (await http.get(`${path}/feishu/preview?connectionId=primary`).expect(200)).body
      expect(preview.details).toMatchObject([{ groupId: 'group-a', amountCents: 400, invoiceCount: 2 }, { groupId: 'group-b', amountCents: 200, invoiceCount: 1 }])
      expect(preview.totalAmountCents).toBe(600)
      await http.post(`${path}/feishu/submit`).send({
        ...preview, reviewedItemIds: ['a', 'b', 'c'],
        connectSelections: { 'activity-connect:entertainment-option:group-a': 'activity-B' },
      }).expect(200)
      const form = api.createInstance.mock.calls[0]?.[1].form as Array<{ id: string; value: unknown[][] }>
      expect(form.find((field) => field.id === config().fields.details)?.value.map((row) => row.filter((widget) => ['activity-connect', config().fields.detailAmount].includes((widget as { id: string }).id)))).toEqual([
        [{ id: config().fields.detailAmount, type: 'amount', value: 4 }, { id: 'activity-connect', type: 'connect', value: ['activity-A'] }],
        [{ id: config().fields.detailAmount, type: 'amount', value: 2 }, { id: 'activity-connect', type: 'connect', value: ['activity-B'] }],
      ])
      const workbook = new ExcelJS.Workbook()
      const xlsx = api.uploadFile.mock.calls.find(([, name]) => name === '报销明细.xlsx')
      expect(xlsx).toBeDefined()
      await workbook.xlsx.load((xlsx as unknown as [unknown, string, Buffer])[2] as unknown as ExcelJS.Buffer)
      const sheet = workbook.getWorksheet('报销台账')!
      expect([2, 3, 4].map((row) => [sheet.getCell(`J${row}`).value, sheet.getCell(`K${row}`).value])).toEqual([
        ['发票组 1', '活动经费申请 #activity-A'], ['发票组 2', '活动经费申请 #activity-B'], ['发票组 1', '活动经费申请 #activity-A'],
      ])
      expect((await http.get(path).expect(200)).body.batch).toMatchObject({ status: 'submitted', invoiceApprovalGroups: reopened.invoiceApprovalGroups })
    } finally {
      if (server) await testServers.closeAll()
      integration.close()
      repository.close()
    }
  })

  it('encrypts the app secret, verifies widget ids, and never returns the secret', async () => {
    const { api, integration } = await fixture()
    const saved = integration.saveConnection(config(), admin)
    expect(saved).not.toHaveProperty('appSecret')
    expect(integration.getStatus(admin).connections[0]).not.toHaveProperty('appSecret')
    expect(await integration.verifyConnection(admin)).toMatchObject({ ok: true, checkedFields: 8 })
    await expect(integration.subscribeApproval(admin)).resolves.toMatchObject({ ok: true, approvalCode: 'approval-1' })
    expect(api.subscribeApproval).toHaveBeenCalledTimes(1)
    await expect(integration.subscribeApproval(actor)).rejects.toThrow('仅系统管理员')
    expect(await integration.availableOptions(actor)).toMatchObject({ accountOptions: [{ value: 'bank-option-1', label: '工资卡' }] })
    const sqliteBytes = readFileSync((integration as unknown as { db: object }).db ? directories[0] + '/expenses.sqlite' : '')
    expect(sqliteBytes.includes(Buffer.from('app-secret'))).toBe(false)
    expect(sqliteBytes.includes(Buffer.from('verification-token'))).toBe(false)
    integration.close()
  })

  it('blocks unsupported native account controls before they can create incomplete detail and print views', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    api.getApprovalDefinition.mockResolvedValue(nativeAccountDefinition())

    await expect(integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: '' }, admin)).rejects.toThrow('创建审批实例 API 不支持原生“收款账户（account）”控件')
    await expect(integration.verifyConnection(admin)).rejects.toThrow('创建审批实例 API 不支持原生“收款账户（account）”控件')
    await expect(integration.readDefinition(admin)).rejects.toThrow('请在飞书审批定义中改用多行文本控件')
    await expect(integration.preview('batch-1', actor)).rejects.toThrow('否则会导致账户及其他表单内容在详情或打印中缺失')
    expect(api.createInstance).not.toHaveBeenCalled()
    integration.close()
  })

  it('reads and infers widget and option ids from an unsaved encrypted draft', async () => {
    const { api, integration } = await fixture()
    api.getApprovalDefinition.mockResolvedValueOnce(textAccountDefinition())
    integration.saveConnectionDraft({ ...config(), fields: { reason: '', details: '', detailType: '', detailContent: '', detailDate: '', detailAmount: '', account: '', attachments: '' }, categoryOptions: {} }, admin)

    const result = await integration.readDefinition(admin)

    expect(result).toMatchObject({
      definitionName: '费用报销',
      fields: { ...config().fields, company: 'company' },
      categoryOptions: { 差旅费: 'travel-option', 交通费: 'transport-option' },
      categoryChoices: [{ value: 'travel-option', label: '差旅费' }, { value: 'transport-option', label: '交通费' }],
      accountChoices: [],
      accountWidgetType: 'textarea',
      companyChoices: [
        { value: 'company-1', label: '恒伟实创（上海）食品科技有限公司' },
        { value: 'company-2', label: '上海实创食品科技有限公司' },
      ],
      companyWidgetType: 'radioV2',
    })
    expect(api.getApprovalDefinition).toHaveBeenCalledWith(expect.objectContaining({ appId: 'cli_test', approvalCode: 'approval-1' }))
    integration.close()
  })

  it('recognizes Guanghui total amount without changing the Shanghai workflow mapping', async () => {
    const { api, integration } = await fixture()
    api.getApprovalDefinition.mockResolvedValueOnce(guanghuiDefinition())
    integration.saveConnectionDraft({
      ...config(),
      id: 'guanghui',
      name: '广荟食品',
      appId: 'cli_guanghui',
      appSecret: 'guanghui-secret',
      fields: { reason: '', details: '', detailType: '', detailContent: '', detailDate: '', detailAmount: '', account: '', attachments: '' },
      categoryOptions: {},
    }, admin)

    await expect(integration.readDefinition(admin, 'guanghui')).resolves.toMatchObject({
      fields: { detailAmount: 'guanghui-total-amount' },
    })
    integration.close()
  })

  it('exposes Guanghui-only required fields without adding them to the Shanghai preview', async () => {
    const { api, integration, repository } = await fixture()
    const definition = guanghuiDefinition()
    const account = definition.form.find((widget) => widget.id === config().fields.account)!
    account.type = 'radioV2'
    account.option = [{ value: 'bank-option-1', text: '工资卡' }]
    const shanghaiDefinition = nativeAccountDefinition()
    const shanghaiAccount = shanghaiDefinition.form.find((widget) => widget.id === config().fields.account)!
    shanghaiAccount.type = 'radioV2'
    shanghaiAccount.option = [{ value: 'bank-option-1', text: '工资卡' }]
    api.getApprovalDefinition.mockImplementation(async (connection) => connection.id === 'guanghui' ? definition : shanghaiDefinition)
    integration.saveConnection({ ...config(), name: '上海实创', fields: { ...config().fields, company: 'company' } }, admin)
    integration.saveConnection({
      ...config(),
      id: 'guanghui',
      name: '广荟食品',
      appId: 'cli_guanghui',
      appSecret: 'guanghui-secret',
      fields: { ...config().fields, company: '', detailAmount: 'guanghui-total-amount' },
    }, admin)
    await integration.upsertIdentityLink({ connectionId: 'primary', authUserId: actor.authUserId, feishuUserId: 'shanghai-user', feishuUserName: '上海用户', accountOptionId: 'bank-option-1' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'guanghui', authUserId: actor.authUserId, feishuUserId: 'guanghui-user', feishuUserName: '广荟用户', accountOptionId: 'bank-option-1' }, admin)

    integration.selectBatchTarget('batch-1', 'guanghui', repository.getBatch('batch-1', actor.authUserId)!.updated_at, actor)
    const guanghui = await integration.preview('batch-1', actor, 'guanghui')
    expect(guanghui.workflowFields).toEqual(expect.arrayContaining([
      expect.objectContaining({ widgetId: 'guanghui-company', selectionKey: 'guanghui-company', name: '公司名称', type: 'radioV2', placement: 'topLevel' }),
      expect.objectContaining({ widgetId: 'guanghui-business-type', name: '业务类型', placement: 'topLevel' }),
      expect.objectContaining({ widgetId: 'guanghui-reimbursement-method', name: '报销方式', placement: 'topLevel' }),
      expect.objectContaining({ widgetId: 'guanghui-vat-special', selectionKey: 'guanghui-vat-special:travel-option', name: '是否增值税专票', placement: 'detailRow', categories: ['差旅费'] }),
      expect.objectContaining({ widgetId: 'guanghui-tax-rate', selectionKey: 'guanghui-tax-rate:transport-option', name: '税率', placement: 'detailRow', categories: ['交通费'], visibleWhen: { selectionKey: 'guanghui-vat-special:transport-option', values: ['vat-yes'] } }),
    ]))
    integration.selectBatchTarget('batch-1', 'primary', repository.getBatch('batch-1', actor.authUserId)!.updated_at, actor)
    await expect(integration.preview('batch-1', actor, 'primary')).resolves.toMatchObject({ workflowFields: [] })
    integration.close()
  })

  it('validates and submits Guanghui workflow values only on the Guanghui connection', async () => {
    const { api, integration, repository } = await fixture()
    const definition = guanghuiDefinition()
    const account = definition.form.find((widget) => widget.id === config().fields.account)!
    account.type = 'radioV2'
    account.option = [{ value: 'bank-option-1', text: '工资卡' }]
    api.getApprovalDefinition.mockResolvedValue(definition)
    integration.saveConnection({
      ...config(),
      id: 'guanghui',
      name: '广荟食品',
      appId: 'cli_guanghui',
      appSecret: 'guanghui-secret',
      fields: { ...config().fields, company: '', detailAmount: 'guanghui-total-amount' },
    }, admin)
    await integration.upsertIdentityLink({ connectionId: 'guanghui', authUserId: actor.authUserId, feishuUserId: 'guanghui-user', feishuUserName: '广荟用户', accountOptionId: 'bank-option-1' }, admin)
    integration.selectBatchTarget('batch-1', 'guanghui', repository.getBatch('batch-1', actor.authUserId)!.updated_at, actor)
    const preview = await integration.preview('batch-1', actor, 'guanghui')
    const workflowValues = {
      'guanghui-company': 'guanghui-food',
      'guanghui-business-type': 'daily-expense',
      'guanghui-reimbursement-method': 'employee',
      'guanghui-vat-special:travel-option': 'vat-yes',
      'guanghui-net-amount:travel-option': '100',
      'guanghui-tax-rate:travel-option': 'tax-6',
      'guanghui-tax-amount:travel-option': '6',
      'guanghui-vat-special:transport-option': 'vat-no',
    }

    await expect(integration.submit('batch-1', actor, { ...preview, workflowValues: {} })).rejects.toThrow('请选择公司名称')
    await integration.submit('batch-1', actor, { ...preview, workflowValues })

    const form = api.createInstance.mock.calls[0]![1].form as Array<{ id: string; type: string; value: unknown }>
    expect(form).toEqual(expect.arrayContaining([
      { id: 'guanghui-company', type: 'radioV2', value: 'guanghui-food' },
      { id: 'guanghui-business-type', type: 'radioV2', value: 'daily-expense' },
      { id: 'guanghui-reimbursement-method', type: 'radioV2', value: 'employee' },
    ]))
    const detailRows = form.find((field) => field.id === config().fields.details)!.value as Array<Array<{ id: string; type: string; value: unknown }>>
    expect(detailRows[0]).toEqual(expect.arrayContaining([
      { id: 'guanghui-vat-special', type: 'radioV2', value: 'vat-yes' },
      { id: 'guanghui-net-amount', type: 'number', value: 100 },
      { id: 'guanghui-tax-rate', type: 'radioV2', value: 'tax-6' },
      { id: 'guanghui-tax-amount', type: 'number', value: 6 },
    ]))
    expect(detailRows[1]).toContainEqual({ id: 'guanghui-vat-special', type: 'radioV2', value: 'vat-no' })
    expect(detailRows[1]).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: 'guanghui-tax-amount' })]))
    integration.close()
  })

  it('uses Guanghui form types for classification and submits their option IDs alongside legacy invoices', async () => {
    const { api, integration: fixtureIntegration, directory, sourcePath } = await fixture()
    fixtureIntegration.close()
    const sqlitePath = join(directory, 'expense-types.sqlite')
    const repository = createRepository({ sqlitePath })
    const storageDir = join(directory, 'uploads')
    const integration = new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', api, {
      storageDir, pdfFontPath: resolve('server/assets/NotoSansCJKsc-Regular.otf'),
    })
    try {
      const guanghui = guanghuiDefinition()
      const type = guanghui.form.find((widget) => widget.id === config().fields.details)!.children!.find((widget) => widget.id === config().fields.detailType)!
      type.option = [
        { value: 'travel-option', text: '差旅费' }, { value: 'transport-option', text: '市内交通费' },
        { value: 'gh-training', text: '培训费' }, { value: 'gh-office', text: '办公费' },
      ]
      const shanghai = nativeAccountDefinition()
      api.getApprovalDefinition.mockImplementation(async (connection) => connection.id === 'guanghui' ? guanghui : shanghai)
      integration.saveConnection(config(), admin)
      integration.saveConnection({
        ...config(), id: 'guanghui', name: '广荟食品', tenantKey: 'guanghui-tenant',
        fields: { ...config().fields, detailAmount: 'guanghui-total-amount' },
      }, admin)
      await integration.upsertIdentityLink({ connectionId: 'guanghui', authUserId: actor.authUserId, feishuUserId: 'guanghui-user', feishuUserName: '广荟用户', accountOptionId: 'bank-option-1' }, admin)
      const batch = repository.createBatch('差旅报销', actor, { connectionId: 'guanghui', approvalCode: 'approval-1' })
      repository.addBatchItems(batch.id, actor.authUserId, [
        ['old-transport', '交通费'], ['new-transport', '交通费'], ['training', '差旅费'], ['travel', '差旅费'],
      ].map(([id, classificationCategory], index) => ({
        id, kind: 'invoice', originalFilename: `${id}.pdf`, storedPath: sourcePath, storedSizeBytes: 100,
        classificationCategory, classificationStatus: 'confirmed', extractedTextExcerpt: '',
        recognitionMethod: 'pdf_text', amountCents: (index + 1) * 100, amountVerificationStatus: 'verified',
      })), actor)
      const http = request(await testServers.listen(createApp(repository, { authOverride: actor, feishuIntegration: integration, storageDir })))
      const path = `/api/batches/${batch.id}`
      await http.get(`${path}/feishu/expense-types`).expect(200, {
        categoryOptions: [
          { value: 'travel-option', label: '差旅费', hasDetailConnect: false, detailConnectRequired: false },
          { value: 'transport-option', label: '市内交通费', hasDetailConnect: false, detailConnectRequired: false },
          { value: 'gh-training', label: '培训费', hasDetailConnect: false, detailConnectRequired: false },
          { value: 'gh-office', label: '办公费', hasDetailConnect: false, detailConnectRequired: false },
        ],
      })
      await http.patch(`${path}/items/category`).send({ item_ids: ['training'], category: '固定资产' }).expect(400)
      await http.patch(`${path}/items/training`).send({ classification_category: '培训费', amount: 3, confirm_information: true }).expect(200)
      await http.patch(`${path}/items/category`).send({ item_ids: ['new-transport'], category: '市内交通费' }).expect(200)
      await http.patch(`${path}/items/new-transport`).send({ amount: 2, confirm_information: true }).expect(200)
      const currentOptions = type.option
      type.option = currentOptions.filter(({ value }) => value !== 'gh-training')
      const stalePreview = await http.get(`${path}/feishu/preview?connectionId=guanghui`).expect(409)
      expect(stalePreview.body.message).toContain('培训费')
      type.option = currentOptions
      const preview = (await http.get(`${path}/feishu/preview?connectionId=guanghui`).expect(200)).body
      expect(preview.details).toMatchObject([
        { reimbursementType: '市内交通费', invoiceCount: 2, amountCents: 300 },
        { reimbursementType: '培训费', amountCents: 300 },
        { reimbursementType: '差旅费', amountCents: 400 },
      ])
      await http.post(`${path}/feishu/submit`).send({
        ...preview, reviewedItemIds: ['old-transport', 'new-transport', 'training', 'travel'],
        workflowValues: {
          'guanghui-company': 'guanghui-food', 'guanghui-business-type': 'daily-expense',
          'guanghui-reimbursement-method': 'employee', 'guanghui-vat-special:travel-option': 'vat-no',
          'guanghui-vat-special:transport-option': 'vat-no', 'guanghui-vat-special:gh-training': 'vat-no',
        },
      }).expect(200)
      expect(api.createInstance).toHaveBeenCalledTimes(1)
      expect(api.createInstance.mock.calls[0]?.[0]).toMatchObject({ id: 'guanghui' })
      const form = api.createInstance.mock.calls[0]?.[1].form as Array<{ id: string; value: Array<Array<{ id: string; value: string }>> }>
      expect(form.find((field) => field.id === config().fields.details)?.value.map((row) => row.find((field) => field.id === config().fields.detailType)?.value))
        .toEqual(['transport-option', 'gh-training', 'travel-option'])
      expect(repository.getBatchDetail(batch.id, actor.authUserId)?.items[0]?.classification_category).toBe('交通费')
    } finally {
      await testServers.closeAll()
      integration.close()
      repository.close()
    }
  })

  it('replaces a stale company mapping only with the unique exact top-level field', async () => {
    const { api, integration } = await fixture()
    const changedDefinition = nativeAccountDefinition()
    const oldCompany = changedDefinition.form.find((widget) => widget.id === 'company')!
    oldCompany.id = 'company-old'
    oldCompany.name = '原所属主体'
    const account = changedDefinition.form.find((widget) => widget.id === config().fields.account)!
    account.type = 'radioV2'
    account.option = [{ value: 'bank-option-1', text: '工资卡' }]
    changedDefinition.form.unshift({
      id: 'company-current',
      name: '所属公司',
      type: 'radioV2',
      required: true,
      option: [{ value: 'company-current-1', text: '上海实创食品科技有限公司' }],
    })
    api.getApprovalDefinition.mockResolvedValue(changedDefinition)
    integration.saveConnection({ ...config(), fields: { ...config().fields, company: 'company-old' } }, admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)

    await expect(integration.verifyConnection(admin)).rejects.toThrow('company=名称“原所属主体”')
    await expect(integration.preview('batch-1', actor)).rejects.toThrow('company=名称“原所属主体”')
    await expect(integration.readDefinition(admin)).resolves.toMatchObject({
      fields: { company: 'company-current' },
      companyChoices: [{ value: 'company-current-1', label: '上海实创食品科技有限公司' }],
    })

    integration.saveConnection({ ...config(), fields: { ...config().fields, company: 'company-current' } }, admin)
    changedDefinition.form.unshift({
      id: 'company-duplicate',
      name: '所属公司',
      type: 'radioV2',
      required: true,
      option: [{ value: 'company-duplicate-1', text: '重复公司选项' }],
    })
    await expect(integration.verifyConnection(admin)).rejects.toThrow('存在多个“所属公司”控件')
    await expect(integration.preview('batch-1', actor)).rejects.toThrow('存在多个“所属公司”控件')
    integration.close()
  })

  it('reloads the mapped company choices for every preview and rejects a stale company selection', async () => {
    const { api, integration } = await fixture()
    const initialDefinition = nativeAccountDefinition()
    const account = initialDefinition.form.find((widget) => widget.id === config().fields.account)!
    account.type = 'radioV2'
    account.option = [{ value: 'bank-option-1', text: '工资卡' }]
    api.getApprovalDefinition.mockResolvedValue(initialDefinition)
    integration.saveConnectionDraft({ ...config(), fields: { reason: '', details: '', detailType: '', detailContent: '', detailDate: '', detailAmount: '', account: '', attachments: '' }, categoryOptions: {} }, admin)
    const read = await integration.readDefinition(admin)
    integration.saveConnection({ ...config(), fields: read.fields }, admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)

    const initialPreview = await integration.preview('batch-1', actor)
    expect(initialPreview.companyField).toEqual({
      widgetId: 'company',
      name: '所属公司',
      required: true,
      options: [
        { value: 'company-1', label: '恒伟实创（上海）食品科技有限公司' },
        { value: 'company-2', label: '上海实创食品科技有限公司' },
      ],
    })
    await expect(integration.submit('batch-1', actor, initialPreview)).rejects.toThrow('请选择所属公司')

    const changedDefinition = structuredClone(initialDefinition)
    const changedCompany = changedDefinition.form.find((widget) => widget.id === 'company')!
    changedCompany.option = [{ value: 'company-3', text: '上海实创新主体' }]
    api.getApprovalDefinition.mockResolvedValue(changedDefinition)
    await expect(integration.submit('batch-1', actor, { ...initialPreview, companyOptionId: 'company-1' })).rejects.toThrow('飞书审批定义已变化，请重新预览后提交')

    const refreshedPreview = await integration.preview('batch-1', actor)
    await integration.submit('batch-1', actor, { ...refreshedPreview, companyOptionId: 'company-3' })
    expect(api.createInstance.mock.calls[0]?.[1].form).toContainEqual({ id: 'company', type: 'radioV2', value: 'company-3' })
    expect(api.getApprovalDefinition.mock.calls.length).toBeGreaterThanOrEqual(5)
    integration.close()
  })

  it('reads the approval workflow name from the official approval_name response field', async () => {
    const { api, integration } = await fixture()
    api.getApprovalDefinition.mockResolvedValueOnce({ ...textAccountDefinition(), name: undefined, approval_name: '费用报销' })
    integration.saveConnectionDraft({ ...config(), approvalName: '' }, admin)

    await expect(integration.readDefinition(admin)).resolves.toMatchObject({ definitionName: '费用报销' })
    integration.close()
  })

  it('loads category-specific connect choices and validates them before submission', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    api.getApprovalDefinition.mockResolvedValue(connectDefinition())
    api.queryApprovalInstances.mockResolvedValue([
      { approval: { approval_id: 'travel-definition', code: 'travel-approval', name: '出差申请' }, instance: { code: 'travel-instance', user_id: 'feishu-user-1', status: 'approved', title: '上海出差', serial_id: '20260719001', start_time: '1784419200000' } },
      { approval: { approval_id: 'transport-definition', code: 'transport-approval', name: '外出申请' }, instance: { code: 'transport-instance', user_id: 'feishu-user-1', status: 'approved', title: '客户拜访', serial_id: '20260719002', start_time: '1784505600000' } },
      { approval: { approval_id: 'travel-definition', code: 'travel-approval', name: '出差申请' }, instance: { code: 'other-user-instance', user_id: 'another-user', status: 'approved', title: '他人出差' } },
    ])
    api.getApprovalInstance.mockImplementation(async (_connection, instanceCode) => ({ approval_code: instanceCode === 'travel-instance' ? 'travel-approval' : 'transport-approval', user_id: 'feishu-user-1', status: 'APPROVED' }))
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)

    const preview = await integration.preview('batch-1', actor)

    expect(api.queryApprovalInstances).toHaveBeenCalledWith(expect.anything(), 'feishu-user-1')
    expect(preview.connectFields).toEqual([
      expect.objectContaining({ widgetId: 'travel-connect', selectionKey: 'travel-connect:travel-option', name: '差旅费 → 出差申请', categories: ['差旅费'], options: [expect.objectContaining({ instanceCode: 'travel-instance', title: '上海出差' })] }),
      expect.objectContaining({ widgetId: 'transport-connect', selectionKey: 'transport-connect:transport-option', name: '交通费 → 外出申请', categories: ['交通费'], options: [expect.objectContaining({ instanceCode: 'transport-instance', title: '客户拜访' })] }),
    ])
    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow('请选择差旅费 → 出差申请')
    await integration.submit('batch-1', actor, { ...preview, connectSelections: { 'travel-connect:travel-option': 'travel-instance', 'transport-connect:transport-option': 'transport-instance' } })
    const submittedForm = api.createInstance.mock.calls[0]?.[1].form as Array<{ id: string; value?: unknown[][] }>
    const submittedDetails = submittedForm.find((widget) => widget.id === config().fields.details)
    expect(submittedDetails?.value).toEqual([
      expect.arrayContaining([{ id: 'travel-connect', type: 'connect', value: ['travel-instance'] }]),
      expect.arrayContaining([{ id: 'transport-connect', type: 'connect', value: ['transport-instance'] }]),
    ])
    expect(submittedForm).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'travel-connect' }),
      expect.objectContaining({ id: 'transport-connect' }),
    ]))
    integration.close()
  })

  it('rejects a connect instance whose current applicant no longer matches', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    api.getApprovalDefinition.mockResolvedValue(connectDefinition())
    api.queryApprovalInstances.mockResolvedValue([{ approval: { approval_id: 'travel-definition', code: 'travel-approval', name: '出差申请' }, instance: { code: 'travel-instance', user_id: 'feishu-user-1', status: 'approved' } }])
    api.getApprovalInstance.mockResolvedValue({ approval_code: 'travel-approval', user_id: 'another-user', status: 'APPROVED' })
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const preview = await integration.preview('batch-1', actor)

    await expect(integration.submit('batch-1', actor, { ...preview, connectSelections: { 'travel-connect:travel-option': 'travel-instance' } })).rejects.toThrow('不属于当前飞书审批发起人')
    expect(api.uploadFile).not.toHaveBeenCalled()
    integration.close()
  })

  it('keeps a nested required connect visible and blocks submission when no approved instance exists', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    api.getApprovalDefinition.mockResolvedValue(connectDefinition())
    api.queryApprovalInstances.mockResolvedValue([])
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)

    const preview = await integration.preview('batch-1', actor)

    expect(preview.connectFields).toEqual([
      expect.objectContaining({ widgetId: 'travel-connect', selectionKey: 'travel-connect:travel-option', name: '差旅费 → 出差申请', required: true, placement: 'detailRow', categories: ['差旅费'], options: [] }),
      expect.objectContaining({ widgetId: 'transport-connect', selectionKey: 'transport-connect:transport-option', name: '交通费 → 外出申请', required: true, placement: 'detailRow', categories: ['交通费'], options: [] }),
    ])
    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow('请选择差旅费 → 出差申请')
    expect(api.uploadFile).not.toHaveBeenCalled()
    expect(api.createInstance).not.toHaveBeenCalled()
    integration.close()
  })

  it.each(['交际应酬'])('maps travel, entertainment (%s), and team-building details to separate matching approvals', async (allowedEntertainmentType) => {
    const { api, integration, repository } = await fixture()
    const currentDetail = repository.getBatchExportDetail('batch-1', actor.authUserId)!
    const firstItem = currentDetail.items[0]!
    const mixedDetail = {
      ...currentDetail,
      items: [
        { ...firstItem, id: 'travel-item', classification_category: '差旅费', amount_cents: 10_000, sort_order: 0 },
        { ...firstItem, id: 'entertainment-item', classification_category: '招待费', amount_cents: 20_000, sort_order: 1 },
        { ...firstItem, id: 'team-building-item', classification_category: '团建费', amount_cents: 30_000, sort_order: 2 },
        { ...firstItem, id: 'other-item', classification_category: '其他', amount_cents: 1_000, sort_order: 3 },
      ],
    }
    vi.mocked(repository.effectiveRules).mockReturnValue({ categories: [{ name: '差旅费' }, { name: '招待费' }, { name: '团建费' }, { name: '其他' }] } as never)
    vi.mocked(repository.getBatchExportDetail).mockReturnValue(mixedDetail)
    vi.mocked(repository.beginBatchExport).mockReturnValue(mixedDetail as never)
    integration.saveConnection({
      ...config(),
      categoryOptions: { 差旅费: 'travel-option', 招待费: 'entertainment-option', 团建费: 'team-building-option', 其他: 'other-option' },
    }, admin)
    const definition = mixedExpenseConnectDefinition()
    const detailsWidget = definition.form.find((widget) => widget.id === config().fields.details)!
    detailsWidget.children!.find((widget) => widget.id === config().fields.detailType)!.option!.push({ value: 'other-option', text: '其他' })
    api.getApprovalDefinition.mockResolvedValue(definition)
    api.queryApprovalInstances.mockResolvedValue([
      { approval: { approval_id: 'travel-definition', code: 'travel-approval', name: '出差申请' }, instance: { code: 'travel-instance', user_id: 'feishu-user-1', status: 'approved', title: '上海出差', serial_id: '202607230001', start_time: '1784764800000' } },
      { approval: { approval_id: 'travel-application-definition', code: 'travel-application-approval', name: '差旅申请' }, instance: { code: 'travel-application-instance', user_id: 'feishu-user-1', status: 'approved', title: '深圳差旅', serial_id: '202607230006', start_time: '1784764800002' } },
      { approval: { approval_id: 'travel-definition', code: 'travel-approval', name: '出差申请' }, instance: { code: 'travel-unavailable-instance', user_id: 'feishu-user-1', status: 'approved', title: '北京出差', serial_id: '202607230005', start_time: '1784764800001' } },
      { approval: { approval_id: 'activity-definition', code: 'activity-approval', name: '活动经费申请' }, instance: { code: 'entertainment-instance', user_id: 'feishu-user-1', status: 'approved', serial_id: '202607230002', start_time: '1784851200000' } },
      { approval: { approval_id: 'activity-definition', code: 'activity-approval', name: '活动经费申请' }, instance: { code: 'team-building-instance', user_id: 'feishu-user-1', status: 'approved', serial_id: '202607230003', start_time: '1784937600000' } },
      { approval: { approval_id: 'activity-definition', code: 'activity-approval', name: '活动经费申请' }, instance: { code: 'temporarily-unavailable-instance', user_id: 'feishu-user-1', status: 'approved', serial_id: '202607230004', start_time: '1785024000000' } },
      ...Array.from({ length: 200 }, (_, index) => ({
        approval: { approval_id: 'activity-definition', code: 'activity-approval', name: '活动经费申请' },
        instance: { code: `activity-overflow-${index}`, user_id: 'feishu-user-1', status: 'approved', serial_id: `overflow-${index}`, start_time: String(1_784_800_000_000 + index) },
      })),
    ])
    let entertainmentType = allowedEntertainmentType
    api.getApprovalInstance.mockImplementation(async (_connection, instanceCode) => {
      if (instanceCode === 'temporarily-unavailable-instance' || instanceCode === 'travel-unavailable-instance') throw new Error('飞书详情暂时不可用')
      if (instanceCode === 'entertainment-instance') return activityInstance(entertainmentType, '客户晚宴')
      if (instanceCode === 'team-building-instance') return activityInstance('团建费', '研发团队拓展')
      if (instanceCode === 'travel-application-instance') return { ...travelInstance('供应商现场沟通', '差旅'), approval_code: 'travel-application-approval' }
      if (instanceCode.startsWith('activity-overflow-')) return activityInstance('', '')
      return travelInstance('客户项目现场沟通')
    })
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)

    const preview = await integration.preview('batch-1', actor)

    expect(preview.connectFields).toEqual([
      expect.objectContaining({
        selectionKey: 'travel-connect:travel-option',
        name: '差旅费 → 差旅申请 / 出差申请',
        categories: ['差旅费'],
        options: expect.arrayContaining([expect.objectContaining({
          instanceCode: 'travel-instance',
          travelReason: '客户项目现场沟通',
          travelItinerary: '上海、深圳、2026-07-25',
        }), expect.objectContaining({
          instanceCode: 'travel-application-instance',
          approvalName: '差旅申请',
          travelReason: '供应商现场沟通',
          travelItinerary: '上海、深圳、2026-07-25',
        }), expect.objectContaining({
          instanceCode: 'travel-unavailable-instance',
          travelReason: '',
          travelItinerary: '',
        })]),
        loadWarning: '有 1 条差旅/出差申请详情暂时无法读取，已保留审批编号；请稍后重新打开本窗口。',
      }),
      expect.objectContaining({
        selectionKey: 'activity-connect:entertainment-option',
        name: '招待费 → 活动经费申请',
        categories: ['招待费'],
        options: [expect.objectContaining({ instanceCode: 'entertainment-instance', activityType: allowedEntertainmentType, activityDescription: '客户晚宴' })],
        loadWarning: '有 1 条活动经费申请暂时无法读取，已隐藏；请稍后重新打开本窗口。',
      }),
      expect.objectContaining({
        selectionKey: 'activity-connect:team-building-option',
        name: '团建费 → 活动经费申请',
        categories: ['团建费'],
        options: [expect.objectContaining({ instanceCode: 'team-building-instance', activityType: '团建费', activityDescription: '研发团队拓展' })],
        loadWarning: '有 1 条活动经费申请暂时无法读取，已隐藏；请稍后重新打开本窗口。',
      }),
    ])

    for (const rejectedType of ['团建费', '', '未知类型', '其他活动']) {
      entertainmentType = rejectedType
      await expect(integration.submit('batch-1', actor, {
        ...preview,
        connectSelections: {
          'travel-connect:travel-option': 'travel-instance',
          'activity-connect:entertainment-option': 'entertainment-instance',
          'activity-connect:team-building-option': 'team-building-instance',
        },
      })).rejects.toThrow('招待费 → 活动经费申请的活动经费类型与费用明细不匹配')
      expect(api.createInstance).not.toHaveBeenCalled()
    }

    entertainmentType = allowedEntertainmentType
    await integration.submit('batch-1', actor, {
      ...preview,
      connectSelections: {
        'travel-connect:travel-option': 'travel-instance',
        'activity-connect:entertainment-option': 'entertainment-instance',
        'activity-connect:team-building-option': 'team-building-instance',
      },
    })
    const submittedForm = api.createInstance.mock.calls[0]?.[1].form as Array<{ id: string; value?: unknown[][] }>
    const submittedDetails = submittedForm.find((widget) => widget.id === config().fields.details)
    expect(submittedDetails?.value).toEqual([
      expect.arrayContaining([{ id: 'travel-connect', type: 'connect', value: ['travel-instance'] }]),
      expect.arrayContaining([{ id: 'activity-connect', type: 'connect', value: ['entertainment-instance'] }]),
      expect.arrayContaining([{ id: 'activity-connect', type: 'connect', value: ['team-building-instance'] }]),
      expect.not.arrayContaining([expect.objectContaining({ type: 'connect' })]),
    ])
    integration.close()
  })

  it('does not associate Guanghui “其他（请说明）” activity funding with entertainment reimbursement', async () => {
    const { api, integration, repository } = await fixture()
    const detail = repository.getBatchExportDetail('batch-1', actor.authUserId)!
    const entertainmentDetail = { ...detail, items: [{ ...detail.items[0]!, classification_category: '招待费' }] }
    vi.mocked(repository.effectiveRules).mockReturnValue({ categories: [{ name: '招待费' }] } as never)
    vi.mocked(repository.getBatchExportDetail).mockReturnValue(entertainmentDetail as never)
    integration.saveConnection({ ...config(), id: 'guanghui', name: '广荟食品', appId: 'cli_guanghui', appSecret: 'guanghui-secret', categoryOptions: { 招待费: 'entertainment-option' } }, admin)
    api.getApprovalDefinition.mockResolvedValue(mixedExpenseConnectDefinition())
    api.queryApprovalInstances.mockResolvedValue([
      { approval: { approval_id: 'activity-definition', code: 'activity-approval', name: '活动经费申请' }, instance: { code: 'other-activity', user_id: 'guanghui-user', status: 'approved', serial_id: '202609290001', start_time: '1784937600000' } },
    ])
    api.getApprovalInstance.mockResolvedValue(activityInstance('其他（请说明）', '独立活动'))
    await integration.upsertIdentityLink({ connectionId: 'guanghui', authUserId: actor.authUserId, feishuUserId: 'guanghui-user', feishuUserName: '广荟用户', accountOptionId: 'bank-option-1' }, admin)

    integration.selectBatchTarget('batch-1', 'guanghui', repository.getBatch('batch-1', actor.authUserId)!.updated_at, actor)
    const preview = await integration.preview('batch-1', actor, 'guanghui')

    expect(preview.connectFields).toContainEqual(expect.objectContaining({
      selectionKey: 'activity-connect:entertainment-option',
      options: [],
    }))
    integration.close()
  })

  it('returns approval candidates with a warning when Feishu metadata exceeds the preview budget', async () => {
    const { api, integration } = await fixture(undefined, { connectMetadataBudgetMs: 10 })
    integration.saveConnection(config(), admin)
    const definition = connectDefinition()
    const account = definition.form.find((widget) => widget.id === config().fields.account)!
    account.type = 'radioV2'
    account.option = [{ value: 'bank-option-1', text: '工资卡' }]
    api.getApprovalDefinition.mockResolvedValue(definition)
    api.queryApprovalInstances.mockResolvedValue([
      { approval: { approval_id: 'travel-definition', code: 'travel-approval', name: '出差申请' }, instance: { code: 'slow-travel-instance', user_id: 'feishu-user-1', status: 'approved', serial_id: '202607240001', start_time: '1784937600000' } },
    ])
    api.getApprovalInstance.mockImplementation(() => new Promise(() => undefined))
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)

    const preview = await integration.preview('batch-1', actor)

    expect(preview.connectFields).toContainEqual(expect.objectContaining({
      selectionKey: 'travel-connect:travel-option',
      options: [expect.objectContaining({ instanceCode: 'slow-travel-instance', travelReason: '', travelItinerary: '' })],
      loadWarning: '有 1 条差旅/出差申请详情暂时无法读取，已保留审批编号；请稍后重新打开本窗口。',
    }))
    integration.close()
  })

  it('reads the reason and itinerary from Feishu native tripGroup approvals', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    const definition = connectDefinition()
    const account = definition.form.find((widget) => widget.id === config().fields.account)!
    account.type = 'radioV2'
    account.option = [{ value: 'bank-option-1', text: '工资卡' }]
    api.getApprovalDefinition.mockResolvedValue(definition)
    api.queryApprovalInstances.mockResolvedValue([
      { approval: { approval_id: 'travel-definition', code: 'travel-approval', name: '出差申请' }, instance: { code: 'trip-group-instance', user_id: 'feishu-user-1', status: 'approved', serial_id: '202607240004', start_time: '1784937600000' } },
    ])
    api.getApprovalInstance.mockResolvedValue(tripGroupTravelInstance('客户项目现场沟通'))
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)

    const preview = await integration.preview('batch-1', actor)

    expect(preview.connectFields).toContainEqual(expect.objectContaining({
      selectionKey: 'travel-connect:travel-option',
      options: [expect.objectContaining({
        instanceCode: 'trip-group-instance',
        travelReason: '客户项目现场沟通',
        travelItinerary: '上海 → 深圳（2026-07-25 至 2026-07-27，飞机，拜访客户）',
      })],
    }))
    integration.close()
  })

  it('encrypts each user receipt account setting and fills the Feishu text control', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    api.getApprovalDefinition.mockResolvedValue(textAccountDefinition())
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: '' }, admin)

    expect(integration.receiptAccountSetting(actor)).toEqual({
      value: '户名：\n收款人账号：\n收款人账号开户行：',
      configured: false,
      updatedAt: '',
    })
    const incompleteSetup = integration.setupStatus(actor)
    expect(incompleteSetup).toMatchObject({
      ready: true,
      connectionConfigured: true,
      identityConfigured: true,
      receiptAccountConfigured: false,
    })
    expect(incompleteSetup.identity).toEqual({ feishuUserName: '张三', adminManaged: true })
    expect(incompleteSetup.identity).not.toHaveProperty('feishuUserId')
    expect(integration.assertUserSetupReady(actor)).toMatchObject({ ready: true })
    await expect(integration.preview('batch-1', actor)).rejects.toThrow('收款账户设置')
    expect(() => integration.updateReceiptAccountSetting('户名：张三\n收款人账号：\n收款人账号开户行：中国工商银行', actor)).toThrow('请填写收款人账号')

    const value = '户名：张三\n收款人账号：6222 0000 0000 1234\n收款人账号开户行：中国工商银行徐汇支行'
    expect(integration.updateReceiptAccountSetting(value, actor)).toMatchObject({ value, configured: true })
    expect(integration.setupStatus(actor)).toMatchObject({
      ready: true,
      connectionConfigured: true,
      identityConfigured: true,
      receiptAccountConfigured: true,
    })
    expect(integration.assertUserSetupReady(actor)).toMatchObject({ ready: true })
    const stored = (integration as unknown as { db: { prepare(sql: string): { get(...args: unknown[]): { encrypted_value: string } } } }).db.prepare('select encrypted_value from expenses_feishu_receipt_accounts where auth_user_id = ?').get(actor.authUserId)
    expect(stored.encrypted_value).not.toContain('6222')
    expect(integration.receiptAccountSetting({ ...actor, authUserId: 'another-user' })).toMatchObject({ configured: false })

    const preview = await integration.preview('batch-1', actor)
    await integration.submit('batch-1', actor, preview)
    const submittedForm = api.createInstance.mock.calls[0]?.[1].form
    expect(submittedForm).toContainEqual({
      id: config().fields.account,
      type: 'textarea',
      value,
    })
    expect(submittedForm).toContainEqual(expect.objectContaining({
      id: config().fields.reason,
      type: 'textarea',
      value: expect.stringContaining('报销总金额：¥128.45'),
    }))
    expect(submittedForm).toContainEqual(expect.objectContaining({
      id: config().fields.details,
      type: 'fieldList',
      value: expect.arrayContaining([
        expect.arrayContaining([{ id: config().fields.detailAmount, type: 'amount', value: 123.45 }]),
        expect.arrayContaining([{ id: config().fields.detailAmount, type: 'amount', value: 5 }]),
      ]),
    }))
    expect(submittedForm).toContainEqual(expect.objectContaining({ id: config().fields.attachments, type: 'attachmentV2' }))
    expect(submittedForm).not.toEqual(expect.arrayContaining([expect.objectContaining({ type: 'account' })]))
    integration.close()
  })

  it('only requires and sends Guanghui text receipt accounts when the selected reimbursement method makes the field visible', async () => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection({ ...config(), id: 'guanghui', name: '广荟食品', appId: 'cli_guanghui', appSecret: 'guanghui-secret' }, admin)
    api.getApprovalDefinition.mockResolvedValue(conditionalTextAccountDefinition())
    await integration.upsertIdentityLink({ connectionId: 'guanghui', authUserId: actor.authUserId, feishuUserId: 'guanghui-user', feishuUserName: '广荟用户', accountOptionId: '' }, admin)

    integration.selectBatchTarget('batch-1', 'guanghui', repository.getBatch('batch-1', actor.authUserId)!.updated_at, actor)
    const preview = await integration.preview('batch-1', actor, 'guanghui')
    expect(preview.receiptAccount).toEqual({
      name: '收款账户', required: true, configured: false,
      visibleWhen: { selectionKey: 'reimbursement-method', values: ['bank-transfer'] },
    })
    await expect(integration.submit('batch-1', actor, { ...preview, workflowValues: { 'reimbursement-method': 'bank-transfer' } })).rejects.toThrow('收款账户设置')
    expect(api.uploadFile).not.toHaveBeenCalled()

    integration.updateReceiptAccountSetting('户名：广荟用户\n收款人账号：622200\n收款人账号开户行：中国工商银行', actor)
    const configuredPreview = await integration.preview('batch-1', actor, 'guanghui')
    expect(configuredPreview.receiptAccount).toEqual(expect.objectContaining({ configured: true }))
    expect(configuredPreview.receiptAccount).not.toHaveProperty('value')
    await integration.submit('batch-1', actor, { ...configuredPreview, workflowValues: { 'reimbursement-method': 'advance-offset' } })
    const form = api.createInstance.mock.calls[0]?.[1].form as Array<{ id: string; value: unknown }>
    expect(form).toContainEqual({ id: 'reimbursement-method', type: 'radioV2', value: 'advance-offset' })
    expect(form).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: config().fields.account })]))
    integration.close()
  })

  it('rejects an unsupported conditional receipt account instead of guessing whether it is visible', async () => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection({ ...config(), id: 'guanghui', name: '广荟食品', appId: 'cli_guanghui', appSecret: 'guanghui-secret' }, admin)
    const definition = conditionalTextAccountDefinition()
    definition.form.find((widget) => widget.id === config().fields.account)!.display_condition = { conditional: 'OR', conditions: [{ conditional: 'AND', conditions: null, expressions: [{ source_widget: { id: 'reimbursement-method', custom_id: '' }, compare_type: 'contains', standard_value: 'bank-transfer' }] }], expressions: null }
    api.getApprovalDefinition.mockResolvedValue(definition)
    await integration.upsertIdentityLink({ connectionId: 'guanghui', authUserId: actor.authUserId, feishuUserId: 'guanghui-user', feishuUserName: '广荟用户', accountOptionId: '' }, admin)

    integration.selectBatchTarget('batch-1', 'guanghui', repository.getBatch('batch-1', actor.authUserId)!.updated_at, actor)
    await expect(integration.preview('batch-1', actor, 'guanghui')).rejects.toThrow('收款账户的显示条件不受支持')
    integration.close()
  })

  it('rejects a negated receipt-account condition instead of treating it as an equality condition', async () => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection({ ...config(), id: 'guanghui', name: '广荟食品', appId: 'cli_guanghui', appSecret: 'guanghui-secret' }, admin)
    const definition = conditionalTextAccountDefinition()
    definition.form.find((widget) => widget.id === config().fields.account)!.display_condition = { conditional: 'NOT', conditions: [{ conditional: 'AND', conditions: null, expressions: [{ source_widget: { id: 'reimbursement-method', custom_id: '' }, compare_type: 'is', standard_value: 'bank-transfer' }] }], expressions: null }
    api.getApprovalDefinition.mockResolvedValue(definition)
    await integration.upsertIdentityLink({ connectionId: 'guanghui', authUserId: actor.authUserId, feishuUserId: 'guanghui-user', feishuUserName: '广荟用户', accountOptionId: '' }, admin)

    integration.selectBatchTarget('batch-1', 'guanghui', repository.getBatch('batch-1', actor.authUserId)!.updated_at, actor)
    await expect(integration.preview('batch-1', actor, 'guanghui')).rejects.toThrow('收款账户的显示条件不受支持')
    integration.close()
  })

  it('rejects a receipt-account condition whose equality expression contains another subtree', async () => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection({ ...config(), id: 'guanghui', name: '广荟食品', appId: 'cli_guanghui', appSecret: 'guanghui-secret' }, admin)
    const definition = conditionalTextAccountDefinition()
    definition.form.find((widget) => widget.id === config().fields.account)!.display_condition = { conditional: 'OR', conditions: [{ conditional: 'AND', conditions: null, expressions: [{ source_widget: { id: 'reimbursement-method', custom_id: '' }, compare_type: 'is', standard_value: 'bank-transfer', expressions: [{ source_widget: { id: 'another-method', custom_id: '' }, compare_type: 'is', standard_value: 'other' }] }] }], expressions: null }
    api.getApprovalDefinition.mockResolvedValue(definition)
    await integration.upsertIdentityLink({ connectionId: 'guanghui', authUserId: actor.authUserId, feishuUserId: 'guanghui-user', feishuUserName: '广荟用户', accountOptionId: '' }, admin)

    integration.selectBatchTarget('batch-1', 'guanghui', repository.getBatch('batch-1', actor.authUserId)!.updated_at, actor)
    await expect(integration.preview('batch-1', actor, 'guanghui')).rejects.toThrow('收款账户的显示条件不受支持')
    integration.close()
  })

  it('rejects a receipt-account source field with any display condition', async () => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection({ ...config(), id: 'guanghui', name: '广荟食品', appId: 'cli_guanghui', appSecret: 'guanghui-secret' }, admin)
    const definition = conditionalTextAccountDefinition()
    definition.form.find((widget) => widget.id === 'reimbursement-method')!.display_condition = { conditional: 'NOT', conditions: null, expressions: null }
    api.getApprovalDefinition.mockResolvedValue(definition)
    await integration.upsertIdentityLink({ connectionId: 'guanghui', authUserId: actor.authUserId, feishuUserId: 'guanghui-user', feishuUserName: '广荟用户', accountOptionId: '' }, admin)

    integration.selectBatchTarget('batch-1', 'guanghui', repository.getBatch('batch-1', actor.authUserId)!.updated_at, actor)
    await expect(integration.preview('batch-1', actor, 'guanghui')).rejects.toThrow('条件来源必须是当前窗口可填写的顶层单选字段')
    integration.close()
  })

  it('requires a new preview before a remote receipt-account condition can change submission behavior', async () => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection({ ...config(), id: 'guanghui', name: '广荟食品', appId: 'cli_guanghui', appSecret: 'guanghui-secret' }, admin)
    const definition = conditionalTextAccountDefinition()
    api.getApprovalDefinition.mockResolvedValue(definition)
    await integration.upsertIdentityLink({ connectionId: 'guanghui', authUserId: actor.authUserId, feishuUserId: 'guanghui-user', feishuUserName: '广荟用户', accountOptionId: '' }, admin)
    integration.updateReceiptAccountSetting('户名：广荟用户\n收款人账号：622200\n收款人账号开户行：中国工商银行', actor)

    integration.selectBatchTarget('batch-1', 'guanghui', repository.getBatch('batch-1', actor.authUserId)!.updated_at, actor)
    const preview = await integration.preview('batch-1', actor, 'guanghui')
    delete definition.form.find((widget) => widget.id === config().fields.account)!.display_condition

    await expect(integration.submit('batch-1', actor, { ...preview, workflowValues: { 'reimbursement-method': 'advance-offset' } })).rejects.toThrow('飞书审批定义已变化，请重新预览后提交')
    expect(api.uploadFile).not.toHaveBeenCalled()
    expect(api.createInstance).not.toHaveBeenCalled()
    integration.close()
  })

  it('recovers the replacement receipt account text control when the saved widget id is stale', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)

    const definition = textAccountDefinition()
    definition.form.find((widget) => widget.id === config().fields.account)!.id = 'replacement-account-field'
    api.getApprovalDefinition.mockResolvedValue(definition)
    integration.updateReceiptAccountSetting('户名：张三\n收款人账号：622200\n收款人账号开户行：中国工商银行', actor)

    const preview = await integration.preview('batch-1', actor)
    await integration.submit('batch-1', actor, preview)
    expect(api.createInstance.mock.calls[0]?.[1].form).toContainEqual({
      id: 'replacement-account-field',
      type: 'textarea',
      value: '户名：张三\n收款人账号：622200\n收款人账号开户行：中国工商银行',
    })
    integration.close()
  })

  it('does not recover a stale receipt account id from an unrelated matching placeholder', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)

    const definition = textAccountDefinition()
    const replacement = definition.form.find((widget) => widget.id === config().fields.account)!
    replacement.id = 'unrelated-textarea'
    replacement.name = '其他说明'
    definition.form.push({ id: 'placeholder-decoy', name: '备用字段', type: 'input', placeholder: '报销款收款账户' } as never)
    api.getApprovalDefinition.mockResolvedValue(definition)

    await expect(integration.preview('batch-1', actor)).rejects.toThrow('审批定义中找不到以下控件：account')
    integration.close()
  })

  it('stores per-user workflow defaults per connection, filters stale options, and backfills them on preview', async () => {
    const { api, integration, repository } = await fixture()
    const definition = guanghuiDefinition()
    const account = definition.form.find((widget) => widget.id === config().fields.account)!
    account.type = 'radioV2'
    account.option = [{ value: 'bank-option-1', text: '工资卡' }]
    api.getApprovalDefinition.mockResolvedValue(definition)
    integration.saveConnection({
      ...config(),
      id: 'guanghui',
      name: '广荟食品',
      appId: 'cli_guanghui',
      appSecret: 'guanghui-secret',
      fields: { ...config().fields, company: '', detailAmount: 'guanghui-total-amount' },
    }, admin)
    await integration.upsertIdentityLink({ connectionId: 'guanghui', authUserId: actor.authUserId, feishuUserId: 'guanghui-user', feishuUserName: '广荟用户', accountOptionId: 'bank-option-1' }, admin)

    const initial = await integration.workflowDefaultsSetting(actor, 'guanghui')
    expect(initial).toMatchObject({
      connectionId: 'guanghui',
      connectionName: '广荟食品',
      companyOptionId: '',
      workflowValues: {},
    })
    expect(initial?.workflowFields.map((field) => field.name)).toEqual(expect.arrayContaining(['公司名称', '业务类型', '报销方式']))

    const saved = integration.updateWorkflowDefaultsSetting({
      connectionId: 'guanghui',
      workflowValues: {
        'guanghui-company': 'guanghui-food',
        'guanghui-business-type': 'daily-expense',
        'guanghui-reimbursement-method': 'stale-option-id',
      },
    }, actor)
    expect(saved.workflowValues).toEqual({
      'guanghui-company': 'guanghui-food',
      'guanghui-business-type': 'daily-expense',
      'guanghui-reimbursement-method': 'stale-option-id',
    })

    const reloaded = await integration.workflowDefaultsSetting(actor, 'guanghui')
    expect(reloaded?.workflowValues).toEqual({
      'guanghui-company': 'guanghui-food',
      'guanghui-business-type': 'daily-expense',
    })

    const anotherUser = await integration.workflowDefaultsSetting({ ...actor, authUserId: 'another-user' }, 'guanghui')
    expect(anotherUser?.workflowValues).toEqual({})

    integration.selectBatchTarget('batch-1', 'guanghui', repository.getBatch('batch-1', actor.authUserId)!.updated_at, actor)
    const preview = await integration.preview('batch-1', actor, 'guanghui')
    expect(preview.defaultWorkflowValues).toEqual({
      'guanghui-company': 'guanghui-food',
      'guanghui-business-type': 'daily-expense',
    })
    integration.close()
  })

  it('merges invoice image/PDF attachments into the Feishu PDF and uploads non-visual invoice docs with sequence prefixes alongside batch attachments', async () => {
    const { api, integration: fixtureIntegration, directory, sourcePath } = await fixture()
    fixtureIntegration.close()
    const sqlitePath = join(directory, 'item-attachments.sqlite')
    const storageDir = join(directory, 'uploads')
    const repository = createRepository({ sqlitePath })
    const integration = new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', api, {
      now: () => new Date('2026-07-19T08:00:00+08:00'),
      storageDir,
      pdfFontPath: resolve('server/assets/NotoSansCJKsc-Regular.otf'),
    })
    try {
      integration.saveConnection(config(), admin)
      await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '测试用户', accountOptionId: 'bank-option-1' }, admin)
      const batch = repository.createBatch('单票附件提交', actor, { connectionId: 'primary', approvalCode: 'approval-1' })
      repository.addBatchItems(batch.id, actor.authUserId, [{
        id: 'inv-1', kind: 'invoice', originalFilename: '交通票.pdf', storedPath: sourcePath,
        storedSizeBytes: readFileSync(sourcePath).length, mediaType: 'application/pdf', recognitionMethod: 'pdf_text',
        contentSha256: 'hash-inv-1', invoiceIdentity: null, extractedText: '交通费', extractedTextExcerpt: '交通费',
        matchedItemTypeKeys: [], classificationCategory: '交通费', classificationStatus: 'confirmed',
        amountCents: 4800, amountVerificationStatus: 'verified',
      }], actor)

      const docxPath = join(directory, 'detail.docx')
      const batchTxtPath = join(directory, 'batch-note.txt')
      await writeFile(docxPath, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]))
      await writeFile(batchTxtPath, Buffer.from('整单说明', 'utf8'))

      repository.addBatchItemAttachments(batch.id, 'inv-1', actor.authUserId, [
        { id: 'item-pdf-att', kind: 'itinerary', originalFilename: '发票补充页.pdf', storedPath: sourcePath, storedSizeBytes: readFileSync(sourcePath).length, mediaType: 'application/pdf', contentSha256: 'hash-item-pdf' },
        { id: 'item-docx-att', kind: 'itinerary', originalFilename: '明细表.docx', storedPath: docxPath, storedSizeBytes: 6, mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', contentSha256: 'hash-item-docx' },
      ], actor)
      repository.addBatchAttachments(batch.id, actor.authUserId, [
        { id: 'batch-txt-att', kind: 'itinerary', originalFilename: '整单说明.txt', storedPath: batchTxtPath, storedSizeBytes: 12, mediaType: 'text/plain', contentSha256: 'hash-batch-txt' },
      ], actor)

      const preview = await integration.preview(batch.id, actor)
      expect(preview.attachments).toEqual(['报销明细.xlsx', '报销附件.pdf', '序号01-明细表.docx', '整单说明.txt'])
      expect(preview.itineraryAttachments?.map((entry) => entry.original_filename)).toEqual(['整单说明.txt'])
      expect(preview.invoiceAttachments).toEqual(expect.arrayContaining([
        expect.objectContaining({ original_filename: '发票补充页.pdf', batch_item_id: 'inv-1', delivery: 'pdf', upload_filename: null }),
        expect.objectContaining({ original_filename: '明细表.docx', batch_item_id: 'inv-1', delivery: 'standalone', upload_filename: '序号01-明细表.docx' }),
      ]))

      await integration.submit(batch.id, actor, {
        ...preview,
        reviewedItemIds: ['inv-1'],
      })

      const uploadedNames = api.uploadFile.mock.calls.map(([, name]) => name)
      expect(uploadedNames).toEqual(['报销明细.xlsx', '报销附件.pdf', '序号01-明细表.docx', '整单说明.txt'])

      const pdfCall = api.uploadFile.mock.calls.find(([, name]) => name === '报销附件.pdf')
      const mergedPdf = await PDFDocument.load((pdfCall as unknown as [unknown, string, Buffer])[2])
      expect(mergedPdf.getPageCount()).toBe(2)

      const xlsxCall = api.uploadFile.mock.calls.find(([, name]) => name === '报销明细.xlsx')
      const workbook = new ExcelJS.Workbook()
      await workbook.xlsx.load((xlsxCall as unknown as [unknown, string, Buffer])[2] as unknown as ExcelJS.Buffer)
      const sheet = workbook.getWorksheet('报销台账')!
      expect(sheet.getRow(2).getCell(9).value).toBe('PDF第2页（发票补充页.pdf）；独立附件：序号01-明细表.docx')
    } finally {
      integration.close()
      repository.close()
    }
  })

  it('reports per-category detailRow connect capabilities on expense-types while ignoring topLevel connects', async () => {
    const { api, integration: fixtureIntegration, directory } = await fixture()
    fixtureIntegration.close()
    const sqlitePath = join(directory, 'expense-types-connect.sqlite')
    const repository = createRepository({ sqlitePath })
    const storageDir = join(directory, 'uploads')
    const integration = new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', api, {
      storageDir, pdfFontPath: resolve('server/assets/NotoSansCJKsc-Regular.otf'),
    })
    try {
      const definition = mixedExpenseConnectDefinition()
      const details = definition.form.find((widget) => widget.id === config().fields.details)! as { children: Array<Record<string, unknown>> }
      const detailType = details.children.find((widget) => widget.id === config().fields.detailType)!
      detailType.option = [
        { value: 'travel-option', text: '差旅费' },
        { value: 'entertainment-option', text: '招待费' },
        { value: 'office-option', text: '办公费' },
      ]
      details.children.push({
        id: 'optional-travel-connect',
        name: '行程补充审批',
        type: 'connect',
        required: false,
        option: { definitionIds: ['extra-travel'] },
        display_condition: { expressions: [{ source_widget: { id: config().fields.detailType }, compare_type: 'is', standard_value: 'travel-option' }] },
      })
      definition.form.push({
        id: 'top-level-connect',
        name: '顶层预算审批',
        type: 'connect',
        required: true,
        option: { definitionIds: ['budget-approval'] },
      } as never)
      api.getApprovalDefinition.mockResolvedValue(definition)
      integration.saveConnection(config(), admin)
      await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
      const batch = repository.createBatch('类目能力校验', actor, { connectionId: 'primary', approvalCode: 'approval-1' })
      const http = request(await testServers.listen(createApp(repository, { authOverride: actor, feishuIntegration: integration, storageDir })))

      await http.get(`/api/batches/${batch.id}/feishu/expense-types`).expect(200, {
        categoryOptions: [
          { value: 'travel-option', label: '差旅费', hasDetailConnect: true, detailConnectRequired: true, detailConnectLabel: '出差申请 / 行程补充审批' },
          { value: 'entertainment-option', label: '招待费', hasDetailConnect: true, detailConnectRequired: true, detailConnectLabel: '关联审批' },
          { value: 'office-option', label: '办公费', hasDetailConnect: false, detailConnectRequired: false },
        ],
      })

      details.children.push({
        id: 'global-detail-connect',
        name: '通用证明审批',
        type: 'connect',
        required: false,
        option: { notLimitScope: true },
      })
      await http.get(`/api/batches/${batch.id}/feishu/expense-types`).expect(200, {
        categoryOptions: [
          { value: 'travel-option', label: '差旅费', hasDetailConnect: true, detailConnectRequired: true, detailConnectLabel: '出差申请 / 行程补充审批 / 通用证明审批' },
          { value: 'entertainment-option', label: '招待费', hasDetailConnect: true, detailConnectRequired: true, detailConnectLabel: '关联审批 / 通用证明审批' },
          { value: 'office-option', label: '办公费', hasDetailConnect: true, detailConnectRequired: false, detailConnectLabel: '通用证明审批' },
        ],
      })
    } finally {
      await testServers.closeAll()
      integration.close()
      repository.close()
    }
  })

  it('persists empty invoice groups, loads options by category or empty group, binds/clears approvals, and safely skips empty groups on preview, submit, and Excel export', async () => {
    const { api, integration: fixtureIntegration, directory, sourcePath } = await fixture()
    fixtureIntegration.close()
    const sqlitePath = join(directory, 'empty-groups.sqlite')
    const now = () => new Date('2026-07-19T08:00:00+08:00')
    const storageDir = join(directory, 'uploads')
    const repository = createRepository({ sqlitePath })
    const integration = new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', api, {
      now, storageDir, pdfFontPath: resolve('server/assets/NotoSansCJKsc-Regular.otf'),
    })
    try {
      const definition = mixedExpenseConnectDefinition()
      const details = definition.form.find((widget) => widget.id === config().fields.details)! as { children: Array<Record<string, unknown>> }
      const categoryWidget = details.children.find((widget) => widget.id === config().fields.detailType)!
      categoryWidget.option = [
        { value: 'travel-option', text: '差旅费' },
        { value: 'entertainment-option', text: '招待费' },
        { value: 'team-building-option', text: '团建费' },
        { value: 'office-option', text: '办公费' },
      ]
      const approvalWidget = details.children.find((widget) => widget.id === 'activity-connect')!
      Object.assign(approvalWidget, { option: { definitionIds: ['activity-approval'] } })
      api.getApprovalDefinition.mockResolvedValue(definition)
      api.queryApprovalInstances.mockResolvedValue([
        {
          approval: { code: 'activity-approval', approval_id: '9000000000000000001', name: '活动经费申请' },
          instance: { code: 'activity-A', user_id: 'feishu-user-1', serial_id: 'activity-A', status: 'APPROVED', start_time: '1784851200000' },
        },
        {
          approval: { code: 'activity-approval', approval_id: '9000000000000000001', name: '活动经费申请' },
          instance: { code: 'activity-B', user_id: 'feishu-user-1', serial_id: 'activity-B', status: 'APPROVED', start_time: '1784851200001' },
        },
      ])
      api.getApprovalInstance.mockResolvedValue(activityInstance('交际应酬（招待）', '客户晚宴'))
      integration.saveConnection({
        ...config(),
        categoryOptions: { 差旅费: 'travel-option', 招待费: 'entertainment-option', 团建费: 'team-building-option' },
      }, admin)
      await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '测试用户', accountOptionId: 'bank-option-1' }, admin)

      const batch = repository.createBatch('空组验收', actor, { connectionId: 'primary', approvalCode: 'approval-1' })
      // Add only an office invoice first so 招待费 has zero invoices yet.
      repository.addBatchItems(batch.id, actor.authUserId, [{
        id: 'inv-office', kind: 'invoice', originalFilename: 'office.pdf', storedPath: sourcePath, storedSizeBytes: readFileSync(sourcePath).length,
        classificationCategory: '办公费', classificationStatus: 'confirmed', extractedTextExcerpt: '', matchedItemTypeKeys: [],
        recognitionMethod: 'pdf_text', amountCents: 500, amountVerificationStatus: 'verified',
      }], actor)

      const http = request(await testServers.listen(createApp(repository, { authOverride: actor, feishuIntegration: integration, storageDir, now })))
      const path = `/api/batches/${batch.id}`

      // Missing both groupId and category -> 400
      await http.get(`${path}/feishu/invoice-group-options?connectionId=primary`).expect(400)

      // Fetch detailRow connect options by category even when no invoice of that category exists
      const byCategory = (await http.get(`${path}/feishu/invoice-group-options?connectionId=primary&category=${encodeURIComponent('招待费')}`).expect(200)).body.connectFields
      expect(byCategory).toHaveLength(1)
      expect(byCategory[0]).toMatchObject({
        widgetId: 'activity-connect',
        placement: 'detailRow',
        required: true,
        categories: ['招待费'],
      })
      expect(byCategory[0].options.map((option: { instanceCode: string }) => option.instanceCode)).toEqual(['activity-B', 'activity-A'])

      // Save an empty group (itemIds: []) and verify invalid category / duplicate id are still rejected
      let draft = (await http.get(path).expect(200)).body.batch
      await http.patch(`${path}/invoice-groups`).send({
        expectedUpdatedAt: draft.updated_at,
        groups: [{ id: 'bad-cat', category: '不存在的类目', itemIds: [] }],
      }).expect(400)
      await http.patch(`${path}/invoice-groups`).send({
        expectedUpdatedAt: draft.updated_at,
        groups: [{ id: 'dup', category: '招待费', itemIds: [] }, { id: 'dup', category: '招待费', itemIds: [] }],
      }).expect(400)
      await http.patch(`${path}/invoice-groups`).send({
        expectedUpdatedAt: draft.updated_at,
        groups: [{ id: 'wrong-item', category: '招待费', itemIds: ['inv-office'] }],
      }).expect(400)

      draft = (await http.patch(`${path}/invoice-groups`).send({
        expectedUpdatedAt: draft.updated_at,
        groups: [{ id: 'group-empty', category: '招待费', itemIds: [] }],
      }).expect(200)).body.batch
      expect(draft.invoiceApprovalGroups).toEqual([{ id: 'group-empty', category: '招待费', itemIds: [], bindings: {} }])

      // Fetch options by empty groupId
      const byEmptyGroup = (await http.get(`${path}/feishu/invoice-group-options?connectionId=primary&groupId=group-empty`).expect(200)).body.connectFields
      expect(byEmptyGroup).toHaveLength(1)
      expect(byEmptyGroup[0]).toMatchObject({ groupId: 'group-empty', widgetId: 'activity-connect', selectedInstanceCode: '' })
      expect(byEmptyGroup[0].options.map((option: { instanceCode: string }) => option.instanceCode)).toEqual(['activity-B', 'activity-A'])

      // Bind an approval to the empty group, then clear it, then bind again
      draft = (await http.patch(`${path}/invoice-groups`).send({
        expectedUpdatedAt: draft.updated_at,
        selection: { groupId: 'group-empty', widgetId: 'activity-connect', instanceCode: 'activity-A' },
      }).expect(200)).body.batch
      expect(draft.invoiceApprovalGroups[0].bindings['activity-connect']).toMatchObject({ instanceCode: 'activity-A' })

      draft = (await http.patch(`${path}/invoice-groups`).send({
        expectedUpdatedAt: draft.updated_at,
        selection: { groupId: 'group-empty', widgetId: 'activity-connect', instanceCode: '' },
      }).expect(200)).body.batch
      expect(draft.invoiceApprovalGroups[0].bindings).toEqual({})

      draft = (await http.patch(`${path}/invoice-groups`).send({
        expectedUpdatedAt: draft.updated_at,
        selection: { groupId: 'group-empty', widgetId: 'activity-connect', instanceCode: 'activity-B' },
      }).expect(200)).body.batch
      expect(draft.invoiceApprovalGroups[0].bindings['activity-connect']).toMatchObject({ instanceCode: 'activity-B' })

      // Preview & submit with an empty group present: must skip empty group (no zero-amount row, no submission block)
      const preview = (await http.get(`${path}/feishu/preview?connectionId=primary`).expect(200)).body
      expect(preview.unsupportedInvoiceGroups).toEqual([])
      expect(preview.details).toHaveLength(1)
      expect(preview.details[0]).toMatchObject({ category: '办公费', amountCents: 500, invoiceCount: 1 })
      expect(preview.connectFields).toEqual([])

      await http.post(`${path}/feishu/submit`).send({
        ...preview,
        reviewedItemIds: ['inv-office'],
      }).expect(200)

      const form = api.createInstance.mock.calls[0]?.[1].form as Array<{ id: string; value: unknown[][] }>
      const submittedDetails = form.find((field) => field.id === config().fields.details)?.value ?? []
      expect(submittedDetails).toHaveLength(1)

      const workbook = new ExcelJS.Workbook()
      const xlsx = api.uploadFile.mock.calls.find(([, name]) => name === '报销明细.xlsx')
      expect(xlsx).toBeDefined()
      await workbook.xlsx.load((xlsx as unknown as [unknown, string, Buffer])[2] as unknown as ExcelJS.Buffer)
      const sheet = workbook.getWorksheet('报销台账')!
      expect(sheet.rowCount).toBe(2)
      expect(sheet.getCell('I1').value).toBe('发票附件')
      expect(sheet.getCell('J1').value).toBeNull()

      // Verify a second batch where an empty group is pre-bound, then receives an invoice alongside another still-empty group
      const batch2 = repository.createBatch('空组预绑后入票', actor, { connectionId: 'primary', approvalCode: 'approval-1' })
      repository.addBatchItems(batch2.id, actor.authUserId, [{
        id: 'inv-ent-1', kind: 'invoice', originalFilename: 'ent.pdf', storedPath: sourcePath, storedSizeBytes: readFileSync(sourcePath).length,
        classificationCategory: '招待费', classificationStatus: 'confirmed', extractedTextExcerpt: '', matchedItemTypeKeys: [],
        recognitionMethod: 'pdf_text', amountCents: 800, amountVerificationStatus: 'verified',
      }], actor)
      const path2 = `/api/batches/${batch2.id}`
      let draft2 = (await http.get(path2).expect(200)).body.batch
      draft2 = (await http.patch(`${path2}/invoice-groups`).send({
        expectedUpdatedAt: draft2.updated_at,
        groups: [
          { id: 'group-still-empty', category: '招待费', itemIds: [] },
          { id: 'group-prebound', category: '招待费', itemIds: [] },
        ],
      }).expect(200)).body.batch
      draft2 = (await http.patch(`${path2}/invoice-groups`).send({
        expectedUpdatedAt: draft2.updated_at,
        selection: { groupId: 'group-prebound', widgetId: 'activity-connect', instanceCode: 'activity-A' },
      }).expect(200)).body.batch
      draft2 = (await http.patch(`${path2}/invoice-groups`).send({
        expectedUpdatedAt: draft2.updated_at,
        groups: [
          { id: 'group-still-empty', category: '招待费', itemIds: [] },
          { id: 'group-prebound', category: '招待费', itemIds: ['inv-ent-1'] },
        ],
      }).expect(200)).body.batch
      expect(draft2.invoiceApprovalGroups[1].bindings['activity-connect']).toMatchObject({ instanceCode: 'activity-A' })

      const preview2 = (await http.get(`${path2}/feishu/preview?connectionId=primary`).expect(200)).body
      expect(preview2.unsupportedInvoiceGroups).toEqual([])
      expect(preview2.details).toHaveLength(1)
      expect(preview2.details[0]).toMatchObject({ groupId: 'group-prebound', groupLabel: '发票组 1', amountCents: 800, invoiceCount: 1 })
      await http.post(`${path2}/feishu/submit`).send({
        ...preview2,
        reviewedItemIds: ['inv-ent-1'],
      }).expect(200)
      const form2 = api.createInstance.mock.calls[1]?.[1].form as Array<{ id: string; value: unknown[][] }>
      expect(form2.find((field) => field.id === config().fields.details)?.value.map((row) =>
        row.filter((widget) => ['activity-connect', config().fields.detailAmount].includes((widget as { id: string }).id)),
      )).toEqual([
        [{ id: config().fields.detailAmount, type: 'amount', value: 8 }, { id: 'activity-connect', type: 'connect', value: ['activity-A'] }],
      ])
    } finally {
      await testServers.closeAll()
      integration.close()
      repository.close()
    }
  })
})
