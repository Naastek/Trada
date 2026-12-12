import { isGlobalReader } from './domain.js'
import { randomUUID } from 'node:crypto'
import { type QueryResultRow } from 'pg'
import { attachFolioContractFile } from '@trada/core-db/folio-master'
import type { ConfirmSettlementInput,InsertDocumentInput } from './businessRepositoryTypes.js'
import { DecimalValue,sumDecimals } from './decimal.js'
import type { Execution,RicherActor,RicherDocument,SettlementPeriod } from './domain.js'
import { HttpError } from './httpError.js'
import type { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'
import { nowIso } from './postgresDealRows.js'
import { audit,dec,idempotencyReplay,loadDeals,loadExecutions,Queryable,recordIdempotency,requestFingerprint,required,visibleOwnerAuthUserIds,visibleSql,withTransaction } from './postgresRepositoryHelpers.js'
import { decimalString } from './validation.js'

export async function repo_listPendingDocumentCleanup(this: PostgresRicherBusinessRepository) { return (await this.pool.query<{ storage_key: string }>('select storage_key from document_cleanup_jobs order by created_at')).rows.map((row) => row.storage_key) }

export async function repo_completeDocumentCleanup(this: PostgresRicherBusinessRepository, storageKey: string) { await this.pool.query('delete from document_cleanup_jobs where storage_key=$1', [storageKey]) }

export async function repo_failDocumentCleanup(this: PostgresRicherBusinessRepository, storageKey: string, message: string) { await this.pool.query('update document_cleanup_jobs set attempts=attempts+1,last_error=$2,updated_at=now() where storage_key=$1', [storageKey, message.slice(0, 500)]) }

export async function repo_listSettlementPeriods(this: PostgresRicherBusinessRepository, actor: RicherActor) {
    return this.loadSettlementPeriods(this.pool, actor)
  }

export async function repo_loadSettlementPeriods(this: PostgresRicherBusinessRepository, queryable: Queryable, actor: RicherActor, id?: string) {
    const params: unknown[] = []
    let where = 'where true'
    if (id) {
      params.push(id)
      where += ` and sp.id=$${params.length}`
    }
    if (!isGlobalReader(actor)) {
      params.push(visibleOwnerAuthUserIds(actor))
      where += ` and coalesce(td.owner_auth_user_id, lc.owner_auth_user_id)=any($${params.length}::text[])`
    }
    const periods = (
      await queryable.query<
        QueryResultRow & {
          id: string
          deal_id: string | null
          legal_contract_id: string | null
          party_id: string
          direction: 'receivable' | 'payable'
          period_start: string
          period_end: string
          status: SettlementPeriod['status']
          current_revision: number
          created_at: Date
          updated_at: Date
        }
      >(`select sp.* from settlement_periods sp left join trade_deals td on td.id=sp.deal_id left join legal_contracts lc on lc.id=sp.legal_contract_id ${where} order by sp.period_start desc`, params)
    ).rows
    if (!periods.length) return []
    const ids = periods.map(row => row.id)
    const revisions = (
      await queryable.query<
        QueryResultRow & {
          id: string
          period_id: string
          revision_number: number
          total_confirmed_amount: string
          confirmed_by_auth_user_id: string
          confirmed_at: Date
        }
      >('select * from settlement_revisions where period_id=any($1::text[]) order by revision_number', [ids])
    ).rows
    const revisionIds = revisions.map(row => row.id)
    const lines = revisionIds.length
      ? (
          await queryable.query<
            QueryResultRow & {
              id: string
              revision_id: string
              execution_id: string
              estimated_amount: string
              confirmed_amount: string
              adjustment_amount: string
            }
          >('select * from settlement_lines where revision_id=any($1::text[]) order by execution_id', [revisionIds])
        ).rows
      : []
    const adjustments = (
      await queryable.query<
        QueryResultRow & {
          id: string
          period_id: string
          execution_id: string
          amount: string
          reason: string
          created_at: Date
        }
      >('select * from adjustments where period_id=any($1::text[]) order by created_at', [ids])
    ).rows
    return periods.map(
      (period): SettlementPeriod => ({
        id: period.id,
        dealId: period.deal_id,
        contractId: period.legal_contract_id,
        partyId: period.party_id,
        direction: period.direction,
        periodStart: period.period_start,
        periodEnd: period.period_end,
        status: period.status,
        currentRevision: period.current_revision,
        createdAt: nowIso(period.created_at),
        updatedAt: nowIso(period.updated_at),
        revisions: revisions
          .filter(revision => revision.period_id === period.id)
          .map(revision => ({
            id: revision.id,
            periodId: period.id,
            revisionNumber: revision.revision_number,
            status: 'confirmed',
            totalConfirmedAmount: revision.total_confirmed_amount,
            confirmedByAuthUserId: revision.confirmed_by_auth_user_id,
            confirmedAt: nowIso(revision.confirmed_at),
            lines: lines
              .filter(line => line.revision_id === revision.id)
              .map(line => ({
                id: line.id,
                revisionId: revision.id,
                executionId: line.execution_id,
                estimatedAmount: line.estimated_amount,
                confirmedAmount: line.confirmed_amount,
                adjustmentAmount: line.adjustment_amount
              }))
          })),
        adjustments: adjustments
          .filter(adjustment => adjustment.period_id === period.id)
          .map(adjustment => ({
            id: adjustment.id,
            executionId: adjustment.execution_id,
            amount: adjustment.amount,
            reason: adjustment.reason,
            createdAt: nowIso(adjustment.created_at)
          }))
      })
    )
  }



export async function repo_markSettlementUnderReview(this: PostgresRicherBusinessRepository, periodId: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const params = !isGlobalReader(actor) ? [periodId, visibleOwnerAuthUserIds(actor)] : [periodId]
      const visClause = !isGlobalReader(actor) ? ' and coalesce(td.owner_auth_user_id, lc.owner_auth_user_id)=any($2::text[])' : ''
      const candidate = (await client.query<{ deal_id: string | null }>(`select sp.deal_id from settlement_periods sp left join trade_deals td on td.id=sp.deal_id left join legal_contracts lc on lc.id=sp.legal_contract_id where sp.id=$1${visClause}`, params)).rows[0]
      if (!candidate) throw new HttpError(404, '结算期间不存在')
      if (candidate.deal_id) await client.query('select id from trade_deals where id=$1 for update', [candidate.deal_id])
      const result = await client.query("update settlement_periods set status='under_review',updated_at=now() where id=$1 and status in ('open','reopened') returning id", [periodId])
      if (!result.rowCount) throw new HttpError(409, '仅待核对或已重开的结算期间可以提交核对')
      await audit(client, actor, 'settlement_period.review_started', 'settlement_period', periodId)
      return (await this.loadSettlementPeriods(client, actor, periodId))[0]!
    })
  }

