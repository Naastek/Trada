import { fileURLToPath } from 'node:url'

// Dedicated disposable development database. Refuse even another local database.
const databaseUrl = new URL(process.env.DATABASE_URL ?? 'postgres://invalid/invalid')
if (!['development', 'test'].includes(process.env.NODE_ENV ?? '')
  || !['127.0.0.1', 'localhost'].includes(databaseUrl.hostname)
  || databaseUrl.port !== '15466'
  || databaseUrl.pathname !== '/stoka_product_units_v2_demo'
  || process.env.STOKA_FEISHU_BITABLE_MODE !== 'mock') {
  throw new Error('仅允许 development/test + mock + 本机 15466/stoka_product_units_v2_demo 隔离数据库')
}
process.chdir(fileURLToPath(new URL('../', import.meta.url)))
const { createPool } = await import('../server/db/client.js')
const { seedDatabase } = await import('../server/db/seed.js')
const { createProduct, deleteProduct } = await import('../server/modules/masterData/masterDataService.js')
const pool = createPool()
const examples = [
  { id: 'DEMO-UNITS-GRAM', productName: '规格验收－500克瓶装', packageQuantity: '500', measureUnit: 'g', packageUnit: '瓶' },
  { id: 'DEMO-UNITS-TON', productName: '规格验收－0.2吨桶装', packageQuantity: '0.2', measureUnit: '吨', packageUnit: '桶' },
  { id: 'DEMO-UNITS-VOLUME', productName: '规格验收－容量待换算', packageQuantity: '2', measureUnit: 'L', packageUnit: '瓶' },
]
try {
  if (process.argv.includes('--cleanup')) {
    for (const example of examples) {
      const existing = await pool.query("select id from products where id = $1 union select id from pending_product_specifications where id = $1 and lifecycle = 'pending'", [example.id])
      if (existing.rows[0]) await deleteProduct(pool, undefined, example.id)
      // Only this script's fixed demo IDs, in its guarded disposable database.
      // Clearing their retired markers makes cleanup -> prepare reproducible.
      await pool.query(
        "delete from pending_product_specifications where id = $1 and lifecycle in ('deleted', 'promoted') and not exists (select 1 from products where id = $1)",
        [example.id],
      )
    }
    console.log('已删除未被业务引用的 DEMO-UNITS 产品；保留已新增单位及审计。')
  } else {
    await seedDatabase(pool)
    for (const example of examples) {
      const existing = await pool.query('select id from products where id = $1 union select id from pending_product_specifications where id = $1', [example.id])
      if (!existing.rows[0]) await createProduct(pool, undefined, { ...example, productCode: example.id, productFamily: '规格验收' })
    }
    console.log('验收产品 DEMO-UNITS-GRAM / TON / VOLUME 已准备；重复执行保留用户修改。加 --cleanup 仅清理无业务引用的示例产品。')
  }
} finally {
  await (pool as unknown as { end: () => Promise<void> }).end()
}
