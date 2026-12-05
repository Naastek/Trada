import { createHash, timingSafeEqual } from 'node:crypto'
import express from 'express'
import { hasValidInternalPlatformToken, INTERNAL_PLATFORM_TOKEN_HEADER } from '@trada/backend-kit/internalToken'
import { authenticatePassAuthModuleRequest } from '@trada/backend-kit/passauthRequest'
import { getTradaApp } from '@trada/shared/appManifest'
import {
  AUTO_NUMBER_KINDS,
  FOLIO_CONTRACT_RETENTION_DAYS,
  getFolioContract,
  inspectFolioContractReferences,
  purgeDeletedContractById,
  purgeDeletedContractsBatch,
  redactContractReferenceBlockers,
  restoreFolioContract,
  softDeleteFolioContract,
  type ContractRecognitionClient,
  type DownstreamViewerScope,
} from '@trada/core-db/folio-master'
import {
  folioEntityName,
  folioEntityRoles,
  folioEntitySupplierSubtypes,
  isFolioOwnEntity,
  isFolioRecordActive,
} from '@trada/core-db/folio-read'
import { attachActor, requireActor, requireEditor, type AuthOptions, type AuthenticatedRequest, type FolioActor } from './auth.js'
import { requiredCapabilities } from './capabilityPolicy.js'
import { catalogGroupingFields, isActiveRecordKind, isRecordKind, normalizeFields, unifiedCatalogsWithOptions } from './catalog.js'
import { etagMatchesHeader, sendConditionalJson } from './conditionalJson.js'
import { HttpError } from './httpError.js'
import { contractToFolioRecord, type PostgresFolioRepository } from './postgresRepository.js'
import { registerContractEditorRoutes } from './registerContractEditorRoutes.js'
import { registerSigningAssetRoutes } from './registerSigningAssetRoutes.js'

export interface FolioAccountDirectoryEntry {
  id: string
  displayName: string
  isPlatformAdmin?: boolean
}

const appDefinition = getTradaApp('folio')
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
const ALLOWED_ATTACHMENT_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])

export interface CreateCoreFolioAppOptions extends AuthOptions {
  labelToken?: string
  actorDirectory?: () => Promise<FolioAccountDirectoryEntry[]>
  contractRecognitionClient?: ContractRecognitionClient
}

async function enrichContractCreators<T extends { kind: string; createdByAuthUserId?: string | null; createdByDisplayName?: string | null }>(
  records: T[],
  actorDirectory?: () => Promise<FolioAccountDirectoryEntry[]>,
): Promise<T[]> {
  if (!actorDirectory) return records
  const needsLookup = records.some(
    (r) => r.kind === 'contracts' && !r.createdByDisplayName?.trim() && Boolean(r.createdByAuthUserId?.trim()),
  )
  if (!needsLookup) return records
  try {
    const accounts = await actorDirectory()
    const byId = new Map(accounts.map((a) => [a.id, a.displayName]))
    return records.map((r) => {
      if (r.kind !== 'contracts' || r.createdByDisplayName?.trim() || !r.createdByAuthUserId) return r
      const resolved = byId.get(r.createdByAuthUserId)?.trim()
      return resolved ? { ...r, createdByDisplayName: resolved } : r
    })
  } catch {
    return records
  }
}

function parseVersion(value: unknown, label = '版本号') {
  if (!Number.isInteger(value) || Number(value) < 1) throw new HttpError(400, `${label}无效`)
  return Number(value)
}

function parseKind(value: string) {
  if (!isRecordKind(value)) throw new HttpError(404, '资料类别不存在')
  return value
}

function parseEditableKind(value: string) {
  if (!isActiveRecordKind(value) || value === 'skus') throw new HttpError(404, '资料类别不存在')
  return value
}

function fieldsForCreate(recordKind: ReturnType<typeof parseKind>, value: unknown, supplierSubtypes?: readonly string[]) {
  const raw: Record<string, unknown> | unknown =
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? { ...(value as Record<string, unknown>) }
      : value
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const fields = raw as Record<string, unknown>
    if (fields['资料状态'] == null) fields['资料状态'] = '正常'
  }
  return normalizeFields(recordKind, raw, true, false, { supplierSubtypes })
}