export async function repo_confirmSettlement(this: PostgresRicherBusinessRepository, periodId: string, input: ConfirmSettlementInput, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      if (input.lines !== undefined && !Array.isArray(input.lines)) throw new HttpError(400, 'lines 必须是数组')
      if (input.lines && new Set(input.lines.map(line => line.executionId)).size !== input.lines.length) throw new HttpError(400, '确认明细不能重复')
      const key = required(input.idempotencyKey, 'Idempotency-Key', 160)
      const fingerprint = requestFingerprint({
        periodId,
        lines: [...(input.lines ?? [])].sort((left, right) => left.executionId.localeCompare(right.executionId))
      })
      const visibilityParams = !isGlobalReader(actor) ? [periodId, visibleOwnerAuthUserIds(actor)] : [periodId]
      const visClause = !isGlobalReader(actor) ? ' and coalesce(td.owner_auth_user_id, lc.owner_auth_user_id)=any($2::text[])' : ''
      const candidate = (await client.query<{ deal_id: string | null }>(`select sp.deal_id from settlement_periods sp left join trade_deals td on td.id=sp.deal_id left join legal_contracts lc on lc.id=sp.legal_contract_id where sp.id=$1${visClause}`, visibilityParams)).rows[0]
      if (!candidate) throw new HttpError(404, '结算期间不存在')
      if (candidate.deal_id) await client.query('select id from trade_deals where id=$1 for update', [candidate.deal_id])
      const period = (
        await client.query<
          QueryResultRow & {
            id: string
            deal_id: string | null
            legal_contract_id: string | null
            direction: 'receivable' | 'payable'
            period_start: string
            period_end: string
            status: string
            current_revision: number
          }
        >('select * from settlement_periods where id=$1 for update', [periodId])
      ).rows[0]!
      const replayId = await idempotencyReplay(client, `settlement:${periodId}`, key, actor, fingerprint)
      if (replayId) return (await this.loadSettlementPeriods(client, actor, periodId))[0]!
      if (period.status !== 'under_review') throw new HttpError(409, '结算期间必须先提交核对再确认')
      const legacyDeal = period.deal_id ? (await loadDeals(client, { ...actor, role: 'admin' }, period.deal_id))[0] : undefined
      // M2M independent reconciliation: when legal_contract_id is present, aggregate all matching executions across ALL deals
      // and exclude `inventory_cost_trace` slices from payable settlements so port stockpile outbound sales never double-bill suppliers!
      const belongs = (row: Execution) => {
        if (row.executionDate < period.period_start || row.executionDate > period.period_end) return false
        if (period.direction === 'payable' && row.purchaseFulfillmentRole === 'inventory_cost_trace') return false
        if (!period.legal_contract_id) {
          return period.deal_id ? row.dealId === period.deal_id : false
        }
        if (!row.purchaseContractId && !row.saleContractId && legacyDeal && legacyDeal.currentTermsVersion > 0 && row.dealId === period.deal_id) {
          return true
        }
        return period.direction === 'receivable'
          ? row.saleContractId === period.legal_contract_id
          : row.purchaseContractId === period.legal_contract_id
      }
      const executionScopeDealId = period.legal_contract_id ? undefined : (period.deal_id ?? undefined)
      const candidateIds = (await loadExecutions(client, { ...actor, role: 'admin' }, executionScopeDealId)).filter(belongs).map(row => row.id)
      if (candidateIds.length) await client.query('select id from executions where id=any($1::text[]) order by id for update', [candidateIds])
      const executions = (await loadExecutions(client, { ...actor, role: 'admin' }, executionScopeDealId)).filter(belongs)
      if (!executions.length) throw new HttpError(409, '结算期间没有可确认的执行记录')
      const legacyIds = executions.filter(row => !row.purchaseContractId && !row.saleContractId).map(row => row.id)
      if (legacyIds.length && (await client.query('select 1 from settlement_lines sl join settlement_revisions sr on sr.id=sl.revision_id where sl.execution_id=any($1::text[]) and sr.period_id<>$2 limit 1', [legacyIds, periodId])).rowCount) throw new HttpError(409, '历史执行已归属其他结算期间，不能重复结算')
      const supplied = new Map((input.lines ?? []).map(line => [line.executionId, dec(line.confirmedAmount, '确认金额', false, 2).toString(2)]))
      if ([...supplied.keys()].some(id => !executions.some(row => row.id === id))) throw new HttpError(400, '确认明细包含期间外执行记录')
      const adjustmentRows = (await client.query<{ execution_id: string; amount: string }>('select execution_id,amount from adjustments where period_id=$1', [periodId])).rows
      const revisionId = randomUUID()
      const lines = executions.map(execution => {
        const estimated = period.direction === 'receivable' ? execution.profitSnapshot.revenueAmount : execution.profitSnapshot.purchaseCostAmount
        const adjustment = sumDecimals(adjustmentRows.filter(row => row.execution_id === execution.id).map(row => DecimalValue.parse(row.amount))).toString(2)
        const confirmed = decimalString(supplied.get(execution.id) ?? DecimalValue.parse(estimated).add(DecimalValue.parse(adjustment)).toString(2), '确认金额', 2, { nonNegative: true })
        return { execution, estimated, adjustment, confirmed }
      })
      const total = decimalString(sumDecimals(lines.map(line => DecimalValue.parse(line.confirmed))).toString(2), '确认合计', 2, { nonNegative: true })
      const revision = period.current_revision + 1
      try {
        await client.query('insert into settlement_revisions(id,period_id,revision_number,total_confirmed_amount,confirmed_by_auth_user_id,idempotency_key) values($1,$2,$3,$4,$5,$6)', [revisionId, periodId, revision, total, actor.authUserId, key])
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new HttpError(409, '结算修订冲突')
        throw error
      }
      for (const line of lines) await client.query('insert into settlement_lines(id,revision_id,execution_id,estimated_amount,confirmed_amount,adjustment_amount) values($1,$2,$3,$4,$5,$6)', [randomUUID(), revisionId, line.execution.id, line.estimated, line.confirmed, line.adjustment])
      await client.query("update settlement_periods set status='confirmed',current_revision=$2,updated_at=now() where id=$1", [periodId, revision])
      await recordIdempotency(client, `settlement:${periodId}`, key, actor, fingerprint, revisionId)
      await audit(client, actor, 'settlement.confirmed', 'settlement_period', periodId)
      return (await this.loadSettlementPeriods(client, actor, periodId))[0]!
    })
  }

