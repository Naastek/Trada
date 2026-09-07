import { createId } from '../../shared/ids.js'
import { dateOnly, parseDateOnly } from '../../shared/dates.js'
import { HttpError, badRequest, notFound } from '../../shared/errors.js'
import type { Queryable } from '../../shared/types.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { lockInventoryBucket } from './inventoryService.js'

type InventoryEffectiveDateTarget = {
  id: string
  warehouse_id: string
  product_id: string
}

type LockedInventory = InventoryEffectiveDateTarget & {
  on_hand_qty_ton: string
  allocated_qty_ton: string
  frozen_qty_ton: string
  safety_stock_qty_ton: string
  balance_date: unknown
  update_time: unknown
  update_source: string
}

type ActiveSnapshot = {
  id: string
  on_hand_qty_ton: string
  allocated_qty_ton: string
  frozen_qty_ton: string
  safety_stock_qty_ton: string
  balance_date: unknown
  source: string
}

export function currentShanghaiDate(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const values = new Map(parts.map((part) => [part.type, part.value]))
  return `${values.get('year')}-${values.get('month')}-${values.get('day')}`
}

function requiredEffectiveDate(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    badRequest('库存有效日期必须是 YYYY-MM-DD 格式')
  }
  const balanceDate = parseDateOnly(value)
  if (!balanceDate) badRequest('库存有效日期必须是有效的 YYYY-MM-DD 日期')
  if (balanceDate > currentShanghaiDate()) badRequest('库存有效日期不能晚于今天')
  return balanceDate
}

function requiredReason(value: unknown): string {
  if (typeof value !== 'string') badRequest('请填写库存有效日期更正原因')
  const reason = value.trim()
  if (!reason) badRequest('请填写库存有效日期更正原因')
  if (reason.length > 500) badRequest('库存有效日期更正原因不能超过 500 个字符')
  return reason
}

type ExpectedInventoryVersion = {
  id: string
  updateTime: string
  balanceDate: string | null
}

function normalizeExpectedRows(value: unknown, ids: string[]): Map<string, ExpectedInventoryVersion> {
  if (!Array.isArray(value) || value.length !== ids.length) {
    badRequest('库存记录版本不完整，请刷新后重试')
  }
  const selectedIds = new Set(ids)
  const rows = new Map<string, ExpectedInventoryVersion>()
  for (const valueRow of value) {
    if (!valueRow || typeof valueRow !== 'object' || Array.isArray(valueRow)) {
      badRequest('库存记录版本格式不正确')
    }
    const row = valueRow as Record<string, unknown>
    const id = typeof row.id === 'string' ? row.id.trim() : ''
    if (!id || !selectedIds.has(id) || rows.has(id)) badRequest('库存记录版本格式不正确')
    if (typeof row.updateTime !== 'string' || !Number.isFinite(Date.parse(row.updateTime))) {
      badRequest('库存记录更新时间格式不正确，请刷新后重试')
    }
    if (row.balanceDate !== null && (
      typeof row.balanceDate !== 'string'
      || !/^\d{4}-\d{2}-\d{2}$/.test(row.balanceDate)
      || !parseDateOnly(row.balanceDate)
    )) {
      badRequest('库存记录有效日期格式不正确，请刷新后重试')
    }
    rows.set(id, { id, updateTime: row.updateTime, balanceDate: row.balanceDate as string | null })
  }
  return rows
}

function timestampMillis(value: unknown): number | null {
  const timestamp = value instanceof Date ? value.getTime() : Date.parse(String(value ?? ''))
  return Number.isFinite(timestamp) ? timestamp : null
}

function numericIdentity(value: unknown): string | null {
  const matched = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(String(value ?? '').trim())
  if (!matched) return null
  const integer = matched[2].replace(/^0+(?=\d)/, '')
  const fraction = (matched[3] ?? '').replace(/0+$/, '')
  return `${matched[1] === '-' ? '-' : ''}${integer}${fraction ? `.${fraction}` : ''}`
}

function sameSnapshotQuantities(snapshot: ActiveSnapshot, inventory: LockedInventory): boolean {
  return numericIdentity(snapshot.on_hand_qty_ton) === numericIdentity(inventory.on_hand_qty_ton)
    && numericIdentity(snapshot.allocated_qty_ton) === numericIdentity(inventory.allocated_qty_ton)
    && numericIdentity(snapshot.frozen_qty_ton) === numericIdentity(inventory.frozen_qty_ton)
    && numericIdentity(snapshot.safety_stock_qty_ton) === numericIdentity(inventory.safety_stock_qty_ton)
}

