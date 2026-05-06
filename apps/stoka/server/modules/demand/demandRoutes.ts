import { Router } from 'express'
import { requireAuth, requireRole } from '../auth/permissions'
import { HttpError } from '../../shared/errors'

function retiredDemandEndpoint(): never {
  throw new HttpError(410, '旧需求接口已废弃，请使用客户计划或实际提货接口')
}

export function createDemandRoutes() {
  const router = Router()
  router.get('/demands', requireAuth, async (request, response, next) => {
    try {
      void request
      void response
      retiredDemandEndpoint()
    } catch (error) {
      next(error)
    }
  })
  router.get('/effective-demands', requireAuth, async (request, response, next) => {
    try {
      void request
      void response
      retiredDemandEndpoint()
    } catch (error) {
      next(error)
    }
  })
  router.post('/demands', requireAuth, requireRole('admin', 'planner'), async (request, response, next) => {
    try {
      void request
      void response
      retiredDemandEndpoint()
    } catch (error) {
      next(error)
    }
  })
  router.post('/historical-forecasts', requireAuth, requireRole('admin', 'planner'), async (request, response, next) => {
    try {
      void request
      void response
      retiredDemandEndpoint()
    } catch (error) {
      next(error)
    }
  })
  router.patch('/demands/:id', requireAuth, requireRole('admin', 'planner'), async (request, response, next) => {
    try {
      void request
      void response
      retiredDemandEndpoint()
    } catch (error) {
      next(error)
    }
  })
  router.delete('/demands/:id', requireAuth, requireRole('admin', 'planner'), async (request, response, next) => {
    try {
      void request
      void response
      retiredDemandEndpoint()
    } catch (error) {
      next(error)
    }
  })
  return router
}
