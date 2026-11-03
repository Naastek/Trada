import { describe, expect, it } from 'vitest'
import { createTestPool } from '../../../tests/fixtures/testDb.js'
import { inspectWarehouseMappings, saveWarehouseMappings } from './warehouseFeishuMappings.js'
import { loadSettingsRow, saveBitableSettings } from '../feishuBitable/feishuBitableSettings.js'
import { MOCK_BITABLE_APP_TOKEN, MOCK_PLAN_TABLE_ID, MOCK_ORDER_TABLE_ID, MOCK_FIELD_MAPPING } from '../feishuBitable/feishuBitableMockFixture.js'
import { getFeishuInventorySettings, saveFeishuInventorySettings, type FeishuInventoryRuntime } from './feishuInventorySettings.js'

const sourceUrl = 'https://tenant.feishu.cn/sheets/sht_warehouse_mappings'
const runtime: FeishuInventoryRuntime = {
  nodeEnv: 'test', credentialsRuntime: { mode: 'mock', openApiBaseUrl: 'https://open.feishu.cn' },
  readWorkbook: async () => ({ spreadsheetToken: 'sht_warehouse_mappings', sourceUrl, title: '库存', revision: 1, sheets: [{ sheetId: 'a', title: 'SKU', index: 0, hidden: false, rowCount: 6, columnCount: 4, values: [
    ['产品', '仓库', '库存', '在途'], [null, null, null, 45], [null, 'SHANGHAI', 12, 2], [null, 'NEW', 3, 0], ['库存日期', '2026-11-02'], ['船期更新日期', '2026-11-02'],
  ] }] }),
}
async function fixture() {
  const pool = await createTestPool(true)
  await saveBitableSettings(pool, 'USER-ADMIN', { bitableAppToken: MOCK_BITABLE_APP_TOKEN, planTableId: MOCK_PLAN_TABLE_ID, orderTableId: MOCK_ORDER_TABLE_ID, mapping: MOCK_FIELD_MAPPING })
  await saveFeishuInventorySettings(pool, 'USER-ADMIN', { sourceUrl, expectedRevision: null, rules: { totalRowPolicy: 'ignore', sheetProductMappings: { SKU: 'SKU-001' }, ignoredSheetNames: [], warehouseMappings: { SHANGHAI: 'WH-001' } } })
  return pool
}

