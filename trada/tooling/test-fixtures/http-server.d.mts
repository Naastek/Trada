import type { RequestListener, Server } from 'node:http'

export function createTestServerRegistry(): {
  listen(app: RequestListener | Server): Promise<Server>
  closeAll(): Promise<void>
}
