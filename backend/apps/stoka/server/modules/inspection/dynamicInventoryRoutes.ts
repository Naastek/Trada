import type { Request } from 'express'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { badRequest } from '../../shared/errors.js'
import { requireAuth, requirePermission, resolveCustomerIdFilter } from '../auth/permissions.js'
import { getDynamicInventory, type DynamicInventoryQuery } from './dynamicInventoryService.js'

const allowedQueryKeys = new Set(['productId', 'days', 'planModel', 'customerIds'])

function singleQueryText(request: Request, key: string, options: { required?: boolean } = {}) {
  const value = request.query[key]
  if (value === undefined && !options.required) return undefined
  if (typeof value !== 'string' || !value || value !== value.trim() || value.length > 128) {
    badRequest(`${key} 参数不正确`)
  }
  return value
}

async function dynamicInventoryQuery(request: Request): Promise<DynamicInventoryQuery> {
  for (const key of Object.keys(request.query)) {
    if (!allowedQueryKeys.has(key)) badRequest(`不支持的查询参数：${key}`)
  }
  const productId = singleQueryText(request, 'productId', { required: true })!
  const daysText = singleQueryText(request, 'days')
  if (daysText !== undefined && daysText !== '30' && daysText !== '60' && daysText !== '90') {
    badRequest('days 仅支持 30、60 或 90')
  }
  const days: 30 | 60 | 90 = daysText === undefined ? 30 : Number(daysText) as 30 | 60 | 90
  const planModel = singleQueryText(request, 'planModel')
  if (planModel !== undefined && planModel !== 'iso_week_linear' && planModel !== 'daily_linear') {
    badRequest('planModel 仅支持 iso_week_linear 或 daily_linear')
  }
  const customerIds = await resolveCustomerIdFilter(request.pool, request.currentUser, request.query.customerIds)
  return { productId, days, planModel, customerIds }
}

export function createDynamicInventoryRoutes() {
  const router = createMutationAwareRouter()
  router.get(
    '/inspection/dynamic-inventory',
    requireAuth,
    requirePermission('entry.inventory.read'),
    requirePermission('workbench.sku_timeline.read'),
    async (request, response, next) => {
      try {
        response.json(await getDynamicInventory(request.pool, await dynamicInventoryQuery(request)))
      } catch (error) {
        next(error)
      }
    },
  )
  return router
}
