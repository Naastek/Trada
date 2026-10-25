import type { ExpensesFeishuIntegration } from './feishuIntegration.js'
import { HttpError } from './httpError.js'

/** A bind intent pins the tenant. Legacy direct OAuth omits this query field. */
export function assertOAuthRequestedTenant(
  integration: ExpensesFeishuIntegration,
  connectionId: string,
  query: Record<string, unknown>,
): string {
  if (!Object.prototype.hasOwnProperty.call(query, 'tenantKey')) return connectionId
  const requested = query.tenantKey
  const connection = integration.personalIdentityConnections().find((item) => item.connectionId === connectionId)
  if (typeof requested !== 'string' || !requested.trim() || !connection || requested !== connection.tenantKey) {
    throw new HttpError(409, '飞书组织已变化，请刷新连接信息后重试')
  }
  return connectionId
}
