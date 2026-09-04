import type { FeishuBitableClient } from './feishuBitableClient.js'
import { DEFAULT_ORDER_FIELD_MAPPING, DEFAULT_PLAN_FIELD_MAPPING } from './feishuBitableContract.js'

export const MOCK_BITABLE_APP_TOKEN = 'bascnStokaMockAppToken'
export const MOCK_PLAN_TABLE_ID = 'tblStokaPlansMock'
export const MOCK_ORDER_TABLE_ID = 'tblStokaOrdersMock'

export const MOCK_PLAN_RECORD_ID = 'rec-stoka-plan-tastien-001'
export const MOCK_ORDER_RECORD_ID = 'rec-stoka-order-tastien-001'
const MANUAL_QUANTITY_FIELD = '数量'
const MANUAL_UNIT_FIELD = '单位'
export const MOCK_FIELD_MAPPING = {
  plans: { ...DEFAULT_PLAN_FIELD_MAPPING },
  orders: { ...DEFAULT_ORDER_FIELD_MAPPING },
}

export function createMockFeishuBitableClient(): FeishuBitableClient {
  // Opt-in fixture for the isolated local acceptance database; default mocks stay stable.
  const packagingDemo = ['development', 'test'].includes(process.env.NODE_ENV ?? '')
    && process.env.STOKA_FEISHU_BITABLE_MOCK_SCENARIO === 'packaging'
  const packagingFields = { 产品: '包装验收示例油（桶装）', 数量: 50, 单位: '桶' }

  const planFields = [...Object.values(DEFAULT_PLAN_FIELD_MAPPING), MANUAL_QUANTITY_FIELD, MANUAL_UNIT_FIELD].map((fieldName, index) => ({
    fieldId: `fld-plan-${index}`,
    fieldName,
    type: fieldName === DEFAULT_PLAN_FIELD_MAPPING.product ? 'singleSelect' : 'text',
    options: fieldName === DEFAULT_PLAN_FIELD_MAPPING.product ? ['土维艺起酥油'] : undefined,
  }))
  const orderFields = [...Object.values(DEFAULT_ORDER_FIELD_MAPPING), MANUAL_QUANTITY_FIELD, MANUAL_UNIT_FIELD].map((fieldName, index) => ({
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
            [DEFAULT_PLAN_FIELD_MAPPING.planStartDate]: '2026-10-01',
            [DEFAULT_PLAN_FIELD_MAPPING.planEndDate]: '2026-10-31',
            [DEFAULT_PLAN_FIELD_MAPPING.totalQtyTon]: 16,
            [MANUAL_QUANTITY_FIELD]: 1000,
            [MANUAL_UNIT_FIELD]: '箱',
            [DEFAULT_PLAN_FIELD_MAPPING.templateName]: '默认模板',
          },
        }, ...(packagingDemo ? [{
          recordId: 'rec-stoka-packaging-plan-barrel',
          fields: {
            [DEFAULT_PLAN_FIELD_MAPPING.customer]: '塔斯汀',
            [DEFAULT_PLAN_FIELD_MAPPING.planDate]: '2026-10-01',
            [DEFAULT_PLAN_FIELD_MAPPING.warehouse]: '上海仓',
            [DEFAULT_PLAN_FIELD_MAPPING.planStartDate]: '2026-10-01',
            [DEFAULT_PLAN_FIELD_MAPPING.planEndDate]: '2026-10-31',
            ...packagingFields,
          },
        }] : [])]
      }
      if (tableId === MOCK_ORDER_TABLE_ID) {
        return [{
          recordId: MOCK_ORDER_RECORD_ID,
          fields: {
            [DEFAULT_ORDER_FIELD_MAPPING.customer]: '塔斯汀',
            [DEFAULT_ORDER_FIELD_MAPPING.warehouse]: '上海仓',
            [DEFAULT_ORDER_FIELD_MAPPING.product]: '土维艺起酥油',
            [DEFAULT_ORDER_FIELD_MAPPING.outboundDate]: '2026-09-10',
            [DEFAULT_ORDER_FIELD_MAPPING.qtyTon]: 1.6,
            [MANUAL_QUANTITY_FIELD]: 100,
            [MANUAL_UNIT_FIELD]: '箱',
            [DEFAULT_ORDER_FIELD_MAPPING.remark]: '本地 Mock 订单，不是真实飞书数据',
          },
        }, ...(packagingDemo ? [{
          recordId: 'rec-stoka-packaging-order-barrel',
          fields: {
            [DEFAULT_ORDER_FIELD_MAPPING.customer]: '塔斯汀',
            [DEFAULT_ORDER_FIELD_MAPPING.warehouse]: '上海仓',
            [DEFAULT_ORDER_FIELD_MAPPING.outboundDate]: '2026-09-10',
            ...packagingFields,
          },
        }] : [])]
      }
      throw new Error(`本地 Mock 不包含表格 ${tableId}`)
    },
  }
}
