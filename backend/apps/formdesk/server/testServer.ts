import type { Server } from 'node:http'
import type { Express } from 'express'

import { createTestServerRegistry as createHttpServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'

export interface TestServerRegistry {
  listen(app: Express): Promise<Server>
  closeAll(): Promise<void>
}

// Keep FormDesk's test-only API while sharing startup, close ownership and retry
// semantics with the other HTTP suites. Each caller owns its own registry.
export function createTestServerRegistry(): TestServerRegistry {
  return createHttpServerRegistry()
}
