import type { Request } from 'express'
import { runCalculation } from './calculationService.js'

export async function withAutomaticCalculation<T extends Record<string, unknown>>(request: Request, payload: T) {
  const calculation = await runCalculation(request.pool, { userId: request.currentUser?.id ?? null })
  return { ...payload, calculation: { calculationRunId: calculation.calculationRunId } }
}