describe('warehouse-owned editor of shared Feishu mappings', () => {
  it('discovers new source values, saves to existing settings, and preserves other warehouse mappings', async () => {
    const pool = await fixture()
    const inspected = await inspectWarehouseMappings(pool, runtime, 'WH-009', 'inventory')
    expect(inspected.selected).toEqual([])
    expect(inspected.options).toEqual(expect.arrayContaining([{ value: 'NEW', warehouseId: null, present: true }]))
    await saveWarehouseMappings(pool, runtime, 'WH-009', 'inventory', 'USER-ADMIN', { revision: inspected.revision, selected: ['NEW'] })
    expect((await getFeishuInventorySettings(pool, runtime)).rules?.warehouseMappings).toEqual({ SHANGHAI: 'WH-001', NEW: 'WH-009' })
    await expect(saveWarehouseMappings(pool, runtime, 'WH-009', 'inventory', 'USER-ADMIN', { revision: inspected.revision, selected: [] })).rejects.toMatchObject({ status: 409 })
  })

  it.each(['plans', 'orders'] as const)('edits %s mappings without changing the other table or product mappings', async source => {
    const pool = await fixture()
    const before = (await loadSettingsRow(pool))!.field_mapping_json
    const inspected = await inspectWarehouseMappings(pool, runtime, 'WH-001', source)
    expect(inspected.selected).toEqual(['上海仓'])
    await saveWarehouseMappings(pool, runtime, 'WH-001', source, 'USER-ADMIN', { revision: inspected.revision, selected: [] })
    const after = (await loadSettingsRow(pool))!.field_mapping_json as typeof MOCK_FIELD_MAPPING
    expect(after[source].warehouseMapping).toEqual({})
    expect(after[source].productMapping).toEqual(MOCK_FIELD_MAPPING[source].productMapping)
    const other = source === 'plans' ? 'orders' : 'plans'
    expect(after[other]).toEqual((before as typeof MOCK_FIELD_MAPPING)[other])
    const target = await inspectWarehouseMappings(pool, runtime, 'WH-009', source)
    await saveWarehouseMappings(pool, runtime, 'WH-009', source, 'USER-ADMIN', { revision: target.revision, selected: ['上海仓'] })
    expect((await inspectWarehouseMappings(pool, runtime, 'WH-009', source)).selected).toEqual(['上海仓'])
  })

  it('allows saving plan then order mappings from the same editor without invalidating the sibling draft', async () => {
    const pool = await fixture()
    const plans = await inspectWarehouseMappings(pool, runtime, 'WH-001', 'plans')
    const orders = await inspectWarehouseMappings(pool, runtime, 'WH-001', 'orders')
    await saveWarehouseMappings(pool, runtime, 'WH-001', 'plans', 'USER-ADMIN', { revision: plans.revision, selected: [] })
    await saveWarehouseMappings(pool, runtime, 'WH-001', 'orders', 'USER-ADMIN', { revision: orders.revision, selected: [] })
    const mapping = (await loadSettingsRow(pool))!.field_mapping_json as typeof MOCK_FIELD_MAPPING
    expect(mapping.plans.warehouseMapping).toEqual({})
    expect(mapping.orders.warehouseMapping).toEqual({})
  })

  it('rejects conflicting targets, invented values and disabled warehouses without changing settings', async () => {
    const pool = await fixture()
    const initial = await getFeishuInventorySettings(pool, runtime)
    const inspected = await inspectWarehouseMappings(pool, runtime, 'WH-009', 'inventory')
    for (const selected of [['SHANGHAI'], ['invented']]) {
      await expect(saveWarehouseMappings(pool, runtime, 'WH-009', 'inventory', 'USER-ADMIN', { revision: inspected.revision, selected })).rejects.toMatchObject({ status: 400 })
    }
    await pool.query("update warehouses set status='inactive' where id='WH-009'")
    expect((await inspectWarehouseMappings(pool, runtime, 'WH-009', 'inventory')).active).toBe(false)
    await expect(saveWarehouseMappings(pool, runtime, 'WH-009', 'inventory', 'USER-ADMIN', { revision: inspected.revision, selected: ['NEW'] })).rejects.toMatchObject({ status: 400 })
    expect((await getFeishuInventorySettings(pool, runtime)).revision).toBe(initial.revision)
  })

  it('can remove one stopped warehouse mapping while preserving another stopped warehouse for its own cleanup', async () => {
    const pool = await fixture()
    let current = await inspectWarehouseMappings(pool, runtime, 'WH-009', 'inventory')
    await saveWarehouseMappings(pool, runtime, 'WH-009', 'inventory', 'USER-ADMIN', { revision: current.revision, selected: ['NEW'] })
    await pool.query("update warehouses set status='inactive' where id in ('WH-001', 'WH-009')")
    current = await inspectWarehouseMappings(pool, runtime, 'WH-001', 'inventory')
    await saveWarehouseMappings(pool, runtime, 'WH-001', 'inventory', 'USER-ADMIN', { revision: current.revision, selected: [] })
    expect((await getFeishuInventorySettings(pool, runtime)).rules?.warehouseMappings).toEqual({ SHANGHAI: null, NEW: 'WH-009' })
  })

  it('retains removed aliases for explicit unmatching and allows clearing the last mapping', async () => {
    const pool = await fixture()
    await pool.query("update warehouses set status='inactive' where id='WH-001'")
    const inspected = await inspectWarehouseMappings(pool, runtime, 'WH-001', 'inventory')
    await saveWarehouseMappings(pool, runtime, 'WH-001', 'inventory', 'USER-ADMIN', { revision: inspected.revision, selected: [] })
    expect((await getFeishuInventorySettings(pool, runtime)).rules?.warehouseMappings).toEqual({ SHANGHAI: null })
  })
})
