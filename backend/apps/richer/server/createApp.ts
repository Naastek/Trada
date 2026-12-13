import { randomUUID } from 'node:crypto'
import express from 'express'
import { getTradaApp } from '@trada/shared/appManifest'
import { createInternalPlatformTokenGuard } from '@trada/backend-kit/internalToken'
import {
  folioEntityRoles,
  folioEntitySupplierSubtypes,
  resolveFolioRecordId,
  resolveLocalSourceId,
} from '@trada/core-db/folio-read'
import { listFolioContracts, type FolioContractKind } from '@trada/core-db/folio-master'
import {
  queryCustomerBusinessCosts,
  queryCustomerBusinessCustomers,
  queryCustomerBusinessLineage,
  queryCustomerBusinessLineageOptions,
  queryCustomerBusinessOrders,
  queryCustomerBusinessWorkspace,
  type CustomerBusinessScope,
  type CustomerBusinessStatusFilter,
  type LineageAnchorKind,
} from '@trada/core-db/customer-business'
import { previewNextFolioContractCode } from './folioNextContractCode.js'

import { HttpError } from './httpError.js'
import {
  computeRicherOverridesForEffectiveKeys,
  defaultRicherPermissionKeysForRole,
  hasRicherGlobalScope,
  hasRicherPermission,
  isRicherPermissionKey,
  normalizeRicherPermissionOverrides,
  richerPagePermissionState,
  richerPermissionCatalog,
  richerRolePermissionDefaults,
  type RicherPermissionKey,
} from './permissions.js'
import { effectiveRicherRole, isRicherRole, type RicherProfileStatus } from './profile.js'
import type { ProfileRepository } from './profileRepository.js'
import { attachRicherActor, requireRicherActor, type RicherAuthenticatedRequest, type RicherAuthOptions } from './auth.js'
import { runWithPermissionDebug } from './permissionDebugContext.js'
import type { RicherBusinessRepository } from './businessRepositoryTypes.js'
import { createBusinessRouter } from './businessRoutes.js'
import { buildRicherAllocationMatrix } from './allocationMatrix.js'
import type { DocumentStorage } from './documentStorage.js'
import type { ContractRecognizer } from './contractRecognition.js'
import type { ContractVisionPreparer } from './contractVision.js'
import type { ApiSettingsStore } from './apiSettings.js'
import type { InputDraftRepository } from './inputDraftRepository.js'
import { createDraftRecognitionFileLoader, createInputDraftRouter } from './inputDraftRoutes.js'
import { visibleOwnerAuthUserIds } from './postgresRepositoryHelpers.js'
import { registerRicherContractEditorRoutes } from './registerContractEditorRoutes.js'
import { ArApRepository } from './arApRepository.js'
import { ArApOpeningImportService } from './arApOpeningImport.js'
import { createArApRouter } from './arApRoutes.js'
import { queryRicherTradeLineage, queryRicherTradeLineageGroupPage } from './tradeLineage.js'
import {
  MAX_INVOICE_PDF_PAGES,
  sanitizeInvoiceRecognitionForPacta,
  SettingsBackedInvoiceRecognizer,
  type InvoiceRecognizer,
} from './invoiceRecognition.js'
import { validatedDocument } from './documentStorage.js'
import type { Pool, PoolClient } from 'pg'

const appDefinition = getTradaApp("richer")

export type CreateAppOptions = {
  internalPlatformToken?: string
  folioServiceToken?: string
  folioApiBaseUrl?: string
  folioManagedSourcesPath?: string
  coreDbPool?: Pick<Pool, 'query' | 'connect'>
  folioProjectionPool?: Pick<Pool, 'query' | 'connect'>
  profileRepository?: ProfileRepository
  businessRepository?: RicherBusinessRepository
  documentStorage?: DocumentStorage
  storageDir?: string
  folioStorageDir?: string
  contractRecognizer?: ContractRecognizer
  invoiceRecognizer?: InvoiceRecognizer
  contractVisionPreparer?: ContractVisionPreparer
  apiSettingsStore?: ApiSettingsStore
  inputDraftRepository?: InputDraftRepository
  arApRepository?: ArApRepository
  createBusinessRepositoryForTransaction?: (client: PoolClient) => RicherBusinessRepository
  auth?: RicherAuthOptions
}

function requiredString(value: unknown, fieldName: string) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new HttpError(400, `${fieldName} 不能为空`)
  }
  return value.trim()
}

function booleanValue(value: unknown) {
  return value === true || value === 'true'
}

function profileStatus(value: unknown): RicherProfileStatus {
  if (value === 'active' || value === 'inactive') return value
  throw new HttpError(400, 'status 必须是 active 或 inactive')
}

function actorFromBody(body: Record<string, unknown>) {
  return {
    authUserId: requiredString(body.actorAuthUserId, 'actorAuthUserId'),
    displayName: typeof body.actorDisplayName === 'string' ? body.actorDisplayName.trim() : undefined,
  }
}

function permissionKeys(value: unknown, fieldName: string): RicherPermissionKey[] {
  if (!Array.isArray(value) || value.some((item) => !isRicherPermissionKey(item))) {
    throw new HttpError(400, `${fieldName} 包含无效的 Richer 权限`)
  }
  return [...new Set(value)]
}

function richerBusinessPermissions(
  profile: NonNullable<Awaited<ReturnType<ProfileRepository['getByAuthUserId']>>>,
  targetIsPlatformAdmin: boolean,
) {
  return {
    profile,
    effectiveRole: effectiveRicherRole(profile, targetIsPlatformAdmin),
    pagePermissions: richerPagePermissionState({
      role: profile.role,
      overrides: profile.permissionOverrides,
      targetIsPlatformAdmin,
    }),
    rolePermissionDefaults: richerRolePermissionDefaults,
    note: '数据范围随角色固定：业务员仅本人业务，财务和管理员为全局范围；审计、权限和 API 密钥只允许管理员。',
  }
}

