import type { FeishuBitableClient } from './feishuBitableClient.js'
import { DEFAULT_ORDER_FIELD_MAPPING, DEFAULT_PLAN_FIELD_MAPPING } from './feishuBitableContract.js'

export const MOCK_BITABLE_APP_TOKEN = 'bascnStokaMockAppToken'
export const MOCK_PLAN_TABLE_ID = 'tblStokaPlansMock'
export const MOCK_ORDER_TABLE_ID = 'tblStokaOrdersMock'

export const MOCK_PLAN_RECORD_ID = 'rec-stoka-plan-tastien-001'
export const MOCK_ORDER_RECORD_ID = 'rec-stoka-order-tastien-001'
export const MOCK_FIELD_MAPPING = {
  plans: {
    ...DEFAULT_PLAN_FIELD_MAPPING,
    customerMapping: { 塔斯汀: 'CUST-001' },
    productMapping: { 土维艺起酥油: 'SKU-001' },
    warehouseMapping: { 上海仓: 'WH-001' },
  },
  orders: {
    ...DEFAULT_ORDER_FIELD_MAPPING,
    customerMapping: { 塔斯汀: 'CUST-001' },
    productMapping: { 土维艺起酥油: 'SKU-001' },
    warehouseMapping: { 上海仓: 'WH-001' },
  },
}

export function createMockFeishuBitableClient(): FeishuBitableClient {
  // Opt-in fixture for the isolated local acceptance database; default mocks stay stable.
  const planFields = Object.values(DEFAULT_PLAN_FIELD_MAPPING).map((fieldName, index) => ({
    fieldId: `fld-plan-${index}`,
    fieldName,
    type: fieldName === DEFAULT_PLAN_FIELD_MAPPING.product ? 'singleSelect' : 'text',
    options: fieldName === DEFAULT_PLAN_FIELD_MAPPING.product ? ['土维艺起酥油'] : undefined,
  }))
  const orderFields = Object.values(DEFAULT_ORDER_FIELD_MAPPING).map((fieldName, index) => ({
    fieldId: `fld-order-${index}`,
    fieldName,
    type: fieldName === DEFAULT_ORDER_FIELD_MAPPING.product ? 'singleSelect' : 'text',
    options: fieldName === DEFAULT_ORDER_FIELD_MAPPING.product ? ['土维艺起酥油'] : undefined,
  }))

  return {
    async resolveWikiBitableAppToken() {
      return MOCK_BITABLE_APP_TOKEN
    },
    async listTables() {
      return [
        { tableId: MOCK_PLAN_TABLE_ID, tableName: '客户计划' },
        { tableId: MOCK_ORDER_TABLE_ID, tableName: '客户订单' },
      ]
    },
    async listFields(_appToken, tableId) {
      if (tableId === MOCK_PLAN_TABLE_ID) return planFields
      if (tableId === MOCK_ORDER_TABLE_ID) return orderFields
      throw new Error(`本地 Mock 不包含表格 ${tableId}`)
    },
    async listRecords(_appToken, tableId) {
      if (tableId === MOCK_PLAN_TABLE_ID) {
        return [{
          recordId: MOCK_PLAN_RECORD_ID,
          fields: {
            [DEFAULT_PLAN_FIELD_MAPPING.customer]: '塔斯汀',
            [DEFAULT_PLAN_FIELD_MAPPING.product]: '土维艺起酥油',
            [DEFAULT_PLAN_FIELD_MAPPING.planDate]: '2026-10-01',
            [DEFAULT_PLAN_FIELD_MAPPING.warehouse]: '上海仓',
            [DEFAULT_PLAN_FIELD_MAPPING.quantity]: 1000,
          },
        }]
      }
      if (tableId === MOCK_ORDER_TABLE_ID) {
        return [{
          recordId: MOCK_ORDER_RECORD_ID,
          fields: {
            [DEFAULT_ORDER_FIELD_MAPPING.customer]: '塔斯汀',
            [DEFAULT_ORDER_FIELD_MAPPING.warehouse]: '上海仓',
            [DEFAULT_ORDER_FIELD_MAPPING.product]: '土维艺起酥油',
            [DEFAULT_ORDER_FIELD_MAPPING.outboundDate]: '2026-09-10',
            [DEFAULT_ORDER_FIELD_MAPPING.quantity]: 100,
            [DEFAULT_ORDER_FIELD_MAPPING.remark]: '本地 Mock 订单，不是真实飞书数据',
          },
        }]
      }
      throw new Error(`本地 Mock 不包含表格 ${tableId}`)
    },
  }
}
