import { addDays, stokaBusinessDate } from '../../shared/dates.js'
import type { Queryable } from '../../shared/types.js'
import { getFullMatrix, MATRIX_ALERT_KINDS, type MatrixAlertKind } from './inspectionService.js'

type Target = { rowKey: string; productId: string; warehouseId: string; periodKey: string }

/** One count per continuous shortage episode in each matching category.
 * A fixed 30-day window makes navigation counts independent of page filters.
 * Cards retain their forecast colors; repeated weeks referring to the same
 * event do not increase a category's count. Different categories are not additive.
 */
export async function getMatrixRiskBadges(pool: Queryable, query: { customerIds?: string[]; planModel?: unknown }, today = stokaBusinessDate()) {
  const from = today
  const to = addDays(today, 29)
  const matrix = await getFullMatrix(pool, {
    from, to, today, grain: 'week', sort: 'urgency',
    customerIds: query.customerIds, planModel: query.planModel,
  }, { uncapped: true })
  const counts = Object.fromEntries(MATRIX_ALERT_KINDS.map(kind => [kind, 0])) as Record<MatrixAlertKind, number>
  const firstTargets = Object.fromEntries(MATRIX_ALERT_KINDS.map(kind => [kind, null])) as Record<MatrixAlertKind, Target | null>
  for (const row of matrix.rows) {
    if (!row.projectionAvailable) continue
    const countedEvents = new Map<MatrixAlertKind, Set<string>>(MATRIX_ALERT_KINDS.map(kind => [kind, new Set()]))
    for (const period of matrix.periods) {
      const cell = row.cells[period.key]
      const kinds: MatrixAlertKind[] = []
      if (cell.status === 'missing' || cell.status === 'critical') kinds.push(cell.status)
      if (cell.status === 'risk' || cell.status === 'warning') kinds.push('risk')
      if (cell.planRisk) kinds.push('plan_risk')
      for (const kind of kinds) {
        for (const eventStart of cell.riskEventStarts) {
          const seen = countedEvents.get(kind)!
          if (seen.has(eventStart)) continue
          seen.add(eventStart)
          counts[kind]++
          firstTargets[kind] ??= { rowKey: row.rowKey, productId: row.productId, warehouseId: row.warehouseId, periodKey: period.key }
        }
      }
    }
  }
  return {
    from, to, grain: 'week' as const, planModel: matrix.planModel, counts, firstTargets,
    incomplete: !matrix.transitSnapshotAvailable || matrix.rows.some(row => !row.projectionAvailable),
  }
}