export async function repo_reopenSettlement(this: PostgresRicherBusinessRepository, periodId: string, reason: string, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      required(reason, '重开原因', 500)
      const params = !isGlobalReader(actor) ? [periodId, visibleOwnerAuthUserIds(actor)] : [periodId]
      const visClause = !isGlobalReader(actor) ? ' and coalesce(td.owner_auth_user_id, lc.owner_auth_user_id)=any($2::text[])' : ''
      const candidate = (await client.query<{ deal_id: string | null }>(`select sp.deal_id from settlement_periods sp left join trade_deals td on td.id=sp.deal_id left join legal_contracts lc on lc.id=sp.legal_contract_id where sp.id=$1${visClause}`, params)).rows[0]
      if (!candidate) throw new HttpError(404, '结算期间不存在')
      if (candidate.deal_id) await client.query('select id from trade_deals where id=$1 for update', [candidate.deal_id])
      const result = await client.query("update settlement_periods set status='reopened',updated_at=now() where id=$1 and status='confirmed' returning id", [periodId])
      if (!result.rowCount) throw new HttpError(409, '只有已确认期间可以重开')
      await audit(client, actor, 'settlement.reopened', 'settlement_period', periodId)
      return (await this.loadSettlementPeriods(client, actor, periodId))[0]!
    })
  }

