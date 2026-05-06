import { Router } from 'express'
import { badRequest } from '../../shared/errors'
import { isDateOnly } from '../../shared/dates'
import { requireAuth } from '../auth/permissions'
import { getCoverageBoard, getCoverageCell, getCoverageMatrix, type CoverageLens } from './coverageService'

const coverageLenses = new Set<CoverageLens>(['customer_product', 'warehouse_product', 'customer_dc'])
const coveragePeriods = new Set(['this_week', 'next_week', 'this_month', 'custom'])

function lensFromQuery(value: unknown): CoverageLens {
  return coverageLenses.has(value as CoverageLens) ? (value as CoverageLens) : 'customer_product'
}

function requireDate(value: unknown, label: string): string {
  if (!isDateOnly(value)) badRequest(`${label} 必须为 YYYY-MM-DD`)
  return value
}

export function createCoverageRoutes() {
  const router = Router()

  router.get('/coverage/board', requireAuth, async (request, response, next) => {
    try {
      if (typeof request.query.period !== 'string' || !request.query.period) {
        badRequest('period 参数缺失')
      }
      if (!coveragePeriods.has(request.query.period)) {
        badRequest('period 参数不支持')
      }
      const customPeriod = request.query.period === 'custom'
        ? { start: requireDate(request.query.from, 'from'), end: requireDate(request.query.to, 'to') }
        : undefined
      if (customPeriod && customPeriod.end < customPeriod.start) {
        badRequest('to 不能早于 from')
      }
      response.json(await getCoverageBoard(
        request.pool,
        request.query.period,
        undefined,
        lensFromQuery(request.query.lens),
        customPeriod,
      ))
    } catch (error) {
      next(error)
    }
  })

  router.get('/coverage/matrix', requireAuth, async (request, response, next) => {
    try {
      const from = requireDate(request.query.from, 'from')
      const weeks = Number(request.query.weeks)
      if (!Number.isInteger(weeks) || weeks < 1 || weeks > 26) {
        badRequest('weeks 必须是 1-26 的整数')
      }
      response.json(await getCoverageMatrix(
        request.pool,
        lensFromQuery(request.query.lens),
        from,
        weeks,
      ))
    } catch (error) {
      next(error)
    }
  })

  router.get('/coverage/cell', requireAuth, async (request, response, next) => {
    try {
      response.json(await getCoverageCell(request.pool, lensFromQuery(request.query.lens), request.query))
    } catch (error) {
      next(error)
    }
  })

  return router
}
