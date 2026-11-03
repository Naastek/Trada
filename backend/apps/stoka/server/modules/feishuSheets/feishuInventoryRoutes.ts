import { inspectWarehouseMappings, saveWarehouseMappings } from './warehouseFeishuMappings.js'
import type { NextFunction, Request, Response } from 'express'
import { HttpError, badRequest, forbidden } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import {
  getEffectivePermissionKeys,
  requireAllPermissions,
  requireAuth,
  requirePermission,
  requireRole,
} from '../auth/permissions.js'
import { withAutomaticCalculation } from '../calculation/autoCalculation.js'
import { inspectFeishuInventoryWorkbook } from './feishuInventoryWorkbook.js'
import {
  confirmFeishuInventory,
  prepareFeishuInventoryConfirmation,
  previewFeishuInventory,
} from './feishuInventoryService.js'
import {
  getFeishuInventorySettings,
  loadFeishuInventoryReader,
  recordFeishuInventorySyncResult,
  saveFeishuInventoryConnection,
  saveFeishuInventorySettings,
  type FeishuInventoryRuntime,
} from './feishuInventorySettings.js'
import { parseFeishuSheetsLocator } from './feishuSheetsClient.js'
import { logOperation } from '../operationLog/operationLogService.js'

function commitOutcomeUnknown(error: unknown): boolean {
  return error instanceof HttpError && error.details?.code === 'STOKA_COMMIT_OUTCOME_UNKNOWN'
}

async function requireFeishuInventorySettingsRead(
  request: Request,
  _response: Response,
  next: NextFunction,
) {
  try {
    if (!request.currentUser) forbidden()
    const permissions = await getEffectivePermissionKeys(request.pool, request.currentUser)
    const canReadSettings = permissions.includes('system.settings.read')
    const canUseJointImport = permissions.includes('entry.inventory.write')
      && permissions.includes('entry.shipments.write')
    if (!canReadSettings && !canUseJointImport) forbidden()
    next()
  } catch (error) {
    next(error)
  }
}

export function createFeishuInventoryRoutes(runtime: FeishuInventoryRuntime) {
  const router = createMutationAwareRouter()
  const useInventorySource = [
    requireAuth,
    requireAllPermissions('entry.inventory.write', 'entry.shipments.write'),
  ]
  const manageInventorySource = [
    ...useInventorySource,
    requirePermission('system.parameters.manage'),
  ]

  for (const source of ['inventory', 'plans', 'orders'] as const) {
    const guards = source === 'inventory' ? manageInventorySource : [requireAuth, requireRole('admin'), requirePermission('system.parameters.manage')]
    const path = `/warehouses/:id/feishu-mappings/${source}`
    router.get(path, ...guards, async (request, response, next) => {
      try { response.json(await inspectWarehouseMappings(request.pool, runtime, String(request.params.id), source)) }
      catch (error) { next(error) }
    })
    router.put(path, ...guards, async (request, response, next) => {
      try { response.json(await saveWarehouseMappings(request.pool, runtime, String(request.params.id), source, request.currentUser?.id, request.body ?? {})) }
      catch (error) { next(error) }
    })
  }

  router.get('/feishu-inventory/settings', requireAuth, requireFeishuInventorySettingsRead, async (request, response, next) => {
    try {
      response.json(await getFeishuInventorySettings(request.pool, runtime))
    } catch (error) {
      next(error)
    }
  })

  router.post('/feishu-inventory/inspect', ...manageInventorySource, async (request, response, next) => {
    try {
      if (typeof request.body?.sourceUrl !== 'string') badRequest('请粘贴完整的飞书电子表格链接')
      const totalRowPolicy = request.body?.totalRowPolicy ?? 'ignore'
      if (totalRowPolicy !== 'ignore' && totalRowPolicy !== 'include') {
        badRequest('合计行规则必须是 ignore 或 include')
      }
      const sourceUrl = parseFeishuSheetsLocator(request.body.sourceUrl).sourceUrl
      const reader = await loadFeishuInventoryReader(request.pool, runtime)
      response.json(inspectFeishuInventoryWorkbook(await reader.client.readWorkbook(sourceUrl), undefined, totalRowPolicy))
    } catch (error) {
      next(error)
    }
  })

  router.put('/feishu-inventory/settings', ...manageInventorySource, async (request, response, next) => {
    try {
      if (!request.currentUser) forbidden()
      await saveFeishuInventorySettings(request.pool, request.currentUser.id, request.body ?? {})
      response.json(await getFeishuInventorySettings(request.pool, runtime))
    } catch (error) {
      next(error)
    }
  })

  router.put('/feishu-inventory/connection', ...manageInventorySource, async (request, response, next) => {
    try {
      if (!request.currentUser) forbidden()
      await saveFeishuInventoryConnection(request.pool, request.currentUser.id, request.body ?? {})
      response.json(await getFeishuInventorySettings(request.pool, runtime))
    } catch (error) {
      next(error)
    }
  })

  router.post('/feishu-inventory/preview', ...useInventorySource, async (request, response, next) => {
    try {
      if (!request.currentUser) forbidden()
      response.json(await previewFeishuInventory(request.pool, request.currentUser.id, runtime))
    } catch (error) {
      next(error)
    }
  })

  router.post('/feishu-inventory/confirm', ...useInventorySource, async (request, response, next) => {
    let prepared: Awaited<ReturnType<typeof prepareFeishuInventoryConfirmation>> | null = null
    let confirmationAttempted = false
    try {
      if (!request.currentUser) forbidden()
      const token = request.get('X-Import-Preview-Token')
      if (!token) badRequest('请先读取并预览本次飞书数据')
      prepared = await prepareFeishuInventoryConfirmation(request.pool, request.currentUser.id, token, runtime)
      response.json(await withAutomaticCalculation(
        request,
        (client) => {
          confirmationAttempted = true
          return confirmFeishuInventory(client, request.currentUser?.id, prepared!)
        },
      ))
    } catch (error) {
      if (prepared && confirmationAttempted && request.currentUser) {
        const unknown = commitOutcomeUnknown(error)
        await Promise.allSettled([
          unknown
            ? Promise.resolve()
            : recordFeishuInventorySyncResult(request.pool, {
              settingsRevision: prepared.context.settings.revision,
              status: 'failed',
              error: '同步未完成，请核对飞书数据、配置和当前库存后重新读取',
            }),
          logOperation(request.pool, {
            userId: request.currentUser.id,
            actionType: 'feishu_inventory_sync',
            objectType: 'feishu_inventory',
            objectId: createId('FEISHU-INVENTORY-SYNC'),
            newValue: unknown
              ? { status: 'unknown', trigger: 'manual', commitOutcome: 'unknown' }
              : { status: 'failed', trigger: 'manual' },
          }),
        ])
      }
      next(error)
    }
  })

  return router
}
