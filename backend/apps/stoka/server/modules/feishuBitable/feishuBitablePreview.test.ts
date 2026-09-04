import { describe, expect, it, vi } from 'vitest'
import type { Queryable } from '../../shared/types.js'
import { previewFeishuBitable } from './feishuBitablePreview.js'

function fixture() {
  const query = vi.fn(async (sql: string) => {
    if (!/^select /i.test(sql.trim())) throw new Error('Preview attempted a write')
    if (sql.includes('feishu_bitable_settings')) return { rows: [{
      bitable_app_token: 'https://example.feishu.cn/wiki/wikiDemo', plan_table_id: 'plans', order_table_id: 'orders',
      field_mapping_json: {plans: {customer:'客户',product:'产品',warehouse:'仓库',planDate:'月份',quantity:'数量',unit:'单位',
        customerMapping:{客户甲:'c'},productMapping:{产品甲:'p'},warehouseMapping:{SHANGHAI:'w'},unitMapping:{箱:'box'}}},
    }] }
    if (sql.includes('from customers')) return { rows: [{id:'c',code:'C',name:'客户甲'}] }
    if (sql.includes('from products')) return { rows: [{id:'p',code:'P',name:'产品甲',box_weight_kg:'16'}] }
    if (sql.includes('from warehouses')) return { rows: [{id:'w',code:'W',name:'上海仓'}] }
    return {rows:[]}
  })
  const client = {
    listTables:vi.fn(async()=>[]), listFields:vi.fn(async()=>[]),
    resolveWikiBitableAppToken:vi.fn(async()=> 'baseResolved'),
    listRecords:vi.fn(async()=>[
      {recordId:'sample-1',fields:{客户:'客户甲',产品:'产品甲',仓库:'SHANGHAI',月份:'2026-09',数量:1000,单位:'箱'}},
      {recordId:'sample-invalid',fields:{客户:'客户甲',产品:'产品甲',仓库:'SHANGHAI',月份:'2026-09',数量:1,单位:'车'}},
    ]),
  }
  return {pool:{query} as unknown as Queryable,query,client}
}

describe('Feishu read-only conversion preview',()=>{
  it('uses saved manual mappings and reads wiki references without persisting any state',async()=>{
    const {pool,client,query}=fixture()
    const result=await previewFeishuBitable(pool,{mode:'mock',openApiBaseUrl:'',client},'plans')
    expect(client.listRecords).toHaveBeenCalledWith('baseResolved','plans')
    expect(result).toMatchObject({recordsRead:2,validCount:1,mode:'mock',truncated:false})
    expect(result.rows[0]).toMatchObject({recordId:'sample-1',sourceQuantity:'1000',sourceUnit:'箱',qtyTon:'16.000',boxQty:1000,packageUnit:'箱',packageWeightKg:'16'})
    expect(result.issues).toHaveLength(1)
    expect(query.mock.calls.every(([sql])=>/^select /i.test(sql.trim()))).toBe(true)
  })
  it('rejects an unconfigured table and propagates actual Feishu errors',async()=>{
    const {pool,client}=fixture()
    await expect(previewFeishuBitable(pool,{mode:'mock',openApiBaseUrl:'',client},'orders')).rejects.toThrow('数量列和单位列')
    client.listRecords.mockRejectedValueOnce(new Error('Feishu permission denied'))
    await expect(previewFeishuBitable(pool,{mode:'mock',openApiBaseUrl:'',client},'plans')).rejects.toThrow('Feishu permission denied')
  })
})
