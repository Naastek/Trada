import { DatabaseSync } from 'node:sqlite'

import { PLATFORM_SCHEMA_SQL } from './schema.js'

export function migratePlatformDatabase(db: DatabaseSync) {
  db.exec(PLATFORM_SCHEMA_SQL)
}