export async function repo_addAdjustment(this: PostgresRicherBusinessRepository, periodId: string, input: { executionId: string; amount: string; reason: string }, actor: RicherActor) {
    return withTransaction(this.pool, async client => {
      const params = !isGlobalReader(actor) ? [periodId, visibleOwnerAuthUserIds(actor)] : [periodId]
      const visClause = !isGlobalReader(actor) ? ' and coalesce(td.owner_auth_user_id, lc.owner_auth_user_id)=any($2::text[])' : ''
      const candidate = (await client.query<{ deal_id: string | null }>(`select sp.deal_id from settlement_periods sp left join trade_deals td on td.id=sp.deal_id left join legal_contracts lc on lc.id=sp.legal_contract_id where sp.id=$1${visClause}`, params)).rows[0]
      if (!candidate) throw new HttpError(404, '结算期间不存在')
      if (candidate.deal_id) await client.query('select id from trade_deals where id=$1 for update', [candidate.deal_id])
      const period = (
        await client.query<
          QueryResultRow & {
            deal_id: string | null
            legal_contract_id: string | null
            direction: 'receivable' | 'payable'
            period_start: string
            period_end: string
            status: string
          }
        >('select * from settlement_periods where id=$1 for update', [periodId])
      ).rows[0]!
      if (period.status !== 'reopened') throw new HttpError(409, '只有重开的期间可以增加调整')
      const contractColumn = period.direction === 'receivable' ? 'sale_contract_id' : 'purchase_contract_id'
      const validExec = period.legal_contract_id
        ? (
            await client.query(
              `select 1 from executions
               where id=$1 and execution_date between $2 and $3
                 and (${contractColumn}=$4 or (${contractColumn} is null and deal_id=$5 and exists(select 1 from trade_deals legacy_deal where legacy_deal.id=executions.deal_id and legacy_deal.current_terms_version>0)))
               for update`,
              [input.executionId, period.period_start, period.period_end, period.legal_contract_id, period.deal_id],
            )
          ).rowCount
        : (
            await client.query(
              `select 1 from executions where id=$1 and deal_id=$2 and execution_date between $3 and $4 for update`,
              [input.executionId, period.deal_id, period.period_start, period.period_end],
            )
          ).rowCount
      if (!validExec) throw new HttpError(400, '调整执行记录不属于该期间')
      await client.query('insert into adjustments(id,period_id,execution_id,amount,reason,created_by_auth_user_id) values($1,$2,$3,$4,$5,$6)', [randomUUID(), periodId, input.executionId, dec(input.amount, '调整金额', false, 2).toString(2), required(input.reason, '调整原因', 500), actor.authUserId])
      await audit(client, actor, 'settlement.adjustment_added', 'settlement_period', periodId)
      return (await this.loadSettlementPeriods(client, actor, periodId))[0]!
    })
  }

