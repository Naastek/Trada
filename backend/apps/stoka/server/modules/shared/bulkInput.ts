import { badRequest } from '../../shared/errors.js'

const MAX_BULK_ROWS = 200

/**
 * Normalizes record selections before any locks are acquired, so every bulk
 * mutation takes its locks in the same order.
 */
export function normalizeBulkIds(value: unknown, emptyMessage: string): string[] {
  if (!Array.isArray(value)) badRequest(emptyMessage)
  const ids = [...new Set(value.map((id) => String(id ?? '').trim()).filter(Boolean))].sort((left, right) =>
    left.localeCompare(right),
  )
  if (!ids.length) badRequest(emptyMessage)
  if (ids.length > MAX_BULK_ROWS) badRequest(`一次最多处理 ${MAX_BULK_ROWS} 条记录`)
  return ids
}

export function requiredBulkRows(value: unknown, emptyMessage: string): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length === 0) badRequest(emptyMessage)
  if (value.length > MAX_BULK_ROWS) badRequest(`一次最多处理 ${MAX_BULK_ROWS} 条记录`)
  if (value.some((row) => !row || typeof row !== 'object' || Array.isArray(row))) {
    badRequest('批量库存行格式不正确')
  }
  return value as Record<string, unknown>[]
}

export function requireAllowedPatch(
  value: unknown,
  allowedKeys: readonly string[],
  emptyMessage: string,
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) badRequest(emptyMessage)
  const patch = value as Record<string, unknown>
  const keys = Object.keys(patch)
  if (!keys.length || !keys.some((key) => patch[key] !== undefined)) badRequest(emptyMessage)
  const invalidKey = keys.find((key) => !allowedKeys.includes(key))
  if (invalidKey) badRequest(`不支持批量修改字段：${invalidKey}`)
  return patch
}
