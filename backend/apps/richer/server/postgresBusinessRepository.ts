import { isGlobalReader } from './domain.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { type Pool,type PoolClient,type QueryResultRow } from 'pg'
import { isMissingRelationOrSchemaError, safeCoreTableColumns, safeCoreTableExists } from '@trada/core-db/folio-read'
import type { AllocateVehicleFreightInput,BusinessPortfolioInput,ConfirmSettlementInput,ContractEvidenceDocumentInput,ContractLineInput,ContractMainDocumentInput,CreateContractAmountItemInput,CreateContractLegalEventInput,CreateContractLinkInput,CreateExecutionInput,CreateFreightInput,CreateLegalContractInput,CreateOtherCostInput,CreatePartyInput,CreateProductInput,CreateSettlementPeriodInput,CreateTradeDealInput,CustomerGroupBusinessSettingsInput,CustomerGroupInput,CustomerTitleInput,ExecutionBasisInput,InsertDocumentInput,OwnEntityBusinessSettingsInput,OwnEntityInput,PartyBusinessSettingsInput,ProductBusinessSettingsInput,ReconcileOtherCostInput,ResolveVarianceSpecialLossInput,ReviseLegalContractInput,RicherBusinessRepository,SyncPactaFulfillmentsInput,UpdateBusinessPortfolioInput,UpdateDraftLegalContractInput,UpdatePartyInput,UpdateProductInput,UpdateTradeDealInput } from './businessRepositoryTypes.js'
import type { ExternalSyncOptions, ReadSyncOptions } from './businessRepositoryTypes.js'
import { assertContractExecutableOn,priceIntervalAppliesOn } from './contractLifecycle.js'
import { allocateMoneyByWeights,DecimalValue,sumDecimals } from './decimal.js'
import type { Category,ContributionFilters,ContributionReport,CreateVerifiedProfitDeclarationInput,Currency,CustomerGroup,CustomerTitle,Execution,ExecutionBasis,LegalContract,OwnEntity,PaymentReminderSettlement,QuotaDeductionBasis,ReportingFilters,ReportingSummary,RicherActor,RicherDocument,SettlementDirection,TradeDeal,VerifiedProfitReview } from './domain.js'
import { syncFolioContractsToRicher } from './folioContractSync.js'
import { syncFolioMasterDataToRicher } from './folioMasterDataSync.js'
import { HttpError } from './httpError.js'
import { buildFulfillmentOverview,hasPactaTables,resolveExecutionVarianceSpecialLoss,syncPactaFulfillmentsWithClient,updateContractQuotaDeductionBasis } from './pactaFulfillment.js'
import { repo_activateLegalContract,repo_assignLegalContractDeal,repo_createContractAmountItem,repo_createContractLegalEvent,repo_createContractLink,repo_createContractOtherCost,repo_createDealOtherCost,repo_createExecutionBasis,repo_createLegalContract,repo_createOtherCost,repo_deactivateLegalContract,repo_deleteContractLink,repo_deleteLegalContract,repo_findContractByFileSha256,repo_listContractLinks,repo_listLegalContracts,repo_listOtherCosts,repo_lockOtherCostLink,repo_reconcileOtherCost,repo_reviseLegalContract,repo_updateDraftLegalContract,repo_updateExecutionBasis,repo_upsertContractLines } from './postgresContracts.js'
import { repo_archiveDeal,repo_contractCommercial,repo_contractProductIds,repo_createDeal,repo_deleteDeal,repo_getDeal,repo_listDeals,repo_listExecutions,repo_requireActiveParty,repo_requirePartyRole,repo_updateDeal } from './postgresDealsExecution.js'
import { repo_allocateVehicleGroupFreight,repo_createFreight,repo_listFreight,repo_loadFreight,repo_refreshSnapshot } from './postgresFreight.js'
import { repo_createBusinessPortfolio,repo_createCustomerGroup,repo_createCustomerTitle,repo_createOwnEntity,repo_createParty,repo_createProduct,repo_deleteBusinessPortfolio,repo_deleteCustomerGroup,repo_deleteCustomerTitle,repo_deleteOwnEntity,repo_deleteParty,repo_deleteProduct,repo_listBusinessPortfolios,repo_listCustomerGroups,repo_listCustomerTitles,repo_listOwnEntities,repo_listParties,repo_listProducts,repo_updateBusinessPortfolio,repo_updateCustomerGroup,repo_updateCustomerGroupBusinessSettings,repo_updateCustomerTitle,repo_updateOwnEntity,repo_updateOwnEntityBusinessSettings,repo_updateParty,repo_updatePartyBusinessSettings,repo_updateProduct,repo_updateProductBusinessSettings } from './postgresMasterData.js'
import { repo_contributionReport,repo_contributionSourceData,repo_createCategory,repo_createVerifiedProfitDeclaration,repo_deleteCategory,repo_listAudit,repo_listCategories,repo_listVerifiedProfitDeclarations,repo_loadVerifiedProfitDeclarations,repo_rebuildReporting,repo_recordAudit,repo_updateCategory,repo_verifiedProfitReview } from './postgresReports.js'
import { audit,businessProfitSnapshot,dec,directCostAllocations,effectiveContractUnitPrice,ExecutionBasisRow,idempotencyReplay,insertSnapshot,loadContracts,loadDeals,loadExecutions,loadOtherCosts,loadStandaloneAmountItems,normalizedReportingFilters,normalizeExecutionBasisInput,previousDate,PriceIntervalRow,Queryable,recordIdempotency,requestFingerprint,required,totalPriceAllocations,validDate,visibleOwnerAuthUserIds,visibleSql,withTransaction } from './postgresRepositoryHelpers.js'
import { repo_addAdjustment,repo_assertDocumentTarget,repo_assertDocumentTargetWith,repo_completeDocumentCleanup,repo_confirmSettlement,repo_failDocumentCleanup,repo_getDocument,repo_insertDocument,repo_listDocuments,repo_listPendingDocumentCleanup,repo_listSettlementPeriods,repo_loadDocuments,repo_loadSettlementPeriods,repo_markSettlementUnderReview,repo_reopenSettlement } from './postgresSettlementsDocuments.js'
import { buildContractAmountSummary,buildContractAnalysis,buildFullCyclePortfolio,buildReportingAnalytics,buildReportingOtherCostContexts,calculateContributionMarginRate,deriveCashBaseDates,filterContractsForReporting,isContractAmountReflectedInExecutions,summarizeReportingOtherCostAdjustments } from './reporting.js'
import { type ContributionSourceData } from './verifiedProfit.js'


















const SYSTEM_AUTO_SYNC_ACTOR: RicherActor = {
  authUserId: 'system-auto-sync',
  username: 'system-auto-sync',
  displayName: '系统自动同步',
  role: 'admin',
  isPlatformAdmin: true,
}

type ExternalSyncScope = 'master' | 'contracts' | 'all'

type ExternalWatermarks = {
  master: string
  contracts: string
  pacta: string
}

type PartialExternalWatermarks = Partial<ExternalWatermarks>

type RequestExternalSyncState = {
  watermarks: PartialExternalWatermarks
  syncedScopes: Set<ExternalSyncScope>
  probeInFlight: Partial<Record<ExternalSyncScope, Promise<PartialExternalWatermarks>>>
}

const requestExternalSyncStorage = new AsyncLocalStorage<WeakMap<PostgresRicherBusinessRepository, RequestExternalSyncState>>()

export function runWithRicherRequestSyncContext<T>(fn: () => T): T {
  if (requestExternalSyncStorage.getStore()) return fn()
  return requestExternalSyncStorage.run(new WeakMap(), fn)
}

function isUndefinedColumnError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const e = error as { code?: unknown; message?: unknown }
  if (e.code === '42703') return true
  const msg = typeof e.message === 'string' ? e.message.toLowerCase() : ''
  return msg.includes('column') && msg.includes('does not exist')
}

function formatWatermarkTimestamp(value: Date | string | null | undefined): string {
  if (!value) return ''
  if (value instanceof Date) return value.toISOString()
  return String(value)
}

function formatOptionalDecimal(value: string | number | null | undefined, digits: number): string | null {
  if (value === null || value === undefined || value === '') return null
  const num = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(num) ? num.toFixed(digits) : null
}

function parseTimestampMs(value: Date | string | null | undefined): number {
  if (!value) return 0
  if (value instanceof Date) return value.getTime()
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? 0 : parsed
}

export class PostgresRicherBusinessRepository implements RicherBusinessRepository {
  private syncInFlight: Promise<void> | null = null
  private combinedWatermarkProbeSupported = true
  private combinedContractsWatermarkProbeSupported = true
  private reminderTableReady = false
  private pactaTablesConfirmed = false
  private lastMasterWatermark: string | null = null
  private lastContractWatermark: string | null = null
  private lastPactaWatermark: string | null = null

  constructor(readonly pool: Pool | PoolClient) {}

  private getRequestSyncState(): RequestExternalSyncState | undefined {
    const store = requestExternalSyncStorage.getStore()
    if (!store) return undefined
    let state = store.get(this)
    if (!state) {
      state = { watermarks: {}, syncedScopes: new Set(), probeInFlight: {} }
      store.set(this, state)
    }
    return state
  }

  private probeExternalWatermarks(
    scope: 'all',
    options?: { bypassRequestCache?: boolean },
  ): Promise<ExternalWatermarks>
  private probeExternalWatermarks(
    scope: 'contracts',
    options?: { bypassRequestCache?: boolean },
  ): Promise<Pick<ExternalWatermarks, 'master' | 'contracts'>>
  private probeExternalWatermarks(
    scope: 'master',
    options?: { bypassRequestCache?: boolean },
  ): Promise<Pick<ExternalWatermarks, 'master'>>
  private probeExternalWatermarks(
    scope?: ExternalSyncScope,
    options?: { bypassRequestCache?: boolean },
  ): Promise<PartialExternalWatermarks>
  private async probeExternalWatermarks(
    scope: ExternalSyncScope = 'all',
    options?: { bypassRequestCache?: boolean },
  ): Promise<PartialExternalWatermarks> {
    const requestState = this.getRequestSyncState()
    const bypass = Boolean(options?.bypassRequestCache)

    if (!bypass && requestState) {
      const cached = requestState.watermarks
      if (scope === 'master' && cached.master !== undefined) {
        return { master: cached.master }
      }
      if (scope === 'contracts' && cached.master !== undefined && cached.contracts !== undefined) {
        return { master: cached.master, contracts: cached.contracts }
      }
      if (
        scope === 'all' &&
        cached.master !== undefined &&
        cached.contracts !== undefined &&
        cached.pacta !== undefined
      ) {
        return { master: cached.master, contracts: cached.contracts, pacta: cached.pacta }
      }
    }

    if (scope === 'master') {
      if (!bypass && requestState) {
        const pending =
          requestState.probeInFlight.all ??
          requestState.probeInFlight.contracts ??
          requestState.probeInFlight.master
        if (pending) {
          const res = await pending
          Object.assign(requestState.watermarks, res)
          return { master: res.master }
        }
      }
      const created = this.executeMasterWatermarkProbe().finally(() => {
        if (requestState && requestState.probeInFlight.master === created) {
          delete requestState.probeInFlight.master
        }
      })
      if (requestState && !bypass) requestState.probeInFlight.master = created
      const res = await created
      if (requestState) requestState.watermarks.master = res.master
      return res
    }

    if (scope === 'contracts') {
      if (!bypass && requestState) {
        const pending = requestState.probeInFlight.all ?? requestState.probeInFlight.contracts
        if (pending) {
          const res = await pending
          Object.assign(requestState.watermarks, res)
          return { master: res.master, contracts: res.contracts }
        }
      }
      const created = this.executeContractsWatermarkProbe().finally(() => {
        if (requestState && requestState.probeInFlight.contracts === created) {
          delete requestState.probeInFlight.contracts
        }
      })
      if (requestState && !bypass) requestState.probeInFlight.contracts = created
      const res = await created
      if (requestState) {
        requestState.watermarks.master = res.master
        requestState.watermarks.contracts = res.contracts
      }
      return res
    }

    if (!bypass && requestState?.probeInFlight.all) {
      const res = await requestState.probeInFlight.all
      Object.assign(requestState.watermarks, res)
      return res
    }
    const created = this.executeExternalWatermarkProbe().finally(() => {
      if (requestState && requestState.probeInFlight.all === created) {
        delete requestState.probeInFlight.all
      }
    })
    if (requestState && !bypass) requestState.probeInFlight.all = created
    const res = await created
    if (requestState) {
      requestState.watermarks.master = res.master
      requestState.watermarks.contracts = res.contracts
      requestState.watermarks.pacta = res.pacta
    }
    return res
  }

  private async queryWatermarkOrAbsent<T extends QueryResultRow>(sql: string): Promise<T | 'absent'> {
    try {
      const res = await this.pool.query<T>(sql)
      return (res.rows[0] ?? {}) as T
    } catch (error) {
      if (isMissingRelationOrSchemaError(error)) return 'absent'
      throw error
    }
  }

  private async queryContractProductsWatermark(): Promise<string> {
    try {
      const res = await this.pool.query<
        QueryResultRow & {
          cnt?: number | string
          sum_qty?: number | string | null
          sum_price?: number | string | null
          sum_line_amt?: number | string | null
        }
      >(
        'select count(*)::int as cnt, sum(agreed_quantity) as sum_qty, sum(unit_price) as sum_price, sum(line_total_amount) as sum_line_amt from folio.contract_products',
      )
      const r = res.rows[0]
      return `${r?.cnt ?? 0}:${r?.sum_qty ?? 0}:${r?.sum_price ?? 0}:${r?.sum_line_amt ?? 0}`
    } catch (error) {
      if (isMissingRelationOrSchemaError(error)) return 'absent'
      if (isUndefinedColumnError(error)) {
        const fallback = await this.queryWatermarkOrAbsent<QueryResultRow & { cnt?: number | string }>(
          'select count(*)::int as cnt from folio.contract_products',
        )
        return fallback === 'absent' ? 'absent' : `${fallback.cnt ?? 0}`
      }
      throw error
    }
  }

  private async executeMasterWatermarkProbe(): Promise<Pick<ExternalWatermarks, 'master'>> {
    const recordsRow = await this.queryWatermarkOrAbsent<
      QueryResultRow & { cnt?: number | string; sum_ver?: number | string | null; max_updated?: Date | string | null }
    >('select count(*)::int as cnt, sum(version) as sum_ver, max(updated_at) as max_updated from folio.records')
    const master =
      recordsRow === 'absent'
        ? 'absent'
        : `${recordsRow.cnt ?? 0}:${recordsRow.sum_ver ?? 0}:${formatWatermarkTimestamp(recordsRow.max_updated)}`
    return { master }
  }