export async function repo_insertDocument(this: PostgresRicherBusinessRepository, input: InsertDocumentInput, actor: RicherActor) {
    const hasFolioContracts = input.linkedType === 'legal_contract'
      ? await this.pool.query('select 1 from folio.contracts limit 0').then(() => true, () => false)
      : false
    return withTransaction(this.pool, async client => {
      await this.assertDocumentTargetWith(client, input.linkedType, input.linkedId, actor)
      const prior = input.replacesDocumentId
        ? (
            await client.query<
              QueryResultRow & {
                id: string
                root_document_id: string | null
                version: number
                is_current: number
                document_kind: RicherDocument['documentKind']
                linked_type: RicherDocument['linkedType']
                linked_id: string
              }
            >('select d.*,dl.linked_type,dl.linked_id from documents d join document_links dl on dl.document_id=d.id where d.id=$1 for update', [input.replacesDocumentId])
          ).rows[0]
        : undefined
      if (input.replacesDocumentId && (!prior || prior.linked_type !== input.linkedType || prior.linked_id !== input.linkedId || prior.is_current !== 1)) throw new HttpError(409, '被替换的文件版本无效')
      const documentKind = input.documentKind ?? 'supporting'
      if (!['main_contract', 'quotation', 'addendum', 'order', 'supporting', 'reconciliation_statement'].includes(documentKind)) throw new HttpError(400, '资料类型无效')
      if (documentKind === 'main_contract' && input.linkedType !== 'legal_contract') throw new HttpError(400, '合同主件必须关联法律合同')
      if ((documentKind === 'quotation' || documentKind === 'addendum') && input.linkedType !== 'legal_contract') throw new HttpError(400, '报价单或补充协议必须关联法律合同')
      if (documentKind === 'order' && input.linkedType !== 'execution') throw new HttpError(400, '订单文件必须关联订单执行记录')
      if (documentKind === 'reconciliation_statement' && input.linkedType !== 'settlement_period') throw new HttpError(400, '对账单备份必须关联对账周期')
      if (input.linkedType === 'legal_contract' && documentKind === 'main_contract') {
        await client.query('select id from legal_contracts where id=$1 for update', [input.linkedId])
        if (prior) throw new HttpError(409, '合同主件更新必须通过合同修订完成')
        if ((await client.query('select 1 from contract_document_heads where contract_id=$1', [input.linkedId])).rowCount) throw new HttpError(409, '合同已存在当前主件，请通过合同修订更新')
      }
      if (prior && prior.document_kind !== documentKind) throw new HttpError(400, '新版本必须保持相同资料类型')
      const changeReason = input.changeReason?.trim() || ''
      if (prior && !changeReason) throw new HttpError(400, '上传新版本必须填写变更原因')
      if (prior) await client.query('update documents set is_current=0 where id=$1', [prior.id])
      const id = randomUUID()
      const rootDocumentId = prior?.root_document_id ?? id
      const version = prior ? prior.version + 1 : 1
      const contractRevisionId = input.linkedType === 'legal_contract' ? (await client.query<{ id: string }>('select lcr.id from legal_contracts lc join legal_contract_revisions lcr on lcr.contract_id=lc.id and lcr.revision_number=lc.current_revision where lc.id=$1', [input.linkedId])).rows[0]?.id ?? null : null
      await client.query('insert into documents(id,file_name,mime_type,byte_size,sha256,storage_key,owner_auth_user_id,root_document_id,version,is_current,document_kind,change_reason,contract_revision_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10,$11,$12)', [id, required(input.fileName, '文件名', 255), input.mimeType, input.byteSize, input.sha256, input.storageKey, actor.authUserId, rootDocumentId, version, documentKind, changeReason, contractRevisionId])
      await client.query('insert into document_links(id,document_id,linked_type,linked_id) values($1,$2,$3,$4)', [randomUUID(), id, input.linkedType, input.linkedId])
      if (input.linkedType === 'legal_contract' && documentKind === 'main_contract') await client.query('insert into contract_document_heads(contract_id,document_id,updated_at) values($1,$2,now())', [input.linkedId, id])
      if (input.linkedType === 'legal_contract' && hasFolioContracts) {
        const folioContractId = (await client.query<{ folio_contract_id: string | null }>('select folio_contract_id from legal_contracts where id=$1', [input.linkedId])).rows[0]?.folio_contract_id
        if (folioContractId) {
          await attachFolioContractFile(client, folioContractId, {
            fileName: input.fileName,
            mimeType: input.mimeType,
            byteSize: input.byteSize,
            sha256: input.sha256,
            storageKey: input.storageKey,
            ownerAuthUserId: actor.authUserId,
          })
        }
      }
      await audit(client, actor, prior ? 'document.versioned' : 'document.created', 'document', id)
      return {
        fileName: input.fileName,
        mimeType: input.mimeType,
        byteSize: input.byteSize,
        sha256: input.sha256,
        storageKey: input.storageKey,
        linkedType: input.linkedType,
        linkedId: input.linkedId,
        ownerAuthUserId: actor.authUserId,
        contractRevisionId,
        id,
        rootDocumentId,
        version,
        isCurrent: true,
        documentKind,
        changeReason,
        createdAt: new Date().toISOString()
      }
    })
  }

