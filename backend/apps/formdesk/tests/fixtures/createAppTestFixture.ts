import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { createHmac, pbkdf2Sync } from 'node:crypto'
import request from 'supertest'
import { afterEach, beforeEach } from 'vitest'
import { createApp } from '../../server/createApp'
import { createRepository, type Repository } from '../../server/repository'
import { createTestServerRegistry, type TestServerRegistry } from '../../server/testServer'
import type { DraftFormValues } from '../../shared/types'

export const adminUsername = 'junyu'
export type PdfRenderer = NonNullable<NonNullable<Parameters<typeof createApp>[1]>['renderPdf']>

export function initialPasswordFor(username: string): string {
  return `TestOnly-${username}-InitialPassword!`
}

export function createTestRepository(sqlitePath: string): Repository {
  return createRepository({ sqlitePath, initialPasswordProvider: initialPasswordFor })
}

export function legacyPasswordHash(password: string): string {
  const salt = '00112233445566778899aabbccddeeff'
  const hash = pbkdf2Sync(password, salt, 120_000, 32, 'sha256').toString('hex')

  return `pbkdf2_sha256$120000$${salt}$${hash}`
}

export function authBridgeToken(
  payload: { username: string; target: 'formdesk' | 'stoka'; exp: number },
  secret = 'test-bridge-secret',
): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const signature = createHmac('sha256', secret).update(body).digest('base64url')
  return `${body}.${signature}`
}

export function decodeAuthBridgePayload(token: string): { username: string; target: string; exp: number } {
  return JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8')) as {
    username: string
    target: string
    exp: number
  }
}

export function attachmentFilename(response: request.Response): string {
  const disposition = response.headers['content-disposition']
  const matched = disposition?.match(/filename\*=UTF-8''([^;]+)/i)

  return matched ? decodeURIComponent(matched[1]) : ''
}

export function buildExportDraft(overrides: Partial<DraftFormValues> = {}): DraftFormValues {
  return {
    serviceCompanyId: 'service-giverny',
    customerId: 'customer-tastient',
    productId: 'product-sample',
    upstreamCompanyName: '星双耀食品供应链有限公司',
    pickupWarehouseName: '天津仓',
    originName: '天津',
    destinationName: '武汉',
    receiverWarehouseName: '武汉冷链仓',
    receiverName: '王丽',
    receiverPhone: '13900000000',
    receiverAddress: '武汉市东西湖区冷链物流园',
    vehicleNumber: '沪A12345',
    vehicleType: '冷藏车',
    driverName: '李强',
    driverPhone: '13700000000',
    driverIdCard: '310101199001011234',
    pickupDate: '2026-04-27',
    shippingDate: '2026-04-27',
    arrivalDate: '2026-04-28',
    fillDate: '2026-04-27',
    pickupTonnage: '30吨',
    shipmentQuantity: '1875',
    batch: '20260101 100 袋',
    upstreamContractNumber: 'UP-001',
    downstreamContractNumber: 'DOWN-001',
    customerReceivingTime: '上午收货',
    pickupNotes: '',
    deliveryNotes: '',
    lineItems: [],
    ...overrides,
  }
}

type FixtureState = { tempDir: string; repository: Repository }

// Each test module registers its own hooks and receives a fresh state per test.
export function registerCreateAppTestFixture(options: {
  onSetup: (state: FixtureState) => void
  currentRepository: () => Repository
}) {
  let tempDir = ''
  let testServers: TestServerRegistry

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'formdesk-'))
    const repository = createTestRepository(join(tempDir, 'test.sqlite'))
    testServers = createTestServerRegistry()
    options.onSetup({ tempDir, repository })
  })

  afterEach(async () => {
    await testServers.closeAll()
    options.currentRepository().close()
    await rm(tempDir, { recursive: true, force: true })
  })

  async function createTestApp(...args: Parameters<typeof createApp>) {
    return testServers.listen(createApp(...args))
  }

  function setFormDeskAuthUserId(username: string, authUserId: string | null) {
    const db = new DatabaseSync(join(tempDir, 'test.sqlite'))
    db.prepare('update users set auth_user_id = ? where username = ?').run(authUserId, username)
    db.close()
  }

  return { createTestApp, setFormDeskAuthUserId }
}
