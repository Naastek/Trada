import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { getEffectivePermissionKeys, requireAuth, requirePermission } from '../auth/permissions.js'
import {
  getUserCustomerPreferences,
  getUserCustomerDirectory,
  replaceUserCustomerScope,
  setCustomerWorkspace,
  setDefaultCustomer,
  setDefaultManagedCustomers,
  setDefaultPlanModel,
} from './userPreferencesService.js'

export function createUserPreferencesRoutes() {
  const router = createMutationAwareRouter()

  router.get('/user-preferences/customer-directory', requireAuth, async (request, response, next) => {
    try {
      response.json(await getUserCustomerDirectory(request.pool, String(request.currentUser?.id)))
    } catch (error) {
      next(error)
    }
  })

  router.put('/user-preferences/customer-workspace', requireAuth, async (request, response, next) => {
    try {
      response.json(await setCustomerWorkspace(request.pool, request.currentUser, request.body))
    } catch (error) {
      next(error)
    }
  })

  router.get('/user-preferences/customer-scope', requireAuth, async (request, response, next) => {
    try {
      const requestedUserId = String(request.query.userId ?? request.currentUser?.id ?? '')
      const effective = request.currentUser ? await getEffectivePermissionKeys(request.pool, request.currentUser) : []
      const canManageScope = effective.includes('system.customer_scope.manage')
      const userId = canManageScope && requestedUserId ? requestedUserId : String(request.currentUser?.id)
      response.json(await getUserCustomerPreferences(request.pool, userId))
    } catch (error) {
      next(error)
    }
  })

  router.put('/user-preferences/customer-scope', requireAuth, requirePermission('system.customer_scope.manage'), async (request, response, next) => {
    try {
      response.json(await replaceUserCustomerScope(
        request.pool,
        request.currentUser,
        String(request.body?.userId ?? ''),
        request.body?.customerIds,
      ))
    } catch (error) {
      next(error)
    }
  })

  router.put('/user-preferences/default-customer', requireAuth, async (request, response, next) => {
    try {
      response.json(await setDefaultCustomer(request.pool, request.currentUser, request.body))
    } catch (error) {
      next(error)
    }
  })

  router.put('/user-preferences/default-managed-customers', requireAuth, async (request, response, next) => {
    try {
      response.json(await setDefaultManagedCustomers(request.pool, request.currentUser, request.body?.customerIds))
    } catch (error) {
      next(error)
    }
  })

  router.put('/user-preferences/default-plan-model', requireAuth, async (request, response, next) => {
    try {
      response.json(await setDefaultPlanModel(request.pool, request.currentUser, request.body?.planModel ?? request.body?.defaultPlanModel))
    } catch (error) {
      next(error)
    }
  })

  return router
}
