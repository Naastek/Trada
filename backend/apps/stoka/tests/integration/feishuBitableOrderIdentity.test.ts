// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createApp } from '../../server/createApp'
import { FOLIO_SYNC_FIELDS, ORDER_FOLIO_LINK_FIELDS } from '../../server/modules/feishuBitable/feishuBitableContract'
import { listOrderCoverageOrders } from '../../server/modules/actualPickup/actualPickupService'
import {
  createMockFeishuBitableClient,
  MOCK_BITABLE_APP_TOKEN,
  MOCK_FIELD_MAPPING,
  MOCK_ORDER_RECORD_ID,
  MOCK_ORDER_TABLE_ID,
} from '../../server/modules/feishuBitable/feishuBitableMockFixture'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { createListeningTestServer } from '../fixtures/testApp'
import { createTestPool } from '../fixtures/testDb'

describe('Feishu order record identity', () => {
  it('keeps identical same-day orders separate, updates by ID and removes only the missing source ID', async () => {
    const base = createMockFeishuBitableClient()
    const original = (await base.listRecords(MOCK_BITABLE_APP_TOKEN, MOCK_ORDER_TABLE_ID))[0]
    const secondId = `${MOCK_ORDER_RECORD_ID}-second`
    const numbers = { customer: 'group-number', product: 'product-number', warehouse: 'FOL-L-000061' }
    original.fields = {
      ...original.fields,
      [FOLIO_SYNC_FIELDS.customer]: numbers.customer,
      [FOLIO_SYNC_FIELDS.product]: numbers.product,
      [FOLIO_SYNC_FIELDS.warehouse]: numbers.warehouse,
    }
    const link = (table: string, id: string) => [{ table_id: table, record_ids: [id] }]
    let contractLinkName: string = ORDER_FOLIO_LINK_FIELDS.customer
    Object.assign(original.fields, {
      [ORDER_FOLIO_LINK_FIELDS.customer]: link('contracts', 'contract-1'),
      [ORDER_FOLIO_LINK_FIELDS.product]: link('products', 'product-1'),
      [ORDER_FOLIO_LINK_FIELDS.warehouse]: link('locations', 'warehouse-1'),
    })
    const linkedFields = {
      'contract-1': { 内部编号: 'C261120_001', 客户集团: link('groups', 'group-1') },
      'group-1': { Folio编号: numbers.customer, Folio状态: 'available' },
      'product-1': { Folio编号: numbers.product, Folio状态: 'available', 包装单位: '箱', 净重单位: 'g', 每包装净重: 16000 } as Record<string, unknown>,
      'warehouse-1': { Folio编号: numbers.warehouse, 资料状态: ['使用中'], 地点类型: ['发货仓库'] } as Record<string, unknown>,
    }
    let includeFormulaColumns = true
    let records = [original, { ...original, recordId: secondId }]
    const pool = await createTestPool(true)
    const app = await createListeningTestServer(createApp({
      pool, useMemorySession: true,
      feishuBitableRuntime: { mode: 'mock', readFolioCatalog: async () => ({
        records: [
          { id: 'g', code: numbers.customer, kind: 'groups', availability: 'available' },
          { id: 'p', code: numbers.product, kind: 'products', availability: 'available' },
          { id: 'w', code: 'FL-000061', kind: 'locations', availability: 'available' },
        ],
        mappings: [
          { recordId: 'g', sourceTable: 'customers', sourceRecordId: 'CUST-001' },
          { recordId: 'p', sourceTable: 'products', sourceRecordId: 'SKU-001' },
          { recordId: 'w', sourceTable: 'warehouses', sourceRecordId: 'WH-001' },
        ],
      }), client: {
        ...base,
        async listFields(token, tableId) {
          const field = (fieldName: string, target: string) => ({
            fieldId: fieldName, fieldName, type: '18', table_id: target,
          })
          if (tableId === 'contracts') return [field('客户集团', 'groups')]
          const fields = await base.listFields(token, tableId)
          return [
            ...fields,
            { ...field(contractLinkName, 'contracts'), fieldId: 'contract-link' },
            field(ORDER_FOLIO_LINK_FIELDS.product, 'products'),
            field(ORDER_FOLIO_LINK_FIELDS.warehouse, 'locations'),
            ...(includeFormulaColumns ? Object.values(FOLIO_SYNC_FIELDS).map(fieldName => ({
              fieldId: fieldName, fieldName, type: '20',
            })) : []),
          ]
        },
        async getRecord(_token, _table, id) {
          return { recordId: id, fields: linkedFields[id as keyof typeof linkedFields] }
        },
        async listRecords(_token, tableId) {
          expect(tableId).toBe(MOCK_ORDER_TABLE_ID)
          return records
        },
      } },
    }))
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    await agent.put('/api/feishu-bitable/settings').send({
      bitableAppToken: MOCK_BITABLE_APP_TOKEN,
      orderTableId: MOCK_ORDER_TABLE_ID, mapping: MOCK_FIELD_MAPPING,
    }).expect(200)
    const sync = async (count: number, removed = 0) => {
      const result = await agent.post('/api/feishu-bitable/sync').send({ table: 'orders' }).expect(200)
      expect(result.body.summary).toMatchObject({ ordersRead: count, ordersUpserted: count, ordersRemoved: removed, mappingIssues: [] })
      expect(result.body.status.lastSyncStatus).toBe('success')
      expect(result.body.status.lastSyncError).toBeNull()
    }
    const saved = () => pool.query<{ id: string; feishu_record_id: string; box_qty: number; status: string }>(
      'select id, feishu_record_id, box_qty, status from actual_pickups order by feishu_record_id',
    )
    const assertCoverage = async (count: number, total: number) => {
      const inputs = await listOrderCoverageOrders(pool, { today: '2026-09-01' })
      expect(inputs).toHaveLength(count)
      expect(new Set(inputs.map(row => row.id)).size).toBe(count)
      expect(inputs.reduce((sum, row) => sum + row.quantityTon, 0)).toBeCloseTo(total, 3)
      const listed = await agent.get('/api/customer-orders').expect(200)
      expect(listed.body.rows).toHaveLength(count)
    }

    await sync(2)
    const created = (await saved()).rows
    expect(created).toHaveLength(2)
    expect(new Set(created.map(row => row.id)).size).toBe(2)
    await assertCoverage(2, 3.2)
    await agent.put('/api/feishu-bitable/settings').send({
      mapping: { ...MOCK_FIELD_MAPPING, orders: { ...MOCK_FIELD_MAPPING.orders, ...FOLIO_SYNC_FIELDS } },
    }).expect(200)
    const preview = await agent.post('/api/feishu-bitable/preview').send({ table: 'orders' }).expect(200)
    expect(preview.body).toMatchObject({ recordsRead: 2, validCount: 2, issues: [] })
    await sync(2)
    expect((await saved()).rows).toEqual(created)

    records = [{ ...original, fields: { ...original.fields, [FOLIO_SYNC_FIELDS.warehouse]: '' } }]
    const failed = await agent.post('/api/feishu-bitable/sync').send({ table: 'orders' }).expect(200)
    expect(failed.body.summary.mappingIssues).toEqual([
      expect.objectContaining({ recordId: original.recordId, message: expect.stringContaining('缺少 Folio 编号') }),
    ])
    expect((await saved()).rows).toEqual(created)

    includeFormulaColumns = false
    const { fields } = original
    for (const name of Object.values(FOLIO_SYNC_FIELDS)) delete fields[name]
    records = [original, { ...original, recordId: secondId }]
    await agent.put('/api/feishu-bitable/settings').send({
      mapping: { ...MOCK_FIELD_MAPPING, orders: { ...MOCK_FIELD_MAPPING.orders, ...ORDER_FOLIO_LINK_FIELDS } },
    }).expect(200)
    const linkedPreview = await agent.post('/api/feishu-bitable/preview').send({ table: 'orders' }).expect(200)
    expect(linkedPreview.body.rows).toEqual(preview.body.rows)
    await sync(2)
    contractLinkName = '合同'
    fields[contractLinkName] = fields[ORDER_FOLIO_LINK_FIELDS.customer]
    delete fields[ORDER_FOLIO_LINK_FIELDS.customer]
    const renamedPreview = await agent.post('/api/feishu-bitable/preview').send({ table: 'orders' }).expect(200)
    expect(renamedPreview.body.rows).toEqual(linkedPreview.body.rows)
    for (const key of ['group-1', 'product-1'] as const) {
      Object.assign(linkedFields[key], { 资料状态: ['使用中'] })
      delete (linkedFields[key] as Record<string, unknown>).Folio状态
    }
    const statusPreview = await agent.post('/api/feishu-bitable/preview').send({ table: 'orders' }).expect(200)
    expect(statusPreview.body.rows).toEqual(linkedPreview.body.rows)
    Object.assign(linkedFields['product-1'], { 资料状态: ['停用'], Folio状态: 'available' })
    const inactiveProduct = await agent.post('/api/feishu-bitable/preview').send({ table: 'orders' }).expect(200)
    expect(inactiveProduct.body.validCount).toBe(0)
    Object.assign(linkedFields['product-1'], { 资料状态: ['使用中'] })
    linkedFields['warehouse-1'].Folio状态 = 'available'
    linkedFields['warehouse-1'].资料状态 = []
    const legacyPreview = await agent.post('/api/feishu-bitable/preview').send({ table: 'orders' }).expect(200)
    expect(legacyPreview.body.rows).toEqual(linkedPreview.body.rows)
    linkedFields['warehouse-1'].资料状态 = ['停用']
    const inactive = await agent.post('/api/feishu-bitable/sync').send({ table: 'orders' }).expect(200)
    expect(inactive.body.summary.mappingIssues).toEqual(Array(2).fill(
      expect.objectContaining({ message: expect.stringContaining('关联的 Folio 资料不可用') }),
    ))
    expect((await saved()).rows).toEqual(created)
    delete linkedFields['warehouse-1'].Folio状态
    linkedFields['warehouse-1'].资料状态 = ['使用中']
    linkedFields['warehouse-1'].地点类型 = ['收货地点']
    const receivingLocation = await agent.post('/api/feishu-bitable/preview').send({ table: 'orders' }).expect(200)
    expect(receivingLocation.body).toMatchObject({ validCount: 0 })
    expect(receivingLocation.body.issues).toEqual(Array(2).fill(
      expect.objectContaining({ message: expect.stringContaining('必须关联「发货仓库」类型') }),
    ))
    linkedFields['warehouse-1'].地点类型 = ['发货仓库']
    linkedFields['warehouse-1'].仓库编号 = 'different-warehouse'
    const mismatched = await agent.post('/api/feishu-bitable/preview').send({ table: 'orders' }).expect(200)
    expect(mismatched.body.issues).toEqual(Array(2).fill(
      expect.objectContaining({ message: expect.stringContaining('地点编号与其他编号列不一致') }),
    ))
    linkedFields['warehouse-1'].仓库编号 = 'FL-000061'
    await sync(2)
    expect((await saved()).rows).toEqual(created)
    delete linkedFields['warehouse-1'].Folio编号
    delete linkedFields['warehouse-1'].仓库编号
    linkedFields['warehouse-1'].地点编号 = 'FL-000061'
    await sync(2)
    expect((await saved()).rows).toEqual(created)
    await assertCoverage(2, 3.2)

    linkedFields['contract-1'].内部编号 = ''
    const missingNumber = await agent.post('/api/feishu-bitable/preview').send({ table: 'orders' }).expect(200)
    expect(missingNumber.body).toMatchObject({ validCount: 0 })
    expect(missingNumber.body.issues).toEqual(Array(2).fill(
      expect.objectContaining({ message: expect.stringContaining('合同缺内部编号') }),
    ))
    linkedFields['contract-1'].内部编号 = 'C261120_001'

    linkedFields['contract-1'].客户集团 = [{ table_id: 'groups', record_ids: ['group-1', 'group-2'] }]
    const badContract = await agent.post('/api/feishu-bitable/sync').send({ table: 'orders' }).expect(200)
    expect(badContract.body.summary.mappingIssues).toEqual(Array(2).fill(
      expect.objectContaining({ message: expect.stringContaining('「客户集团」必须关联唯一一条记录') }),
    ))
    expect((await saved()).rows).toEqual(created)
    linkedFields['contract-1'].客户集团 = link('groups', 'group-1')

    linkedFields['product-1'].每包装净重 = 20000
    const badWeight = await agent.post('/api/feishu-bitable/sync').send({ table: 'orders' }).expect(200)
    expect(badWeight.body.summary.mappingIssues).toEqual(Array(2).fill(
      expect.objectContaining({ message: expect.stringContaining('每箱净重与 Stoka 产品配置不一致') }),
    ))
    expect((await saved()).rows).toEqual(created)
    linkedFields['product-1'] = { Folio编号: numbers.product, Folio状态: 'available', 包装单位: '箱', 净含量单位: 'g', 每包装净含量: 16000 }
    const contentPreview = await agent.post('/api/feishu-bitable/preview').send({ table: 'orders' }).expect(200)
    expect(contentPreview.body.rows).toEqual(linkedPreview.body.rows)

    records = [original, { ...original, recordId: secondId, fields: { ...original.fields, [MOCK_FIELD_MAPPING.orders.quantity]: 200 } }]
    await sync(2)
    expect((await saved()).rows).toEqual(created.map(row => ({ ...row, box_qty: row.feishu_record_id === secondId ? 200 : 100 })))
    await assertCoverage(2, 4.8)

    const arrivalField = MOCK_FIELD_MAPPING.orders.arrivalDate
    const dated = records[1]
    const originalDate = dated.fields[arrivalField]
    records[1] = { ...dated, fields: { ...dated.fields, [arrivalField]: null, 出货日期: '2026-10-10' } }
    const datePreview = await agent.post('/api/feishu-bitable/preview').send({ table: 'orders' }).expect(200)
    expect(datePreview.body.rows.find((row: { recordId: string }) => row.recordId === secondId)).toMatchObject({ arrivalDate: null })
    await sync(2)
    await sync(2)
    const undated = await agent.get('/api/customer-orders').expect(200)
    expect(undated.body.rows.find((row: { feishuRecordId: string }) => row.feishuRecordId === secondId)).toMatchObject({
      id: created.find(row => row.feishu_record_id === secondId)?.id,
      status: 'posted', arrivalDate: null, boxQty: 200, isExpired: false, coverageKnown: false,
    })
    expect(await listOrderCoverageOrders(pool, { today: '2026-09-01' })).toHaveLength(1)

    records = [{ ...dated, fields: { ...dated.fields, [arrivalField]: originalDate } }]
    await sync(1, 1)
    const remaining = (await saved()).rows
    expect(remaining.find(row => row.feishu_record_id === MOCK_ORDER_RECORD_ID)?.status).toBe('deleted')
    expect(remaining.find(row => row.feishu_record_id === secondId)).toMatchObject({ status: 'posted', box_qty: 200 })
    await assertCoverage(1, 3.2)
    await sync(1)
    expect((await saved()).rows).toEqual(remaining)
  })
})
