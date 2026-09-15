import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

import type {
  CustomerRecord,
  ProductRecord,
  ServiceCompanyRecord,
  UpstreamCompanyRecord,
} from '../shared/types.js'
import type {
  FolioCatalog,
  FolioChangeEventType,
  FolioChangeNotice,
  FolioMirrorResource,
  FolioOwnEntity,
  FolioParty,
  FolioProduct,
} from './folioTypes.js'

type FolioPayload = Record<string, unknown>

interface MirrorRow {
  id: string
  name: string
  folioId: string
  folioPayloadJson: string
  folioDeleted: number
}

function nowIso() {
  return new Date().toISOString()
}

function parsePayload(json: string): FolioPayload {
  if (!json) {
    return {}
  }

  try {
    const value = JSON.parse(json) as unknown
    return value && typeof value === 'object' && !Array.isArray(value) ? value as FolioPayload : {}
  } catch {
    return {}
  }
}

function partyRoles(party: FolioParty): FolioParty['roles'] {
  return Array.isArray(party.roles) ? party.roles : []
}

function partyPayload(party: FolioParty): FolioPayload {
  return {
    folioId: party.id,
    taxId: party.taxId ?? '',
    customerGroupId: party.customerGroupId ?? '',
    customerGroupName: party.customerGroupName ?? '',
    roles: partyRoles(party),
    contactName: party.contactName ?? '',
    contactPhone: party.contactPhone ?? '',
    folioStatus: party.status,
  }
}

function entityPayload(entity: FolioOwnEntity): FolioPayload {
  return {
    folioId: entity.id,
    taxId: entity.taxId ?? '',
    folioStatus: entity.status,
  }
}

function productPayload(product: FolioProduct, categoryName: string): FolioPayload {
  return {
    folioId: product.id,
    code: product.code,
    categoryId: product.categoryId,
    categoryName,
    folioStatus: product.status,
  }
}

function stringField(payload: FolioPayload, key: string): string {
  const value = payload[key]
  return typeof value === 'string' ? value : ''
}

function noticeTitle(eventType: FolioChangeEventType, resource: FolioMirrorResource): string {
  if (eventType === 'deleted') {
    return '资料已删除'
  }

  switch (resource) {
    case 'customers':
      return '客户资料已更新'
    case 'upstreamCompanies':
      return '上游资料已更新'
    case 'serviceCompanies':
      return '主体资料已更新'
    case 'products':
      return '产品资料已更新'
    default: {
      const exhaustive: never = resource
      return exhaustive
    }
  }
}

function resourceSubjectPrefix(resource: FolioMirrorResource): string {
  switch (resource) {
    case 'customers':
      return '客户'
    case 'upstreamCompanies':
      return '上游'
    case 'serviceCompanies':
      return '主体'
    case 'products':
      return '产品'
    default: {
      const exhaustive: never = resource
      return exhaustive
    }
  }
}

export function migrateFolioStore(db: DatabaseSync) {
  const addColumn = (table: string, column: string, definition: string) => {
    const columns = (db.prepare(`pragma table_info(${table})`).all() as Array<{ name: string }>).map((row) => row.name)
    if (!columns.includes(column)) {
      db.exec(`alter table ${table} add column ${column} ${definition}`)
    }
  }

  addColumn('customers', 'folio_id', "text not null default ''")
  addColumn('customers', 'folio_payload_json', "text not null default ''")
  addColumn('customers', 'folio_deleted', 'integer not null default 0')
  addColumn('upstream_companies', 'folio_id', "text not null default ''")
  addColumn('upstream_companies', 'folio_payload_json', "text not null default ''")
  addColumn('upstream_companies', 'folio_deleted', 'integer not null default 0')
  addColumn('service_companies', 'folio_id', "text not null default ''")
  addColumn('service_companies', 'folio_payload_json', "text not null default ''")
  addColumn('service_companies', 'folio_deleted', 'integer not null default 0')
  addColumn('products', 'folio_id', "text not null default ''")
  addColumn('products', 'folio_payload_json', "text not null default ''")
  addColumn('products', 'folio_deleted', 'integer not null default 0')

  db.exec(`
    create table if not exists folio_change_notices (
      id text primary key,
      resource text not null,
      record_id text not null,
      folio_id text not null,
      event_type text not null,
      title text not null,
      subject_label text not null,
      impact_json text not null,
      restore_payload_json text not null default '',
      created_at text not null
    )
  `)
  db.exec(`
    create table if not exists folio_notice_acks (
      notice_id text not null,
      user_id text not null,
      acked_at text not null,
      primary key(notice_id, user_id)
    )
  `)
  db.exec(`
    create table if not exists folio_sync_state (
      id text primary key,
      payload_json text not null,
      synced_at text not null
    )
  `)
  db.exec(`
    create unique index if not exists customers_folio_id_uidx
      on customers(folio_id) where folio_id != '';
    create unique index if not exists upstream_companies_folio_id_uidx
      on upstream_companies(folio_id) where folio_id != '';
    create unique index if not exists service_companies_folio_id_uidx
      on service_companies(folio_id) where folio_id != '';
    create unique index if not exists products_folio_id_uidx
      on products(folio_id) where folio_id != '';
  `)
}

