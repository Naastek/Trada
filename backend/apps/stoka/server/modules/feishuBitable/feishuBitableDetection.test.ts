import { describe, expect, it, vi } from 'vitest'
import type { Queryable } from '../../shared/types.js'
import { detectFeishuProductMappings } from './feishuBitableDetection.js'

function fixture() {
  const query = vi.fn(async (sql: string) => {
    if (!/^select\s/i.test(sql.trim())) throw new Error('Detection attempted a write')
    if (sql.includes('feishu_bitable_settings')) return { rows: [{
      bitable_app_token: 'https://example.feishu.cn/wiki/wikiDemo', plan_table_id: 'plans', order_table_id: 'orders',
      field_mapping_json: {
        plans: { product: '产品', productMapping: { 已匹配: 'p1', 已停用: 'inactive' } },
        orders: { product: '产品', productMapping: { 已匹配: 'p1' } },
      },
    }] }
    return { rows: [{ id: 'p1' }, { id: 'p2' }] }
  })
  const client = {
    listTables: vi.fn(async () => []),
    listFields: vi.fn(async () => [{ fieldId: 'product', fieldName: '产品', type: 'text', options: ['新选项', '已停用'] }]),
    resolveWikiBitableAppToken: vi.fn(async () => 'baseResolved'),
    listRecords: vi.fn(async () => [
      ...Array.from({ length: 100 }, (_, index) => ({ recordId: String(index), fields: { 产品: '已匹配' } })),
      { recordId: 'beyond-sample', fields: { 产品: '第101行新增产品' } },
    ]),
  }
  return { pool: { query } as unknown as Queryable, query, client }
}

describe('Feishu product mapping detection', () => {
  it('finds new options, products beyond the first100 records, and inactive targets without writing', async () => {
    const { pool, query, client } = fixture()
    const result = await detectFeishuProductMappings(pool, { mode: 'mock', openApiBaseUrl: '', client })
    expect(result.tables.plans).toMatchObject({ tableId: 'plans', productField: '产品', recordsRead: 101, error: null })
    expect(result.tables.plans.pendingProducts).toEqual(expect.arrayContaining([
      { sourceValue: '新选项', reason: 'unmapped' },
      { sourceValue: '第101行新增产品', reason: 'unmapped' },
      { sourceValue: '已停用', reason: 'target_unavailable' },
    ]))
    expect(result.tables.plans.pendingProducts).toHaveLength(3)
    expect(result.tables.orders.pendingProducts.find(row => row.sourceValue === '已停用')?.reason).toBe('unmapped')
    expect(client.listRecords).toHaveBeenCalledWith('baseResolved', 'plans')
    expect(query.mock.calls.every(([sql]) => /^select\s/i.test(sql.trim()))).toBe(true)
  })

  it('reports a source read failure instead of implying all products are matched', async () => {
    const { pool, client } = fixture()
    client.listRecords.mockRejectedValueOnce(new Error('Feishu permission denied'))
    const result = await detectFeishuProductMappings(pool, { mode: 'mock', openApiBaseUrl: '', client })
    expect(result.tables.plans).toMatchObject({ error: 'Feishu permission denied', recordsRead: null, pendingProducts: [] })
    expect(result.tables.orders.error).toBeNull()
  })

  it('reports removed product columns before reading records', async () => {
    const { pool, client } = fixture()
    client.listFields.mockResolvedValue([])
    const result = await detectFeishuProductMappings(pool, { mode: 'mock', openApiBaseUrl: '', client })
    expect(result.tables.plans.error).toContain('产品列已不存在')
    expect(client.listRecords).not.toHaveBeenCalled()
  })
})