export function createCoreFolioApp(repository: PostgresFolioRepository, options: CreateCoreFolioAppOptions = {}) {
  const app = express()
  app.use((request, response, next) => {
    if (request.headers.cookie?.includes('passauth_readonly_preview=')) response.setHeader('Cache-Control', 'no-store')
    next()
  })
  app.disable('x-powered-by')

  app.get('/api/health', (_request, response) => {
    response.json({ status: 'ok', app: appDefinition.key, runtimeEnabled: appDefinition.runtimeEnabled, storage: 'core-pg' })
  })

  // Narrow Label catalog endpoint reading directly from Core PG
  app.get('/internal/label/catalog', async (request, response, next) => {
    try {
      const provided = request.get('x-folio-service-token')
      const expected = options.labelToken
      const a = Buffer.from(provided ?? '')
      const b = Buffer.from(expected ?? '')
      if (!a.length || !b.length || a.length !== b.length || !timingSafeEqual(a, b)) {
        throw new HttpError(401, 'Folio 服务认证失败')
      }
      const [records, allContacts] = await Promise.all([repository.listRecords(), repository.listContacts()])
      const entities = records
        .filter((r) => r.kind === 'entities' && isFolioRecordActive(r) && Boolean(folioEntityName(r.fields)))
        .map((r) => ({
          id: r.id,
          version: r.version,
          code: r.code,
          name: folioEntityName(r.fields),
          usage: isFolioOwnEntity(r) ? ['我方主体'] : [],
          roles: folioEntityRoles(r.fields),
          supplierSubtypes: folioEntitySupplierSubtypes(r.fields),
        }))
      const available = new Map(entities.map((e) => [e.id, e.version]))
      const contacts = allContacts.flatMap((contact) => {
        const entityVersion = available.get(contact.entityId)
        if (contact.status !== '正常' || entityVersion === undefined) return []
        const base = { version: contact.version, name: contact.name, entityId: contact.entityId, entityVersion }
        const roles = (contact.rolePhones ?? []).map(({ role, phone }) => ({
          ...base,
          role,
          phone,
          id: createHash('sha256').update(JSON.stringify([contact.id, role])).digest('hex'),
        }))
        return contact.phone ? [{ ...base, id: contact.id, phone: contact.phone }, ...roles] : roles
      })
      response.json({ entities, contacts })
    } catch (error) {
      next(error)
    }
  })

  // Internal PassAuth capability routes
  const capRouter = express.Router()
  capRouter.use('/users/:authUserId/capabilities', (request, _response, next) => {
    if (!hasValidInternalPlatformToken(request.get(INTERNAL_PLATFORM_TOKEN_HEADER), options.internalToken ?? '')) {
      next(new HttpError(401, '内部管理认证失败'))
      return
    }
    next()
  })
  capRouter.use(express.json({ limit: '16kb' }))
  capRouter.get('/users/:authUserId/capabilities', async (request, response, next) => {
    try {
      if (request.query.targetIsPlatformAdmin !== 'true' && request.query.targetIsPlatformAdmin !== 'false') {
        throw new HttpError(400, '账号类型无效')
      }
      const state = await repository.getCapabilityState(
        String(request.params.authUserId),
        request.query.targetIsPlatformAdmin === 'true',
      )
      response.json(state)
    } catch (error) {
      next(error)
    }
  })
  capRouter.put('/users/:authUserId/capabilities', async (request, response, next) => {
    try {
      const state = await repository.setCapabilityState(String(request.params.authUserId), request.body)
      response.json(state)
    } catch (error) {
      next(error)
    }
  })
  app.use('/internal/platform', capRouter)

  app.use('/api', (request, response, next) => {
    if (request.path.startsWith('/signing-assets') || request.path === '/contract-editor/attachments') {
      next()
      return
    }
    express.json({ limit: '256kb' })(request, response, next)
  })
  app.use('/api', async (request, _response, next) => {
    try {
      await attachActor(request as AuthenticatedRequest, options)
      next()
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/capabilities', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const state = await repository.getCapabilityState(actor.authUserId, actor.isPlatformAdmin)
      response.json({ permissionKeys: state.effectivePermissionKeys })
    } catch (error) {
      next(error)
    }
  })

  app.use('/api', async (request, _response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const required = requiredCapabilities(request)
      if (required.length > 0) {
        const state = await repository.getCapabilityState(actor.authUserId, actor.isPlatformAdmin)
        for (const key of required) {
          if (!state.effectivePermissionKeys.includes(key)) {
            throw new HttpError(403, '当前账号没有此操作权限')
          }
        }
      }
      next()
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/bootstrap', async (request, response, next) => {
    try {
      const authRequest = request as AuthenticatedRequest
      const actor = requireActor(authRequest)
      const isPreview = Boolean(authRequest.readonlyPreview)
      const ifNoneMatch = !isPreview && typeof request.headers['if-none-match'] === 'string'
        ? request.headers['if-none-match']
        : undefined
      const buildBootstrapEtag = (permissionKeys: string[], watermark: string) =>
        `"${createHash('sha256')
          .update(JSON.stringify([
            actor.authUserId,
            actor.displayName,
            actor.isPlatformAdmin,
            actor.canEdit,
            permissionKeys,
            watermark,
          ]))
          .digest('base64url')}"`

      if (ifNoneMatch) {
        const [capState, watermark] = await Promise.all([
          repository.getCapabilityState(actor.authUserId, actor.isPlatformAdmin),
          repository.getBootstrapWatermark(),
        ])
        const canView = capState.effectivePermissionKeys.includes('records.view')
        const etag = buildBootstrapEtag(capState.effectivePermissionKeys, canView ? watermark : 'no-records')
        response.setHeader('ETag', etag)
        response.setHeader('Cache-Control', 'private, no-cache')
        response.vary('Cookie')
        if (etagMatchesHeader(ifNoneMatch, etag)) {
          response.status(304).end()
          return
        }
        const [rawRecords, supplierSubtypes] = await Promise.all([
          canView ? repository.listRecords() : Promise.resolve([]),
          repository.listSupplierSubtypes(),
        ])
        const records = await enrichContractCreators(rawRecords, options.actorDirectory)
        response.json({
          masterDataMode: 'core-pg',
          autoNumberKinds: [...AUTO_NUMBER_KINDS],
          actor: {
            authUserId: actor.authUserId,
            displayName: actor.displayName,
            isPlatformAdmin: actor.isPlatformAdmin,
            canEdit: actor.canEdit,
            permissionKeys: capState.effectivePermissionKeys,
          },
          catalogs: unifiedCatalogsWithOptions(supplierSubtypes),
          records,
          sync: { configured: false, running: false, conflicts: [], counts: {} },
        })
        return
      }

      const [capState, watermark, preloadedRecords] = actor.isPlatformAdmin
        ? await Promise.all([
            repository.getCapabilityState(actor.authUserId, actor.isPlatformAdmin),
            isPreview ? Promise.resolve('') : repository.getBootstrapWatermark(),
            repository.listRecords(),
          ])
        : [
            await repository.getCapabilityState(actor.authUserId, actor.isPlatformAdmin),
            '',
            null,
          ]

      const canView = capState.effectivePermissionKeys.includes('records.view')
      let resolvedWatermark = watermark
      let records = preloadedRecords
      if (records === null) {
        if (canView) {
          ;[records, resolvedWatermark] = await Promise.all([
            repository.listRecords(),
            isPreview ? Promise.resolve('') : repository.getBootstrapWatermark(),
          ])
        } else {
          records = []
          resolvedWatermark = 'no-records'
        }
      }

      if (!isPreview) {
        response.setHeader('ETag', buildBootstrapEtag(capState.effectivePermissionKeys, canView ? resolvedWatermark : 'no-records'))
        response.setHeader('Cache-Control', 'private, no-cache')
        response.vary('Cookie')
      }

      const [supplierSubtypes, enrichedRecords] = await Promise.all([
        repository.listSupplierSubtypes(),
        enrichContractCreators(records, options.actorDirectory),
      ])
      response.json({
        masterDataMode: 'core-pg',
        autoNumberKinds: [...AUTO_NUMBER_KINDS],
        actor: {
          authUserId: actor.authUserId,
          displayName: actor.displayName,
          isPlatformAdmin: actor.isPlatformAdmin,
          canEdit: actor.canEdit,
          permissionKeys: capState.effectivePermissionKeys,
        },
        catalogs: unifiedCatalogsWithOptions(supplierSubtypes),
        records: enrichedRecords,
        sync: { configured: false, running: false, conflicts: [], counts: {} },
      })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/supplier-subtypes', async (request, response, next) => {
    try {
      requireActor(request as AuthenticatedRequest)
      const options = await repository.listSupplierSubtypes()
      response.set('Cache-Control', 'no-store').json({ options })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/supplier-subtypes', async (request, response, next) => {
    try {
      const actor = requireEditor(request as AuthenticatedRequest)
      const canAdd =
        (await repository.allowsCapability(actor, 'records.create')) ||
        (await repository.allowsCapability(actor, 'records.edit'))
      if (!canAdd) throw new HttpError(403, '当前账号没有新增供应商细分权限')
      const result = await repository.addSupplierSubtype(request.body?.value, {
        actorAuthUserId: actor.authUserId,
        actorDisplayName: actor.displayName,
      })
      response.status(result.created ? 201 : 200).json(result)
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/catalog-grouping/:kind', async (request, response, next) => {
    try {
      const fields = catalogGroupingFields(String(request.params.kind), true)
      const field = await repository.getCatalogGrouping(String(request.params.kind))
      response.set('Cache-Control', 'no-store').json({ field: fields.includes(field) ? field : '' })
    } catch (error) {
      next(error)
    }
  })

  app.put('/api/catalog-grouping/:kind', async (request, response, next) => {
    try {
      requireEditor(request as AuthenticatedRequest)
      const fields = catalogGroupingFields(String(request.params.kind), true)
      const field: unknown = request.body?.field
      if (typeof field !== 'string' || (field !== '' && !fields.includes(field))) {
        throw new HttpError(400, '分组字段无效')
      }
      await repository.setCatalogGrouping(String(request.params.kind), field)
      response.json({ field })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/records/:kind/:id', async (request, response, next) => {
    try {
      const authReq = request as AuthenticatedRequest
      requireActor(authReq)
      const rawRecord = await repository.getRecord(parseKind(String(request.params.kind)), String(request.params.id))
      const [record] = await enrichContractCreators([rawRecord], options.actorDirectory)
      sendConditionalJson(request, response, { record }, { readonlyPreview: Boolean(authReq.readonlyPreview) })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/contracts/:id/fulfillment', async (request, response, next) => {
    try {
      const authReq = request as AuthenticatedRequest
      requireActor(authReq)
      const fulfillment = await repository.getContractFulfillment(String(request.params.id))
      sendConditionalJson(request, response, { fulfillment }, { readonlyPreview: Boolean(authReq.readonlyPreview) })
    } catch (error) {
      next(error)
    }
  })

  app.put('/api/contracts/:id/quotas', async (request, response, next) => {
    try {
      const actor = requireEditor(request as AuthenticatedRequest)
      const rawQuotas: unknown = request.body?.quotas
      if (!Array.isArray(rawQuotas)) throw new HttpError(400, 'quotas 必须是数组')
      const quotas = rawQuotas.map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) throw new HttpError(400, '产品额度项无效')
        const entry = item as Record<string, unknown>
        const productId = typeof entry.productId === 'string' ? entry.productId.trim() : ''
        if (!productId) throw new HttpError(400, '产品 ID 不能为空')
        const agreedQuantity =
          entry.agreedQuantity === null || entry.agreedQuantity === undefined || entry.agreedQuantity === ''
            ? null
            : Number(entry.agreedQuantity)
        if (agreedQuantity !== null && (!Number.isFinite(agreedQuantity) || agreedQuantity <= 0)) {
          throw new HttpError(400, '约定数量必须是大于 0 的数字')
        }
        const agreedUnit = typeof entry.agreedUnit === 'string' ? entry.agreedUnit.trim() || null : null
        const quotaDeductionBasis: 'outbound' | 'received' | 'auto_direction' | undefined =
          entry.quotaDeductionBasis === 'outbound' ||
          entry.quotaDeductionBasis === 'received' ||
          entry.quotaDeductionBasis === 'auto_direction'
            ? entry.quotaDeductionBasis
            : undefined
        return { productId, agreedQuantity, agreedUnit, quotaDeductionBasis }
      })
      const fulfillment = await repository.updateContractQuotas(String(request.params.id), quotas, {
        actorAuthUserId: actor.authUserId,
        actorDisplayName: actor.displayName,
      })
      response.json({ fulfillment })
    } catch (error) {
      next(error)
    }
  })

  async function resolveViewerDownstreamScope(
    request: AuthenticatedRequest,
    actor: FolioActor,
  ): Promise<DownstreamViewerScope> {
    if (actor.isPlatformAdmin) {
      return repository.resolveDownstreamViewerScope({
        authUserId: actor.authUserId,
        isPlatformAdmin: true,
        pactaModuleAllowed: true,
        richerModuleAllowed: true,
        richerSubordinateIds: [],
      })
    }

    let pactaModuleAllowed = false
    let richerModuleAllowed = false
    let richerSubordinateIds: string[] = []

    const canVerifyViaPassAuth = Boolean(options.verifyPlatformAccess || options.platformAuthVerifyUrl)
    if (canVerifyViaPassAuth) {
      const [pactaCheck, richerCheck] = await Promise.all([
        authenticatePassAuthModuleRequest({
          cookieHeader: request.headers.cookie,
          moduleKey: 'pacta',
          appLabel: 'Pacta 履约',
          platformAuthMode: options.platformAuthMode ?? 'required',
          platformAuthVerifyUrl: options.platformAuthVerifyUrl,
          platformSessionCookieName: options.platformSessionCookieName,
          verifyPlatformAccess: options.verifyPlatformAccess,
          createHttpError: (status, message) => new HttpError(status, message),
        }).catch(() => null),
        authenticatePassAuthModuleRequest({
          cookieHeader: request.headers.cookie,
          moduleKey: 'richer',
          appLabel: 'Richer 管理会计',
          platformAuthMode: options.platformAuthMode ?? 'required',
          platformAuthVerifyUrl: options.platformAuthVerifyUrl,
          platformSessionCookieName: options.platformSessionCookieName,
          verifyPlatformAccess: options.verifyPlatformAccess,
          createHttpError: (status, message) => new HttpError(status, message),
        }).catch(() => null),
      ])
      pactaModuleAllowed = Boolean(pactaCheck)
      if (richerCheck) {
        richerModuleAllowed = true
        richerSubordinateIds = Array.isArray(richerCheck.subordinateAccountIds)
          ? richerCheck.subordinateAccountIds
          : []
      }
    }

    return repository.resolveDownstreamViewerScope({
      authUserId: actor.authUserId,
      isPlatformAdmin: false,
      pactaModuleAllowed,
      richerModuleAllowed,
      richerSubordinateIds,
    })
  }

  app.get('/api/contracts/:id/delete-check', async (request, response, next) => {
    try {
      const authReq = request as AuthenticatedRequest
      const actor = requireEditor(authReq)
      const id = String(request.params.id)
      const contract = await getFolioContract(repository.pool, id, {
        includeDeleted: true,
        includeExpiredDeleted: true,
      })
      if (!contract) throw new HttpError(404, '合同不存在')
      if (contract.status === 'deleted') {
        const isExpired = Boolean(contract.purgeAt && new Date(contract.purgeAt).getTime() <= Date.now())
        if (isExpired) {
          throw new HttpError(410, '合同删除已满 30 天，已进入自动清理队列')
        }
      }

      const [inspection, scope] = await Promise.all([
        inspectFolioContractReferences(repository.pool, id),
        resolveViewerDownstreamScope(authReq, actor),
      ])
      const blockers = redactContractReferenceBlockers(inspection.blockers, scope)
      response.set('Cache-Control', 'no-store').json({
        deletable: inspection.deletable,
        contract: {
          id: contract.id,
          code: contract.code,
          title: contract.title,
          status: contract.status,
        },
        retentionDays: FOLIO_CONTRACT_RETENTION_DAYS,
        blockers,
      })
    } catch (error) {
      next(error)
    }
  })

  app.delete('/api/contracts/:id', async (request, response, next) => {
    try {
      const authReq = request as AuthenticatedRequest
      const actor = requireEditor(authReq)
      const id = String(request.params.id)
      const rawExpected = request.body?.expectedVersion
      const expectedVersion =
        rawExpected === undefined || rawExpected === null ? undefined : parseVersion(rawExpected)

      const result = await softDeleteFolioContract(repository.pool, {
        id,
        expectedVersion,
        actorAuthUserId: actor.authUserId,
        actorDisplayName: actor.displayName,
      })

      if (result.outcome === 'not_found') {
        throw new HttpError(404, '合同不存在')
      }
      if (result.outcome === 'expired') {
        throw new HttpError(410, '合同删除已满 30 天，已进入自动清理队列')
      }
      if (result.outcome === 'version_conflict') {
        throw new HttpError(409, '合同已被其他人修改，请刷新后重试')
      }
      if (result.outcome === 'blocked') {
        const scope = await resolveViewerDownstreamScope(authReq, actor)
        const blockers = redactContractReferenceBlockers(result.blockers, scope)
        response.status(409).json({
          message: '合同已被其他业务使用，无法删除',
          blockers,
        })
        return
      }

      response.json({
        record: contractToFolioRecord(result.contract),
        deletedAt: result.deletedAt,
        purgeAt: result.purgeAt,
        alreadyDeleted: result.outcome === 'already_deleted',
      })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contracts/:id/restore', async (request, response, next) => {
    try {
      const actor = requireEditor(request as AuthenticatedRequest)
      const id = String(request.params.id)
      const result = await restoreFolioContract(repository.pool, {
        id,
        actorAuthUserId: actor.authUserId,
        actorDisplayName: actor.displayName,
      })

      if (result.outcome === 'not_found') {
        throw new HttpError(404, '合同不存在或已到期彻底清理')
      }
      if (result.outcome === 'expired') {
        throw new HttpError(410, '合同删除已满 30 天，无法恢复')
      }

      response.json({
        record: contractToFolioRecord(result.contract),
        alreadyRestored: result.outcome === 'already_restored',
      })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contracts/recycle-bin/purge', async (request, response, next) => {
    try {
      requireEditor(request as AuthenticatedRequest)
      const rows = (
        await repository.pool.query<{ id: string }>(
          `SELECT id FROM folio.contracts WHERE status = 'deleted' ORDER BY deleted_at ASC LIMIT 100`,
        )
      ).rows
      const result = await purgeDeletedContractsBatch(
        repository.pool,
        rows.map((r) => r.id),
      )
      response.json(result)
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contracts/:id/purge', async (request, response, next) => {
    try {
      const authReq = request as AuthenticatedRequest
      const actor = requireEditor(authReq)
      const id = String(request.params.id)
      const result = await purgeDeletedContractById(repository.pool, id, {
        bypassRetentionWindow: true,
      })

      if (result.outcome === 'not_found') {
        throw new HttpError(404, '合同不存在或已彻底清理')
      }
      if (result.outcome === 'not_deleted') {
        throw new HttpError(409, '请先将合同移入回收站后再执行彻底删除')
      }
      if (result.outcome === 'blocked') {
        const scope = await resolveViewerDownstreamScope(authReq, actor)
        const blockers = redactContractReferenceBlockers(result.blockers, scope)
        response.status(409).json({
          message: '合同仍关联未删除的业务单据，无法彻底删除',
          blockers,
        })
        return
      }

      if (result.outcome !== 'purged') {
        throw new HttpError(409, '请先将合同移入回收站后再执行彻底删除')
      }

      response.json({
        purged: true,
        enqueuedFiles: result.enqueuedFiles,
      })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/records/:kind/:id/impact', async (request, response, next) => {
    try {
      requireActor(request as AuthenticatedRequest)
      const recordKind = parseKind(String(request.params.kind))
      const id = String(request.params.id)
      const [references, contacts] = await Promise.all([
        repository.listReferences(id),
        recordKind === 'entities' ? repository.listContacts(id) : Promise.resolve([]),
      ])
      response.json({
        references: [
          ...references,
          ...contacts.map((c) => ({ id: c.id, kind: 'contacts', code: null, label: c.name })),
        ],
        sourceMappings: [],
      })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/records/:kind/:id/history', async (request, response, next) => {
    try {
      const authReq = request as AuthenticatedRequest
      requireActor(authReq)
      const recordKind = parseKind(String(request.params.kind))
      const id = String(request.params.id)
      const [revisions, changes] = await Promise.all([
        repository.listRecordRevisions(recordKind, id),
        repository.listRecordChanges(recordKind, id),
      ])
      sendConditionalJson(request, response, { revisions, changes }, { readonlyPreview: Boolean(authReq.readonlyPreview) })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/history', async (request, response, next) => {
    try {
      const authReq = request as AuthenticatedRequest
      requireActor(authReq)
      const q = request.query
      const page = await repository.listHistory({
        kind: typeof q.kind === 'string' ? parseKind(q.kind) : undefined,
        recordId: typeof q.recordId === 'string' ? q.recordId : undefined,
        limit: typeof q.limit === 'string' ? Number(q.limit) : undefined,
      })
      sendConditionalJson(request, response, page, { readonlyPreview: Boolean(authReq.readonlyPreview) })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/records/:kind', async (request, response, next) => {
    try {
      const actor = requireEditor(request as AuthenticatedRequest)
      const recordKind = parseEditableKind(String(request.params.kind))
      const supplierSubtypes = recordKind === 'entities' ? await repository.listSupplierSubtypes() : undefined
      const record = await repository.createRecord({
        kind: recordKind,
        fields: fieldsForCreate(recordKind, request.body?.fields, supplierSubtypes),
        actorAuthUserId: actor.authUserId,
        actorDisplayName: actor.displayName,
      })
      response.status(201).json({ record })
    } catch (error) {
      next(error)
    }
  })

  app.put('/api/records/:kind/:id', async (request, response, next) => {
    try {
      const actor = requireEditor(request as AuthenticatedRequest)
      const recordKind = parseEditableKind(String(request.params.kind))
      const id = String(request.params.id)
      const expectedVersion = parseVersion(request.body?.version)
      const supplierSubtypes = recordKind === 'entities' ? await repository.listSupplierSubtypes() : undefined
      const fields = normalizeFields(recordKind, request.body?.fields, true, true, { supplierSubtypes })
      if (fields['资料状态'] === null) {
        const current = await repository.getRecord(recordKind, id)
        fields['资料状态'] = current.availability === 'archived' ? '归档' : '正常'
      }
      const record = await repository.updateRecord({
        kind: recordKind,
        id,
        fields,
        expectedVersion,
        actorAuthUserId: actor.authUserId,
        actorDisplayName: actor.displayName,
      })
      response.json({ record })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/contacts', async (request, response, next) => {
    try {
      const authReq = request as AuthenticatedRequest
      requireActor(authReq)
      const entityId = typeof request.query.entityId === 'string' ? request.query.entityId : undefined
      sendConditionalJson(request, response, { contacts: await repository.listContacts(entityId) }, { readonlyPreview: Boolean(authReq.readonlyPreview) })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/contacts/:id/revisions', async (request, response, next) => {
    try {
      requireActor(request as AuthenticatedRequest)
      response.json({ revisions: await repository.listContactRevisions(String(request.params.id)) })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/contacts', async (request, response, next) => {
    try {
      const actor = requireEditor(request as AuthenticatedRequest)
      const input = request.body ?? {}
      const contact = await repository.createContact({
        entityId: input.entityId,
        name: input.name,
        phone: input.phone,
        rolePhones: input.rolePhones,
        status: input.status ?? '正常',
        actorAuthUserId: actor.authUserId,
        actorDisplayName: actor.displayName,
      })
      response.status(201).json({ contact })
    } catch (error) {
      next(error)
    }
  })

  app.put('/api/contacts/:id', async (request, response, next) => {
    try {
      const actor = requireEditor(request as AuthenticatedRequest)
      const input = request.body ?? {}
      const contact = await repository.updateContact(String(request.params.id), parseVersion(input.version), {
        entityId: input.entityId,
        name: input.name,
        phone: input.phone,
        rolePhones: input.rolePhones,
        status: input.status ?? '正常',
        actorAuthUserId: actor.authUserId,
        actorDisplayName: actor.displayName,
      })
      response.json({ contact })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/tasks', (request, response) => {
    sendConditionalJson(request, response, { tasks: [], counts: { pending: 0, unread: 0 } }, { readonlyPreview: Boolean((request as AuthenticatedRequest).readonlyPreview) })
  })
  app.get('/api/tasks/counts', (request, response) => {
    sendConditionalJson(request, response, { counts: { pending: 0, unread: 0 } }, { readonlyPreview: Boolean((request as AuthenticatedRequest).readonlyPreview) })
  })
  app.get('/api/sync', (_request, response) => {
    response.json({ configured: false, running: false, conflicts: [], counts: {} })
  })

  registerSigningAssetRoutes(app, repository, { actorDirectory: options.actorDirectory })
  registerContractEditorRoutes(app, repository, { recognitionClient: options.contractRecognitionClient })

  app.post('/api/attachments', express.raw({ type: '*/*', limit: `${MAX_ATTACHMENT_BYTES}b` }), async (request, response, next) => {
    try {
      const actor = requireEditor(request as AuthenticatedRequest)
      const encoded = request.header('x-file-name')
      if (!encoded) throw new HttpError(400, '缺少 x-file-name')
      let name = ''
      try {
        name = decodeURIComponent(encoded).trim()
      } catch {
        throw new HttpError(400, 'x-file-name 无效')
      }
      if (!name || name.length > 255 || /[\\/\0]/.test(name)) throw new HttpError(400, '附件名称无效')
      const type = (request.header('content-type') ?? '').split(';')[0].trim().toLowerCase()
      if (!ALLOWED_ATTACHMENT_TYPES.has(type)) throw new HttpError(400, '不支持的附件类型')
      if (!Buffer.isBuffer(request.body) || request.body.length === 0 || request.body.length > MAX_ATTACHMENT_BYTES) {
        throw new HttpError(400, '附件大小无效')
      }
      const attachment = await repository.uploadAttachment({
        data: request.body,
        name,
        type,
        actorAuthUserId: actor.authUserId,
      })
      response.status(201).json({ attachment })
    } catch (error) {
      next(error)
    }
  })

  // Per user's confirmed scope: all authenticated Folio users with records.view can view/download contract originals
  app.get('/api/attachments/:fileToken', async (request, response, next) => {
    try {
      requireActor(request as AuthenticatedRequest)
      const downloaded = await repository.downloadAttachment(String(request.params.fileToken))
      response.type(downloaded.type)
      response.setHeader('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(downloaded.name)}`)
      response.send(Buffer.from(downloaded.data))
    } catch (error) {
      next(error)
    }
  })

  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    void _next
    const status = error instanceof HttpError ? error.status : 500
    if (status === 500) console.error('folio.request_failed', error instanceof Error ? error.name : 'unknown')
    response.status(status).json({
      message: error instanceof Error && status < 500 ? error.message : 'Folio 服务暂时不可用',
    })
  })

  return app
}