  private async executeContractsWatermarkProbe(): Promise<Pick<ExternalWatermarks, 'master' | 'contracts'>> {
    if (this.combinedContractsWatermarkProbeSupported) {
      try {
        const res = await this.pool.query<
          QueryResultRow & {
            rec_cnt?: number | string
            rec_sum_ver?: number | string | null
            rec_max_updated?: Date | string | null
            con_cnt?: number | string
            con_sum_ver?: number | string | null
            con_max_updated?: Date | string | null
            con_sum_amt?: number | string | null
            cp_cnt?: number | string
            cp_sum_qty?: number | string | null
            cp_sum_price?: number | string | null
            cp_sum_line_amt?: number | string | null
          }
        >(
          `select
             r.cnt as rec_cnt,
             r.sum_ver as rec_sum_ver,
             r.max_updated as rec_max_updated,
             c.cnt as con_cnt,
             c.sum_ver as con_sum_ver,
             c.max_updated as con_max_updated,
             c.sum_amt as con_sum_amt,
             cp.cnt as cp_cnt,
             cp.sum_qty as cp_sum_qty,
             cp.sum_price as cp_sum_price,
             cp.sum_line_amt as cp_sum_line_amt
           from
             (select count(*)::int as cnt, sum(version) as sum_ver, max(updated_at) as max_updated from folio.records) r,
             (select count(*)::int as cnt, sum(version) as sum_ver, max(updated_at) as max_updated, sum(total_amount) as sum_amt from folio.contracts) c,
             (select count(*)::int as cnt, sum(agreed_quantity) as sum_qty, sum(unit_price) as sum_price, sum(line_total_amount) as sum_line_amt from folio.contract_products) cp`,
        )
        const row = res.rows[0]
        if (row) {
          const master = `${row.rec_cnt ?? 0}:${row.rec_sum_ver ?? 0}:${formatWatermarkTimestamp(row.rec_max_updated)}`
          const contractProductsPart = `${row.cp_cnt ?? 0}:${row.cp_sum_qty ?? 0}:${row.cp_sum_price ?? 0}:${row.cp_sum_line_amt ?? 0}`
          const contracts = `${row.con_cnt ?? 0}:${row.con_sum_ver ?? 0}:${formatWatermarkTimestamp(row.con_max_updated)}:${row.con_sum_amt ?? 0}/${contractProductsPart}`
          return { master, contracts }
        }
      } catch (error) {
        if (isMissingRelationOrSchemaError(error) || isUndefinedColumnError(error)) {
          this.combinedContractsWatermarkProbeSupported = false
        } else {
          throw error
        }
      }
    }

    const [recordsRow, contractsRow, contractProductsPart] = await Promise.all([
      this.queryWatermarkOrAbsent<
        QueryResultRow & { cnt?: number | string; sum_ver?: number | string | null; max_updated?: Date | string | null }
      >('select count(*)::int as cnt, sum(version) as sum_ver, max(updated_at) as max_updated from folio.records'),
      this.queryWatermarkOrAbsent<
        QueryResultRow & {
          cnt?: number | string
          sum_ver?: number | string | null
          max_updated?: Date | string | null
          sum_amt?: number | string | null
        }
      >('select count(*)::int as cnt, sum(version) as sum_ver, max(updated_at) as max_updated, sum(total_amount) as sum_amt from folio.contracts'),
      this.queryContractProductsWatermark(),
    ])
    const master =
      recordsRow === 'absent'
        ? 'absent'
        : `${recordsRow.cnt ?? 0}:${recordsRow.sum_ver ?? 0}:${formatWatermarkTimestamp(recordsRow.max_updated)}`
    const contracts =
      contractsRow === 'absent'
        ? 'absent'
        : `${contractsRow.cnt ?? 0}:${contractsRow.sum_ver ?? 0}:${formatWatermarkTimestamp(contractsRow.max_updated)}:${contractsRow.sum_amt ?? 0}/${contractProductsPart}`
    return { master, contracts }
  }

  private async executeExternalWatermarkProbe(): Promise<ExternalWatermarks> {
    if (this.combinedWatermarkProbeSupported) {
      try {
        const res = await this.pool.query<
          QueryResultRow & {
            rec_cnt?: number | string
            rec_sum_ver?: number | string | null
            rec_max_updated?: Date | string | null
            con_cnt?: number | string
            con_sum_ver?: number | string | null
            con_max_updated?: Date | string | null
            con_sum_amt?: number | string | null
            cp_cnt?: number | string
            cp_sum_qty?: number | string | null
            cp_sum_price?: number | string | null
            cp_sum_line_amt?: number | string | null
            bat_cnt?: number | string
            bat_max_updated?: Date | string | null
            fl_cnt?: number | string
            fl_max_updated?: Date | string | null
            ca_cnt?: number | string
            ca_max_updated?: Date | string | null
          }
        >(
          `select
             r.cnt as rec_cnt,
             r.sum_ver as rec_sum_ver,
             r.max_updated as rec_max_updated,
             c.cnt as con_cnt,
             c.sum_ver as con_sum_ver,
             c.max_updated as con_max_updated,
             c.sum_amt as con_sum_amt,
             cp.cnt as cp_cnt,
             cp.sum_qty as cp_sum_qty,
             cp.sum_price as cp_sum_price,
             cp.sum_line_amt as cp_sum_line_amt,
             b.cnt as bat_cnt,
             b.max_updated as bat_max_updated,
             fl.cnt as fl_cnt,
             fl.max_updated as fl_max_updated,
             ca.cnt as ca_cnt,
             ca.max_updated as ca_max_updated
           from
             (select count(*)::int as cnt, sum(version) as sum_ver, max(updated_at) as max_updated from folio.records) r,
             (select count(*)::int as cnt, sum(version) as sum_ver, max(updated_at) as max_updated, sum(total_amount) as sum_amt from folio.contracts) c,
             (select count(*)::int as cnt, sum(agreed_quantity) as sum_qty, sum(unit_price) as sum_price, sum(line_total_amount) as sum_line_amt from folio.contract_products) cp,
             (select count(*)::int as cnt, max(updated_at) as max_updated from pacta.dispatch_batches) b,
             (select count(*)::int as cnt, max(updated_at) as max_updated from pacta.fulfillment_lines) fl,
             (select count(*)::int as cnt, max(updated_at) as max_updated from pacta.contract_allocations) ca`,
        )
        const row = res.rows[0]
        if (row) {
          const master = `${row.rec_cnt ?? 0}:${row.rec_sum_ver ?? 0}:${formatWatermarkTimestamp(row.rec_max_updated)}`
          const contractProductsPart = `${row.cp_cnt ?? 0}:${row.cp_sum_qty ?? 0}:${row.cp_sum_price ?? 0}:${row.cp_sum_line_amt ?? 0}`
          const contracts = `${row.con_cnt ?? 0}:${row.con_sum_ver ?? 0}:${formatWatermarkTimestamp(row.con_max_updated)}:${row.con_sum_amt ?? 0}/${contractProductsPart}`
          const pacta = `${row.bat_cnt ?? 0}:${formatWatermarkTimestamp(row.bat_max_updated)}/${row.fl_cnt ?? 0}:${formatWatermarkTimestamp(row.fl_max_updated)}/${row.ca_cnt ?? 0}:${formatWatermarkTimestamp(row.ca_max_updated)}`
          return { master, contracts, pacta }
        }
      } catch (error) {
        if (isMissingRelationOrSchemaError(error) || isUndefinedColumnError(error)) {
          this.combinedWatermarkProbeSupported = false
        } else {
          throw error
        }
      }
    }

    const [recordsRow, contractsRow, contractProductsPart, batchesRow, linesRow, allocsRow] = await Promise.all([
      this.queryWatermarkOrAbsent<
        QueryResultRow & { cnt?: number | string; sum_ver?: number | string | null; max_updated?: Date | string | null }
      >('select count(*)::int as cnt, sum(version) as sum_ver, max(updated_at) as max_updated from folio.records'),
      this.queryWatermarkOrAbsent<
        QueryResultRow & {
          cnt?: number | string
          sum_ver?: number | string | null
          max_updated?: Date | string | null
          sum_amt?: number | string | null
        }
      >('select count(*)::int as cnt, sum(version) as sum_ver, max(updated_at) as max_updated, sum(total_amount) as sum_amt from folio.contracts'),
      this.queryContractProductsWatermark(),
      this.queryWatermarkOrAbsent<QueryResultRow & { cnt?: number | string; max_updated?: Date | string | null }>(
        'select count(*)::int as cnt, max(updated_at) as max_updated from pacta.dispatch_batches',
      ),
      this.queryWatermarkOrAbsent<QueryResultRow & { cnt?: number | string; max_updated?: Date | string | null }>(
        'select count(*)::int as cnt, max(updated_at) as max_updated from pacta.fulfillment_lines',
      ),
      this.queryWatermarkOrAbsent<QueryResultRow & { cnt?: number | string; max_updated?: Date | string | null }>(
        'select count(*)::int as cnt, max(updated_at) as max_updated from pacta.contract_allocations',
      ),
    ])

    const master =
      recordsRow === 'absent'
        ? 'absent'
        : `${recordsRow.cnt ?? 0}:${recordsRow.sum_ver ?? 0}:${formatWatermarkTimestamp(recordsRow.max_updated)}`
    const contracts =
      contractsRow === 'absent'
        ? 'absent'
        : `${contractsRow.cnt ?? 0}:${contractsRow.sum_ver ?? 0}:${formatWatermarkTimestamp(contractsRow.max_updated)}:${contractsRow.sum_amt ?? 0}/${contractProductsPart}`
    const pacta =
      batchesRow === 'absent' || linesRow === 'absent' || allocsRow === 'absent'
        ? 'absent'
        : `${batchesRow.cnt ?? 0}:${formatWatermarkTimestamp(batchesRow.max_updated)}/${linesRow.cnt ?? 0}:${formatWatermarkTimestamp(linesRow.max_updated)}/${allocsRow.cnt ?? 0}:${formatWatermarkTimestamp(allocsRow.max_updated)}`

    return { master, contracts, pacta }
  }

  private async overlayFolioContractPricesReadonly(contracts: LegalContract[]): Promise<LegalContract[]> {
    const candidates = contracts.filter((c) => c.folioContractId && c.status !== 'terminated')
    if (!candidates.length) return contracts
    const folioIds = [...new Set(candidates.map((c) => c.folioContractId!))]
    const localIds = candidates.map((c) => c.id)

    const folioPh = folioIds.map((_, idx) => `$${idx + 1}`).join(', ')
    const localPh = localIds.map((_, idx) => `$${idx + 1}`).join(', ')

    let folioContractsRes: {
      rows: Array<
        QueryResultRow & {
          id: string
          title: string | null
          currency: Currency | null
          total_amount: string | number | null
          tax_basis?: string | null
          trade_term?: string | null
          price_basis?: string | null
          payment_days?: number | string | null
          updated_at: Date | string | null
        }
      >
    }
    try {
      folioContractsRes = await this.pool.query(
        `select id, title, currency, total_amount, tax_basis, trade_term, price_basis, payment_days, updated_at from folio.contracts where id in (${folioPh}) and status <> 'deleted'`,
        folioIds,
      )
    } catch (error) {
      if (isMissingRelationOrSchemaError(error)) return contracts
      if (isUndefinedColumnError(error)) {
        folioContractsRes = await this.pool.query(
          `select id, title, currency, total_amount, updated_at from folio.contracts where id in (${folioPh}) and status <> 'deleted'`,
          folioIds,
        )
      } else {
        throw error
      }
    }
    if (!folioContractsRes.rows.length) return contracts
    const fcById = new Map(folioContractsRes.rows.map((r) => [String(r.id), r]))

    const confirmedContractIds = new Set<string>()
    try {
      const settledRes = await this.pool.query<QueryResultRow & { legal_contract_id: string | null }>(
        `select distinct legal_contract_id from settlement_periods where legal_contract_id in (${localPh}) and status = 'confirmed'`,
        localIds,
      )
      for (const r of settledRes.rows) {
        if (r.legal_contract_id) confirmedContractIds.add(String(r.legal_contract_id))
      }
    } catch (error) {
      if (!isMissingRelationOrSchemaError(error) && !isUndefinedColumnError(error)) throw error
    }

    const normalizeTaxBasis = (v: unknown): LegalContract['taxBasis'] =>
      v === 'tax_inclusive' || v === 'tax_exclusive' ? v : null
    const normalizePriceBasis = (v: unknown): LegalContract['priceBasis'] =>
      v === 'delivered' || v === 'ex_works' ? v : null
    const normalizePaymentDays = (v: unknown): number | null => {
      if (v === null || v === undefined || v === '') return null
      const num = typeof v === 'number' ? v : Number(v)
      return Number.isInteger(num) ? num : null
    }

    const folioProductsByContract = new Map<
      string,
      Array<{
        id: string | null
        productId: string
        quantity: string | null
        quantityUnit: string | null
        unitWeightKg: string | null
        pricingMode: 'unit_price' | 'total_amount'
        unitPrice: string | null
        lineTotalAmount: string | null
        taxRate: string | null
        taxBasis: LegalContract['taxBasis']
        tradeTerm: LegalContract['tradeTerm']
        priceBasis: LegalContract['priceBasis']
        paymentDays: number | null
      }>
    >()
    try {
      const fpRes = await this.pool.query<
        QueryResultRow & {
          id?: string | null
          contract_id: string
          product_id: string
          agreed_quantity?: string | number | null
          agreed_unit?: string | null
          unit_weight_kg?: string | number | null
          pricing_mode?: string | null
          unit_price?: string | number | null
          line_total_amount?: string | number | null
          tax_rate?: string | number | null
          tax_basis?: string | null
          trade_term?: string | null
          price_basis?: string | null
          payment_days?: number | string | null
          sort_order?: number | null
        }
      >(
        `select id, contract_id, product_id, agreed_quantity, agreed_unit, unit_weight_kg, pricing_mode, unit_price, line_total_amount, tax_rate, tax_basis, trade_term, price_basis, payment_days, sort_order from folio.contract_products where contract_id in (${folioPh}) order by sort_order asc, product_id asc`,
        folioIds,
      )
      for (const fp of fpRes.rows) {
        const cid = String(fp.contract_id)
        const list = folioProductsByContract.get(cid) ?? []
        const mode: 'unit_price' | 'total_amount' = fp.pricing_mode === 'total_amount' ? 'total_amount' : 'unit_price'
        list.push({
          id: fp.id ? String(fp.id) : null,
          productId: String(fp.product_id),
          quantity: formatOptionalDecimal(fp.agreed_quantity, 3),
          quantityUnit: typeof fp.agreed_unit === 'string' && fp.agreed_unit.trim() ? fp.agreed_unit.trim() : null,
          unitWeightKg: formatOptionalDecimal(fp.unit_weight_kg, 4),
          pricingMode: mode,
          unitPrice: mode === 'unit_price' ? formatOptionalDecimal(fp.unit_price, 6) : null,
          lineTotalAmount: mode === 'total_amount' ? formatOptionalDecimal(fp.line_total_amount, 2) : null,
          taxRate: formatOptionalDecimal(fp.tax_rate, 2),
          taxBasis: normalizeTaxBasis(fp.tax_basis),
          tradeTerm: (fp.trade_term as LegalContract['tradeTerm']) ?? null,
          priceBasis: normalizePriceBasis(fp.price_basis),
          paymentDays: normalizePaymentDays(fp.payment_days),
        })
        folioProductsByContract.set(cid, list)
      }
    } catch (error) {
      if (!isMissingRelationOrSchemaError(error) && !isUndefinedColumnError(error)) throw error
    }

    const localByFolioProductId = new Map<string, string>()
    try {
      const bindings = await this.pool.query<QueryResultRow & { source_id: string; folio_record_id: string }>(
        "select source_id, folio_record_id from folio_source_bindings where source_table = 'products' and status = 'active'",
      )
      for (const b of bindings.rows) {
        localByFolioProductId.set(String(b.folio_record_id), String(b.source_id))
      }
    } catch (error) {
      if (!isMissingRelationOrSchemaError(error)) throw error
    }

    return contracts.map((contract) => {
      if (!contract.folioContractId || contract.status === 'terminated' || confirmedContractIds.has(contract.id)) {
        return contract
      }
      const fc = fcById.get(contract.folioContractId)
      if (!fc || parseTimestampMs(fc.updated_at) <= parseTimestampMs(contract.updatedAt)) return contract

      const nextTotalAmount = formatOptionalDecimal(fc.total_amount, 2) ?? contract.totalAmount
      const nextCurrency = fc.currency ?? contract.currency
      const nextTitle = fc.title ?? contract.title
      const nextTaxBasis = normalizeTaxBasis(fc.tax_basis) ?? contract.taxBasis
      const nextTradeTerm = (fc.trade_term as LegalContract['tradeTerm']) ?? contract.tradeTerm
      const nextPriceBasis = normalizePriceBasis(fc.price_basis) ?? contract.priceBasis
      const nextPaymentDays = normalizePaymentDays(fc.payment_days) ?? contract.paymentDays
      const hasStageHistory = Boolean(contract.lines?.some((l) => l.validFrom || l.validTo))
      const fps = folioProductsByContract.get(contract.folioContractId) ?? []
      if (hasStageHistory || !fps.length) {
        return {
          ...contract,
          title: nextTitle,
          currency: nextCurrency,
          totalAmount: nextTotalAmount,
          taxBasis: nextTaxBasis,
          tradeTerm: nextTradeTerm,
          priceBasis: nextPriceBasis,
          paymentDays: nextPaymentDays,
        }
      }

      const nextLines = (contract.lines ?? []).map((line) => {
        const matched =
          (line.folioContractProductId ? fps.find((fp) => fp.id === line.folioContractProductId) : undefined) ??
          fps.find((fp) => (localByFolioProductId.get(fp.productId) ?? fp.productId) === line.productId)
        if (!matched) return line
        return {
          ...line,
          quantity: matched.quantity,
          quantityUnit: matched.quantityUnit,
          unitWeightKg: matched.unitWeightKg,
          pricingMode: matched.pricingMode,
          unitPrice: matched.unitPrice,
          totalAmount: matched.lineTotalAmount,
          taxRate: matched.taxRate,
          taxBasis: matched.taxBasis ?? nextTaxBasis ?? line.taxBasis,
          tradeTerm: matched.tradeTerm ?? nextTradeTerm ?? line.tradeTerm,
          priceBasis: matched.priceBasis ?? nextPriceBasis ?? line.priceBasis,
          paymentDays: matched.paymentDays ?? nextPaymentDays ?? line.paymentDays,
        }
      })
      const soleFp = fps.length === 1 ? fps[0]! : null
      return {
        ...contract,
        title: nextTitle,
        currency: nextCurrency,
        totalAmount: nextTotalAmount,
        taxBasis: nextTaxBasis,
        tradeTerm: nextTradeTerm,
        priceBasis: nextPriceBasis,
        paymentDays: nextPaymentDays,
        quantity: soleFp ? soleFp.quantity : contract.quantity,
        quantityUnit: soleFp ? soleFp.quantityUnit : contract.quantityUnit,
        pricingMode: soleFp ? soleFp.pricingMode : contract.pricingMode,
        unitPrice: soleFp ? soleFp.unitPrice : contract.unitPrice,
        taxRate: soleFp ? soleFp.taxRate : contract.taxRate,
        lines: nextLines,
      }
    })
  }