export async function repo_assertDocumentTargetWith(this: PostgresRicherBusinessRepository, queryable: Queryable, linkedType: RicherDocument['linkedType'], linkedId: string, actor: RicherActor) {
    if (linkedType === 'party') {
      if (!(await queryable.query('select 1 from parties where id=$1 for update', [linkedId])).rowCount) throw new HttpError(404, '文件关联对象不存在')
      return
    }
    if (linkedType === 'trade_deal') {
      const params = !isGlobalReader(actor) ? [linkedId, visibleOwnerAuthUserIds(actor)] : [linkedId]
      if (!(await queryable.query(`select 1 from trade_deals td where td.id=$1${visibleSql(actor)} for update`, params)).rowCount) throw new HttpError(404, '文件关联对象不存在')
      return
    }
    const visible = linkedType === 'execution' ? (await loadExecutions(queryable, actor)).filter(row => row.id === linkedId) : linkedType === 'settlement_period' ? await this.loadSettlementPeriods(queryable, actor, linkedId) : (await queryable.query(`select lc.id from legal_contracts lc left join trade_deals td on td.id=lc.deal_id where lc.id=$1${!isGlobalReader(actor) ? ' and coalesce(td.owner_auth_user_id, lc.owner_auth_user_id)=any($2::text[])' : ''} for update of lc`, !isGlobalReader(actor) ? [linkedId, visibleOwnerAuthUserIds(actor)] : [linkedId])).rows
    if (!visible.length) throw new HttpError(404, '文件关联对象不存在')
  }

