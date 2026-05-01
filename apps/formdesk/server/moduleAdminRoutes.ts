import { timingSafeEqual } from 'node:crypto'
import { Router, type RequestHandler } from 'express'

import type { UpdateUserInput, UserRecord } from '../shared/types.js'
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

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() : undefined
}

function customerIdsValue(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }

  return value.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean)
}

function toProfile(authUserId: string, user: UserRecord) {
  return {
    authUserId,
    id: user.id,
    username: user.username,
    role: user.role,
    name: user.name,
    displayName: user.name,
    phone: user.phone,
    signatureImage: user.signatureImage ?? '',
    customerIds: user.customerIds ?? [],
    updatedAt: user.updatedAt,
  }
}

function findUser(repository: Repository, authUserId: string): UserRecord {
  const user = repository.getUserByAuthUserId(authUserId)

  if (!user) {
    throw new HttpError(404, 'FormDesk 本地账号不存在')
  }

  return user
}

function updateModuleOwnedFields(repository: Repository, user: UserRecord, input: Partial<UpdateUserInput>): UserRecord {
  return repository.updateUser(user.id, {
    username: user.username,
    role: user.role,
    name: input.name ?? user.name,
    phone: input.phone ?? user.phone,
    signatureImage: input.signatureImage ?? user.signatureImage ?? '',
    customerIds: input.customerIds ?? user.customerIds ?? [],
  })
}

export function createModuleAdminRoutes(repository: Repository, internalPlatformToken: string) {
  const router = Router()

  router.use(requireInternalToken(internalPlatformToken))

  router.get('/platform/users/:authUserId/profile', (request, response) => {
    const authUserId = request.params.authUserId
    const user = findUser(repository, authUserId)

    response.json({ profile: toProfile(authUserId, user) })
  })

  router.put('/platform/users/:authUserId/profile', (request, response) => {
    const authUserId = request.params.authUserId
    const user = findUser(repository, authUserId)
    const payload = request.body as Record<string, unknown>
    const updatedUser = updateModuleOwnedFields(repository, user, {
      name: stringValue(payload.displayName) ?? stringValue(payload.name),
      phone: stringValue(payload.phone),
      signatureImage: stringValue(payload.signatureImage),
    })

    response.json({ profile: toProfile(authUserId, updatedUser) })
  })

  router.put('/platform/users/:authUserId/customer-permissions', (request, response) => {
    const authUserId = request.params.authUserId
    const user = findUser(repository, authUserId)
    const payload = request.body as Record<string, unknown>
    const updatedUser = updateModuleOwnedFields(repository, user, {
      customerIds: customerIdsValue(payload.customerIds) ?? [],
    })

    response.json({ profile: toProfile(authUserId, updatedUser) })
  })

  return router
}
