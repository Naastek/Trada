import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { badRequest } from '../../shared/errors.js'
import {
  getEffectivePermissionKeys,
  requireAnyPermission,
  requireAuth,
} from '../auth/permissions.js'
import { withAutomaticCalculation } from '../calculation/autoCalculation.js'
import { publishStokaDataChange } from '../dataEvents/dataEvents.js'
import { adoptMatrixFolioWarehouse } from '../masterData/coreFolioCatalog.js'
import {
  getInventoryMatrix,
  saveProductInventoryMatrix,
  type MatrixPermissions,
  type SaveMatrixInput,
} from './inventoryMatrixService.js'

async function resolveMatrixPermissions(
  request: Parameters<typeof getEffectivePermissionKeys>[0] extends never
    ? never
    : import('express').Request,
): Promise<MatrixPermissions> {
  const keys = request.currentUser
    ? await getEffectivePermissionKeys(request.pool, request.currentUser)
    : []
  const set = new Set(keys)
  return {
    canReadInventory: set.has('entry.inventory.read'),
    canWriteInventory: set.has('entry.inventory.write'),
    canReadShipments: set.has('entry.shipments.read'),
    canWriteShipments: set.has('entry.shipments.write'),
  }
}

export function createInventoryMatrixRoutes() {
  const router = createMutationAwareRouter()
  const readMatrix = [requireAuth, requireAnyPermission('entry.inventory.read', 'entry.shipments.read')]
  const writeMatrix = [requireAuth, requireAnyPermission('entry.inventory.write', 'entry.shipments.write')]

  router.get('/inventory-matrix', ...readMatrix, async (request, response, next) => {
    try {
      const permissions = await resolveMatrixPermissions(request)
      response.json(await getInventoryMatrix(request.pool, permissions))
    } catch (error) {
      next(error)
    }
  })

  router.post('/inventory-matrix/warehouses/adopt', ...writeMatrix, async (request, response, next) => {
    try {
      const folioRecordId = typeof request.body?.folioRecordId === 'string' ? request.body.folioRecordId.trim() : ''
      if (!folioRecordId) badRequest('缺少 Folio 仓库 ID')
      const result = await withAutomaticCalculation(request, async (client) => ({
        warehouse: await adoptMatrixFolioWarehouse(client, request.currentUser?.id, folioRecordId),
      }))
      response.status(201).json(result)
    } catch (error) {
      next(error)
    }
  })

  router.put('/inventory-matrix/products/:productId', ...writeMatrix, async (request, response, next) => {
    try {
      const permissions = await resolveMatrixPermissions(request)
      const productId = String(request.params.productId ?? '').trim()
      if (!productId) badRequest('缺少产品 ID')
      const body = (request.body && typeof request.body === 'object' && !Array.isArray(request.body)
        ? request.body
        : {}) as SaveMatrixInput
      const result = await withAutomaticCalculation(request, (client) =>
        saveProductInventoryMatrix(client, request.currentUser?.id, productId, permissions, body),
      )
      if (result.calculation?.calculationRunId) {
        publishStokaDataChange(request.pool, 'inventory-matrix', result.calculation.calculationRunId)
      }
      response.json(result)
    } catch (error) {
      next(error)
    }
  })

  return router
}