  async ensureExternalDataSynced(options: ExternalSyncOptions = {}): Promise<void> {
    if (!('connect' in this.pool)) return
    const scope = options.scope ?? 'all'
    const force = Boolean(options.force)
    const requestState = this.getRequestSyncState()

    if (!force && requestState?.syncedScopes.has(scope)) {
      return
    }

    let waitedForInFlight = false
    while (this.syncInFlight) {
      waitedForInFlight = true
      await this.syncInFlight
    }

    if (!force && requestState?.syncedScopes.has(scope)) {
      return
    }

    const current = await this.probeExternalWatermarks(scope, {
      bypassRequestCache: force || waitedForInFlight,
    })
    const needMaster = current.master !== undefined && current.master !== 'absent' && (force || current.master !== this.lastMasterWatermark)
    const needContracts =
      scope !== 'master' &&
      current.contracts !== undefined &&
      current.contracts !== 'absent' &&
      (force || needMaster || current.contracts !== this.lastContractWatermark)
    const needPacta =
      scope === 'all' &&
      current.pacta !== undefined &&
      current.pacta !== 'absent' &&
      (force || needContracts || current.pacta !== this.lastPactaWatermark)

    const markRequestSynced = (masterOk: boolean, contractsOk: boolean, pactaOk: boolean) => {
      if (!requestState) return
      if (masterOk) requestState.syncedScopes.add('master')
      if ((scope === 'contracts' || scope === 'all') && masterOk && contractsOk) {
        requestState.syncedScopes.add('contracts')
      }
      if (scope === 'all' && masterOk && contractsOk && pactaOk) {
        requestState.syncedScopes.add('all')
      }
    }

    if (!needMaster && !needContracts && !needPacta) {
      markRequestSynced(true, true, true)
      return
    }

    const pool = this.pool as Pool
    const run = (async () => {
      let masterOk = true
      let contractsOk = true
      let pactaOk = true
      try {
        if (needMaster) {
          const synced = await syncFolioMasterDataToRicher(pool).catch((error) => {
            if (isMissingRelationOrSchemaError(error)) return false
            throw error
          })
          if (synced) {
            this.lastMasterWatermark = current.master!
          } else {
            masterOk = false
          }
        }
        if (needContracts) {
          const synced = await syncFolioContractsToRicher(pool).catch((error) => {
            if (isMissingRelationOrSchemaError(error)) return false
            throw error
          })
          if (synced) {
            this.lastContractWatermark = current.contracts!
          } else {
            contractsOk = false
          }
        }
        if (needPacta) {
          const pactaPresent = this.pactaTablesConfirmed || (await hasPactaTables(pool))
          if (pactaPresent) {
            this.pactaTablesConfirmed = true
            const synced = await withTransaction(pool, async (client) => {
              if (!(await safeCoreTableExists(client, 'public', 'executions'))) return false
              await syncPactaFulfillmentsWithClient(client, SYSTEM_AUTO_SYNC_ACTOR, {}, { assumePactaExists: true })
              return true
            }).catch((error) => {
              if (isMissingRelationOrSchemaError(error)) return false
              throw error
            })
            if (synced) {
              this.lastPactaWatermark = current.pacta!
            } else {
              pactaOk = false
            }
          } else {
            pactaOk = false
          }
        }
        markRequestSynced(masterOk, contractsOk, pactaOk)
      } catch (error) {
        if (requestState) {
          requestState.watermarks = {}
        }
        throw error
      } finally {
        this.syncInFlight = null
      }
    })()
    this.syncInFlight = run
    return run
  }

