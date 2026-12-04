import { randomUUID } from 'node:crypto'
import type { QueryResultRow } from 'pg'
import { ensureContractHierarchyAndM2mSchema, type Queryable } from './sequences.js'

export type SupplyLinkDeliveryMode = 'port_warehouse' | 'direct_ship'
export type SupplyLinkCostSourceMode = 'contract_tier' | 'warehouse_pool_mwac'
export type SupplyLinkStatus = 'active' | 'released'

export interface FolioContractSupplyLink {
  id: string
  purchaseContractId: string | null
  purchaseContractProductId: string | null
  salesContractId: string
  salesContractProductId: string | null
  productId: string
  deliveryMode: SupplyLinkDeliveryMode
  targetWarehouseFolioId: string | null
  costSourceMode: SupplyLinkCostSourceMode
  explicitFxRate: number | null
  plannedQuantity: number | null
  plannedUnit: string | null
  note: string | null
  status: SupplyLinkStatus
  createdBy: string | null
  createdAt: string
  updatedAt: string
}

export interface CreateFolioContractSupplyLinkInput {
  id?: string
  purchaseContractId?: string | null
  purchaseContractProductId?: string | null
  salesContractId: string
  salesContractProductId?: string | null
  productId: string
  deliveryMode?: SupplyLinkDeliveryMode
  targetWarehouseFolioId?: string | null
  costSourceMode?: SupplyLinkCostSourceMode
  explicitFxRate?: number | null
  plannedQuantity?: number | null
  plannedUnit?: string | null
  note?: string | null
  createdBy?: string | null
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string') return value
  return new Date().toISOString()
}

function mapSupplyLinkRow(row: QueryResultRow): FolioContractSupplyLink {
  return {
    id: String(row.id),
    purchaseContractId: row.purchase_contract_id ? String(row.purchase_contract_id) : null,
    purchaseContractProductId: row.purchase_contract_product_id ? String(row.purchase_contract_product_id) : null,
    salesContractId: String(row.sales_contract_id),
    salesContractProductId: row.sales_contract_product_id ? String(row.sales_contract_product_id) : null,
    productId: String(row.product_id),
    deliveryMode: row.delivery_mode === 'direct_ship' ? 'direct_ship' : 'port_warehouse',
    targetWarehouseFolioId: row.target_warehouse_folio_id ? String(row.target_warehouse_folio_id) : null,
    costSourceMode: row.cost_source_mode === 'warehouse_pool_mwac' ? 'warehouse_pool_mwac' : 'contract_tier',
    explicitFxRate: row.explicit_fx_rate == null ? null : Number(row.explicit_fx_rate),
    plannedQuantity: row.planned_quantity == null ? null : Number(row.planned_quantity),
    plannedUnit: row.planned_unit ? String(row.planned_unit) : null,
    note: row.note ? String(row.note) : null,
    status: row.status === 'released' ? 'released' : 'active',
    createdBy: row.created_by ? String(row.created_by) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  }
}

