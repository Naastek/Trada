import { Router } from 'express'
import { requireAuth, requireRole } from '../auth/permissions.js'
import {
  getUserCustomerPreferences,
  replaceUserCustomerScope,
  setDefaultCustomer,
} from './userPreferencesService.js'

export function createUserPreferencesRoutes() {
  const router = Router()

  router.get('/user-preferences/customer-scope', requireAuth, async (request, response, next) => {
    try {
      const requestedUserId = String(request.query.userId ?? request.currentUser?.id ?? '')
      const userId = request.currentUser?.role === 'admin' && requestedUserId ? requestedUserId : String(request.currentUser?.id)
      response.json(await getUserCustomerPreferences(request.pool, userId))
    } catch (error) {
      next(error)
    }
  })

  router.put('/user-preferences/customer-scope', requireAuth, requireRole('admin'), async (request, response, next) => {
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
      response.json(await setDefaultCustomer(request.pool, request.currentUser, request.body?.customerId))
    } catch (error) {
      next(error)
    }
  })

  return router
}