  async ensureReminderSettlementTable(): Promise<void> {
    if (this.reminderTableReady) return
    if (await safeCoreTableExists(this.pool, 'public', 'payment_reminder_settlements')) {
      this.reminderTableReady = true
      return
    }
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS payment_reminder_settlements (
        reminder_key text PRIMARY KEY NOT NULL,
        direction text NOT NULL CHECK (direction IN ('payable', 'receivable')),
        settled_at timestamptz NOT NULL DEFAULT now(),
        settled_by_auth_user_id text NOT NULL,
        note text NOT NULL DEFAULT ''
      )
    `)
    await this.pool.query(
      `CREATE INDEX IF NOT EXISTS idx_payment_reminder_settlements_direction ON payment_reminder_settlements (direction)`,
    )
    this.reminderTableReady = true
  }

   async insertContractEvidence(client: PoolClient, contractId: string, revisionId: string, input: ContractEvidenceDocumentInput, actor: RicherActor) {
    const documentId = randomUUID()
    let rootDocumentId: string = documentId
    let version = 1
    if (input.documentKind === 'main_contract') {
      const current = (await client.query<{ id: string; root_document_id: string | null; version: number }>('select d.id,d.root_document_id,d.version from contract_document_heads h join documents d on d.id=h.document_id where h.contract_id=$1 for update', [contractId])).rows[0]
      if (current) {
        await client.query('update documents set is_current=0 where id=$1', [current.id])
        rootDocumentId = current.root_document_id ?? current.id
        version = current.version + 1
      }
    }
    await client.query('insert into documents(id,file_name,mime_type,byte_size,sha256,storage_key,owner_auth_user_id,root_document_id,version,is_current,document_kind,change_reason,contract_revision_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10,$11,$12)', [documentId, required(input.fileName, '文件名', 255), input.mimeType, input.byteSize, input.sha256, input.storageKey, actor.authUserId, rootDocumentId, version, input.documentKind, '', revisionId])
    await client.query("insert into document_links(id,document_id,linked_type,linked_id) values($1,$2,'legal_contract',$3)", [randomUUID(), documentId, contractId])
    if (input.documentKind === 'main_contract') await client.query('insert into contract_document_heads(contract_id,document_id,updated_at) values($1,$2,now()) on conflict(contract_id) do update set document_id=excluded.document_id,updated_at=excluded.updated_at', [contractId, documentId])
    await audit(client, actor, 'document.created', 'document', documentId)
    return documentId
  }

   async saveExecutionBasis(client: PoolClient, contract: LegalContract, input: ExecutionBasisInput, actor: RicherActor, document?: ContractEvidenceDocumentInput, existingId?: string) {
    const normalized = normalizeExecutionBasisInput(input, contract.status)
    if (contract.dealId) {
      const deal = (await client.query<{ status: TradeDeal['status'] }>('select status from trade_deals where id=$1 for update', [contract.dealId])).rows[0]
      if (deal?.status !== 'active') throw new HttpError(409, '已归档业务不能维护执行依据')
    }
    if (contract.status !== 'effective') throw new HttpError(409, '只有生效中的合同可以维护执行依据')
    const existing = existingId ? (await client.query<ExecutionBasisRow>('select * from execution_bases where id=$1 for update', [existingId])).rows[0] : undefined
    if (existingId && (!existing || existing.contract_id !== contract.id)) throw new HttpError(404, '执行依据草稿不存在')
    if (existing && existing.entry_status !== 'draft') throw new HttpError(409, '只有未完成的执行依据草稿可以继续编辑')
    const duplicate = await client.query('select 1 from execution_bases where contract_id=$1 and basis_number=$2 and id<>coalesce($3,\'\') limit 1', [contract.id, normalized.basisNumber, existingId ?? null])
    if (duplicate.rowCount) throw new HttpError(409, '执行依据编号已存在')
    const target = normalized.purpose === 'price_change' && input.targetBasisId ? (await client.query<ExecutionBasisRow>('select * from execution_bases where id=$1 for update', [input.targetBasisId])).rows[0] : undefined
    if (normalized.purpose === 'price_change' && (!target || target.contract_id !== contract.id || target.entry_status !== 'completed')) throw new HttpError(400, '目标执行依据不存在或尚未完成')
    if (!document && !existing) throw new HttpError(400, '执行依据必须上传报价单、补充协议、合同正文或已确认订单')

    let overlappingInterval: PriceIntervalRow | undefined
    if (!normalized.saveAsDraft && target) {
      const start = normalized.priceStartDate!
      overlappingInterval = (await client.query<PriceIntervalRow>("select * from price_intervals where basis_id=$1 and entry_status='completed' and (start_date is null or start_date<=$2) and (end_date is null or end_date>=$2) for update", [target.id, start])).rows[0]
      if (overlappingInterval?.start_date === start) throw new HttpError(409, '该日期已经有价格区间；请调整生效日期或新建独立执行依据')
      const affected = (await client.query<{ id: string; reference: string }>('select id,reference from executions where (purchase_execution_basis_id=$1 or sale_execution_basis_id=$1) and execution_date>=$2 order by execution_date,id', [target.id, start])).rows
      if (affected.length) throw new HttpError(409, `价格生效日会影响已有订单：${affected.map(row => row.reference || row.id).join('、')}；请先核对并重新选择边界`)
      const overlap = await client.query("select 1 from price_intervals where basis_id=$1 and ($2::text is null or id<>$2) and entry_status='completed' and ($4::date is null or start_date is null or start_date<=$4) and (end_date is null or end_date>=$3) limit 1", [target.id, overlappingInterval?.id ?? null, start, normalized.priceEndDate])
      if (overlap.rowCount) throw new HttpError(409, '新价格区间与已有区间重叠')
    }

    const revision = contract.revisions.find(row => row.revisionNumber === contract.currentRevision) ?? contract.revisions.at(-1)!
    const sourceDocumentId = document ? await this.insertContractEvidence(client, contract.id, revision.id, document, actor) : existing!.source_document_id
    const id = existingId ?? randomUUID()
    const entryStatus: ExecutionBasis['entryStatus'] = normalized.saveAsDraft ? 'draft' : target ? 'applied' : 'completed'
    if (existing) {
      await client.query('update execution_bases set basis_number=$2,source_type=$3,source_document_id=$4,contract_revision_id=$5,purpose=$6,target_basis_id=$7,entry_status=$8,quantity=$9,quantity_unit=$10,valid_from=$11,valid_to=$12,completed_at=$13,updated_at=now() where id=$1', [id, normalized.basisNumber, input.sourceType, sourceDocumentId, revision.id, normalized.purpose, target?.id ?? null, entryStatus, normalized.quantity, normalized.quantityUnit, normalized.validFrom, normalized.validTo, normalized.saveAsDraft ? null : new Date()])
    } else {
      await client.query('insert into execution_bases(id,contract_id,basis_number,source_type,source_document_id,contract_revision_id,purpose,target_basis_id,entry_status,quantity,quantity_unit,valid_from,valid_to,created_by_auth_user_id,completed_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)', [id, contract.id, normalized.basisNumber, input.sourceType, sourceDocumentId, revision.id, normalized.purpose, target?.id ?? null, entryStatus, normalized.quantity, normalized.quantityUnit, normalized.validFrom, normalized.validTo, actor.authUserId, normalized.saveAsDraft ? null : new Date()])
    }
    const existingInterval = existing ? (await client.query<PriceIntervalRow>('select * from price_intervals where basis_id=$1 and entry_status=\'draft\' order by created_at limit 1 for update', [id])).rows[0] : undefined
    const intervalId = existingInterval?.id ?? randomUUID()
    const intervalBasisId = target && !normalized.saveAsDraft ? target.id : id
    const intervalValues = [intervalBasisId, target && !normalized.saveAsDraft ? id : null, revision.id, sourceDocumentId, normalized.priceStartDate, normalized.priceEndDate, normalized.currency, normalized.pricingMode, normalized.unitPrice, normalized.totalAmount, normalized.taxBasis, normalized.taxRate, normalized.priceBasis, normalized.paymentDays, JSON.stringify(normalized.directCosts), normalized.saveAsDraft ? 'draft' : 'completed', normalized.changeReason, actor.authUserId]
    if (existingInterval) await client.query('update price_intervals set basis_id=$2,origin_draft_basis_id=$3,contract_revision_id=$4,source_document_id=$5,start_date=$6,end_date=$7,currency=$8,pricing_mode=$9,unit_price=$10,total_amount=$11,tax_basis=$12,tax_rate=$13,price_basis=$14,payment_days=$15,direct_costs=$16::jsonb,entry_status=$17,change_reason=$18,created_by_auth_user_id=$19 where id=$1', [intervalId, ...intervalValues])
    else await client.query('insert into price_intervals(id,basis_id,origin_draft_basis_id,contract_revision_id,source_document_id,start_date,end_date,currency,pricing_mode,unit_price,total_amount,tax_basis,tax_rate,price_basis,payment_days,direct_costs,entry_status,change_reason,created_by_auth_user_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17,$18,$19)', [intervalId, ...intervalValues])
    if (overlappingInterval) await client.query('update price_intervals set end_date=$2 where id=$1', [overlappingInterval.id, previousDate(normalized.priceStartDate!)])
    await audit(client, actor, existing ? 'execution_basis.updated' : 'execution_basis.created', 'execution_basis', id)
    if (!normalized.saveAsDraft) await audit(client, actor, target ? 'price_interval.created' : 'execution_basis.completed', target ? 'price_interval' : 'execution_basis', target ? intervalId : id)
    const refreshed = (await loadContracts(client, actor, contract.id))[0]!
    return refreshed.executionBases!.find(basis => basis.id === id)!
  }
  async listParties(_actor?: RicherActor, options?: ReadSyncOptions) {
    if (!options?.readonlyPreview) await this.ensureExternalDataSynced({ scope: 'master' })
    return repo_listParties.call(this)
  }
  async listCustomerGroups(_actor?: RicherActor, options?: ReadSyncOptions) {
    if (!options?.readonlyPreview) await this.ensureExternalDataSynced({ scope: 'master' })
    return repo_listCustomerGroups.call(this)
  }
  async createCustomerGroup(input: CustomerGroupInput, actor: RicherActor) { return repo_createCustomerGroup.call(this, input, actor) }
  async updateCustomerGroup(id: string, input: CustomerGroupInput & { status: CustomerGroup['status'] }, actor: RicherActor) { return repo_updateCustomerGroup.call(this, id, input, actor) }
  async updateCustomerGroupBusinessSettings(id: string, input: CustomerGroupBusinessSettingsInput, actor: RicherActor) { return repo_updateCustomerGroupBusinessSettings.call(this, id, input, actor) }
  async deleteCustomerGroup(id: string, actor: RicherActor) { return repo_deleteCustomerGroup.call(this, id, actor) }
  async listBusinessPortfolios(actor: RicherActor, options?: ReadSyncOptions) {
    if (!options?.readonlyPreview) await this.ensureExternalDataSynced({ scope: 'master' })
    return repo_listBusinessPortfolios.call(this, actor)
  }
  async createBusinessPortfolio(input: BusinessPortfolioInput, actor: RicherActor) { return repo_createBusinessPortfolio.call(this, input, actor) }
  async updateBusinessPortfolio(id: string, input: UpdateBusinessPortfolioInput, actor: RicherActor) { return repo_updateBusinessPortfolio.call(this, id, input, actor) }
  async deleteBusinessPortfolio(id: string, actor: RicherActor) { return repo_deleteBusinessPortfolio.call(this, id, actor) }
  async createParty(input: CreatePartyInput, actor: RicherActor) { return repo_createParty.call(this, input, actor) }
  async updateParty(id: string, input: UpdatePartyInput, actor: RicherActor) { return repo_updateParty.call(this, id, input, actor) }
  async updatePartyBusinessSettings(id: string, input: PartyBusinessSettingsInput, actor: RicherActor) { return repo_updatePartyBusinessSettings.call(this, id, input, actor) }
  async deleteParty(id: string, actor: RicherActor) { return repo_deleteParty.call(this, id, actor) }
  async listCustomerTitles(_actor: RicherActor, customerPartyId?: string) { return repo_listCustomerTitles.call(this, _actor, customerPartyId) }
  async createCustomerTitle(input: CustomerTitleInput, actor: RicherActor) { return repo_createCustomerTitle.call(this, input, actor) }
  async updateCustomerTitle(id: string, input: CustomerTitleInput & { status: CustomerTitle['status'] }, actor: RicherActor) { return repo_updateCustomerTitle.call(this, id, input, actor) }
  async deleteCustomerTitle(id: string, actor: RicherActor) { return repo_deleteCustomerTitle.call(this, id, actor) }
  async listOwnEntities(_actor?: RicherActor, options?: ReadSyncOptions) {
    if (!options?.readonlyPreview) await this.ensureExternalDataSynced({ scope: 'master' })
    return repo_listOwnEntities.call(this)
  }
  async createOwnEntity(input: OwnEntityInput, actor: RicherActor) { return repo_createOwnEntity.call(this, input, actor) }
  async updateOwnEntity(id: string, input: OwnEntityInput & { status: OwnEntity['status'] }, actor: RicherActor) { return repo_updateOwnEntity.call(this, id, input, actor) }
  async updateOwnEntityBusinessSettings(id: string, input: OwnEntityBusinessSettingsInput, actor: RicherActor) { return repo_updateOwnEntityBusinessSettings.call(this, id, input, actor) }
  async deleteOwnEntity(id: string, actor: RicherActor) { return repo_deleteOwnEntity.call(this, id, actor) }
  async listProducts(_actor?: RicherActor, options?: ReadSyncOptions) {
    if (!options?.readonlyPreview) await this.ensureExternalDataSynced({ scope: 'master' })
    return repo_listProducts.call(this)
  }
  async createProduct(input: CreateProductInput, actor: RicherActor) { return repo_createProduct.call(this, input, actor) }
  async updateProduct(id: string, input: UpdateProductInput, actor: RicherActor) { return repo_updateProduct.call(this, id, input, actor) }
  async updateProductBusinessSettings(id: string, input: ProductBusinessSettingsInput, actor: RicherActor) { return repo_updateProductBusinessSettings.call(this, id, input, actor) }
  async deleteProduct(id: string, actor: RicherActor) { return repo_deleteProduct.call(this, id, actor) }
  async listDeals(actor: RicherActor) { return repo_listDeals.call(this, actor) }
  async getDeal(id: string, actor: RicherActor) { return repo_getDeal.call(this, id, actor) }

   async requireActiveParty(client: Queryable, partyId: string) { return repo_requireActiveParty.call(this, client, partyId) }
   async requirePartyRole(client: Queryable, partyId: string, role: string) { return repo_requirePartyRole.call(this, client, partyId, role) }
   async contractCommercial(client: Queryable, input: Partial<CreateLegalContractInput>, direction: 'purchase' | 'sale' | 'other', current?: LegalContract) { return repo_contractCommercial.call(this, client, input, direction, current) }
   async contractProductIds(client: Queryable, inputProductIds: string[] | undefined, deal: TradeDeal | null, current?: LegalContract) { return repo_contractProductIds.call(this, client, inputProductIds, deal, current) }
  async createDeal(input: CreateTradeDealInput, actor: RicherActor) { return repo_createDeal.call(this, input, actor) }
  async updateDeal(id: string, input: UpdateTradeDealInput, actor: RicherActor) { return repo_updateDeal.call(this, id, input, actor) }
  async deleteDeal(id: string, actor: RicherActor) { return repo_deleteDeal.call(this, id, actor) }
  async archiveDeal(id: string, actor: RicherActor) { return repo_archiveDeal.call(this, id, actor) }
  async listExecutions(actor: RicherActor, dealId?: string, options?: ReadSyncOptions) {
    if (!options?.readonlyPreview) await this.ensureExternalDataSynced({ scope: 'all' })
    return repo_listExecutions.call(this, actor, dealId)
  }
  async createExecution(input: CreateExecutionInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const key = required(input.idempotencyKey, 'Idempotency-Key', 160)
      const fingerprint = requestFingerprint({
        dealId: input.dealId,
        purchaseContractId: input.purchaseContractId ?? null,
        saleContractId: input.saleContractId ?? null,
        purchaseExecutionBasisId: input.purchaseExecutionBasisId ?? null,
        saleExecutionBasisId: input.saleExecutionBasisId ?? null,
        executionDate: input.executionDate,
        quantity: input.quantity,
        reference: input.reference?.trim() || ''
      })
      const params = !isGlobalReader(actor) ? [input.dealId, visibleOwnerAuthUserIds(actor)] : [input.dealId]
      const deal = (
        await client.query<
          QueryResultRow & {
            id: string
            committed_quantity: string | null
            execution_start_date: string | null
            execution_end_date: string | null
            current_terms_version: number
            customer_group_id: string | null
            customer_party_id: string | null
            status: string
          }
        >(`select td.* from trade_deals td where td.id=$1${visibleSql(actor)} for update`, params)
      ).rows[0]
      if (!deal) throw new HttpError(404, '业务不存在')
      const replayId = await idempotencyReplay(client, 'execution', key, actor, fingerprint)
      if (replayId)
        return (
          (await loadExecutions(client, actor)).find(row => row.id === replayId) ??
          (() => {
            throw new HttpError(409, '幂等请求资源已不可见')
          })()
        )
      if (deal.status !== 'active') throw new HttpError(409, '仅进行中的业务可以录入执行')
      if (!deal.customer_group_id) throw new HttpError(409, '历史业务必须先补绑客户集团，才能登记订单')
      if (input.purchaseExecutionBasisId || input.saleExecutionBasisId) {
        if (!input.purchaseExecutionBasisId || !input.saleExecutionBasisId) throw new HttpError(400, '必须同时选择采购执行依据和销售执行依据')
        await client.query('select id from execution_bases where id=any($1::text[]) order by id for update', [[input.purchaseExecutionBasisId, input.saleExecutionBasisId]])
        const contracts = await loadContracts(client, { ...actor, role: 'admin' }, undefined, deal.id)
        const purchase = contracts.find(contract => contract.executionBases?.some(basis => basis.id === input.purchaseExecutionBasisId))
        const sale = contracts.find(contract => contract.executionBases?.some(basis => basis.id === input.saleExecutionBasisId))
        const purchaseBasis = purchase?.executionBases?.find(basis => basis.id === input.purchaseExecutionBasisId)
        const saleBasis = sale?.executionBases?.find(basis => basis.id === input.saleExecutionBasisId)
        if (!purchase || !sale || !purchaseBasis || !saleBasis || purchase.direction !== 'purchase' || sale.direction !== 'sale' || purchaseBasis.entryStatus !== 'completed' || saleBasis.entryStatus !== 'completed') throw new HttpError(400, '所选采购或销售执行依据与业务不匹配')
        if (purchase.documentNature === 'framework' || sale.documentNature === 'framework') throw new HttpError(400, '框架合同不可直接挂出货或录入执行，请选择具体执行子单')
        if ((input.purchaseContractId && purchase.id !== input.purchaseContractId) || (input.saleContractId && sale.id !== input.saleContractId)) throw new HttpError(400, '所选执行依据不属于订单关联合同')
        if (!(await client.query('select 1 from parties where id=$1 and customer_group_id=$2', [sale.partyId, deal.customer_group_id])).rowCount) throw new HttpError(400, '销售合同往来单位必须属于业务客户集团')
        if (!(await client.query('select 1 from contract_links where purchase_contract_id=$1 and sale_contract_id=$2 for key share', [purchase.id, sale.id])).rowCount) throw new HttpError(409, '请先在合同台账确认所选采购合同和销售合同的背靠背关系')
        const date = validDate(input.executionDate, '执行日期')
        assertContractExecutableOn(purchase, purchase.legalEvents ?? [], date)
        assertContractExecutableOn(sale, sale.legalEvents ?? [], date)
        if ((purchaseBasis.validFrom && date < purchaseBasis.validFrom) || (purchaseBasis.validTo && date > purchaseBasis.validTo) || (saleBasis.validFrom && date < saleBasis.validFrom) || (saleBasis.validTo && date > saleBasis.validTo)) throw new HttpError(400, '订单履行日期不在所选执行依据期间')
        const purchaseInterval = priceIntervalAppliesOn(purchaseBasis, date)
        const saleInterval = priceIntervalAppliesOn(saleBasis, date)
        if (!purchaseInterval || !saleInterval) throw new HttpError(409, '订单履行日期没有唯一有效的采购或销售价格区间')
        if (!purchaseBasis.quantity || !saleBasis.quantity || !purchaseBasis.quantityUnit || purchaseBasis.quantityUnit !== saleBasis.quantityUnit || !purchaseInterval.currency || purchaseInterval.currency !== saleInterval.currency || !purchaseInterval.taxBasis || !saleInterval.taxBasis || !purchaseInterval.priceBasis || !saleInterval.priceBasis) throw new HttpError(409, '所选执行依据的币种、数量单位或价格条款不完整/不一致')
        if ((await client.query('select 1 from settlement_periods where legal_contract_id=any($1::text[]) and current_revision>0 and $2 between period_start and period_end limit 1', [[purchase.id, sale.id], date])).rowCount) throw new HttpError(409, '所选合同对应期间已确认结算，不能新增订单')
        const quantity = dec(input.quantity, '执行数量', true, 3)
        const purchaseConsumed = DecimalValue.parse((await client.query<{ total: string }>('select coalesce(sum(quantity),0)::text total from executions where purchase_execution_basis_id=$1', [purchaseBasis.id])).rows[0]!.total)
        const saleConsumed = DecimalValue.parse((await client.query<{ total: string }>('select coalesce(sum(quantity),0)::text total from executions where sale_execution_basis_id=$1', [saleBasis.id])).rows[0]!.total)
        if (purchaseConsumed.add(quantity).isGreaterThan(DecimalValue.parse(purchaseBasis.quantity))) throw new HttpError(409, '订单数量超过采购执行依据的剩余数量')
        if (saleConsumed.add(quantity).isGreaterThan(DecimalValue.parse(saleBasis.quantity))) throw new HttpError(409, '订单数量超过销售执行依据的剩余数量')
        const purchaseUnitPrice = effectiveContractUnitPrice({ ...purchaseInterval, quantity: purchaseBasis.quantity })
        const saleUnitPrice = effectiveContractUnitPrice({ ...saleInterval, quantity: saleBasis.quantity })
        if (!purchaseUnitPrice || !saleUnitPrice) throw new HttpError(409, '所选价格区间无法形成订单计价依据')
        const id = randomUUID()
        const candidate = { id, quantity: quantity.toString(3) }
        const dealExecutions = await loadExecutions(client, { ...actor, role: 'admin' }, deal.id)
        const purchaseExecutions = dealExecutions.filter(row => row.purchasePriceIntervalId === purchaseInterval.id).map(row => ({ id: row.id, quantity: row.quantity }))
        const saleExecutions = dealExecutions.filter(row => row.salePriceIntervalId === saleInterval.id).map(row => ({ id: row.id, quantity: row.quantity }))
        const affectedExecutionIds = [...new Set([...purchaseExecutions, ...saleExecutions].map(row => row.id))]
        const reallocates = purchaseInterval.pricingMode === 'total_amount' || saleInterval.pricingMode === 'total_amount' || purchaseInterval.directCosts.length > 0 || saleInterval.directCosts.length > 0
        if (reallocates && affectedExecutionIds.length && (await client.query('select 1 from settlement_lines where execution_id=any($1::text[]) limit 1', [affectedExecutionIds])).rowCount) throw new HttpError(409, '所选价格区间已有已确认结算的订单，不能新增会重分摊历史金额的订单')
        const nextPurchaseExecutions = [...purchaseExecutions, candidate]
        const nextSaleExecutions = [...saleExecutions, candidate]
        const purchaseAmounts = totalPriceAllocations({ ...purchaseInterval, quantity: purchaseBasis.quantity }, nextPurchaseExecutions)
        const saleAmounts = totalPriceAllocations({ ...saleInterval, quantity: saleBasis.quantity }, nextSaleExecutions)
        const purchaseDirect = directCostAllocations({ ...purchaseInterval, quantity: purchaseBasis.quantity }, nextPurchaseExecutions)
        const saleDirect = directCostAllocations({ ...saleInterval, quantity: saleBasis.quantity }, nextSaleExecutions)
        const allocatedDirectCostAmount = DecimalValue.parse(purchaseDirect.get(id) ?? '0').add(DecimalValue.parse(saleDirect.get(id) ?? '0')).toString(2)
        try {
          await client.query('insert into executions(id,deal_id,purchase_contract_id,sale_contract_id,purchase_contract_revision_id,sale_contract_revision_id,purchase_execution_basis_id,sale_execution_basis_id,purchase_price_interval_id,sale_price_interval_id,execution_date,quantity,reference,created_by_auth_user_id,idempotency_key) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)', [id, deal.id, purchase.id, sale.id, purchaseInterval.contractRevisionId, saleInterval.contractRevisionId, purchaseBasis.id, saleBasis.id, purchaseInterval.id, saleInterval.id, date, quantity.toString(3), input.reference?.trim() || '', actor.authUserId, key])
        } catch (error) {
          if ((error as { code?: string }).code === '23505') throw new HttpError(409, 'Idempotency-Key 已被占用')
          throw error
        }
        await insertSnapshot(client, businessProfitSnapshot({ executionId: id, dealId: deal.id, termsVersion: null, taxBasis: saleInterval.taxBasis, quantity: quantity.toString(3), committedQuantity: saleBasis.quantity, purchaseUnitPrice, saleUnitPrice, purchaseCostAmount: purchaseAmounts?.get(id), revenueAmount: saleAmounts?.get(id), purchasePriceBasis: purchaseInterval.priceBasis, salePriceBasis: saleInterval.priceBasis, directCosts: [...purchaseInterval.directCosts, ...saleInterval.directCosts], allocatedDirectCostAmount }))
        const directAllocationFor = (execution: Execution, direction: 'purchase' | 'sale') => {
          const intervalId = direction === 'purchase' ? execution.purchasePriceIntervalId : execution.salePriceIntervalId
          if (!intervalId) return '0'
          if (direction === 'purchase' && intervalId === purchaseInterval.id) return purchaseDirect.get(execution.id) ?? '0'
          if (direction === 'sale' && intervalId === saleInterval.id) return saleDirect.get(execution.id) ?? '0'
          const basisId = direction === 'purchase' ? execution.purchaseExecutionBasisId : execution.saleExecutionBasisId
          const basis = contracts.flatMap(contract => contract.executionBases ?? []).find(row => row.id === basisId)
          const interval = basis?.priceIntervals.find(row => row.id === intervalId)
          if (!basis?.quantity || !interval) throw new HttpError(409, '历史订单冻结的执行依据或价格区间证据不完整')
          const sameInterval = dealExecutions.filter(row => (direction === 'purchase' ? row.purchasePriceIntervalId : row.salePriceIntervalId) === intervalId)
          return directCostAllocations({ ...interval, quantity: basis.quantity }, sameInterval).get(execution.id) ?? '0'
        }
        for (const previousId of affectedExecutionIds) {
          const previous = dealExecutions.find(row => row.id === previousId)!
          const nextPurchaseCost = previous.purchasePriceIntervalId === purchaseInterval.id ? purchaseAmounts?.get(previous.id) : undefined
          const nextRevenue = previous.salePriceIntervalId === saleInterval.id ? saleAmounts?.get(previous.id) : undefined
          const nextDirect = DecimalValue.parse(directAllocationFor(previous, 'purchase')).add(DecimalValue.parse(directAllocationFor(previous, 'sale'))).toString(2)
          await this.refreshSnapshot(client, previous.id, actor, { purchaseCostAmount: nextPurchaseCost, revenueAmount: nextRevenue, allocatedDirectCostAmount: nextDirect })
        }
        await recordIdempotency(client, 'execution', key, actor, fingerprint, id)
        await audit(client, actor, 'execution.posted', 'execution', id)
        return (await loadExecutions(client, actor)).find(row => row.id === id)!
      }
      if (input.purchaseContractId || input.saleContractId) {
        if (!input.purchaseContractId || !input.saleContractId) throw new HttpError(400, '必须同时选择采购合同和销售合同')
        await client.query('select id from legal_contracts where id=any($1::text[]) order by id for update', [[input.purchaseContractId, input.saleContractId]])
        const contracts = await loadContracts(client, { ...actor, role: 'admin' }, undefined, deal.id)
        const purchase = contracts.find(contract => contract.id === input.purchaseContractId)
        const sale = contracts.find(contract => contract.id === input.saleContractId)
        if (!purchase || !sale || purchase.direction !== 'purchase' || sale.direction !== 'sale') throw new HttpError(400, '所选采购合同或销售合同与业务不匹配')
        if (deal.customer_group_id ? !(await client.query('select 1 from parties where id=$1 and customer_group_id=$2', [sale.partyId, deal.customer_group_id])).rowCount : sale.partyId !== deal.customer_party_id) throw new HttpError(400, '销售合同往来单位必须属于业务客户集团')
        const documentRows = await client.query<{ contract_id: string }>('select contract_id from contract_document_heads where contract_id=any($1::text[])', [[purchase.id, sale.id]])
        if (purchase.status !== 'effective' || sale.status !== 'effective' || documentRows.rowCount !== 2) throw new HttpError(409, '执行只能关联已生效且主件齐备的采购合同和销售合同')
        const purchaseUnitPrice = effectiveContractUnitPrice(purchase)
        const saleUnitPrice = effectiveContractUnitPrice(sale)
        if (!purchase.quantity || !sale.quantity || purchase.quantity !== sale.quantity || !purchase.quantityUnit || purchase.quantityUnit !== sale.quantityUnit || !purchase.currency || purchase.currency !== sale.currency || !purchaseUnitPrice || !saleUnitPrice || !purchase.taxBasis || !sale.taxBasis || !purchase.priceBasis || !sale.priceBasis || !purchase.executionStartDate || !purchase.executionEndDate || !sale.executionStartDate || !sale.executionEndDate) throw new HttpError(409, '所选合同条款不完整，或采购与销售合同的币种、数量单位、数量不一致')
        const date = validDate(input.executionDate, '执行日期')
        if (date < purchase.executionStartDate || date > purchase.executionEndDate || date < sale.executionStartDate || date > sale.executionEndDate || (purchase.effectiveDate && date < purchase.effectiveDate) || (purchase.expiryDate && date > purchase.expiryDate) || (sale.effectiveDate && date < sale.effectiveDate) || (sale.expiryDate && date > sale.expiryDate)) throw new HttpError(400, '执行日期不在所选合同共同有效及履行区间')
        if ((await client.query('select 1 from settlement_periods where legal_contract_id=any($1::text[]) and current_revision>0 and $2 between period_start and period_end limit 1', [[purchase.id, sale.id], date])).rowCount) throw new HttpError(409, '所选合同对应期间已确认结算，不能新增执行')
        const purchaseRevision = purchase.revisions.at(-1)!
        const saleRevision = sale.revisions.at(-1)!
        const quantity = dec(input.quantity, '执行数量', true, 3)
        if (!(await client.query('select 1 from contract_links where purchase_contract_id=$1 and sale_contract_id=$2 for key share', [purchase.id, sale.id])).rowCount) throw new HttpError(409, '请先在合同台账确认所选采购合同和销售合同的背靠背关系')
        const dealExecutions = await loadExecutions(client, { ...actor, role: 'admin' }, deal.id)
        const purchaseConsumed = sumDecimals(dealExecutions.filter(row => row.purchaseContractId === purchase.id).map(row => DecimalValue.parse(row.quantity)))
        const saleConsumed = sumDecimals(dealExecutions.filter(row => row.saleContractId === sale.id).map(row => DecimalValue.parse(row.quantity)))
        if (purchaseConsumed.add(quantity).isGreaterThan(DecimalValue.parse(purchase.quantity))) throw new HttpError(409, '执行数量超过采购合同的剩余数量')
        if (saleConsumed.add(quantity).isGreaterThan(DecimalValue.parse(sale.quantity))) throw new HttpError(409, '执行数量超过销售合同的剩余数量')
        const directCosts = [...purchaseRevision.directCosts, ...saleRevision.directCosts]
        const id = randomUUID()
        const candidate = { id, quantity: quantity.toString(3), purchaseContractRevisionId: purchaseRevision.id, saleContractRevisionId: saleRevision.id }
        const purchaseReallocates = purchaseRevision.pricingMode === 'total_amount' || purchaseRevision.directCosts.some(cost => DecimalValue.parse(cost.amount).isGreaterThan(DecimalValue.parse('0')))
        const saleReallocates = saleRevision.pricingMode === 'total_amount' || saleRevision.directCosts.some(cost => DecimalValue.parse(cost.amount).isGreaterThan(DecimalValue.parse('0')))
        const affectedExecutionIds = dealExecutions.filter(row => (purchaseReallocates && row.purchaseContractRevisionId === purchaseRevision.id) || (saleReallocates && row.saleContractRevisionId === saleRevision.id)).map(row => row.id)
        if (affectedExecutionIds.length && (await client.query('select 1 from settlement_lines where execution_id=any($1::text[]) limit 1', [affectedExecutionIds])).rowCount) throw new HttpError(409, '所选合同已有已确认结算的订单，不能新增会重分摊历史金额的订单')
        const revision = (revisionId: string) => contracts.flatMap(contract => contract.revisions).find(row => row.id === revisionId)!
        const revisionExecutions = (direction: 'purchase' | 'sale', revisionId: string) => [
          ...dealExecutions.filter(row => direction === 'purchase' ? row.purchaseContractRevisionId === revisionId : row.saleContractRevisionId === revisionId),
          ...((direction === 'purchase' ? candidate.purchaseContractRevisionId : candidate.saleContractRevisionId) === revisionId ? [candidate] : []),
        ]
        const purchaseExecutions = revisionExecutions('purchase', purchaseRevision.id)
        const saleExecutions = revisionExecutions('sale', saleRevision.id)
        const purchaseAmounts = totalPriceAllocations(purchaseRevision, purchaseExecutions)
        const saleAmounts = totalPriceAllocations(saleRevision, saleExecutions)
        const purchaseDirect = directCostAllocations(purchaseRevision, purchaseExecutions)
        const saleDirect = directCostAllocations(saleRevision, saleExecutions)
        const allocatedDirectCostAmount = DecimalValue.parse(purchaseDirect.get(id) ?? '0').add(DecimalValue.parse(saleDirect.get(id) ?? '0')).toString(2)
        try {
          await client.query('insert into executions(id,deal_id,purchase_contract_id,sale_contract_id,purchase_contract_revision_id,sale_contract_revision_id,execution_date,quantity,reference,created_by_auth_user_id,idempotency_key) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [id, deal.id, purchase.id, sale.id, purchaseRevision.id, saleRevision.id, date, quantity.toString(3), input.reference?.trim() || '', actor.authUserId, key])
        } catch (error) {
          if ((error as { code?: string }).code === '23505') throw new HttpError(409, 'Idempotency-Key 已被占用')
          throw error
        }
        await insertSnapshot(
          client,
          businessProfitSnapshot({
            executionId: id,
            dealId: deal.id,
            termsVersion: null,
            taxBasis: sale.taxBasis,
            quantity: quantity.toString(3),
            committedQuantity: sale.quantity,
            purchaseUnitPrice,
            saleUnitPrice,
            purchaseCostAmount: purchaseAmounts?.get(id),
            revenueAmount: saleAmounts?.get(id),
            purchasePriceBasis: purchase.priceBasis,
            salePriceBasis: sale.priceBasis,
            directCosts,
            allocatedDirectCostAmount
          })
        )
        const affected = dealExecutions.filter(row => row.purchaseContractRevisionId === purchaseRevision.id || row.saleContractRevisionId === saleRevision.id)
        for (const row of affected) {
          const previousPurchase = revision(row.purchaseContractRevisionId!)
          const previousSale = revision(row.saleContractRevisionId!)
          const previousPurchaseExecutions = revisionExecutions('purchase', previousPurchase.id)
          const previousSaleExecutions = revisionExecutions('sale', previousSale.id)
          const nextPurchaseCost = totalPriceAllocations(previousPurchase, previousPurchaseExecutions)?.get(row.id)
          const nextRevenue = totalPriceAllocations(previousSale, previousSaleExecutions)?.get(row.id)
          const nextDirectCost = DecimalValue.parse(directCostAllocations(previousPurchase, previousPurchaseExecutions).get(row.id) ?? '0').add(DecimalValue.parse(directCostAllocations(previousSale, previousSaleExecutions).get(row.id) ?? '0')).toString(2)
          if (row.profitSnapshot.allocatedDirectCostAmount !== nextDirectCost || (nextPurchaseCost !== undefined && row.profitSnapshot.purchaseCostAmount !== nextPurchaseCost) || (nextRevenue !== undefined && row.profitSnapshot.revenueAmount !== nextRevenue)) {
            await this.refreshSnapshot(client, row.id, actor, { allocatedDirectCostAmount: nextDirectCost, purchaseCostAmount: nextPurchaseCost, revenueAmount: nextRevenue })
          }
        }
        await recordIdempotency(client, 'execution', key, actor, fingerprint, id)
        await audit(client, actor, 'execution.posted', 'execution', id)
        return (await loadExecutions(client, actor)).find(row => row.id === id)!
      }
      if (!deal.committed_quantity || !deal.execution_start_date || !deal.execution_end_date || deal.current_terms_version === 0) throw new HttpError(409, '请先在业务下完整建立采购合同和销售合同')
      const date = validDate(input.executionDate, '执行日期')
      if (date < deal.execution_start_date || date > deal.execution_end_date) throw new HttpError(400, '执行日期不在业务执行区间')
      if ((await client.query('select 1 from settlement_periods where deal_id=$1 and current_revision>0 limit 1', [deal.id])).rowCount) throw new HttpError(409, '已确认过结算的业务不能新增执行')
      const quantity = dec(input.quantity, '执行数量', true, 3)
      const consumed = DecimalValue.parse((await client.query<{ total: string }>('select coalesce(sum(quantity),0)::text total from executions where deal_id=$1', [deal.id])).rows[0]!.total)
      if (consumed.add(quantity).isGreaterThan(DecimalValue.parse(deal.committed_quantity))) throw new HttpError(409, '执行数量超过业务剩余数量')
      const terms = (await loadDeals(client, { ...actor, role: 'admin' }, deal.id))[0]!.terms.find(term => term.version === deal.current_terms_version)!
      const termsId = (await client.query<{ id: string }>('select id from deal_terms_versions where deal_id=$1 and version=$2', [deal.id, deal.current_terms_version])).rows[0]!.id
      const previous = (await loadExecutions(client, { ...actor, role: 'admin' }, deal.id)).filter(row => row.termsVersion === terms.version)
      const directCostTotal = sumDecimals(terms.directCosts.map(cost => DecimalValue.parse(cost.amount)))
      const sameTermsConsumed = sumDecimals(previous.map(row => DecimalValue.parse(row.quantity)))
      const accrued = directCostTotal.multiply(sameTermsConsumed.add(quantity)).divide(DecimalValue.parse(deal.committed_quantity))
      const id = randomUUID()
      const allocations = allocateMoneyByWeights(accrued, [
        ...previous.map(row => ({
          key: row.id,
          weight: DecimalValue.parse(row.quantity)
        })),
        { key: id, weight: quantity }
      ])
      try {
        await client.query('insert into executions(id,deal_id,terms_version_id,execution_date,quantity,reference,created_by_auth_user_id,idempotency_key) values($1,$2,$3,$4,$5,$6,$7,$8)', [id, deal.id, termsId, date, quantity.toString(3), input.reference?.trim() || '', actor.authUserId, key])
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, 'Idempotency-Key 已被占用')
        throw error
      }
      await insertSnapshot(
        client,
        businessProfitSnapshot({
          executionId: id,
          dealId: deal.id,
          termsVersion: terms.version,
          taxBasis: terms.taxBasis,
          quantity: quantity.toString(3),
          committedQuantity: deal.committed_quantity,
          purchaseUnitPrice: terms.purchaseUnitPrice,
          saleUnitPrice: terms.saleUnitPrice,
          purchasePriceBasis: terms.purchasePriceBasis,
          salePriceBasis: terms.salePriceBasis,
          directCosts: terms.directCosts,
          allocatedDirectCostAmount: allocations.get(id)
        })
      )
      for (const row of previous) if (row.profitSnapshot.allocatedDirectCostAmount !== allocations.get(row.id)) await this.refreshSnapshot(client, row.id, actor, { allocatedDirectCostAmount: allocations.get(row.id) })
      await recordIdempotency(client, 'execution', key, actor, fingerprint, id)
      await audit(client, actor, 'execution.posted', 'execution', id)
      return (await loadExecutions(client, actor)).find(row => row.id === id)!
    })
  }
  async listFreight(actor: RicherActor) { return repo_listFreight.call(this, actor) }
  async createFreight(input: CreateFreightInput, actor: RicherActor) { return repo_createFreight.call(this, input, actor) }
  async updateContractQuotaDeductionBasis(contractId: string, basis: QuotaDeductionBasis, actor: RicherActor) {
    return updateContractQuotaDeductionBasis(this.pool, contractId, basis, actor)
  }
  async getFulfillmentOverview(actor: RicherActor, options?: ReadSyncOptions) {
    if (!options?.readonlyPreview) await this.ensureExternalDataSynced({ scope: 'all' })
    return buildFulfillmentOverview(this.pool, actor, (q, a) => this.loadFreight(q, a))
  }
  async syncPactaFulfillments(input: SyncPactaFulfillmentsInput, actor: RicherActor) {
    const hasPacta = await hasPactaTables(this.pool)
    if (!hasPacta) return { createdCount: 0, updatedCount: 0, unchangedCount: 0, pendingQuoteCount: 0, skippedLockedCount: 0, executionIds: [] }
    return withTransaction(this.pool, client => syncPactaFulfillmentsWithClient(client, actor, input, { assumePactaExists: true }))
  }
  async allocateVehicleGroupFreight(input: AllocateVehicleFreightInput, actor: RicherActor) {
    return repo_allocateVehicleGroupFreight.call(this, input, actor)
  }
  async resolveExecutionVariance(executionId: string, input: ResolveVarianceSpecialLossInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) {
    return resolveExecutionVarianceSpecialLoss(this.pool, executionId, input, actor, (c, cid, rid, doc, act) => this.insertContractEvidence(c, cid, rid, doc, act), document)
  }
   async loadFreight(queryable: Queryable, actor: RicherActor, id?: string) { return repo_loadFreight.call(this, queryable, actor, id) }
   async refreshSnapshot(client: PoolClient, executionId: string, actor: RicherActor, overrides: { allocatedDirectCostAmount?: string; purchaseCostAmount?: string; revenueAmount?: string } = {}) { return repo_refreshSnapshot.call(this, client, executionId, actor, overrides) }

  async listLegalContracts(actor: RicherActor, dealId?: string, options?: ReadSyncOptions) {
    if (options?.readonlyPreview) {
      const [contracts, wm] = await Promise.all([
        repo_listLegalContracts.call(this, actor, dealId),
        this.probeExternalWatermarks('contracts'),
      ])
      if (wm.contracts !== 'absent' && wm.contracts !== this.lastContractWatermark) {
        return this.overlayFolioContractPricesReadonly(contracts)
      }
      return contracts
    }
    await this.ensureExternalDataSynced({ scope: 'contracts' })
    return repo_listLegalContracts.call(this, actor, dealId)
  }

  async listContractLinks(actor: RicherActor, dealId?: string) { return repo_listContractLinks.call(this, actor, dealId) }

  async createContractLink(input: CreateContractLinkInput, actor: RicherActor) { return repo_createContractLink.call(this, input, actor) }

  async deleteContractLink(id: string, actor: RicherActor) { return repo_deleteContractLink.call(this, id, actor) }

  async listOtherCosts(actor: RicherActor, filters: { dealId?: string; contractId?: string; contractLinkId?: string } = {}) { return repo_listOtherCosts.call(this, actor, filters) }

   async lockOtherCostLink(client: PoolClient, contractLinkId: string, actor: RicherActor) { return repo_lockOtherCostLink.call(this, client, contractLinkId, actor) }

  async createOtherCost(contractLinkId: string, input: CreateOtherCostInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) { return repo_createOtherCost.call(this, contractLinkId, input, actor, document) }

  async createContractOtherCost(contractId: string, input: CreateOtherCostInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) { return repo_createContractOtherCost.call(this, contractId, input, actor, document) }

  async reconcileOtherCost(id: string, input: ReconcileOtherCostInput, actor: RicherActor, document: ContractEvidenceDocumentInput) { return repo_reconcileOtherCost.call(this, id, input, actor, document) }

  async assignLegalContractDeal(id: string, dealId: string | null, actor: RicherActor) { return repo_assignLegalContractDeal.call(this, id, dealId, actor) }

  async createLegalContract(input: CreateLegalContractInput, actor: RicherActor) { return repo_createLegalContract.call(this, input, actor) }

  async updateDraftLegalContract(id: string, input: UpdateDraftLegalContractInput, actor: RicherActor) { return repo_updateDraftLegalContract.call(this, id, input, actor) }

  async reviseLegalContract(id: string, input: ReviseLegalContractInput, actor: RicherActor, documentInput?: ContractMainDocumentInput) { return repo_reviseLegalContract.call(this, id, input, actor, documentInput) }

  async createDealOtherCost(dealId: string, input: CreateOtherCostInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) { return repo_createDealOtherCost.call(this, dealId, input, actor, document) }

  async upsertContractLines(contractId: string, lines: ContractLineInput[], actor: RicherActor, options?: { mode?: 'replace' | 'quote_update'; sourceDocument?: ContractEvidenceDocumentInput }) { return repo_upsertContractLines.call(this, contractId, lines, actor, options) }

  async findContractByFileSha256(sha256: string, actor: RicherActor) { return repo_findContractByFileSha256.call(this, sha256, actor) }

  async activateLegalContract(id: string, actor: RicherActor) { return repo_activateLegalContract.call(this, id, actor) }

  async deactivateLegalContract(id: string, actor: RicherActor) { return repo_deactivateLegalContract.call(this, id, actor) }

  async createExecutionBasis(contractId: string, input: ExecutionBasisInput, actor: RicherActor, document: ContractEvidenceDocumentInput) { return repo_createExecutionBasis.call(this, contractId, input, actor, document) }

  async updateExecutionBasis(id: string, input: ExecutionBasisInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) { return repo_updateExecutionBasis.call(this, id, input, actor, document) }

  async createContractLegalEvent(contractId: string, input: CreateContractLegalEventInput, actor: RicherActor, document: ContractEvidenceDocumentInput) { return repo_createContractLegalEvent.call(this, contractId, input, actor, document) }

  async createContractAmountItem(contractId: string, input: CreateContractAmountItemInput, actor: RicherActor, document?: ContractEvidenceDocumentInput) { return repo_createContractAmountItem.call(this, contractId, input, actor, document) }

  async deleteLegalContract(id: string, actor: RicherActor) { return repo_deleteLegalContract.call(this, id, actor) }

  async listPendingDocumentCleanup() { return repo_listPendingDocumentCleanup.call(this) }
  async completeDocumentCleanup(storageKey: string) { return repo_completeDocumentCleanup.call(this, storageKey) }
  async failDocumentCleanup(storageKey: string, message: string) { return repo_failDocumentCleanup.call(this, storageKey, message) }

  async listSettlementPeriods(actor: RicherActor) { return repo_listSettlementPeriods.call(this, actor) }
   async loadSettlementPeriods(queryable: Queryable, actor: RicherActor, id?: string) { return repo_loadSettlementPeriods.call(this, queryable, actor, id) }
  async createSettlementPeriod(input: CreateSettlementPeriodInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (!['receivable', 'payable'].includes(input.direction)) throw new HttpError(400, '结算方向无效')
      const start = validDate(input.periodStart, '期间开始日期')
      const end = validDate(input.periodEnd, '期间结束日期')
      if (start > end) throw new HttpError(400, '期间结束日期不能早于开始日期')

      let deal: TradeDeal | null = null
      if (input.dealId) {
        const lockParams = !isGlobalReader(actor) ? [input.dealId, visibleOwnerAuthUserIds(actor)] : [input.dealId]
        if (!(await client.query(`select td.id from trade_deals td where td.id=$1${visibleSql(actor)} for update`, lockParams)).rowCount) throw new HttpError(404, '业务不存在')
        deal = (await loadDeals(client, actor, input.dealId))[0] ?? null
      }

      const contractQuery = deal
        ? 'select lc.id,lc.deal_id,lc.party_id,lc.direction,lc.document_nature,lc.status,lc.owner_auth_user_id,lc.effective_date,lc.expiry_date,cdh.document_id current_document_id from legal_contracts lc left join contract_document_heads cdh on cdh.contract_id=lc.id where lc.id=$1 and (lc.deal_id=$2 or lc.deal_id is null) for update of lc'
        : 'select lc.id,lc.deal_id,lc.party_id,lc.direction,lc.document_nature,lc.status,lc.owner_auth_user_id,lc.effective_date,lc.expiry_date,cdh.document_id current_document_id from legal_contracts lc left join contract_document_heads cdh on cdh.contract_id=lc.id where lc.id=$1 for update of lc'
      const contractParams = deal ? [input.contractId, deal.id] : [input.contractId]
      const contract = (
        await client.query<{
          id: string
          deal_id: string | null
          party_id: string | null
          direction: 'purchase' | 'sale' | 'other'
          document_nature: string | null
          status: LegalContract['status']
          owner_auth_user_id: string
          effective_date: string | null
          expiry_date: string | null
          current_document_id: string | null
        }>(contractQuery, contractParams)
      ).rows[0]
      if (!contract || !contract.party_id || (input.direction === 'receivable' ? contract.direction !== 'sale' : contract.direction !== 'purchase')) throw new HttpError(400, '所选合同与业务或对账方向不匹配')
      if (!isGlobalReader(actor) && !deal && !visibleOwnerAuthUserIds(actor).includes(contract.owner_auth_user_id)) {
        throw new HttpError(404, '合同不存在')
      }
      if (contract.document_nature === 'framework') {
        throw new HttpError(400, '框架合同不可直接创建出货对账单，请选择具体执行子单或按交易对手汇总对账')
      }
      if (deal && input.direction === 'receivable' && !deal.customerGroupId) throw new HttpError(409, '历史业务必须先补绑客户集团，才能创建应收结算')
      if (deal && input.direction === 'receivable' && deal.customerGroupId && !(await client.query('select 1 from parties where id=$1 and customer_group_id=$2', [contract.party_id, deal.customerGroupId])).rowCount) throw new HttpError(400, '销售合同往来单位必须属于业务客户集团')
      if (contract.status !== 'effective' || !contract.current_document_id) throw new HttpError(409, '只能为已生效且主件齐备的合同创建对账周期')
      if ((contract?.effective_date && start < contract.effective_date) || (contract?.expiry_date && end > contract.expiry_date)) throw new HttpError(400, '对账期间必须位于所选合同有效期内')
      const resolvedDealId = deal?.id ?? contract.deal_id ?? null
      const hasLegacyExecutions = deal && deal.currentTermsVersion > 0 && (await client.query('select 1 from executions where deal_id=$1 and purchase_contract_id is null and sale_contract_id is null and execution_date between $2 and $3 limit 1', [deal.id, start, end])).rowCount
      if (hasLegacyExecutions && deal && (await client.query('select 1 from settlement_periods where deal_id=$1 and direction=$2 and legal_contract_id is distinct from $3 and period_start<=$4 and period_end>=$5 limit 1', [deal.id, input.direction, contract.id, end, start])).rowCount) throw new HttpError(409, '历史执行未标注合同，同方向重叠期间不能分配给多份合同')
      if ((await client.query('select 1 from settlement_periods where legal_contract_id=$1 and direction=$2 and period_start<=$3 and period_end>=$4 limit 1', [contract.id, input.direction, end, start])).rowCount) throw new HttpError(409, '同一合同同方向的对账期间不能重叠')
      const id = randomUUID()
      try {
        await client.query('insert into settlement_periods(id,deal_id,legal_contract_id,party_id,direction,period_start,period_end) values($1,$2,$3,$4,$5,$6,$7)', [id, resolvedDealId, contract.id, contract.party_id, input.direction, start, end])
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '同一合同同方向的对账期间不能重叠')
        throw error
      }
      await audit(client, actor, 'settlement_period.created', 'settlement_period', id)
      return (await this.loadSettlementPeriods(client, actor, id))[0]!
    })
  }
  async markSettlementUnderReview(periodId: string, actor: RicherActor) { return repo_markSettlementUnderReview.call(this, periodId, actor) }
  async confirmSettlement(periodId: string, input: ConfirmSettlementInput, actor: RicherActor) { return repo_confirmSettlement.call(this, periodId, input, actor) }
  async reopenSettlement(periodId: string, reason: string, actor: RicherActor) { return repo_reopenSettlement.call(this, periodId, reason, actor) }
  async addAdjustment(periodId: string, input: { executionId: string; amount: string; reason: string }, actor: RicherActor) { return repo_addAdjustment.call(this, periodId, input, actor) }

  async insertDocument(input: InsertDocumentInput, actor: RicherActor) { return repo_insertDocument.call(this, input, actor) }
   async assertDocumentTargetWith(queryable: Queryable, linkedType: RicherDocument['linkedType'], linkedId: string, actor: RicherActor) { return repo_assertDocumentTargetWith.call(this, queryable, linkedType, linkedId, actor) }
  async assertDocumentTarget(linkedType: RicherDocument['linkedType'], linkedId: string, actor: RicherActor) { return repo_assertDocumentTarget.call(this, linkedType, linkedId, actor) }
   async loadDocuments(actor: RicherActor, id?: string) { return repo_loadDocuments.call(this, actor, id) }
  async listDocuments(actor: RicherActor) { return repo_listDocuments.call(this, actor) }
  async getDocument(id: string, actor: RicherActor) { return repo_getDocument.call(this, id, actor) }

   async loadVerifiedProfitDeclarations(queryable: Queryable, actor: RicherActor, filters: { dealId?: string; month?: string; currency?: Currency } = {}) { return repo_loadVerifiedProfitDeclarations.call(this, queryable, actor, filters) }

  async listVerifiedProfitDeclarations(actor: RicherActor, filters: { dealId?: string; month?: string; currency?: Currency } = {}) { return repo_listVerifiedProfitDeclarations.call(this, actor, filters) }

   async contributionSourceData(actor: RicherActor): Promise<ContributionSourceData> { return repo_contributionSourceData.call(this, actor) }

  async createVerifiedProfitDeclaration(dealId: string, input: CreateVerifiedProfitDeclarationInput, actor: RicherActor) { return repo_createVerifiedProfitDeclaration.call(this, dealId, input, actor) }

  async verifiedProfitReview(dealId: string, filters: { month: string; currency: Currency }, actor: RicherActor): Promise<VerifiedProfitReview> {
    return runWithRicherRequestSyncContext(() => repo_verifiedProfitReview.call(this, dealId, filters, actor))
  }

  async contributionReport(actor: RicherActor, filters: ContributionFilters, options?: ReadSyncOptions): Promise<ContributionReport> {
    return runWithRicherRequestSyncContext(async () => {
      if (!options?.readonlyPreview) await this.ensureExternalDataSynced({ scope: 'all' })
      return repo_contributionReport.call(this, actor, filters)
    })
  }

  async reportingSummary(actor: RicherActor, filters: ReportingFilters = {}, options?: ReadSyncOptions): Promise<ReportingSummary> {
    return runWithRicherRequestSyncContext(async () => {
    if (!options?.readonlyPreview) await this.ensureExternalDataSynced({ scope: 'all' })
    const { customerGroupId, businessPortfolioId, dealId, customerPartyId, productId, tradeType, month } = normalizedReportingFilters(filters)
    const allContracts = await loadContracts(this.pool, actor)
    const dealsMatchingProduct = productId
      ? new Set(allContracts.filter(c => (c.productIds ?? []).includes(productId) || (c.lines ?? []).some(l => l.productId === productId)).map(c => c.dealId))
      : null
    const deals = (await loadDeals(this.pool, actor)).filter(deal =>
      (!customerGroupId || deal.customerGroupId === customerGroupId)
      && (!businessPortfolioId || deal.businessPortfolioId === businessPortfolioId)
      && (!dealId || deal.id === dealId)
      && (!customerPartyId || deal.customerPartyId === customerPartyId)
      && (!productId || deal.productId === productId || Boolean(dealsMatchingProduct?.has(deal.id)))
      && (!tradeType || (tradeType === '__unclassified__' ? !deal.tradeType?.trim() : deal.tradeType?.trim() === tradeType)),
    )
    const dealIds = new Set(deals.map(deal => deal.id))
    const dealsById = new Map(deals.map(deal => [deal.id, deal]))
    const [parties, products] = await Promise.all([
      this.listParties(actor, options),
      this.listProducts(actor, options),
    ])
    const partyById = new Map(parties.map(party => [party.id, party]))
    const contracts = allContracts
    const contractsById = new Map(contracts.map(contract => [contract.id, contract]))
    const visibleContracts = filterContractsForReporting(contracts, dealsById, { customerGroupId, businessPortfolioId, dealId, customerPartyId, productId, tradeType }, partyById)
    const visibleContractIds = new Set(visibleContracts.map(contract => contract.id))
    const allVisibleExecutions = (await loadExecutions(this.pool, actor)).filter(execution => {
      if (execution.dealId) return dealIds.has(execution.dealId)
      // Include ungrouped Pacta executions whose purchase or sale contract matches current reporting filters.
      return Boolean(
        (execution.purchaseContractId && visibleContractIds.has(execution.purchaseContractId))
        || (execution.saleContractId && visibleContractIds.has(execution.saleContractId)),
      )
    })
    const executionMonthById = new Map(allVisibleExecutions.map(e => [e.id, e.executionDate.slice(0, 7)]))
    const executionDealIdById = new Map(
      allVisibleExecutions
        .filter((e): e is typeof e & { dealId: string } => Boolean(e.dealId))
        .map(e => [e.id, e.dealId]),
    )
    const executions = month
      ? allVisibleExecutions.filter(execution => execution.executionDate.startsWith(`${month}-`))
      : allVisibleExecutions
    const standaloneAmountItems = await loadStandaloneAmountItems(this.pool, actor)
    const hasDealScopedFilters = Boolean(
      customerGroupId ||
        businessPortfolioId ||
        dealId ||
        customerPartyId ||
        productId ||
        tradeType,
    )
    const standaloneAmountContexts = standaloneAmountItems
      .filter((item) => !month || item.occurredOn.startsWith(`${month}-`))
      .flatMap((item) => {
        const resolvedDealId = item.dealId ?? (item.executionId ? executionDealIdById.get(item.executionId) ?? null : null)
        const deal = resolvedDealId ? dealsById.get(resolvedDealId) ?? null : null
        if (hasDealScopedFilters && !deal) return []
        return [{ item, deal }]
      })
    const amountContexts = [
      ...visibleContracts
        .filter((contract) => Boolean(contract.dealId))
        .flatMap((contract) =>
          (contract.amountItems ?? [])
            .filter((item) => !month || item.occurredOn.startsWith(`${month}-`))
            .map((item) => ({ item, deal: dealsById.get(contract.dealId!)! })),
        ),
      ...standaloneAmountContexts,
    ].filter((ctx) => !isContractAmountReflectedInExecutions(ctx.item, allVisibleExecutions, contractsById))
    const { dealContexts: otherCostContexts, analysisContexts: contractAnalysisOtherCostContexts } = buildReportingOtherCostContexts(
      await loadOtherCosts(this.pool, actor),
      dealsById,
      contractsById,
      visibleContractIds,
      month,
    )
    const settlements = (await this.loadSettlementPeriods(this.pool, actor)).filter(period => (period.dealId ? dealIds.has(period.dealId) : (period.contractId ? visibleContractIds.has(period.contractId) : false)))
    const freightOrders = await this.loadFreight(this.pool, actor)
    const contexts = executions.map(execution => {
      const deal = execution.dealId ? dealsById.get(execution.dealId) ?? null : null
      const cashBaseDates = deriveCashBaseDates(execution, settlements)
      if (execution.pactaSyncKey) {
        const purchaseContract = execution.purchaseContractId ? contractsById.get(execution.purchaseContractId) : undefined
        const saleContract = execution.saleContractId ? contractsById.get(execution.saleContractId) : undefined
        const purchaseLine = execution.purchaseContractLineId ? purchaseContract?.lines?.find(l => l.id === execution.purchaseContractLineId) : undefined
        const saleLine = execution.saleContractLineId ? saleContract?.lines?.find(l => l.id === execution.saleContractLineId) : undefined
        const currency = saleContract?.currency ?? purchaseContract?.currency ?? deal?.currency ?? 'CNY'
        const quantityUnit = execution.quantityUnit ?? saleLine?.quantityUnit ?? purchaseLine?.quantityUnit ?? saleContract?.quantityUnit ?? purchaseContract?.quantityUnit ?? '箱'
        return {
          execution,
          deal,
          currency,
          quantityUnit,
          purchasePaymentDays: purchaseLine?.paymentDays ?? purchaseContract?.paymentDays ?? null,
          salePaymentDays: saleLine?.paymentDays ?? saleContract?.paymentDays ?? null,
          ...cashBaseDates,
        }
      }
      if (execution.purchaseContractRevisionId && execution.saleContractRevisionId) {
        const purchase = contracts.find(contract => contract.id === execution.purchaseContractId)?.revisions.find(revision => revision.id === execution.purchaseContractRevisionId)
        const sale = contracts.find(contract => contract.id === execution.saleContractId)?.revisions.find(revision => revision.id === execution.saleContractRevisionId)
        const currency = sale?.currency ?? purchase?.currency ?? deal?.currency
        const quantityUnit = execution.quantityUnit ?? sale?.quantityUnit ?? purchase?.quantityUnit
        if (!currency || !quantityUnit) throw new HttpError(409, '执行记录缺少冻结的币种或数量单位证据')
        return { execution, deal, currency, quantityUnit, purchasePaymentDays: purchase?.paymentDays ?? null, salePaymentDays: sale?.paymentDays ?? null, ...cashBaseDates }
      }
      const terms = deal?.terms.find(row => row.version === execution.termsVersion)
      if (!deal?.currency || !terms) throw new HttpError(409, '历史执行记录缺少冻结的条款证据')
      return { execution, deal, currency: deal.currency, quantityUnit: '件', purchasePaymentDays: terms.purchasePaymentDays, salePaymentDays: terms.salePaymentDays, ...cashBaseDates }
    })
    const executionIds = new Set(executions.map(execution => execution.id))
    const analyticsOptions = {
      month,
      allDealsById: dealsById,
      executionMonthById,
      executionDealIdById,
      allExecutions: allVisibleExecutions,
      contractsById,
    }
    const otherCostAdj = summarizeReportingOtherCostAdjustments(otherCostContexts, analyticsOptions)
    const currencySet = new Set<Currency>([
      ...contexts.map(context => context.currency),
      ...amountContexts.map(context => context.item.currency),
      ...otherCostAdj.totalContractOnlyByCurrency.keys(),
      ...otherCostAdj.totalCrossMonthDeltaByCurrency.keys(),
    ])
    const currency = currencySet.size > 1 ? 'MIXED' : currencySet.values().next().value ?? 'CNY'
    const mixed = currency === 'MIXED'
    const sum = (selector: (execution: Execution) => string) => sumDecimals(executions.map(execution => DecimalValue.parse(selector(execution)))).toString(2)
    const confirmedAmounts = (direction: SettlementDirection) => settlements.filter(period => period.status === 'confirmed' && period.direction === direction).flatMap(period => (period.revisions.find(revision => revision.revisionNumber === period.currentRevision)?.lines ?? []).filter(line => executionIds.has(line.executionId)).map(line => line.confirmedAmount))
    const estimatedRevenueAmount = mixed ? null : sum(execution => execution.profitSnapshot.revenueAmount)
    const contractAmountSummary = buildContractAmountSummary(amountContexts, currency)
    const baseContributionMarginAmount = mixed ? null : sum(execution => execution.profitSnapshot.contributionMarginAmount)
    const otherCostAmount = mixed
      ? null
      : (otherCostAdj.totalContractOnlyByCurrency.get(currency) ?? DecimalValue.parse('0'))
          .add(otherCostAdj.totalCrossMonthDeltaByCurrency.get(currency) ?? DecimalValue.parse('0'))
          .toString(2)
    const estimatedContributionMarginAmount = mixed ? null : DecimalValue.parse(baseContributionMarginAmount!).add(DecimalValue.parse(contractAmountSummary.contributionMarginImpactAmount ?? '0')).subtract(DecimalValue.parse(otherCostAmount!)).toString(2)
    const estimatedContributionMarginRate = calculateContributionMarginRate(estimatedRevenueAmount, estimatedContributionMarginAmount)
    return {
      scope: !isGlobalReader(actor) ? 'owner' : 'global',
      currency,
      estimatedRevenueAmount,
      estimatedPurchaseCostAmount: mixed ? null : sum(execution => execution.profitSnapshot.purchaseCostAmount),
      estimatedFreightCostAmount: mixed ? null : sum(execution => execution.profitSnapshot.freightCostAmount),
      estimatedDirectCostAmount: mixed ? null : DecimalValue.parse(sum(execution => execution.profitSnapshot.allocatedDirectCostAmount)).add(DecimalValue.parse(otherCostAmount!)).toString(2),
      estimatedContributionMarginAmount,
      estimatedContributionMarginRate,
      estimatedNetReceivablePosition: mixed ? null : sumDecimals(confirmedAmounts('receivable').map(value => DecimalValue.parse(value)).concat(confirmedAmounts('payable').map(value => DecimalValue.parse(value).multiply(DecimalValue.parse('-1')))).concat(DecimalValue.parse(contractAmountSummary.contributionMarginImpactAmount ?? '0')).concat(DecimalValue.parse(otherCostAmount!).multiply(DecimalValue.parse('-1')))).toString(2),
      contractAmountSummary,
      executionCount: executions.length,
      fullCyclePortfolio: buildFullCyclePortfolio(deals, visibleContracts, otherCostContexts),
      contractAnalysis: buildContractAnalysis(deals, visibleContracts, contractAnalysisOtherCostContexts, { month, parties, products, freightOrders }),
      ...buildReportingAnalytics(contexts, amountContexts, otherCostContexts, freightOrders, analyticsOptions),
      generatedAt: new Date().toISOString()
    }
    })
  }
  async rebuildReporting(actor: RicherActor) { return repo_rebuildReporting.call(this, actor) }
  async listCategories() { return repo_listCategories.call(this) }
  async createCategory(value: string, actor: RicherActor) { return repo_createCategory.call(this, value, actor) }
  async updateCategory(id: string, value: string, status: Category['status'], actor: RicherActor) { return repo_updateCategory.call(this, id, value, status, actor) }
  async deleteCategory(id: string, actor: RicherActor) { return repo_deleteCategory.call(this, id, actor) }
  async recordAudit(action: string, targetType: string, targetId: string, actor: RicherActor) { return repo_recordAudit.call(this, action, targetType, targetId, actor) }

  async listAudit() { return repo_listAudit.call(this) }

  async getBootstrapWatermark(): Promise<string> {
    const [portfoliosRes, groupsRes, dealsRes, settlementsRes, externalWm] = await Promise.all([
      this.pool.query<QueryResultRow & { cnt: number | string; max_updated: Date | string | null }>(
        'select count(*)::int as cnt, max(updated_at) as max_updated from business_portfolios',
      ),
      this.pool.query<QueryResultRow & { cnt: number | string; max_updated: Date | string | null }>(
        'select count(*)::int as cnt, max(updated_at) as max_updated from customer_groups',
      ),
      this.pool.query<QueryResultRow & { cnt: number | string; max_updated: Date | string | null }>(
        'select count(*)::int as cnt, max(updated_at) as max_updated from trade_deals',
      ),
      this.pool
        .query<QueryResultRow & { cnt: number | string; max_settled: Date | string | null }>(
          'select count(*)::int as cnt, max(settled_at) as max_settled from payment_reminder_settlements',
        )
        .catch((error) => {
          if (isMissingRelationOrSchemaError(error)) {
            return { rows: [] as Array<QueryResultRow & { cnt: number | string; max_settled: Date | string | null }> }
          }
          throw error
        }),
      this.probeExternalWatermarks('all'),
    ])
    const fmt = (row?: { cnt?: number | string; max_updated?: Date | string | null; max_settled?: Date | string | null }) => {
      if (!row) return '0:'
      const ts = row.max_updated ?? row.max_settled ?? null
      const iso = ts instanceof Date ? ts.toISOString() : ts ? String(ts) : ''
      return `${row.cnt ?? 0}:${iso}`
    }
    return [
      fmt(portfoliosRes.rows[0]),
      fmt(groupsRes.rows[0]),
      fmt(dealsRes.rows[0]),
      fmt(settlementsRes.rows[0]),
      externalWm.master,
      externalWm.contracts,
      externalWm.pacta,
    ].join('|')
  }

  private async filterVisibleReminderKeys(
    queryable: Queryable,
    items: Array<{ reminderKey: string; settledByAuthUserId?: string }>,
    actor: RicherActor,
  ): Promise<Set<string>> {
    if (!items.length) return new Set()
    if (isGlobalReader(actor)) return new Set(items.map((item) => item.reminderKey))

    const ownerIds = visibleOwnerAuthUserIds(actor)
    if (!ownerIds.length) return new Set()
    const ownerIdSet = new Set(ownerIds)

    type ParsedReminderKey =
      | { kind: 'execution'; id: string }
      | { kind: 'contract'; id: string }
      | { kind: 'amount_item'; id: string }
      | { kind: 'other_cost'; id: string }
      | { kind: 'freight_order'; id: string }
      | { kind: 'unknown'; id: string }

    const parseReminderKey = (reminderKey: string): ParsedReminderKey => {
      if (reminderKey.startsWith('exec-pay:')) return { kind: 'execution', id: reminderKey.slice('exec-pay:'.length) }
      if (reminderKey.startsWith('exec-rec:')) return { kind: 'execution', id: reminderKey.slice('exec-rec:'.length) }
      if (reminderKey.startsWith('contract:')) {
        const rest = reminderKey.slice('contract:'.length)
        const colonIdx = rest.indexOf(':')
        return { kind: 'contract', id: colonIdx >= 0 ? rest.slice(0, colonIdx) : rest }
      }
      if (reminderKey.startsWith('amount-item:')) return { kind: 'amount_item', id: reminderKey.slice('amount-item:'.length) }
      if (reminderKey.startsWith('cost:')) return { kind: 'other_cost', id: reminderKey.slice('cost:'.length) }
      if (reminderKey.startsWith('freight:')) return { kind: 'freight_order', id: reminderKey.slice('freight:'.length) }
      return { kind: 'unknown', id: reminderKey }
    }

    const parsed = items.map((item) => ({ item, ref: parseReminderKey(item.reminderKey) }))
    const executionIds = [...new Set(parsed.filter((p) => p.ref.kind === 'execution' && p.ref.id).map((p) => p.ref.id))]
    const contractIds = [...new Set(parsed.filter((p) => p.ref.kind === 'contract' && p.ref.id).map((p) => p.ref.id))]
    const amountItemIds = [...new Set(parsed.filter((p) => p.ref.kind === 'amount_item' && p.ref.id).map((p) => p.ref.id))]
    const otherCostIds = [...new Set(parsed.filter((p) => p.ref.kind === 'other_cost' && p.ref.id).map((p) => p.ref.id))]
    const freightIds = [...new Set(parsed.filter((p) => p.ref.kind === 'freight_order' && p.ref.id).map((p) => p.ref.id))]

    const placeholders = (count: number, startIndex: number) =>
      Array.from({ length: count }, (_, idx) => `$${startIndex + idx}`).join(', ')

    const queryVisibleIds = async (sql: string, params: unknown[]): Promise<Set<string>> => {
      const result = await queryable
        .query<QueryResultRow & { id: string }>(sql, params)
        .catch((error) => {
          if (isMissingRelationOrSchemaError(error)) return { rows: [] as Array<QueryResultRow & { id: string }> }
          throw error
        })
      return new Set(result.rows.map((r) => r.id))
    }

    const [visibleExecutions, visibleContracts, visibleAmountItems, visibleOtherCosts, visibleFreights] = await Promise.all([
      executionIds.length
        ? queryVisibleIds(
            `select e.id
             from executions e
             left join trade_deals td on td.id = e.deal_id
             left join legal_contracts plc on plc.id = e.purchase_contract_id
             left join legal_contracts slc on slc.id = e.sale_contract_id
             where e.id in (${placeholders(executionIds.length, 1)})
               and coalesce(td.owner_auth_user_id, plc.owner_auth_user_id, slc.owner_auth_user_id, e.created_by_auth_user_id) in (${placeholders(ownerIds.length, executionIds.length + 1)})`,
            [...executionIds, ...ownerIds],
          )
        : Promise.resolve(new Set<string>()),
      contractIds.length
        ? queryVisibleIds(
            `select lc.id
             from legal_contracts lc
             left join trade_deals td on td.id = lc.deal_id
             where lc.id in (${placeholders(contractIds.length, 1)})
               and coalesce(td.owner_auth_user_id, lc.owner_auth_user_id) in (${placeholders(ownerIds.length, contractIds.length + 1)})`,
            [...contractIds, ...ownerIds],
          )
        : Promise.resolve(new Set<string>()),
      amountItemIds.length
        ? (async () => {
            const caiCols = await safeCoreTableColumns(queryable, 'public', 'contract_amount_items')
            const dealExpr = caiCols.has('deal_id') ? 'coalesce(cai.deal_id, lc.deal_id)' : 'lc.deal_id'
            const ownerExpr = caiCols.has('created_by_auth_user_id')
              ? 'coalesce(td.owner_auth_user_id, lc.owner_auth_user_id, cai.created_by_auth_user_id)'
              : 'coalesce(td.owner_auth_user_id, lc.owner_auth_user_id)'
            return queryVisibleIds(
              `select cai.id
               from contract_amount_items cai
               left join legal_contracts lc on lc.id = cai.contract_id
               left join trade_deals td on td.id = ${dealExpr}
               where cai.id in (${placeholders(amountItemIds.length, 1)})
                 and ${ownerExpr} in (${placeholders(ownerIds.length, amountItemIds.length + 1)})`,
              [...amountItemIds, ...ownerIds],
            )
          })()
        : Promise.resolve(new Set<string>()),
      otherCostIds.length
        ? (async () => {
            const [hasOrderAllocs, hasCostContracts] = await Promise.all([
              safeCoreTableExists(queryable, 'public', 'other_cost_order_allocations'),
              safeCoreTableExists(queryable, 'public', 'other_cost_contracts'),
            ])
            const costIn = placeholders(otherCostIds.length, 1)
            const ownerIn = placeholders(ownerIds.length, otherCostIds.length + 1)
            const params = [...otherCostIds, ...ownerIds]
            const directVisible = await queryVisibleIds(
              `select oci.id
               from other_cost_items oci
               left join legal_contracts lc_direct on lc_direct.id = oci.contract_id
               left join trade_deals td_contract on td_contract.id = lc_direct.deal_id
               left join contract_links cl on cl.id = oci.contract_link_id
               left join trade_deals td_direct on td_direct.id = oci.deal_id
               left join trade_deals td_link on td_link.id = cl.deal_id
               where oci.id in (${costIn})
                 and coalesce(td_contract.owner_auth_user_id, lc_direct.owner_auth_user_id, td_direct.owner_auth_user_id, td_link.owner_auth_user_id) in (${ownerIn})`,
              params,
            )
            if (hasOrderAllocs) {
              const allocVisible = await queryVisibleIds(
                `select distinct oca.cost_item_id as id
                 from other_cost_order_allocations oca
                 left join executions ex_a on ex_a.id = oca.legacy_execution_id
                 left join trade_deals td_a on td_a.id = ex_a.deal_id
                 left join legal_contracts lc_as on lc_as.id = ex_a.sale_contract_id
                 left join legal_contracts lc_ap on lc_ap.id = ex_a.purchase_contract_id
                 where oca.cost_item_id in (${costIn})
                   and coalesce(td_a.owner_auth_user_id, lc_as.owner_auth_user_id, lc_ap.owner_auth_user_id) in (${ownerIn})`,
                params,
              )
              for (const id of allocVisible) directVisible.add(id)
            }
            if (hasCostContracts) {
              const contractMapVisible = await queryVisibleIds(
                `select distinct occ.cost_item_id as id
                 from other_cost_contracts occ
                 join legal_contracts lc_m on lc_m.id = occ.legal_contract_id
                 left join trade_deals td_m on td_m.id = lc_m.deal_id
                 where occ.cost_item_id in (${costIn})
                   and coalesce(td_m.owner_auth_user_id, lc_m.owner_auth_user_id) in (${ownerIn})`,
                params,
              )
              for (const id of contractMapVisible) directVisible.add(id)
            }
            return directVisible
          })()
        : Promise.resolve(new Set<string>()),
      freightIds.length
        ? queryVisibleIds(
            `select distinct fa.freight_order_id as id
             from freight_allocations fa
             join executions e on e.id = fa.execution_id
             left join trade_deals td on td.id = e.deal_id
             left join legal_contracts plc on plc.id = e.purchase_contract_id
             left join legal_contracts slc on slc.id = e.sale_contract_id
             where fa.freight_order_id in (${placeholders(freightIds.length, 1)})
               and coalesce(td.owner_auth_user_id, plc.owner_auth_user_id, slc.owner_auth_user_id, e.created_by_auth_user_id) in (${placeholders(ownerIds.length, freightIds.length + 1)})`,
            [...freightIds, ...ownerIds],
          )
        : Promise.resolve(new Set<string>()),
    ])

    const visibleKeys = new Set<string>()
    for (const { item, ref } of parsed) {
      const ok =
        ref.kind === 'execution'
          ? visibleExecutions.has(ref.id)
          : ref.kind === 'contract'
            ? visibleContracts.has(ref.id)
            : ref.kind === 'amount_item'
              ? visibleAmountItems.has(ref.id)
              : ref.kind === 'other_cost'
                ? visibleOtherCosts.has(ref.id)
                : ref.kind === 'freight_order'
                  ? visibleFreights.has(ref.id)
                  : Boolean(item.settledByAuthUserId && ownerIdSet.has(item.settledByAuthUserId))
      if (ok) visibleKeys.add(item.reminderKey)
    }
    return visibleKeys
  }

  async listReminderSettlements(actor: RicherActor): Promise<PaymentReminderSettlement[]> {
    const rows = (
      await this.pool
        .query<QueryResultRow & {
          reminder_key: string
          direction: 'payable' | 'receivable'
          settled_at: Date | string
          settled_by_auth_user_id: string
          note: string
        }>('select reminder_key,direction,settled_at,settled_by_auth_user_id,note from payment_reminder_settlements order by settled_at desc')
        .catch((error) => {
          if (isMissingRelationOrSchemaError(error)) {
            return {
              rows: [] as Array<QueryResultRow & {
                reminder_key: string
                direction: 'payable' | 'receivable'
                settled_at: Date | string
                settled_by_auth_user_id: string
                note: string
              }>,
            }
          }
          throw error
        })
    ).rows
    const mapped = rows.map((row) => ({
      reminderKey: row.reminder_key,
      direction: row.direction,
      settledAt: row.settled_at instanceof Date ? row.settled_at.toISOString() : String(row.settled_at),
      settledByAuthUserId: row.settled_by_auth_user_id,
      note: row.note ?? '',
    }))
    if (!mapped.length || isGlobalReader(actor)) return mapped
    const visibleKeys = await this.filterVisibleReminderKeys(this.pool, mapped, actor)
    return mapped.filter((item) => visibleKeys.has(item.reminderKey))
  }

  async settleReminder(input: { reminderKey: string; direction: 'payable' | 'receivable'; note?: string }, actor: RicherActor): Promise<PaymentReminderSettlement> {
    await this.ensureReminderSettlementTable()
    const key = required(input.reminderKey, 'reminderKey', 200)
    if (input.direction !== 'payable' && input.direction !== 'receivable') {
      throw new HttpError(400, 'direction 必须是 payable 或 receivable')
    }
    const note = (input.note ?? '').trim().slice(0, 500)
    return withTransaction(this.pool, async (client) => {
      if (!isGlobalReader(actor)) {
        const visibleKeys = await this.filterVisibleReminderKeys(client, [{ reminderKey: key }], actor)
        if (!visibleKeys.has(key)) {
          throw new HttpError(404, '提醒对应的单据不存在或无权操作')
        }
      }
      const row = (await client.query<QueryResultRow & {
        reminder_key: string
        direction: 'payable' | 'receivable'
        settled_at: Date | string
        settled_by_auth_user_id: string
        note: string
      }>(
        `insert into payment_reminder_settlements (reminder_key, direction, settled_at, settled_by_auth_user_id, note)
         values ($1, $2, now(), $3, $4)
         on conflict (reminder_key) do update set direction = excluded.direction, settled_at = now(), settled_by_auth_user_id = excluded.settled_by_auth_user_id, note = excluded.note
         returning reminder_key, direction, settled_at, settled_by_auth_user_id, note`,
        [key, input.direction, actor.authUserId, note],
      )).rows[0]!
      await audit(client, actor, 'finance_reminder.settled', 'finance_reminder', key)
      return {
        reminderKey: row.reminder_key,
        direction: row.direction,
        settledAt: row.settled_at instanceof Date ? row.settled_at.toISOString() : String(row.settled_at),
        settledByAuthUserId: row.settled_by_auth_user_id,
        note: row.note ?? '',
      }
    })
  }

  async unsettleReminder(reminderKey: string, actor: RicherActor): Promise<void> {
    await this.ensureReminderSettlementTable()
    const key = required(reminderKey, 'reminderKey', 200)
    await withTransaction(this.pool, async (client) => {
      if (!isGlobalReader(actor)) {
        const existing = (
          await client.query<QueryResultRow & { settled_by_auth_user_id: string }>(
            'select settled_by_auth_user_id from payment_reminder_settlements where reminder_key = $1',
            [key],
          )
        ).rows[0]
        const visibleKeys = await this.filterVisibleReminderKeys(
          client,
          [{ reminderKey: key, settledByAuthUserId: existing?.settled_by_auth_user_id }],
          actor,
        )
        if (!visibleKeys.has(key)) {
          throw new HttpError(404, '提醒对应的单据不存在或无权操作')
        }
      }
      await client.query('delete from payment_reminder_settlements where reminder_key = $1', [key])
      await audit(client, actor, 'finance_reminder.unsettled', 'finance_reminder', key)
    })
  }
}