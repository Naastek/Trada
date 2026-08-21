import type {
  ContractDateStatus,
  ContractEntryStatus,
  ContractExecutionStatus,
  ContractLegalEvent,
  ExecutionBasis,
  LegalContract,
} from './domain.js'
import { HttpError } from './httpError.js'

export type ContractLifecycle = {
  entryStatus: ContractEntryStatus
  dateStatus: ContractDateStatus
  executionStatus: ContractExecutionStatus
  scheduledLegalEvent: ContractLegalEvent | null
}

export function shanghaiDate(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
}

function latestLegalEvent(events: ContractLegalEvent[]) {
  return [...events].sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0] ?? null
}

function basisAppliesOn(basis: ExecutionBasis, date: string) {
  return basis.entryStatus === 'completed'
    && (!basis.validFrom || date >= basis.validFrom)
    && (!basis.validTo || date <= basis.validTo)
}

export function priceIntervalAppliesOn(basis: ExecutionBasis, date: string) {
  return basis.priceIntervals.find((interval) => interval.entryStatus === 'completed'
    && (!interval.startDate || date >= interval.startDate)
    && (!interval.endDate || date <= interval.endDate)) ?? null
}

export function deriveContractLifecycle(
  contract: Pick<LegalContract, 'status' | 'effectiveDate' | 'expiryDate'>,
  options: {
    today?: string
    hasCurrentMainDocument: boolean
    legalEvents?: ContractLegalEvent[]
    executionBases?: ExecutionBasis[]
  },
): ContractLifecycle {
  const today = options.today ?? shanghaiDate()
  const legalEvent = latestLegalEvent(options.legalEvents ?? [])
  const entryStatus: ContractEntryStatus = contract.status === 'draft' ? 'draft' : 'completed'
  const eventReached = legalEvent ? today > legalEvent.lastExecutableDate : false
  const dateStatus: ContractDateStatus = eventReached
    ? legalEvent!.eventType === 'termination' ? 'terminated' : 'rescinded'
    : contract.status === 'terminated'
      ? 'terminated'
      : contract.status === 'expired' || Boolean(contract.expiryDate && today > contract.expiryDate)
        ? 'expired'
        : contract.effectiveDate && today < contract.effectiveDate
          ? 'pending'
          : 'active'
  const scheduledLegalEvent = legalEvent && !eventReached ? legalEvent : null

  let executionStatus: ContractExecutionStatus
  const bases = options.executionBases ?? []
  if (entryStatus === 'draft' || !options.hasCurrentMainDocument || bases.length === 0) executionStatus = 'no_basis'
  else if (contract.status === 'archived' || dateStatus === 'terminated' || dateStatus === 'rescinded' || dateStatus === 'expired') executionStatus = 'stopped'
  else {
    const applicable = bases.filter((basis) => basisAppliesOn(basis, today))
    const withRemaining = applicable.filter((basis) => basis.remainingQuantity === null || Number(basis.remainingQuantity) > 0)
    if (applicable.length > 0 && withRemaining.length === 0) executionStatus = 'quantity_exhausted'
    else if (!withRemaining.some((basis) => priceIntervalAppliesOn(basis, today))) executionStatus = 'no_current_price'
    else executionStatus = 'executable'
  }

  return { entryStatus, dateStatus, executionStatus, scheduledLegalEvent }
}

export function assertContractExecutableOn(
  contract: Pick<LegalContract, 'status' | 'effectiveDate' | 'expiryDate'>,
  legalEvents: ContractLegalEvent[],
  executionDate: string,
) {
  if (contract.status === 'draft') throw new HttpError(409, '合同录入尚未完成，不能登记订单')
  if (contract.status === 'archived') throw new HttpError(409, '历史停用合同不能登记新订单')
  if (contract.effectiveDate && executionDate < contract.effectiveDate) throw new HttpError(400, '订单履行日期早于合同生效日期')
  if (contract.expiryDate && executionDate > contract.expiryDate) throw new HttpError(400, '订单履行日期晚于合同到期日期')
  const legalEvent = latestLegalEvent(legalEvents)
  if (legalEvent && executionDate > legalEvent.lastExecutableDate) {
    throw new HttpError(409, `合同${legalEvent.eventType === 'termination' ? '终止' : '解约'}日为 ${legalEvent.lastExecutableDate}，次日起不能登记订单`)
  }
  if (contract.status === 'terminated' && !legalEvent) throw new HttpError(409, '已终止合同不能登记新订单')
}
