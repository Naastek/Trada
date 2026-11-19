import { readFileSync, statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

import { migrateFolioProductReferences, readFolioProductAliases } from '../migrateFolioProductReferences.js'

const [mode, databasePath, catalogPath, ...extra] = process.argv.slice(2)
if (!databasePath || !catalogPath || extra.length || mode !== '--check' && mode !== '--apply') {
  throw new Error('用法：node dist-server/server/cli/migrateFolioProductReferences.js --check|--apply <FormDesk SQLite> <Folio 消费者目录 JSON>')
}
if (!statSync(databasePath).isFile()) throw new Error('FormDesk SQLite 路径不是文件')
const aliases = readFolioProductAliases(JSON.parse(readFileSync(catalogPath, 'utf8')))
const db = new DatabaseSync(databasePath)
try {
  console.log(JSON.stringify(migrateFolioProductReferences(db, aliases, mode === '--apply')))
} finally {
  db.close()
}