async function isCorrectionSnapshotForInventory(client: Queryable, snapshotId: string, inventoryId: string): Promise<boolean> {
  const audit = await client.query<{ exists: number }>(
    `select 1 as exists
     from operation_logs
     where object_type = 'inventory'
       and object_id = $1
       and action_type = 'inventory_effective_date_correction'
       and new_value ->> 'inventorySnapshotId' = $2
     limit 1`,
    [inventoryId, snapshotId],
  )
  return Boolean(audit.rows[0])
}

function compareTargets(left: InventoryEffectiveDateTarget, right: InventoryEffectiveDateTarget) {
  return left.warehouse_id.localeCompare(right.warehouse_id)
    || left.product_id.localeCompare(right.product_id)
    || left.id.localeCompare(right.id)
}

/**
 * Corrects the business-effective date of existing inventory records without
 * changing any inventory quantity or removing their existing snapshots.
 * Called inside the automatic-calculation transaction.
 */
export async function correctInventoryEffectiveDates(
  client: Queryable,
  userId: string | undefined,
  ids: string[],
  input: { balanceDate: unknown; reason: unknown; expectedRows: unknown },
) {
  const balanceDate = requiredEffectiveDate(input.balanceDate)
  const reason = requiredReason(input.reason)
  const expectedRows = normalizeExpectedRows(input.expectedRows, ids)
  const placeholders = ids.map((_, index) => `$${index + 1}`).join(', ')
  const selected = await client.query<InventoryEffectiveDateTarget>(
    `select id, warehouse_id, product_id
     from inventories
     where id in (${placeholders})`,
    ids,
  )
  const selectedById = new Map(selected.rows.map((row) => [row.id, row]))
  for (const id of ids) {
    if (!selectedById.has(id)) notFound('库存记录不存在')
  }
  const targets = ids.map((id) => selectedById.get(id)!).sort(compareTargets)
  const buckets = new Set<string>()
  for (const target of targets) {
    const bucket = `${target.warehouse_id}\u0000${target.product_id}`
    if (buckets.has(bucket)) badRequest('批量库存有效日期修改不能包含重复的仓库和产品组合')
    buckets.add(bucket)
  }

  let previousBucket = ''
  for (const target of targets) {
    const bucket = `${target.warehouse_id}\u0000${target.product_id}`
    if (bucket === previousBucket) continue
    await lockInventoryBucket(client, target.warehouse_id, target.product_id)
    previousBucket = bucket
  }

  const lockedRows: LockedInventory[] = []
  for (const target of targets) {
    const current = await client.query<LockedInventory>(
      `select id,
              warehouse_id,
              product_id,
              on_hand_qty_ton,
              allocated_qty_ton,
              frozen_qty_ton,
              safety_stock_qty_ton,
              to_char(balance_date, 'YYYY-MM-DD') as balance_date,
              update_time,
              update_source
       from inventories
       where id = $1
       for update`,
      [target.id],
    )
    const row = current.rows[0]
    if (!row) notFound('库存记录不存在')
    if (row.warehouse_id !== target.warehouse_id || row.product_id !== target.product_id) {
      badRequest('库存记录已变化，请刷新后重试')
    }
    const expected = expectedRows.get(row.id)!
    const currentBalanceDate = row.balance_date ? dateOnly(row.balance_date) : null
    if (currentBalanceDate !== expected.balanceDate || timestampMillis(row.update_time) !== timestampMillis(expected.updateTime)) {
      throw new HttpError(409, '库存记录已更新，请刷新后重试')
    }
    lockedRows.push(row)
  }

  const corrections: Array<{
    row: LockedInventory
    supersededSnapshotId: string | null
    legacySnapshotMissing: boolean
    retainedHistorySnapshotId: string | null
  }> = []
  for (const row of lockedRows) {
    const activeSnapshotResult = await client.query<ActiveSnapshot>(
      `select id,
              on_hand_qty_ton,
              allocated_qty_ton,
              frozen_qty_ton,
              safety_stock_qty_ton,
              to_char(balance_date, 'YYYY-MM-DD') as balance_date,
              source
       from inventory_snapshots
       where warehouse_id = $1
         and product_id = $2
         and superseded_at is null
       order by snapshot_at desc, id desc
       limit 1
       for update`,
      [row.warehouse_id, row.product_id],
    )
    const activeSnapshot = activeSnapshotResult.rows[0] ?? null
    if (!activeSnapshot) {
      const history = await client.query<{ count: number }>(
        `select count(*)::int as count
         from inventory_snapshots
         where warehouse_id = $1
           and product_id = $2`,
        [row.warehouse_id, row.product_id],
      )
      if (Number(history.rows[0]?.count ?? 0) > 0) {
        throw new HttpError(409, '库存历史快照已被替代，请刷新后核对')
      }
      corrections.push({ row, supersededSnapshotId: null, legacySnapshotMissing: true, retainedHistorySnapshotId: null })
      continue
    }
    const snapshotBalanceDate = activeSnapshot.balance_date ? dateOnly(activeSnapshot.balance_date) : null
    const sourceMatches = activeSnapshot.source === row.update_source
      || (activeSnapshot.source === 'manual_date_correction'
        && await isCorrectionSnapshotForInventory(client, activeSnapshot.id, row.id))
    const currentBalanceDate = row.balance_date ? dateOnly(row.balance_date) : null
    const matchesCurrent = snapshotBalanceDate === currentBalanceDate
      && sameSnapshotQuantities(activeSnapshot, row) && sourceMatches
    const shipmentReference = await client.query<{ exists: number }>(
      'select 1 as exists from shipments where inventory_entry_snapshot_id = $1 limit 1',
      [activeSnapshot.id],
    )
    if (shipmentReference.rows[0]) {
      throw new HttpError(409, '该库存快照已用于实际入库，不能修改有效日期')
    }
    if (!matchesCurrent) {
      // Compare stored timestamps in PostgreSQL so sub-millisecond ordering is
      // not lost through the pg driver's JavaScript Date conversion.
      const chronology = await client.query<{ predates_inventory_update: boolean }>(
        `select s.snapshot_at < i.update_time as predates_inventory_update
         from inventory_snapshots s join inventories i on i.id = $2
         where s.id = $1`,
        [activeSnapshot.id, row.id],
      )
      // A strictly older balance is historical evidence, not the current row's
      // snapshot. Preserve it verbatim and anchor the correction to the locked
      // current inventory instead. Never search backwards for a convenient match.
      const isEarlierHistory = sourceMatches && snapshotBalanceDate && currentBalanceDate
        && snapshotBalanceDate < currentBalanceDate && snapshotBalanceDate < balanceDate
        && chronology.rows[0]?.predates_inventory_update === true
      if (!isEarlierHistory) {
        throw new HttpError(409, '库存历史快照与当前库存不一致，无法安全关联；请联系管理员核对历史记录')
      }
      corrections.push({
        row, supersededSnapshotId: null, legacySnapshotMissing: false, retainedHistorySnapshotId: activeSnapshot.id,
      })
      continue
    }
    corrections.push({ row, supersededSnapshotId: activeSnapshot.id, legacySnapshotMissing: false, retainedHistorySnapshotId: null })
  }

  const correctedRows = []
  for (const { row, supersededSnapshotId, legacySnapshotMissing, retainedHistorySnapshotId } of corrections) {
    const oldBalanceDate = row.balance_date ? dateOnly(row.balance_date) : null
    await client.query(
      `update inventories
       set balance_date = $2::date,
           update_time = now(),
           updated_at = now()
       where id = $1`,
      [row.id, balanceDate],
    )
    const snapshotId = createId('IS')
    await client.query(
      `insert into inventory_snapshots
        (id, warehouse_id, product_id, on_hand_qty_ton, allocated_qty_ton, frozen_qty_ton,
         safety_stock_qty_ton, balance_date, source, operator_id, reason)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 'manual_date_correction', $9, $10)`,
      [
        snapshotId,
        row.warehouse_id,
        row.product_id,
        row.on_hand_qty_ton,
        row.allocated_qty_ton,
        row.frozen_qty_ton,
        row.safety_stock_qty_ton,
        balanceDate,
        userId ?? null,
        reason,
      ],
    )
    if (supersededSnapshotId) {
      const superseded = await client.query(
        `update inventory_snapshots
         set superseded_at = now()
         where id = $1
           and superseded_at is null`,
        [supersededSnapshotId],
      )
      if (superseded.rowCount !== 1) {
        throw new HttpError(409, '库存历史快照已更新，请刷新后重试')
      }
    }
    await logOperation(client, {
      userId,
      actionType: 'inventory_effective_date_correction',
      objectType: 'inventory',
      objectId: row.id,
      oldValue: { balanceDate: oldBalanceDate, inventorySnapshotId: supersededSnapshotId },
      newValue: {
        balanceDate,
        inventorySnapshotId: snapshotId,
        supersededSnapshotId,
        legacySnapshotMissing,
        retainedHistorySnapshotId,
      },
      reason,
    })
    correctedRows.push({
      id: row.id,
      warehouseId: row.warehouse_id,
      productId: row.product_id,
      previousBalanceDate: oldBalanceDate,
      balanceDate,
      inventorySnapshotId: snapshotId,
      supersededSnapshotId,
      legacySnapshotMissing,
      retainedHistorySnapshotId,
    })
  }
  return correctedRows
}
