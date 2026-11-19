import { readFile } from 'node:fs/promises'
import { createPool } from './client.js'
import { withTransaction } from '../modules/calculation/autoCalculation.js'
import { migrateFolioProductBindings, parseFolioProductIdentities } from '../modules/masterData/folioProductBindings.js'

async function main() {
  const [mode, path, ...extra] = process.argv.slice(2)
  if ((mode !== '--check' && mode !== '--apply') || !path || extra.length) {
    throw new Error('用法：migrateFolioProductBindings (--check|--apply) <Folio 产品映射 JSON 文件>')
  }
  const products = parseFolioProductIdentities(JSON.parse(await readFile(path, 'utf8')))
  const pool = createPool()
  try {
    const result = mode === '--apply'
      ? await withTransaction(pool, client => migrateFolioProductBindings(client, products, true))
      : await migrateFolioProductBindings(pool, products, false)
    console.log(JSON.stringify(result))
  } finally {
    await pool.end()
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Stoka 产品绑定迁移失败')
  process.exitCode = 1
})