export async function listFolioContractSupplyLinks(
  client: Queryable,
  filters: {
    purchaseContractId?: string
    salesContractId?: string
    productId?: string
    status?: SupplyLinkStatus
  } = {},
): Promise<FolioContractSupplyLink[]> {
  await ensureContractHierarchyAndM2mSchema(client)
  const conditions: string[] = []
  const params: unknown[] = []
  if (filters.purchaseContractId) {
    params.push(filters.purchaseContractId)
    conditions.push(`purchase_contract_id = $${params.length}`)
  }
  if (filters.salesContractId) {
    params.push(filters.salesContractId)
    conditions.push(`sales_contract_id = $${params.length}`)
  }
  if (filters.productId) {
    params.push(filters.productId)
    conditions.push(`product_id = $${params.length}`)
  }
  if (filters.status) {
    params.push(filters.status)
    conditions.push(`status = $${params.length}`)
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
  const rows = (
    await client.query<QueryResultRow>(
      `SELECT * FROM folio.contract_supply_links ${where} ORDER BY created_at ASC, id ASC`,
      params,
    )
  ).rows
  return rows.map(mapSupplyLinkRow)
}

export async function createFolioContractSupplyLink(
  client: Queryable,
  input: CreateFolioContractSupplyLinkInput,
): Promise<FolioContractSupplyLink> {
  await ensureContractHierarchyAndM2mSchema(client)
  const costSourceMode: SupplyLinkCostSourceMode = input.costSourceMode ?? 'contract_tier'
  const deliveryMode: SupplyLinkDeliveryMode = input.deliveryMode ?? 'port_warehouse'

  if (costSourceMode === 'contract_tier' && !input.purchaseContractId) {
    throw new Error('指定源采购合同模式下必须选择采购合同')
  }
  if (costSourceMode === 'warehouse_pool_mwac' && !input.targetWarehouseFolioId) {
    throw new Error('混放备库池模式下必须指定目标港口大仓')
  }
  if (input.plannedQuantity !== null && input.plannedQuantity !== undefined && input.plannedQuantity <= 0) {
    throw new Error('计划预占数量必须大于 0')
  }
  if (input.explicitFxRate !== null && input.explicitFxRate !== undefined && input.explicitFxRate <= 0) {
    throw new Error('显式锁汇汇率必须大于 0')
  }

  // Validate sales contract (must exist, be active sale contract, and NOT framework / override addendum)
  const salesRow = (
    await client.query<
      QueryResultRow & { id: string; contract_kind: string; document_nature: string; addendum_mode: string | null; status: string }
    >(
      `SELECT id, contract_kind, document_nature, addendum_mode, status FROM folio.contracts WHERE id = $1 LIMIT 1`,
      [input.salesContractId],
    )
  ).rows[0]
  if (!salesRow || salesRow.status === 'deleted') {
    throw new Error('销售合同不存在或已删除')
  }
  if (salesRow.contract_kind !== 'sale') {
    throw new Error('目标合同不是销售合同')
  }
  if (salesRow.document_nature === 'framework') {
    throw new Error('FRAMEWORK_CONTRACT_DIRECT_FULFILLMENT_FORBIDDEN: 框架合同不可直接建立配货预占，请选择具体执行子单')
  }
  if (salesRow.document_nature === 'addendum' && salesRow.addendum_mode === 'override') {
    throw new Error('修订覆盖型补充协议已并入父合同，不可单独建立配货预占')
  }

  if (input.purchaseContractId) {
    const purchaseRow = (
      await client.query<
        QueryResultRow & { id: string; contract_kind: string; document_nature: string; addendum_mode: string | null; status: string }
      >(
        `SELECT id, contract_kind, document_nature, addendum_mode, status FROM folio.contracts WHERE id = $1 LIMIT 1`,
        [input.purchaseContractId],
      )
    ).rows[0]
    if (!purchaseRow || purchaseRow.status === 'deleted') {
      throw new Error('采购合同不存在或已删除')
    }
    if (purchaseRow.contract_kind !== 'purchase') {
      throw new Error('源合同不是采购合同')
    }
    if (purchaseRow.document_nature === 'framework') {
      throw new Error('FRAMEWORK_CONTRACT_DIRECT_FULFILLMENT_FORBIDDEN: 框架合同不可直接建立配货预占，请选择具体执行子单')
    }
    if (purchaseRow.document_nature === 'addendum' && purchaseRow.addendum_mode === 'override') {
      throw new Error('修订覆盖型补充协议已并入父合同，不可单独建立配货预占')
    }
  }

  const id = input.id ?? randomUUID()
  const row = (
    await client.query<QueryResultRow>(
      `INSERT INTO folio.contract_supply_links (
        id, purchase_contract_id, purchase_contract_product_id, sales_contract_id, sales_contract_product_id,
        product_id, delivery_mode, target_warehouse_folio_id, cost_source_mode, explicit_fx_rate,
        planned_quantity, planned_unit, note, status, created_by
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'active',$14)
      RETURNING *`,
      [
        id,
        input.purchaseContractId ?? null,
        input.purchaseContractProductId ?? null,
        input.salesContractId,
        input.salesContractProductId ?? null,
        input.productId,
        deliveryMode,
        input.targetWarehouseFolioId ?? null,
        costSourceMode,
        input.explicitFxRate ?? null,
        input.plannedQuantity ?? null,
        input.plannedUnit ?? null,
        input.note?.trim() || null,
        input.createdBy ?? null,
      ],
    )
  ).rows[0]!

  return mapSupplyLinkRow(row)
}

export async function updateFolioContractSupplyLink(
  client: Queryable,
  id: string,
  patch: {
    plannedQuantity?: number | null
    plannedUnit?: string | null
    deliveryMode?: SupplyLinkDeliveryMode
    targetWarehouseFolioId?: string | null
    costSourceMode?: SupplyLinkCostSourceMode
    explicitFxRate?: number | null
    note?: string | null
    status?: SupplyLinkStatus
  },
): Promise<FolioContractSupplyLink> {
  await ensureContractHierarchyAndM2mSchema(client)
  const existing = (
    await client.query<QueryResultRow>(`SELECT * FROM folio.contract_supply_links WHERE id = $1 LIMIT 1`, [id])
  ).rows[0]
  if (!existing) throw new Error('采销预占关联不存在')

  const nextPlanned = patch.plannedQuantity !== undefined ? patch.plannedQuantity : (existing.planned_quantity == null ? null : Number(existing.planned_quantity))
  if (nextPlanned !== null && nextPlanned <= 0) throw new Error('计划预占数量必须大于 0')
  const nextFx = patch.explicitFxRate !== undefined ? patch.explicitFxRate : (existing.explicit_fx_rate == null ? null : Number(existing.explicit_fx_rate))
  if (nextFx !== null && nextFx <= 0) throw new Error('显式锁汇汇率必须大于 0')

  const row = (
    await client.query<QueryResultRow>(
      `UPDATE folio.contract_supply_links
       SET planned_quantity = $2,
           planned_unit = $3,
           delivery_mode = $4,
           target_warehouse_folio_id = $5,
           cost_source_mode = $6,
           explicit_fx_rate = $7,
           note = $8,
           status = $9,
           updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [
        id,
        nextPlanned,
        patch.plannedUnit !== undefined ? patch.plannedUnit : existing.planned_unit,
        patch.deliveryMode ?? existing.delivery_mode,
        patch.targetWarehouseFolioId !== undefined ? patch.targetWarehouseFolioId : existing.target_warehouse_folio_id,
        patch.costSourceMode ?? existing.cost_source_mode,
        nextFx,
        patch.note !== undefined ? (patch.note?.trim() || null) : existing.note,
        patch.status ?? existing.status,
      ],
    )
  ).rows[0]!

  return mapSupplyLinkRow(row)
}

export async function releaseFolioContractSupplyLink(client: Queryable, id: string): Promise<FolioContractSupplyLink> {
  return updateFolioContractSupplyLink(client, id, { status: 'released' })
}