export async function repo_assertDocumentTarget(this: PostgresRicherBusinessRepository, linkedType: RicherDocument['linkedType'], linkedId: string, actor: RicherActor) {
    await this.assertDocumentTargetWith(this.pool, linkedType, linkedId, actor)
  }

export async function repo_loadDocuments(this: PostgresRicherBusinessRepository, actor: RicherActor, id?: string) {
    const params: unknown[] = []
    let filter = ''
    if (id) {
      params.push(id)
      filter = ` and d.id=$${params.length}`
    }
    if (!isGlobalReader(actor)) {
      params.push(visibleOwnerAuthUserIds(actor))
      filter += ` and (d.owner_auth_user_id=any($${params.length}::text[]) or (dl.linked_type='trade_deal' and exists(select 1 from trade_deals td where td.id=dl.linked_id and td.owner_auth_user_id=any($${params.length}::text[]))) or (dl.linked_type='execution' and exists(select 1 from executions e join trade_deals td on td.id=e.deal_id where e.id=dl.linked_id and td.owner_auth_user_id=any($${params.length}::text[]))) or (dl.linked_type='settlement_period' and exists(select 1 from settlement_periods sp join trade_deals td on td.id=sp.deal_id where sp.id=dl.linked_id and td.owner_auth_user_id=any($${params.length}::text[]))) or (dl.linked_type='legal_contract' and exists(select 1 from legal_contracts lc left join trade_deals td on td.id=lc.deal_id where lc.id=dl.linked_id and coalesce(td.owner_auth_user_id, lc.owner_auth_user_id)=any($${params.length}::text[]))))`
    }
    const rows = (
      await this.pool.query<
        QueryResultRow & {
          id: string
          file_name: string
          mime_type: string
          byte_size: number
          sha256: string
          storage_key: string
          owner_auth_user_id: string
          contract_revision_id: string | null
          root_document_id: string | null
          version: number
          is_current: number
          document_kind: RicherDocument['documentKind']
          change_reason: string
          created_at: Date
          linked_type: RicherDocument['linkedType']
          linked_id: string
          current_contract_document_id: string | null
        }
      >(`select d.*,dl.linked_type,dl.linked_id,cdh.document_id current_contract_document_id from documents d join document_links dl on dl.document_id=d.id left join contract_document_heads cdh on dl.linked_type='legal_contract' and cdh.contract_id=dl.linked_id where true${filter} order by d.created_at desc`, params)
    ).rows
    return rows.map(
      (row): RicherDocument => ({
        id: row.id,
        fileName: row.file_name,
        mimeType: row.mime_type,
        byteSize: row.byte_size,
        sha256: row.sha256,
        storageKey: row.storage_key,
        linkedType: row.linked_type,
        linkedId: row.linked_id,
        ownerAuthUserId: row.owner_auth_user_id,
        contractRevisionId: row.contract_revision_id,
        rootDocumentId: row.root_document_id ?? row.id,
        version: row.version,
        isCurrent: row.linked_type === 'legal_contract' && row.document_kind === 'main_contract' ? row.current_contract_document_id === row.id : row.is_current === 1,
        documentKind: row.document_kind,
        changeReason: row.change_reason,
        createdAt: nowIso(row.created_at)
      })
    )
  }

export async function repo_listDocuments(this: PostgresRicherBusinessRepository, actor: RicherActor) {
    return this.loadDocuments(actor)
  }

export async function repo_getDocument(this: PostgresRicherBusinessRepository, id: string, actor: RicherActor) {
    return (await this.loadDocuments(actor, id))[0] ?? null
  }