function listMirrors(db: DatabaseSync, table: string): MirrorRow[] {
  const nameExpr = table === 'products' ? 'official_name as name' : 'name'
  return db
    .prepare(
      `select id, ${nameExpr}, folio_id as folioId, folio_payload_json as folioPayloadJson, folio_deleted as folioDeleted
       from ${table}`,
    )
    .all() as unknown as MirrorRow[]
}

function insertNotice(
  db: DatabaseSync,
  input: {
    resource: FolioMirrorResource
    recordId: string
    folioId: string
    eventType: FolioChangeEventType
    title: string
    subjectLabel: string
    impactLines: string[]
    restorePayload: Record<string, unknown> | null
  },
) {
  const existing = db
    .prepare(
      `select id from folio_change_notices
       where resource = ? and record_id = ? and event_type = ? and folio_id = ?
       order by created_at desc
       limit 1`,
    )
    .get(input.resource, input.recordId, input.eventType, input.folioId) as { id: string } | undefined

  if (existing) {
    const acked = db.prepare('select 1 from folio_notice_acks where notice_id = ? limit 1').get(existing.id)
    if (!acked) {
      db.prepare(
        `update folio_change_notices
         set title = ?, subject_label = ?, impact_json = ?, restore_payload_json = ?
         where id = ?`,
      ).run(
        input.title,
        input.subjectLabel,
        JSON.stringify(input.impactLines),
        input.restorePayload ? JSON.stringify(input.restorePayload) : '',
        existing.id,
      )
      return
    }
  }

  db.prepare(
    `insert into folio_change_notices(
       id, resource, record_id, folio_id, event_type, title, subject_label, impact_json, restore_payload_json, created_at
     ) values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    input.resource,
    input.recordId,
    input.folioId,
    input.eventType,
    input.title,
    input.subjectLabel,
    JSON.stringify(input.impactLines),
    input.restorePayload ? JSON.stringify(input.restorePayload) : '',
    nowIso(),
  )
}

function upsertPartyMirror(
  db: DatabaseSync,
  table: 'customers' | 'upstream_companies',
  party: FolioParty,
  extraInsert: (id: string, party: FolioParty) => void,
) {
  const payloadJson = JSON.stringify(partyPayload(party))
  const byFolio = db.prepare(`select id from ${table} where folio_id = ? limit 1`).get(party.id) as { id: string } | undefined
  const byName = byFolio
    ? undefined
    : db.prepare(`select id from ${table} where name = ? limit 1`).get(party.name) as { id: string } | undefined
  const existingId = byFolio?.id ?? byName?.id

  if (existingId) {
    if (table === 'customers') {
      db.prepare(
        `update customers
         set name = ?, folio_id = ?, folio_payload_json = ?, folio_deleted = 0
         where id = ?`,
      ).run(party.name, party.id, payloadJson, existingId)
    } else {
      db.prepare(
        `update upstream_companies
         set name = ?, folio_id = ?, folio_payload_json = ?, folio_deleted = 0
         where id = ?`,
      ).run(party.name, party.id, payloadJson, existingId)
    }
    return existingId
  }

  extraInsert(party.id, party)
  db.prepare(
    `update ${table}
     set folio_id = ?, folio_payload_json = ?, folio_deleted = 0
     where id = ?`,
  ).run(party.id, payloadJson, party.id)
  return party.id
}

export function applyFolioCatalog(db: DatabaseSync, catalog: FolioCatalog) {
  const categoryNameById = new Map(catalog.categories.map((category) => [category.id, category.name]))
  const customerParties = catalog.parties.filter((party) => partyRoles(party).includes('customer'))
  const upstreamParties = catalog.parties.filter((party) => partyRoles(party).includes('supplier'))

  const previousCustomers = listMirrors(db, 'customers')
  const previousUpstream = listMirrors(db, 'upstream_companies')
  const previousEntities = listMirrors(db, 'service_companies')
  const previousProducts = listMirrors(db, 'products')

  const insertCustomer = db.prepare(
    `insert into customers(id, name, short_name, created_by_user_id, pickup_service_company_id, delivery_service_company_id, folio_id, folio_payload_json, folio_deleted)
     values(?, ?, '', '', '', '', ?, ?, 0)`,
  )
  const insertUpstream = db.prepare(
    `insert into upstream_companies(id, name, short_name, folio_id, folio_payload_json, folio_deleted)
     values(?, ?, '', ?, ?, 0)`,
  )
  const insertEntity = db.prepare(
    `insert into service_companies(id, name, short_name, folio_id, folio_payload_json, folio_deleted)
     values(?, ?, ?, ?, ?, 0)`,
  )
  const insertProduct = db.prepare(
    `insert into products(id, official_name, alias_name, specification, unit, requires_contract, folio_id, folio_payload_json, folio_deleted)
     values(?, ?, '', ?, '', 1, ?, ?, 0)`,
  )

  const seenCustomerIds = new Set<string>()
  for (const party of customerParties) {
    const recordId = upsertPartyMirror(db, 'customers', party, (id, row) => {
      insertCustomer.run(id, row.name, row.id, JSON.stringify(partyPayload(row)))
    })
    seenCustomerIds.add(recordId)
    const previous = previousCustomers.find((row) => row.id === recordId)
    if (previous && previous.folioPayloadJson) {
      const before = parsePayload(previous.folioPayloadJson)
      const after = partyPayload(party)
      const impact: string[] = []
      if (stringField(before, 'taxId') !== stringField(after, 'taxId')) {
        impact.push(`税号：${stringField(after, 'taxId') || '已清空'}`)
      }
      if (stringField(before, 'customerGroupName') !== stringField(after, 'customerGroupName')) {
        impact.push(`往来集团：${stringField(after, 'customerGroupName') || '已清空'}`)
      }
      if (stringField(before, 'contactName') !== stringField(after, 'contactName')) {
        impact.push(`联系人：${stringField(after, 'contactName') || '已清空'}`)
      }
      if (previous.name !== party.name) {
        impact.push(`单位名称：${party.name}`)
      }
      if (impact.length) {
        insertNotice(db, {
          resource: 'customers',
          recordId,
          folioId: party.id,
          eventType: 'updated',
          title: noticeTitle('updated', 'customers'),
          subjectLabel: `${resourceSubjectPrefix('customers')} · ${party.name}`,
          impactLines: impact,
          restorePayload: null,
        })
      }
    }
  }

  const seenUpstreamIds = new Set<string>()
  for (const party of upstreamParties) {
    const recordId = upsertPartyMirror(db, 'upstream_companies', party, (id, row) => {
      insertUpstream.run(id, row.name, row.id, JSON.stringify(partyPayload(row)))
    })
    seenUpstreamIds.add(recordId)
  }

  const seenEntityIds = new Set<string>()
  for (const entity of catalog.ownEntities) {
    const payloadJson = JSON.stringify(entityPayload(entity))
    const byFolio = db.prepare('select id from service_companies where folio_id = ? limit 1').get(entity.id) as { id: string } | undefined
    const byName = byFolio
      ? undefined
      : db.prepare('select id from service_companies where name = ? limit 1').get(entity.name) as { id: string } | undefined
    const existingId = byFolio?.id ?? byName?.id
    if (existingId) {
      db.prepare(
        `update service_companies
         set name = ?, short_name = case when short_name = '' then ? else short_name end,
             folio_id = ?, folio_payload_json = ?, folio_deleted = 0
         where id = ?`,
      ).run(entity.name, entity.shortName ?? '', entity.id, payloadJson, existingId)
      seenEntityIds.add(existingId)
    } else {
      insertEntity.run(entity.id, entity.name, entity.shortName ?? '', entity.id, payloadJson)
      seenEntityIds.add(entity.id)
    }
  }

  const seenProductIds = new Set<string>()
  for (const product of catalog.products) {
    const categoryName = categoryNameById.get(product.categoryId) ?? ''
    const payloadJson = JSON.stringify(productPayload(product, categoryName))
    const byFolio = db.prepare('select id, specification from products where folio_id = ? limit 1').get(product.id) as { id: string; specification: string } | undefined
    const byName = byFolio
      ? undefined
      : db.prepare('select id, specification from products where official_name = ? limit 1').get(product.name) as { id: string; specification: string } | undefined
    const existing = byFolio ?? byName
    if (existing) {
      const impact: string[] = []
      if (existing.specification !== (product.specification ?? '')) {
        impact.push(`产品规格：${product.specification || '已清空'}`)
      }
      db.prepare(
        `update products
         set official_name = ?, specification = ?, folio_id = ?, folio_payload_json = ?, folio_deleted = 0
         where id = ?`,
      ).run(product.name, product.specification ?? '', product.id, payloadJson, existing.id)
      if (impact.length) {
        insertNotice(db, {
          resource: 'products',
          recordId: existing.id,
          folioId: product.id,
          eventType: 'updated',
          title: noticeTitle('updated', 'products'),
          subjectLabel: `${product.code ? `${product.code} · ` : ''}${product.name}`,
          impactLines: impact,
          restorePayload: null,
        })
      }
      seenProductIds.add(existing.id)
    } else {
      insertProduct.run(product.id, product.name, product.specification ?? '', product.id, payloadJson)
      seenProductIds.add(product.id)
    }
  }

  const markDeleted = (
    resource: FolioMirrorResource,
    table: string,
    rows: MirrorRow[],
    seen: Set<string>,
    restoreFrom: (row: MirrorRow) => Record<string, unknown> | null,
  ) => {
    for (const row of rows) {
      if (!row.folioId || seen.has(row.id) || row.folioDeleted) {
        continue
      }
      db.prepare(`update ${table} set folio_deleted = 1 where id = ?`).run(row.id)
      const payload = parsePayload(row.folioPayloadJson)
      insertNotice(db, {
        resource,
        recordId: row.id,
        folioId: row.folioId,
        eventType: 'deleted',
        title: noticeTitle('deleted', resource),
        subjectLabel: resource === 'products' && stringField(payload, 'code')
          ? `${stringField(payload, 'code')} · ${row.name}`
          : `${resourceSubjectPrefix(resource)} · ${row.name}`,
        impactLines: [
          resource === 'products' && stringField(payload, 'categoryName')
            ? `品类：${stringField(payload, 'categoryName')}`
            : '',
          '删除人待确认 · 时间待确认',
        ].filter(Boolean),
        restorePayload: restoreFrom(row),
      })
    }
  }

  markDeleted('customers', 'customers', previousCustomers, seenCustomerIds, (row) => {
    const payload = parsePayload(row.folioPayloadJson)
    return {
      kind: 'party',
      name: row.name,
      taxId: stringField(payload, 'taxId') || undefined,
      customerGroupId: stringField(payload, 'customerGroupId') || undefined,
      roles: ['customer'],
      contactName: stringField(payload, 'contactName') || undefined,
      contactPhone: stringField(payload, 'contactPhone') || undefined,
    }
  })
  markDeleted('upstreamCompanies', 'upstream_companies', previousUpstream, seenUpstreamIds, (row) => {
    const payload = parsePayload(row.folioPayloadJson)
    return {
      kind: 'party',
      name: row.name,
      taxId: stringField(payload, 'taxId') || undefined,
      customerGroupId: stringField(payload, 'customerGroupId') || undefined,
      roles: ['supplier'],
      contactName: stringField(payload, 'contactName') || undefined,
      contactPhone: stringField(payload, 'contactPhone') || undefined,
    }
  })
  markDeleted('serviceCompanies', 'service_companies', previousEntities, seenEntityIds, (row) => {
    const payload = parsePayload(row.folioPayloadJson)
    return {
      kind: 'ownEntity',
      name: row.name,
      taxId: stringField(payload, 'taxId') || undefined,
    }
  })
  markDeleted('products', 'products', previousProducts, seenProductIds, (row) => {
    const payload = parsePayload(row.folioPayloadJson)
    const specRow = db.prepare('select specification from products where id = ?').get(row.id) as { specification: string } | undefined
    return {
      kind: 'product',
      name: row.name,
      categoryId: stringField(payload, 'categoryId') || undefined,
      specification: specRow?.specification || undefined,
    }
  })

  db.prepare(
    `insert into folio_sync_state(id, payload_json, synced_at) values('catalog', ?, ?)
     on conflict(id) do update set payload_json = excluded.payload_json, synced_at = excluded.synced_at`,
  ).run(JSON.stringify(catalog), nowIso())
}

type FolioMirrorFields = {
  folioPayloadJson?: string
  folioId?: string
  folioDeleted?: number
}

function folioStatusOf(payload: FolioPayload): CustomerRecord['folioStatus'] {
  const status = stringField(payload, 'folioStatus')
  return status === 'inactive' || status === 'active' ? status : undefined
}

export function attachFolioFieldsToCustomer(row: CustomerRecord & FolioMirrorFields): CustomerRecord {
  const { folioPayloadJson, folioDeleted, folioId: rawFolioId, ...rest } = row
  const payload = parsePayload(folioPayloadJson ?? '')
  const folioId = rawFolioId || stringField(payload, 'folioId') || undefined
  if (!folioId && !folioDeleted) {
    return rest
  }
  const roles = Array.isArray(payload.roles) ? payload.roles as FolioParty['roles'] : undefined
  return {
    ...rest,
    folioId,
    taxId: stringField(payload, 'taxId') || undefined,
    customerGroupId: stringField(payload, 'customerGroupId') || undefined,
    customerGroupName: stringField(payload, 'customerGroupName') || undefined,
    roles,
    contactName: stringField(payload, 'contactName') || undefined,
    contactPhone: stringField(payload, 'contactPhone') || undefined,
    folioStatus: folioStatusOf(payload),
    folioDeleted: Boolean(folioDeleted),
  }
}

export function attachFolioFieldsToUpstream(row: UpstreamCompanyRecord & FolioMirrorFields): UpstreamCompanyRecord {
  const attached = attachFolioFieldsToCustomer(row as CustomerRecord & FolioMirrorFields)
  const mirrored = attached.folioId || attached.folioDeleted
    ? {
        folioId: attached.folioId,
        taxId: attached.taxId,
        customerGroupId: attached.customerGroupId,
        customerGroupName: attached.customerGroupName,
        roles: attached.roles,
        contactName: attached.contactName,
        contactPhone: attached.contactPhone,
        folioStatus: attached.folioStatus,
        folioDeleted: attached.folioDeleted,
      }
    : {}
  return {
    id: attached.id,
    name: attached.name,
    shortName: attached.shortName,
    ...mirrored,
  }
}

export function attachFolioFieldsToEntity(row: ServiceCompanyRecord & FolioMirrorFields): ServiceCompanyRecord {
  const { folioPayloadJson, folioDeleted, folioId: rawFolioId, ...rest } = row
  const payload = parsePayload(folioPayloadJson ?? '')
  const folioId = rawFolioId || stringField(payload, 'folioId') || undefined
  if (!folioId && !folioDeleted) {
    return rest
  }
  return {
    ...rest,
    folioId,
    taxId: stringField(payload, 'taxId') || undefined,
    folioStatus: folioStatusOf(payload),
    folioDeleted: Boolean(folioDeleted),
  }
}

export function attachFolioFieldsToProduct(row: ProductRecord & FolioMirrorFields): ProductRecord {
  const { folioPayloadJson, folioDeleted, folioId: rawFolioId, ...rest } = row
  const payload = parsePayload(folioPayloadJson ?? '')
  const folioId = rawFolioId || stringField(payload, 'folioId') || undefined
  if (!folioId && !folioDeleted) {
    return rest
  }
  return {
    ...rest,
    folioId,
    code: stringField(payload, 'code') || undefined,
    categoryId: stringField(payload, 'categoryId') || undefined,
    categoryName: stringField(payload, 'categoryName') || undefined,
    folioStatus: folioStatusOf(payload),
    folioDeleted: Boolean(folioDeleted),
  }
}

export function listFolioNotices(db: DatabaseSync, userId: string): FolioChangeNotice[] {
  const rows = db
    .prepare(
      `select
         n.id,
         n.resource,
         n.record_id as recordId,
         n.folio_id as folioId,
         n.event_type as eventType,
         n.title,
         n.subject_label as subjectLabel,
         n.impact_json as impactJson,
         n.restore_payload_json as restorePayloadJson,
         n.created_at as createdAt,
         case when a.notice_id is null then 0 else 1 end as acknowledged
       from folio_change_notices n
       left join folio_notice_acks a on a.notice_id = n.id and a.user_id = ?
       order by n.created_at desc`,
    )
    .all(userId) as Array<{
      id: string
      resource: FolioMirrorResource
      recordId: string
      folioId: string
      eventType: FolioChangeEventType
      title: string
      subjectLabel: string
      impactJson: string
      restorePayloadJson: string
      createdAt: string
      acknowledged: number
    }>

  return rows
    .filter((row) => row.acknowledged === 0)
    .map((row) => ({
      id: row.id,
      resource: row.resource,
      recordId: row.recordId,
      folioId: row.folioId,
      eventType: row.eventType,
      title: row.title,
      subjectLabel: row.subjectLabel,
      impactLines: (() => {
        try {
          const parsed = JSON.parse(row.impactJson) as unknown
          return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
        } catch {
          return []
        }
      })(),
      restorePayload: (() => {
        if (!row.restorePayloadJson) {
          return null
        }
        try {
          const parsed = JSON.parse(row.restorePayloadJson) as unknown
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
        } catch {
          return null
        }
      })(),
      createdAt: row.createdAt,
      acknowledged: false,
    }))
}

export function acknowledgeFolioNotice(db: DatabaseSync, userId: string, noticeId: string) {
  const notice = db.prepare('select id from folio_change_notices where id = ?').get(noticeId)
  if (!notice) {
    return
  }
  db.prepare(
    `insert into folio_notice_acks(notice_id, user_id, acked_at) values(?, ?, ?)
     on conflict(notice_id, user_id) do update set acked_at = excluded.acked_at`,
  ).run(noticeId, userId, nowIso())
}

export function getFolioNotice(db: DatabaseSync, noticeId: string): FolioChangeNotice | null {
  const row = db
    .prepare(
      `select
         id, resource, record_id as recordId, folio_id as folioId, event_type as eventType,
         title, subject_label as subjectLabel, impact_json as impactJson,
         restore_payload_json as restorePayloadJson, created_at as createdAt
       from folio_change_notices where id = ?`,
    )
    .get(noticeId) as {
      id: string
      resource: FolioMirrorResource
      recordId: string
      folioId: string
      eventType: FolioChangeEventType
      title: string
      subjectLabel: string
      impactJson: string
      restorePayloadJson: string
      createdAt: string
    } | undefined
  if (!row) {
    return null
  }
  return {
    id: row.id,
    resource: row.resource,
    recordId: row.recordId,
    folioId: row.folioId,
    eventType: row.eventType,
    title: row.title,
    subjectLabel: row.subjectLabel,
    impactLines: (() => {
      try {
        const parsed = JSON.parse(row.impactJson) as unknown
        return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
      } catch {
        return []
      }
    })(),
    restorePayload: (() => {
      if (!row.restorePayloadJson) {
        return null
      }
      try {
        const parsed = JSON.parse(row.restorePayloadJson) as unknown
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
      } catch {
        return null
      }
    })(),
    createdAt: row.createdAt,
    acknowledged: false,
  }
}

export function lastFolioSyncAt(db: DatabaseSync): string | null {
  const row = db.prepare("select synced_at as syncedAt from folio_sync_state where id = 'catalog'").get() as { syncedAt: string } | undefined
  return row?.syncedAt ?? null
}

export function bindFolioId(db: DatabaseSync, table: string, recordId: string, folioId: string, payload: FolioPayload) {
  db.prepare(
    `update ${table}
     set folio_id = ?, folio_payload_json = ?, folio_deleted = 0
     where id = ?`,
  ).run(folioId, JSON.stringify(payload), recordId)
}
