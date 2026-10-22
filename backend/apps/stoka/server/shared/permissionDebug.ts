import { AsyncLocalStorage } from 'node:async_hooks'
import type { PermissionDebugContext } from '@trada/shared/moduleAccess'

const storage = new AsyncLocalStorage<PermissionDebugContext>()

export function runWithPermissionDebug<T>(context: PermissionDebugContext, fn: () => T): T {
  return storage.run(context, fn)
}

export function currentPermissionDebug(): PermissionDebugContext | null {
  return storage.getStore() ?? null
}

export function permissionDebugActor(context: PermissionDebugContext | null = currentPermissionDebug()) {
  if (!context) return null
  return {
    authUserId: context.actor.accountId,
    username: context.actor.username,
    displayName: context.actor.displayName,
    targetAuthUserId: context.target.accountId,
  }
}

export function mergePermissionDebugValue(value: unknown, context: PermissionDebugContext | null = currentPermissionDebug()) {
  const actor = permissionDebugActor(context)
  if (!actor) return value
  const record = value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : { value: value ?? null }
  return { ...record, platformActor: actor }
}