export function createApp(options: CreateAppOptions = {}) {
  const app = express()
  app.use((request, response, next) => { if (request.headers.cookie?.includes('passauth_readonly_preview=')) response.setHeader('Cache-Control', 'no-store'); next() })
  app.disable('x-powered-by')
  app.use(express.json({ limit: '14mb' }))
  app.get('/api/health', (_request, response) => {
    response.json({ status: 'ok', app: appDefinition.key, runtimeEnabled: appDefinition.runtimeEnabled })
  })

  const corePool = options.coreDbPool ?? options.folioProjectionPool

  if (options.profileRepository && options.businessRepository && options.documentStorage) {
    app.use('/api', async (request: RicherAuthenticatedRequest, _response, next) => {
      try {
        await attachRicherActor(request, options.profileRepository!, options.auth ?? {})
        if (request.permissionDebug) { runWithPermissionDebug(request.permissionDebug, next); return }
        next()
      } catch (error) { next(error) }
    })

    // Read-only preview of next Folio contract code (FC-XXXXXX) without consuming sequence
    app.get('/api/folio-contracts/next-code', async (request: RicherAuthenticatedRequest, response, next) => {
      try {
        const actor = requireRicherActor(request)
        const fallbackCodes = corePool || !options.businessRepository
          ? []
          : (await options.businessRepository.listLegalContracts(actor)).flatMap((c) => [c.folioCode, c.contractNumber])
        const preview = await previewNextFolioContractCode(corePool, fallbackCodes)
        response.json(preview)
      } catch (error) {
        next(error)
      }
    })

    // --- 客户业务全景 (Customer Business Panorama — bounded scoped queries, unified with Pacta) ---
    const resolveRicherPanoramaScope = (actor: ReturnType<typeof requireRicherActor>): CustomerBusinessScope =>
      hasRicherGlobalScope(actor)
        ? { mode: 'all' }
        : { mode: 'owners', visibleOwnerAuthUserIds: visibleOwnerAuthUserIds(actor) }

    const parseRicherPanoramaStatus = (raw: unknown): CustomerBusinessStatusFilter =>
      raw === 'archived' || raw === 'all' ? raw : 'active'

    const parseRicherPanoramaScopeKind = (raw: unknown): 'deal' | 'contract' => {
      if (raw === 'deal' || raw === 'sub_business') return 'deal'
      if (raw === 'contract') return 'contract'
      throw new HttpError(400, 'scopeKind/anchorType 必须是 deal、sub_business 或 contract')
    }

    const parseRicherLineageAnchorKind = (raw: unknown): LineageAnchorKind => {
      if (raw === 'customer') return 'customer'
      if (raw === 'deal' || raw === 'sub_business') return 'deal'
      if (raw === 'contract') return 'contract'
      if (raw === 'batch' || raw === 'order' || raw === 'dispatch_batch') return 'batch'
      throw new HttpError(400, 'anchorKind 必须是 customer、deal、sub_business、contract 或 batch')
    }

    const resolveCanAccessPacta = async (actor: ReturnType<typeof requireRicherActor>): Promise<boolean> => {
      if (actor.isPlatformAdmin) return true
      if (!corePool) return false
      try {
        const res = await corePool.query<{ ok: number }>(
          `SELECT 1 AS ok FROM pacta.user_profiles WHERE auth_user_id = $1 LIMIT 1`,
          [actor.authUserId],
        )
        return res.rows.length > 0
      } catch {
        return false
      }
    }

    app.get('/api/customer-business/customers', async (request: RicherAuthenticatedRequest, response, next) => {
      try {
        const actor = requireRicherActor(request)
        if (request.readonlyPreview) response.setHeader('Cache-Control', 'no-store')
        const query = typeof request.query.q === 'string' ? request.query.q : undefined
        const statusFilter = parseRicherPanoramaStatus(request.query.status)
        if (!corePool) {
          response.json({
            customers: [],
            specialBuckets: {
              stockpilePurchase: {
                key: '__stockpile_purchase__',
                label: '备货与公共采购',
                dealCount: 0,
                contractCount: 0,
                saleContractCount: 0,
                purchaseContractCount: 0,
              },
              pendingAttribution: {
                key: '__pending_attribution__',
                label: '待确认归属',
                dealCount: 0,
                contractCount: 0,
                saleContractCount: 0,
                purchaseContractCount: 0,
              },
            },
            allSummary: {
              totalCustomerCount: 0,
              totalDealCount: 0,
              totalContractCount: 0,
              saleContractCount: 0,
              purchaseContractCount: 0,
            },
            hostCapabilities: { canAccessPacta: actor.isPlatformAdmin },
          })
          return
        }
        const [payload, canAccessPacta] = await Promise.all([
          queryCustomerBusinessCustomers(corePool, resolveRicherPanoramaScope(actor), { query, statusFilter }),
          resolveCanAccessPacta(actor),
        ])
        response.json({
          ...payload,
          hostCapabilities: { canAccessPacta },
        })
      } catch (error) {
        next(error)
      }
    })

    app.get('/api/customer-business/workspace', async (request: RicherAuthenticatedRequest, response, next) => {
      try {
        const actor = requireRicherActor(request)
        if (request.readonlyPreview) response.setHeader('Cache-Control', 'no-store')
        if (!corePool) throw new HttpError(503, '核心数据库暂不可用')
        const customerKey = typeof request.query.customerKey === 'string' ? request.query.customerKey.trim() : ''
        if (!customerKey) throw new HttpError(400, '缺少 customerKey')
        const statusFilter = parseRicherPanoramaStatus(request.query.status)
        const query = typeof request.query.q === 'string' ? request.query.q : undefined
        const productId = typeof request.query.productId === 'string' ? request.query.productId.trim() : undefined
        const payload = await queryCustomerBusinessWorkspace(corePool, resolveRicherPanoramaScope(actor), {
          customerKey,
          statusFilter,
          query,
          productId,
        })
        if (!payload) throw new HttpError(404, '客户业务不存在或无权查看')
        response.json(payload)
      } catch (error) {
        next(error)
      }
    })

    app.get('/api/customer-business/orders', async (request: RicherAuthenticatedRequest, response, next) => {
      try {
        const actor = requireRicherActor(request)
        if (request.readonlyPreview) response.setHeader('Cache-Control', 'no-store')
        if (!corePool) throw new HttpError(503, '核心数据库暂不可用')
        const scopeKind = parseRicherPanoramaScopeKind(request.query.scopeKind ?? request.query.anchorType)
        const scopeId = String(request.query.scopeId ?? request.query.anchorId ?? '').trim()
        if (!scopeId) throw new HttpError(400, '缺少 scopeId/anchorId')
        const customerKey = typeof request.query.customerKey === 'string' ? request.query.customerKey.trim() : undefined
        const payload = await queryCustomerBusinessOrders(corePool, resolveRicherPanoramaScope(actor), {
          scopeKind,
          scopeId,
          customerKey,
        })
        if (!payload) throw new HttpError(404, '订单明细不存在或无权查看')
        response.json(payload)
      } catch (error) {
        next(error)
      }
    })

    app.get('/api/customer-business/costs', async (request: RicherAuthenticatedRequest, response, next) => {
      try {
        const actor = requireRicherActor(request)
        if (request.readonlyPreview) response.setHeader('Cache-Control', 'no-store')
        if (!corePool) throw new HttpError(503, '核心数据库暂不可用')
        const scopeKind = parseRicherPanoramaScopeKind(request.query.scopeKind ?? request.query.anchorType)
        const scopeId = String(request.query.scopeId ?? request.query.anchorId ?? '').trim()
        if (!scopeId) throw new HttpError(400, '缺少 scopeId/anchorId')
        const customerKey = typeof request.query.customerKey === 'string' ? request.query.customerKey.trim() : undefined
        const payload = await queryCustomerBusinessCosts(corePool, resolveRicherPanoramaScope(actor), {
          scopeKind,
          scopeId,
          customerKey,
        })
        if (!payload) throw new HttpError(404, '关联费用不存在或无权查看')
        response.json(payload)
      } catch (error) {
        next(error)
      }
    })

    app.get('/api/customer-business/lineage-options', async (request: RicherAuthenticatedRequest, response, next) => {
      try {
        const actor = requireRicherActor(request)
        if (request.readonlyPreview) response.setHeader('Cache-Control', 'no-store')
        if (!corePool) {
          response.json({
            customers: [],
            deals: [],
            contracts: [],
            batches: [],
            defaultAnchor: null,
          })
          return
        }
        const customerKey = typeof request.query.customerKey === 'string' ? request.query.customerKey.trim() : undefined
        const dealId = typeof request.query.dealId === 'string' ? request.query.dealId.trim() : undefined
        const contractId = typeof request.query.contractId === 'string' ? request.query.contractId.trim() : undefined
        const query = typeof request.query.q === 'string' ? request.query.q : undefined
        const statusFilter = parseRicherPanoramaStatus(request.query.status)
        const payload = await queryCustomerBusinessLineageOptions(corePool, resolveRicherPanoramaScope(actor), {
          customerKey,
          dealId,
          contractId,
          query,
          statusFilter,
        })
        response.json(payload)
      } catch (error) {
        next(error)
      }
    })

    app.get('/api/customer-business/lineage', async (request: RicherAuthenticatedRequest, response, next) => {
      try {
        const actor = requireRicherActor(request)
        if (request.readonlyPreview) response.setHeader('Cache-Control', 'no-store')
        if (!corePool) throw new HttpError(503, '核心数据库暂不可用')
        const anchorKind = parseRicherLineageAnchorKind(
          request.query.anchorKind ?? request.query.scopeKind ?? request.query.anchorType,
        )
        const anchorId = String(request.query.anchorId ?? request.query.scopeId ?? '').trim()
        if (!anchorId) throw new HttpError(400, '缺少 anchorId/scopeId')
        const customerKey = typeof request.query.customerKey === 'string' ? request.query.customerKey.trim() : undefined
        const rawLimit = request.query.batchLimit
        const parsedLimit = rawLimit !== undefined && rawLimit !== '' ? Number(rawLimit) : undefined
        const batchLimit = parsedLimit !== undefined && Number.isFinite(parsedLimit) ? parsedLimit : undefined
        const rawStatus = typeof request.query.status === 'string' ? request.query.status.trim() : ''
        const statusFilter = rawStatus ? parseRicherPanoramaStatus(rawStatus) : undefined
        const payload = await queryCustomerBusinessLineage(corePool, resolveRicherPanoramaScope(actor), {
          anchorKind,
          anchorId,
          customerKey,
          batchLimit,
          statusFilter,
        })
        if (!payload) throw new HttpError(404, '上下游链路不存在或无权查看')
        response.json(payload)
      } catch (error) {
        next(error)
      }
    })

    // Direct Core PG query for Folio contracts (used by Richer "选用 Folio 已有合同")
    app.get('/api/folio-contracts', async (request: RicherAuthenticatedRequest, response, next) => {
      try {
        const actor = requireRicherActor(request)
        if (!hasRicherPermission(actor, 'contracts.manage')) {
          throw new HttpError(403, '没有 Richer 合同维护权限')
        }
        if (!corePool) {
          response.json({ contracts: [] })
          return
        }
        const direction = typeof request.query.direction === 'string' ? request.query.direction : undefined
        const contractKinds: FolioContractKind[] | undefined =
          direction === 'purchase'
            ? ['purchase', 'tripartite']
            : direction === 'sale'
              ? ['sale', 'tripartite']
              : undefined
        const query = typeof request.query.q === 'string' ? request.query.q : undefined
        const hasFolioContracts = await corePool.query('select 1 from folio.contracts limit 0').then(() => true, () => false)
        if (!hasFolioContracts) {
          response.json({ contracts: [] })
          return
        }
        const allContracts = await listFolioContracts(corePool, { status: 'active', contractKinds, query })

        // Exclude Folio contracts already bound 1:1 to a Richer legal_contract
        const hasLegalContracts = await corePool.query('select 1 from legal_contracts limit 0').then(() => true, () => false)
        const boundIds = new Set<string>()
        if (hasLegalContracts) {
          const boundRows = await corePool.query<{ folio_contract_id: string }>(
            'select distinct folio_contract_id from legal_contracts where folio_contract_id is not null',
          )
          for (const row of boundRows.rows) boundIds.add(row.folio_contract_id)
        }

        let visibleContracts = allContracts.filter((contract) => !boundIds.has(contract.id))

        // Enforce own + subordinateAuthUserIds visibility isolation when actor lacks global scope
        if (!hasRicherGlobalScope(actor)) {
          const ownerIds = visibleOwnerAuthUserIds(actor)
          const visibleCreatedIds = new Set<string>()
          const hasChanges = await corePool.query('select 1 from folio.record_changes limit 0').then(() => true, () => false)
          if (hasChanges) {
            const createdRows = await corePool.query<{ record_id: string }>(
              `select distinct record_id from folio.record_changes
               where kind = 'contracts' and action = 'created' and actor_auth_user_id = any($1::text[])`,
              [ownerIds],
            )
            for (const row of createdRows.rows) visibleCreatedIds.add(row.record_id)
          }

          const visibleFolioGroupIds = new Set<string>()
          const hasDeals = await corePool.query('select 1 from trade_deals limit 0').then(() => true, () => false)
          if (hasDeals) {
            const dealGroupRows = await corePool.query<{ customer_group_id: string }>(
              `select distinct customer_group_id from trade_deals
               where owner_auth_user_id = any($1::text[]) and customer_group_id is not null`,
              [ownerIds],
            )
            for (const row of dealGroupRows.rows) {
              visibleFolioGroupIds.add(row.customer_group_id)
              const resolved = await resolveFolioRecordId(corePool, 'customer_groups', row.customer_group_id)
              if (resolved) visibleFolioGroupIds.add(resolved)
            }
          }

          visibleContracts = visibleContracts.filter(
            (contract) =>
              visibleCreatedIds.has(contract.id) ||
              (contract.customerGroupId !== null && visibleFolioGroupIds.has(contract.customerGroupId)),
          )
        }

        // Map Folio record IDs to Richer local IDs via folio_source_bindings / direct match
        const enriched = await Promise.all(
          visibleContracts.map(async (contract) => {
            const localOwnEntityIds = (
              await Promise.all(contract.ownEntityIds.map((id) => resolveLocalSourceId(corePool, 'own_entities', id)))
            ).filter((id): id is string => Boolean(id))
            const localCounterpartyEntityIds = (
              await Promise.all(contract.counterpartyEntityIds.map((id) => resolveLocalSourceId(corePool, 'parties', id)))
            ).filter((id): id is string => Boolean(id))
            const localProductIds = (
              await Promise.all(contract.productIds.map((id) => resolveLocalSourceId(corePool, 'products', id)))
            ).filter((id): id is string => Boolean(id))
            return {
              ...contract,
              localOwnEntityIds,
              localCounterpartyEntityIds,
              localProductIds,
            }
          }),
        )

        response.json({ contracts: enriched })
      } catch (error) {
        next(error)
      }
    })

    // Direct Core PG intake bridge for embedded FolioCreateModal (natively maps 客户/供应商/物流商 -> customer/supplier/carrier)
    app.post('/api/folio-intake/ensure', async (request: RicherAuthenticatedRequest, response, next) => {
      try {
        const actor = requireRicherActor(request)
        if (request.readonlyPreview) throw new HttpError(403, '只读预览模式不能写入数据')
        const body = (request.body ?? {}) as Record<string, unknown>
        const resource = requiredString(body.resource, 'resource') as 'customer_groups' | 'own_entities' | 'parties' | 'products'
        if (!['customer_groups', 'own_entities', 'parties', 'products'].includes(resource)) {
          throw new HttpError(400, 'resource 无效')
        }
        if (resource === 'customer_groups' && !hasRicherPermission(actor, 'master_data.customer_groups.create')) {
          throw new HttpError(403, '没有新建客户集团权限')
        }
        if (resource === 'parties' && !hasRicherPermission(actor, 'master_data.parties.create')) {
          throw new HttpError(403, '没有新建往来主体权限')
        }
        if (resource === 'products' && !hasRicherPermission(actor, 'master_data.products.create')) {
          throw new HttpError(403, '没有新建产品权限')
        }
        if (resource === 'own_entities' && !hasRicherPermission(actor, 'master_data.manage')) {
          throw new HttpError(403, '只有管理员或财务可以接入我方主体')
        }
        const folioRecordId = requiredString(body.folioRecordId, 'folioRecordId')
        const recordVersion = typeof body.recordVersion === 'number' && Number.isFinite(body.recordVersion) ? body.recordVersion : 1
        if (!corePool) throw new HttpError(503, '核心数据库暂不可用')

        const folioRow = (
          await corePool.query<{ id: string; kind: string; code: string | null; fields: Record<string, unknown>; version: number; availability: string }>(
            'select id, kind, code, fields, version, availability from folio.records where id = $1 limit 1',
            [folioRecordId],
          )
        ).rows[0]
        if (!folioRow) throw new HttpError(404, 'Folio 资料记录不存在')

        const fields = (folioRow.fields ?? {}) as Record<string, unknown>
        const status = fields['资料状态'] === '归档' || folioRow.availability === 'archived' ? 'inactive' : 'active'
        const hasBindingsTable = await corePool.query('select 1 from folio_source_bindings limit 0').then(() => true, () => false)

        const client = await corePool.connect()
        try {
          await client.query('BEGIN')
          let sourceRecordId = await resolveLocalSourceId(client, resource, folioRecordId)

          if (resource === 'customer_groups') {
            const name = typeof fields['集团名称'] === 'string' && fields['集团名称'].trim() ? fields['集团名称'].trim() : folioRow.code ?? folioRecordId
            if (!sourceRecordId) {
              const byName = (await client.query<{ id: string }>('select id from customer_groups where name=$1 limit 1', [name])).rows[0]
              sourceRecordId = byName?.id ?? folioRecordId
              if (!byName) {
                await client.query('insert into customer_groups(id, name, status) values($1, $2, $3) on conflict(id) do update set name=excluded.name, status=excluded.status, updated_at=now()', [sourceRecordId, name, status])
              }
            } else {
              await client.query('update customer_groups set name=$2, status=$3, updated_at=now() where id=$1', [sourceRecordId, name, status])
            }
          } else if (resource === 'own_entities') {
            const name = typeof fields['全名'] === 'string' && fields['全名'].trim() ? fields['全名'].trim() : folioRow.code ?? folioRecordId
            const shortName = typeof fields['简称'] === 'string' && fields['简称'].trim() ? fields['简称'].trim() : null
            const taxId = typeof fields['税号'] === 'string' && fields['税号'].trim() ? fields['税号'].trim() : null
            if (!sourceRecordId) {
              const byName = (await client.query<{ id: string }>('select id from own_entities where name=$1 limit 1', [name])).rows[0]
              sourceRecordId = byName?.id ?? folioRecordId
              if (!byName) {
                await client.query('insert into own_entities(id, name, short_name, tax_id, status) values($1, $2, $3, $4, $5) on conflict(id) do update set name=excluded.name, short_name=excluded.short_name, tax_id=excluded.tax_id, status=excluded.status, updated_at=now()', [sourceRecordId, name, shortName, taxId, status])
              }
            } else {
              await client.query('update own_entities set name=$2, short_name=$3, tax_id=$4, status=$5, updated_at=now() where id=$1', [sourceRecordId, name, shortName, taxId, status])
            }
          } else if (resource === 'parties') {
            const name = typeof fields['全名'] === 'string' && fields['全名'].trim() ? fields['全名'].trim() : folioRow.code ?? folioRecordId
            const taxId = typeof fields['税号'] === 'string' && fields['税号'].trim() ? fields['税号'].trim() : null
            const entityRoles = folioEntityRoles(fields)
            const supplierSubtypes = folioEntitySupplierSubtypes(fields)
            const mappedRoleSet = new Set<'customer' | 'supplier' | 'carrier'>()
            if (entityRoles.includes('客户')) mappedRoleSet.add('customer')
            if (entityRoles.includes('供应商')) {
              if (supplierSubtypes.includes('物流')) mappedRoleSet.add('carrier')
              if (supplierSubtypes.length === 0 || supplierSubtypes.some((s) => s !== '物流')) mappedRoleSet.add('supplier')
            }
            const mappedRoles = [...mappedRoleSet]
            const folioGroupIds = Array.isArray(fields['所属集团']) ? fields['所属集团'].map(String).filter(Boolean) : []
            const localGroupId = folioGroupIds[0] ? await resolveLocalSourceId(client, 'customer_groups', folioGroupIds[0]) : null
            if (!sourceRecordId) {
              const byName = (await client.query<{ id: string }>('select id from parties where name=$1 limit 1', [name])).rows[0]
              sourceRecordId = byName?.id ?? folioRecordId
              if (!byName) {
                await client.query('insert into parties(id, name, tax_id, customer_group_id, status) values($1, $2, $3, $4, $5) on conflict(id) do update set name=excluded.name, tax_id=excluded.tax_id, customer_group_id=coalesce(excluded.customer_group_id, parties.customer_group_id), status=excluded.status, updated_at=now()', [sourceRecordId, name, taxId, mappedRoles.includes('customer') ? localGroupId : null, status])
              }
            } else {
              await client.query('update parties set name=$2, tax_id=$3, customer_group_id=coalesce($4, customer_group_id), status=$5, updated_at=now() where id=$1', [sourceRecordId, name, taxId, mappedRoles.includes('customer') ? localGroupId : null, status])
            }
            for (const role of mappedRoles) {
              const hasRole = (await client.query('select 1 from party_roles where party_id=$1 and role=$2 limit 1', [sourceRecordId, role])).rowCount
              if (!hasRole) {
                await client.query('insert into party_roles(id, party_id, role) values($1, $2, $3)', [randomUUID(), sourceRecordId, role])
              }
            }
          } else if (resource === 'products') {
            const name = (typeof fields['产品全名'] === 'string' && fields['产品全名'].trim())
              || (typeof fields['产品名称'] === 'string' && fields['产品名称'].trim())
              || folioRow.code
              || folioRecordId
            const code = folioRow.code?.trim() || `FP-${folioRecordId.slice(0, 8)}`
            let categoryId = (await client.query<{ id: string }>("select id from categories where status='active' order by created_at asc limit 1")).rows[0]?.id ?? null
            if (!categoryId) {
              categoryId = randomUUID()
              await client.query("insert into categories(id, name, status) values($1, '通用产品', 'active') on conflict(name) do nothing", [categoryId])
              categoryId = (await client.query<{ id: string }>("select id from categories where status='active' order by created_at asc limit 1")).rows[0]!.id
            }
            if (!sourceRecordId) {
              const byCode = (await client.query<{ id: string }>('select id from products where code=$1 limit 1', [code])).rows[0]
              sourceRecordId = byCode?.id ?? folioRecordId
              if (!byCode) {
                await client.query('insert into products(id, code, name, category_id, status) values($1, $2, $3, $4, $5) on conflict(id) do update set name=excluded.name, status=excluded.status, updated_at=now()', [sourceRecordId, code, name, categoryId, status])
              }
            } else {
              await client.query('update products set name=$2, status=$3, updated_at=now() where id=$1', [sourceRecordId, name, status])
            }
          }

          if (hasBindingsTable && sourceRecordId) {
            const existingBinding = (
              await client.query<{ id: string }>(
                `select id from folio_source_bindings
                 where source_table = $1 and (folio_record_id = $2 or source_id = $3)
                 limit 1`,
                [resource, folioRecordId, sourceRecordId],
              )
            ).rows[0]
            const versionsJson = JSON.stringify({ [folioRecordId]: folioRow.version ?? recordVersion })
            if (existingBinding) {
              await client.query(
                `update folio_source_bindings
                 set source_id = $2, folio_record_id = $3, record_versions = $4::jsonb, status = 'active', updated_at = now()
                 where id = $1`,
                [existingBinding.id, sourceRecordId, folioRecordId, versionsJson],
              )
            } else {
              await client.query(
                `insert into folio_source_bindings(id, source_table, source_id, folio_record_id, field_bindings, record_versions, status, updated_at)
                 values($1, $2, $3, $4, '{}'::jsonb, $5::jsonb, 'active', now())`,
                [randomUUID(), resource, sourceRecordId, folioRecordId, versionsJson],
              )
            }
          }

          await client.query('COMMIT')
          response.json({
            app: 'richer',
            resource,
            sourceTable: resource,
            sourceRecordId: sourceRecordId!,
            folioRecordId,
            recordVersion: folioRow.version ?? recordVersion,
            state: 'active' as const,
            businessReady: true,
          })
        } catch (txError) {
          await client.query('ROLLBACK').catch(() => {})
          throw txError
        } finally {
          client.release()
        }
      } catch (error) {
        next(error)
      }
    })

    if (corePool) {
      registerRicherContractEditorRoutes(app, {
        pool: corePool,
        storageDir: options.storageDir,
        folioStorageDir: options.folioStorageDir,
        contractRecognizer: options.contractRecognizer,
        contractVisionPreparer: options.contractVisionPreparer,
        apiSettingsStore: options.apiSettingsStore,
      })

      app.get('/api/allocation-matrix', async (request, response, next) => {
        try {
          const actor = requireRicherActor(request as RicherAuthenticatedRequest)
          const perspective = request.query.perspective === 'sales' ? 'sales' : 'purchase'
          const query = typeof request.query.query === 'string' ? request.query.query : null
          const productId = typeof request.query.productId === 'string' ? request.query.productId : null
          const warehouseId = typeof request.query.warehouseId === 'string' ? request.query.warehouseId : null
          const result = await buildRicherAllocationMatrix(corePool, options.businessRepository!, actor, {
            perspective,
            query,
            productId,
            warehouseId,
            readonlyPreview: (request as RicherAuthenticatedRequest).readonlyPreview,
          })
          response.json(result)
        } catch (error) {
          next(error)
        }
      })

      app.get('/api/lineage', async (request, response, next) => {
        try {
          const actor = requireRicherActor(request as RicherAuthenticatedRequest)
          const anchorType = typeof request.query.anchorType === 'string' ? request.query.anchorType.trim() : ''
          const anchorId = typeof request.query.anchorId === 'string' ? request.query.anchorId.trim() : ''
          const maxNodesRaw = typeof request.query.maxNodes === 'string' ? Number(request.query.maxNodes) : undefined
          const graph = await queryRicherTradeLineage(corePool, actor, {
            anchorType,
            anchorId,
            maxNodes: maxNodesRaw,
          })
          response.json(graph)
        } catch (error) {
          next(error)
        }
      })

      app.get('/api/lineage/group', async (request, response, next) => {
        try {
          const actor = requireRicherActor(request as RicherAuthenticatedRequest)
          const anchorType = typeof request.query.anchorType === 'string' ? request.query.anchorType.trim() : ''
          const anchorId = typeof request.query.anchorId === 'string' ? request.query.anchorId.trim() : ''
          const groupKey = typeof request.query.groupKey === 'string' ? request.query.groupKey.trim() : ''
          const offsetRaw = typeof request.query.offset === 'string' ? Number(request.query.offset) : undefined
          const limitRaw = typeof request.query.limit === 'string' ? Number(request.query.limit) : undefined
          const page = await queryRicherTradeLineageGroupPage(corePool, actor, {
            anchorType,
            anchorId,
            groupKey,
            offset: offsetRaw,
            limit: limitRaw,
          })
          response.json(page)
        } catch (error) {
          next(error)
        }
      })

      const effectiveInvoiceRecognizer =
        options.invoiceRecognizer ??
        (options.apiSettingsStore ? new SettingsBackedInvoiceRecognizer(options.apiSettingsStore) : undefined)
      const arApRepo = options.arApRepository ?? new ArApRepository(corePool)
      const openingImportService = new ArApOpeningImportService(corePool, arApRepo)
      app.use(
        '/api/ar-ap',
        createArApRouter({
          pool: corePool,
          arApRepository: arApRepo,
          openingImportService,
          documentStorage: options.documentStorage,
          storageDir: options.storageDir,
          folioStorageDir: options.folioStorageDir,
          invoiceRecognizer: effectiveInvoiceRecognizer,
          visionPreparer: options.contractVisionPreparer,
        }),
      )
    }

    const loadDraftRecognitionFile = options.inputDraftRepository
      ? createDraftRecognitionFileLoader({
          repository: options.inputDraftRepository,
          businessRepository: options.businessRepository,
          documentStorage: options.documentStorage,
        })
      : undefined
    if (options.inputDraftRepository) {
      app.use('/api', createInputDraftRouter({
        repository: options.inputDraftRepository,
        businessRepository: options.businessRepository,
        documentStorage: options.documentStorage,
        createBusinessRepositoryForTransaction: options.createBusinessRepositoryForTransaction,
        profiles: options.profileRepository,
      }))
    }
    app.use('/api', createBusinessRouter(options.businessRepository, options.documentStorage, options.profileRepository, options.contractRecognizer, options.contractVisionPreparer, options.apiSettingsStore, loadDraftRecognitionFile))
  }

  if (options.profileRepository && options.internalPlatformToken) {
    const repository = options.profileRepository
    const requireInternalToken = createInternalPlatformTokenGuard({
      expectedToken: options.internalPlatformToken,
      createUnauthorizedError: () => new HttpError(401, '内部接口认证失败'),
    })

    app.use('/internal/platform', requireInternalToken)
    app.get('/internal/platform/health', (_request, response) => {
      response.json({ status: 'ok', app: appDefinition.key })
    })
    app.get('/internal/platform/contract-recognition/status', async (_request, response, next) => {
      try {
        const recognizer = options.contractRecognizer
        const isConfigured = recognizer
          ? ('isConfigured' in recognizer && typeof recognizer.isConfigured === 'function'
              ? await (recognizer as { isConfigured: () => Promise<boolean> }).isConfigured()
              : true)
          : false
        const status = options.apiSettingsStore ? await options.apiSettingsStore.getStatus().catch(() => null) : null
        const available = Boolean(isConfigured)
        const visionReady = Boolean(available && options.contractVisionPreparer)
        response.json({
          available,
          visionReady,
          provider: 'qwen',
          model: status?.enabled ? status.model : null,
        })
      } catch (error) {
        next(error)
      }
    })
    app.post('/internal/platform/contract-recognition/recognize', async (request, response, next) => {
      try {
        const recognizer = options.contractRecognizer
        const visionPreparer = options.contractVisionPreparer
        const isConfigured = recognizer
          ? ('isConfigured' in recognizer && typeof recognizer.isConfigured === 'function'
              ? await (recognizer as { isConfigured: () => Promise<boolean> }).isConfigured()
              : true)
          : false
        if (!recognizer || !isConfigured) {
          throw new HttpError(503, '千问合同识别尚未配置')
        }
        if (!visionPreparer) {
          throw new HttpError(503, '合同视觉输入尚未配置')
        }
        const body = (request.body ?? {}) as Record<string, unknown>
        const direction = body.direction === 'sale' ? 'sale' : 'purchase'
        const documentType =
          body.documentType === 'addendum' || body.documentType === 'quotation' || body.documentType === 'order'
            ? body.documentType
            : 'contract'
        const base64 = typeof body.base64 === 'string' ? body.base64.trim() : ''
        const fileName = typeof body.fileName === 'string' ? body.fileName.trim().slice(0, 255) : ''
        const mimeType = body.mimeType
        if (
          !base64 ||
          !fileName ||
          (mimeType !== 'application/pdf' && mimeType !== 'image/png' && mimeType !== 'image/jpeg')
        ) {
          throw new HttpError(400, '请提供有效的 PDF、PNG 或 JPEG 合同文件')
        }
        const data = Buffer.from(base64, 'base64')
        if (data.length === 0 || data.length > 10 * 1024 * 1024) {
          throw new HttpError(413, '合同识别文件不能超过 10 MB')
        }
        const ownEntityCandidates = Array.isArray(body.ownEntityCandidates)
          ? body.ownEntityCandidates
              .filter((c): c is { name: string; taxId?: string | null } => Boolean(c && typeof c === 'object' && typeof (c as { name?: unknown }).name === 'string'))
              .map((c) => ({ name: c.name.trim(), taxId: typeof c.taxId === 'string' ? c.taxId.trim() || null : null }))
              .filter((c) => Boolean(c.name))
          : []
        const visual = await visionPreparer.prepare({ data, mimeType, fileName })
        const recognition = await recognizer.recognize({
          direction,
          documentType,
          documentImages: visual.images,
          ownEntityCandidates,
        })
        response.json({
          recognition: {
            ...recognition,
            input: {
              method: 'qwen_vision' as const,
              pagesProcessed: visual.pagesProcessed,
              pagesTotal: visual.pagesTotal,
            },
          },
        })
      } catch (error) {
        next(error)
      }
    })
    app.get('/internal/platform/invoice-recognition/status', async (_request, response, next) => {
      try {
        const effectiveInvRec =
          options.invoiceRecognizer ??
          (options.apiSettingsStore ? new SettingsBackedInvoiceRecognizer(options.apiSettingsStore) : undefined)
        const isConfigured = effectiveInvRec
          ? (typeof effectiveInvRec.isConfigured === 'function' ? await effectiveInvRec.isConfigured() : true)
          : false
        const status = options.apiSettingsStore ? await options.apiSettingsStore.getStatus().catch(() => null) : null
        response.json({
          available: Boolean(isConfigured && options.contractVisionPreparer),
          provider: 'qwen',
          model: status?.enabled ? status.model : null,
        })
      } catch (error) {
        next(error)
      }
    })
    app.post('/internal/platform/invoice-recognition/preview', async (request, response, next) => {
      try {
        const effectiveInvRec =
          options.invoiceRecognizer ??
          (options.apiSettingsStore ? new SettingsBackedInvoiceRecognizer(options.apiSettingsStore) : undefined)
        const visionPreparer = options.contractVisionPreparer
        if (!effectiveInvRec || !visionPreparer) {
          throw new HttpError(503, '发票 AI 识别服务尚未配置')
        }
        const body = (request.body ?? {}) as Record<string, unknown>
        const base64 = typeof body.base64 === 'string' ? body.base64.trim() : ''
        const mimeType = typeof body.mimeType === 'string' ? body.mimeType.trim() : ''
        const fileName = typeof body.fileName === 'string' && body.fileName.trim() ? body.fileName.trim() : 'invoice'
        const buffer = validatedDocument({ base64, mimeType })
        const visual = await visionPreparer.prepare({
          data: buffer,
          mimeType: mimeType as 'application/pdf' | 'image/png' | 'image/jpeg',
          fileName,
          maxPages: MAX_INVOICE_PDF_PAGES,
        })
        const fullRecognition = await effectiveInvRec.recognize({
          documentImages: visual.images,
        })
        // 1B HARD BOUNDARY: Strip ALL financial fields (amount/tax/price/currency/items) before returning to Pacta!
        const preview = sanitizeInvoiceRecognitionForPacta(fullRecognition)
        response.json({ preview })
      } catch (error) {
        next(error)
      }
    })
    app.get('/internal/platform/permission-catalog', (_request, response) => {
      response.json({
        moduleKey: appDefinition.key,
        catalog: richerPermissionCatalog,
        defaultPermissionKeys: defaultRicherPermissionKeysForRole('sales'),
      })
    })
    app.get('/internal/platform/users/:authUserId/profile', async (request, response) => {
      const authUserId = requiredString(request.params.authUserId, 'authUserId')
      const profile = await repository.getByAuthUserId(authUserId)
      if (!profile) throw new HttpError(404, 'Richer 用户资料不存在')
      const isPlatformAdmin = booleanValue(request.query.targetIsPlatformAdmin)
      response.json(richerBusinessPermissions(profile, isPlatformAdmin))
    })
    app.get('/internal/platform/users/:authUserId/business-permissions', async (request, response) => {
      const authUserId = requiredString(request.params.authUserId, 'authUserId')
      const profile = await repository.getByAuthUserId(authUserId)
      if (!profile) throw new HttpError(404, 'Richer 用户资料不存在')
      response.json(richerBusinessPermissions(profile, booleanValue(request.query.targetIsPlatformAdmin)))
    })
    app.put('/internal/platform/users/:authUserId/profile', async (request, response) => {
      const body = request.body as Record<string, unknown>
      const defaultRole = body.defaultRole ?? 'sales'
      if (!isRicherRole(defaultRole)) throw new HttpError(400, 'defaultRole 无效')
      const profile = await repository.provision({
        authUserId: requiredString(request.params.authUserId, 'authUserId'),
        displayName: requiredString(body.displayName, 'displayName'),
        defaultRole,
        targetIsPlatformAdmin: booleanValue(body.targetIsPlatformAdmin),
        actor: actorFromBody(body),
      })
      response.json(richerBusinessPermissions(profile, booleanValue(body.targetIsPlatformAdmin)))
    })
    app.put('/internal/platform/users/:authUserId/role', async (request, response) => {
      const body = request.body as Record<string, unknown>
      if (booleanValue(body.targetIsPlatformAdmin)) {
        throw new HttpError(409, '平台管理员在 Richer 中始终是管理员')
      }
      if (!isRicherRole(body.role)) throw new HttpError(400, 'role 无效')
      const profile = await repository.updateRole({
        authUserId: requiredString(request.params.authUserId, 'authUserId'),
        role: body.role,
        status: profileStatus(body.status),
        targetIsPlatformAdmin: false,
        actor: actorFromBody(body),
        reason: requiredString(body.reason, 'reason'),
      })
      if (!profile) throw new HttpError(404, 'Richer 用户资料不存在')
      response.json(richerBusinessPermissions(profile, false))
    })
    app.put('/internal/platform/users/:authUserId/permission-overrides', async (request, response) => {
      const body = request.body as Record<string, unknown>
      if (booleanValue(body.targetIsPlatformAdmin)) {
        throw new HttpError(409, '平台管理员在 Richer 中始终拥有完整权限')
      }
      const allow = permissionKeys(body.allow ?? [], 'allow')
      const deny = permissionKeys(body.deny ?? [], 'deny')
      if (allow.some((key) => deny.includes(key))) {
        throw new HttpError(400, '同一 Richer 权限不能同时允许和禁用')
      }
      const profile = await repository.updatePermissions({
        authUserId: requiredString(request.params.authUserId, 'authUserId'),
        overrides: normalizeRicherPermissionOverrides({ allow, deny }),
        targetIsPlatformAdmin: false,
        actor: actorFromBody(body),
        reason: 'PassAuth 账号中心调整 Richer 权限',
      })
      if (!profile) throw new HttpError(404, 'Richer 用户资料不存在')
      response.json(richerBusinessPermissions(profile, false))
    })
    app.put('/internal/platform/users/:authUserId/permissions', async (request, response) => {
      const body = request.body as Record<string, unknown>
      if (booleanValue(body.targetIsPlatformAdmin)) {
        throw new HttpError(409, '平台管理员在 Richer 中始终拥有完整权限')
      }
      const authUserId = requiredString(request.params.authUserId, 'authUserId')
      const existing = await repository.getByAuthUserId(authUserId)
      if (!existing) throw new HttpError(404, 'Richer 用户资料不存在')
      const desiredKeys = permissionKeys(body.permissionKeys, 'permissionKeys')
      const overrides = computeRicherOverridesForEffectiveKeys(existing.role, desiredKeys)
      const profile = await repository.updatePermissions({
        authUserId,
        overrides,
        targetIsPlatformAdmin: false,
        actor: actorFromBody(body),
        reason: 'PassAuth 账号中心设置 Richer 细分权限',
      })
      if (!profile) throw new HttpError(404, 'Richer 用户资料不存在')
      response.json(richerBusinessPermissions(profile, false))
    })
  }

  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    void _next
    if (error instanceof HttpError) {
      response.status(error.status).json({ message: error.message })
      return
    }
    if (typeof error === 'object' && error !== null && 'status' in error && error.status === 413) {
      response.status(413).json({ message: '请求内容超过 Richer 允许的大小' })
      return
    }
    response.status(500).json({ message: 'Richer 内部错误' })
  })
  return app
}
