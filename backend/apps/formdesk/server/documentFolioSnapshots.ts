import type { DraftFormValues, FolioDocumentSnapshotReference, FolioManagedMasterDataResource, UserRecord } from '../shared/types.js'
import {
  applyCoreMasterDataOverlay,
  canonicalizeFolioId,
  fetchCoreFolioCatalog,
  overlayCoreMasterData,
  type CoreQueryable,
  type FolioConsumerCatalog,
} from './coreFolioReader.js'
import { HttpError } from './httpError.js'
import type { Repository } from './repository.js'

const tableResources = {
  customers: 'customers',
  service_companies: 'serviceCompanies',
  products: 'products',
} as const satisfies Record<string, FolioManagedMasterDataResource>

function selectedSourceIds(draft: DraftFormValues, resource: FolioManagedMasterDataResource): Set<string> {
  if (resource === 'customers') return new Set(draft.customerId ? [draft.customerId] : [])
  if (resource === 'serviceCompanies') {
    return new Set(
      [draft.pickupServiceCompanyId || draft.serviceCompanyId, draft.deliveryServiceCompanyId || draft.serviceCompanyId]
        .filter((value): value is string => Boolean(value?.trim())),
    )
  }
  if (resource === 'products') {
    return new Set([draft.productId, ...draft.lineItems.map((item) => item.productId)].filter(Boolean))
  }
  return new Set()
}

function canonicalizeDraftForResolve(
  draft: DraftFormValues,
  coreCatalog?: FolioConsumerCatalog,
): DraftFormValues {
  if (!coreCatalog) return draft
  const map = (resource: FolioManagedMasterDataResource, value: string | undefined) =>
    value ? canonicalizeFolioId(coreCatalog, resource, value) : value
  return {
    ...draft,
    customerId: map('customers', draft.customerId) ?? '',
    serviceCompanyId: map('serviceCompanies', draft.serviceCompanyId) ?? '',
    pickupServiceCompanyId: map('serviceCompanies', draft.pickupServiceCompanyId) ?? '',
    deliveryServiceCompanyId: map('serviceCompanies', draft.deliveryServiceCompanyId) ?? '',
    productId: map('products', draft.productId) ?? '',
    lineItems: draft.lineItems.map((item) => ({
      ...item,
      productId: map('products', item.productId) ?? '',
    })),
  }
}

const EMPTY_MASTER_DATA = {
  customers: [],
  serviceCompanies: [],
  upstreamCompanies: [],
  products: [],
  contracts: [],
  warehouses: [],
}

export function createDocumentFolioSnapshotResolver(repository: Repository, corePool?: CoreQueryable) {
  function assertVisibleAccess(draft: DraftFormValues, user: UserRecord, coreCatalog?: FolioConsumerCatalog) {
    const masterData = coreCatalog
      ? applyCoreMasterDataOverlay(coreCatalog, [], EMPTY_MASTER_DATA, { repository, user })
      : repository.listMasterData(user)
    for (const resource of Object.values(tableResources) as FolioManagedMasterDataResource[]) {
      const visible = new Set(masterData[resource].map((record) => record.id))
      for (const sourceId of selectedSourceIds(draft, resource)) {
        const canonicalId = coreCatalog
          ? canonicalizeFolioId(coreCatalog, resource, sourceId)
          : sourceId
        if (!visible.has(canonicalId)) throw new HttpError(403, '无权使用当前制单资料')
      }
    }
  }

  return {
    async loadAccessCatalog(): Promise<FolioConsumerCatalog | undefined> {
      return corePool ? fetchCoreFolioCatalog(corePool, repository) : undefined
    },
    assertCurrentAccess(draft: DraftFormValues, user: UserRecord, coreCatalog?: FolioConsumerCatalog) {
      assertVisibleAccess(draft, user, coreCatalog)
    },
    async resolve(
      draft: DraftFormValues,
      user: UserRecord,
      supplied: FolioDocumentSnapshotReference[] | undefined,
      options: { allowLegacyGroupReferences?: boolean } = {},
    ) {
      if (
        options.allowLegacyGroupReferences === false &&
        (supplied ?? []).some((ref) => Object.values(ref.fieldRefs ?? {}).some((field) => field.kind === 'groups'))
      ) {
        throw new HttpError(409, '集团关联待核对，请先选用具体往来主体')
      }
      const coreCatalog = corePool ? await fetchCoreFolioCatalog(corePool, repository) : undefined
      const masterData = corePool
        ? await overlayCoreMasterData(corePool, EMPTY_MASTER_DATA, { repository, user, catalog: coreCatalog })
        : repository.listMasterData(user)
      for (const resource of Object.values(tableResources) as FolioManagedMasterDataResource[]) {
        const visible = new Set(masterData[resource].map((record) => record.id))
        for (const sourceId of selectedSourceIds(draft, resource)) {
          const canonicalId = coreCatalog
            ? canonicalizeFolioId(coreCatalog, resource, sourceId)
            : sourceId
          if (!visible.has(canonicalId)) throw new HttpError(403, '无权使用当前制单资料')
        }
      }
      return {
        masterData,
        folioSnapshots: supplied ?? [],
        resolvedDraft: canonicalizeDraftForResolve(draft, coreCatalog),
      }
    },
    async capture(
      draft: DraftFormValues,
      user: UserRecord,
      sources: Array<{ sourceTable: string; sourceRecordId: string }>,
    ) {
      if (!Array.isArray(sources) || !sources.length || sources.length > 20) {
        throw new HttpError(400, '共同资料引用无效')
      }
      const coreCatalog = corePool ? await fetchCoreFolioCatalog(corePool, repository) : undefined
      assertVisibleAccess(draft, user, coreCatalog)
      return []
    },
  }
}
