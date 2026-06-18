import { timingSafeEqual } from 'node:crypto'
import { Router, type RequestHandler } from 'express'

import type { UserRecord } from '../shared/types.js'
import { HttpError } from './httpError.js'
import type { Repository } from './repository.js'

const INTERNAL_TOKEN_HEADER = 'x-trada-internal-token'

function constantTimeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left)
  const rightBuffer = Buffer.from(right)

  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer)
}

function requireInternalToken(expectedToken: string): RequestHandler {
  return (request, _response, next) => {
    const token = String(request.headers[INTERNAL_TOKEN_HEADER] ?? '')

    if (!token || !expectedToken || !constantTimeEqual(token, expectedToken)) {
      next(new HttpError(401, '内部接口令牌无效'))
      return
    }

    next()
  }
}

function customerIdsValue(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new HttpError(400, 'customerIds 必须是字符串数组')
  }

  return value.map((item) => {
    if (typeof item !== 'string') {
      throw new HttpError(400, 'customerIds 必须是字符串数组')
    }

    return item.trim()
  })
}

function optionalStringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() : undefined
}

function actorValue(payload: Record<string, unknown>) {
  const actorAuthUserId = optionalStringValue(payload.actorAuthUserId)

  if (!actorAuthUserId) {
    throw new HttpError(400, 'actorAuthUserId 必须是非空字符串')
  }

  return {
    actorAuthUserId,
    actorUsername: optionalStringValue(payload.actorUsername),
    actorDisplayName: optionalStringValue(payload.actorDisplayName),
  }
}

function profileProvisionValue(payload: Record<string, unknown>) {
  const username = optionalStringValue(payload.username)

  if (!username) {
    throw new HttpError(400, 'username 必须是非空字符串')
  }

  const displayName = optionalStringValue(payload.displayName) || username

  return {
    username,
    displayName,
  }
}

function toProfile(authUserId: string, user: UserRecord) {
  return {
    authUserId,
    id: user.id,
    username: user.username,
    displayName: user.name || user.username,
    customerIds: user.customerIds ?? [],
    updatedAt: user.updatedAt,
  }
}

function toCustomerPermissionOption(customer: { id: string; name: string; shortName: string }) {
  return {
    id: customer.id,
    name: customer.name,
    shortName: customer.shortName,
    status: 'active',
  }
}

function findUser(repository: Repository, authUserId: string): UserRecord {
  const user = repository.getUserByAuthUserId(authUserId)

  if (!user) {
    throw new HttpError(404, 'FormDesk 本地账号不存在')
  }

  return user
}

export function createModuleAdminRoutes(repository: Repository, internalPlatformToken: string) {
  const router = Router()

  router.use(requireInternalToken(internalPlatformToken))

  router.get('/platform/health', (_request, response) => {
    repository.checkHealth()
    response.json({ ok: true, moduleKey: 'formdesk' })
  })

  router.get('/platform/users/:authUserId/profile', (request, response) => {
    const authUserId = request.params.authUserId
    const user = findUser(repository, authUserId)

    response.json({ profile: toProfile(authUserId, user) })
  })

  router.put('/platform/users/:authUserId/profile', (request, response) => {
    const authUserId = request.params.authUserId
    const payload = request.body as Record<string, unknown>
    const user = repository.provisionPlatformUserProfile(authUserId, profileProvisionValue(payload))

    response.json({ profile: toProfile(authUserId, user) })
  })

  router.get('/platform/customers', (_request, response) => {
    response.json({
      customers: repository.listRecords('customers').map(toCustomerPermissionOption),
    })
  })

  router.put('/platform/users/:authUserId/customer-permissions', (request, response) => {
    const authUserId = request.params.authUserId
    const payload = request.body as Record<string, unknown>
    const updatedUser = repository.setUserCustomerPermissionsByAuthUserId(
      authUserId,
      customerIdsValue(payload.customerIds),
      actorValue(payload),
    )

    response.json({ profile: toProfile(authUserId, updatedUser) })
  })

  return router
}
