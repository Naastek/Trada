import { describe, expect, it, vi } from 'vitest'

import type { Queryable, TransactionCapable } from '../../shared/types.js'
import { deleteShipment, undoShipmentInventoryEntry, updateShipment } from './shipmentService.js'

type QueryResult = {
  rows: Array<Record<string, unknown>>
  rowCount: number
}

function result(rows: Array<Record<string, unknown>> = []): QueryResult {
  return { rows, rowCount: rows.length }
}

function shipmentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'SHIP-RACE',
    shipment_code: 'SHIP-RACE',
    product_id: 'SKU-001',
    quantity_ton: '16.000',
    origin: '印尼',
    destination_port: '上海',
    target_warehouse_id: 'WH-001',
    eta: '2026-06-01',
    arrival_delay_days: 0,
    customs_inspection_days: 0,
    customs_days: 0,
    ciq_days: 0,
    port_to_warehouse_days: 0,
    expected_arrival_date: '2026-06-01',
    expected_customs_inspection_complete_date: '2026-06-01',
    expected_customs_complete_date: '2026-06-01',
    expected_ciq_certification_date: '2026-06-01',
    expected_warehouse_date: '2026-06-01',
    expected_available_date: '2026-06-01',
    remark: null,
    status: 'planned',
    inventory_entered_at: null,
    ...overrides,
  }
}

describe('updateShipment', () => {
  it('preserves imported ETD, booking number, and vessel when a later manual edit omits them', async () => {
    const existing = shipmentRow({
      etd: '2026-05-01',
      booking_no: 'BC-9',
      vessel_name: 'VESSEL 9',
      import_source_key: 'xsy',
    })
    let persistedValues: unknown[] | undefined
    const client = {
      query: vi.fn(async (sql: string, values?: unknown[]) => {
        if (sql === 'begin' || sql === 'commit' || sql === 'rollback') return result()
        if (sql.includes('for update')) return result([existing])
        if (sql === 'select value_json from parameters where key = $1') return result()
        if (sql === 'select kind from business_calendar_days where date = $1') return result()
        if (sql === "select box_weight_kg from products where id = $1 and status = 'active' for share") return result([{ box_weight_kg: '16' }])
        if (sql === "select port_name from warehouses where id = $1 and status = 'active'") return result([{ port_name: '上海' }])
        if (sql.includes('update shipments')) {
          persistedValues = values
          return result()
        }
        if (sql.includes('insert into operation_logs')) return result()
        throw new Error(`Unexpected query: ${sql}`)
      }),
      release: vi.fn(),
    }
    const pool = { connect: vi.fn(async () => client), query: client.query } as unknown as Queryable & TransactionCapable

    await updateShipment(pool, 'USER-ADMIN', 'SHIP-RACE', { eta: '2026-06-02' })

    expect(persistedValues?.slice(0, 11)).toEqual([
      'SHIP-RACE', 'SHIP-RACE', 'SKU-001', '16.000', '印尼', '上海', 'WH-001', '2026-05-01', '2026-06-02', 'BC-9', 'VESSEL 9',
    ])
  })

  it('rejects inventory-field edits when a concurrent inventory entry is visible under the row lock', async () => {
    const unlockedRead = shipmentRow()
    const lockedRead = shipmentRow({ inventory_entered_at: '2026-06-02T08:00:00Z' })
    const queries: string[] = []
    const client = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql)
        if (sql === 'begin' || sql === 'commit' || sql === 'rollback') return result()
        if (sql.includes('for update')) return result([lockedRead])
        if (sql === 'select * from shipments where id = $1') return result([unlockedRead])
        if (sql === 'select value_json from parameters where key = $1') return result()
        if (sql === 'select kind from business_calendar_days where date = $1') return result()
        if (sql === "select box_weight_kg from products where id = $1 and status = 'active' for share") return result([{ box_weight_kg: '16' }])
        if (sql === "select port_name from warehouses where id = $1 and status = 'active'") return result([{ port_name: '上海' }])
        if (sql.includes('update shipments')) return result()
        if (sql.includes('insert into operation_logs')) return result()
        throw new Error(`Unexpected query: ${sql}`)
      }),
      release: vi.fn(),
    }
    const pool = {
      connect: vi.fn(async () => client),
      query: client.query,
    } as unknown as Queryable & TransactionCapable

    await expect(
      updateShipment(pool, 'USER-ADMIN', 'SHIP-RACE', { quantityTon: '18.000' }),
    ).rejects.toThrow('船期已录入库存，请先撤销库存录入后再修改产品、数量或目标仓')

    expect(queries.some((sql) => sql.includes('for update'))).toBe(true)
    expect(queries.some((sql) => sql.includes('update shipments'))).toBe(false)
    expect(queries).toContain('rollback')
  })
})

describe('deleteShipment', () => {
  it('rejects deleting when a concurrent inventory entry is visible under the row lock', async () => {
    const unlockedRead = shipmentRow()
    const lockedRead = shipmentRow({ inventory_entered_at: '2026-06-02T08:00:00Z' })
    const queries: string[] = []
    const state = {
      shipmentDeleted: false,
      inventoryOnHandQtyTon: 26,
    }
    const client = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql)
        if (sql === 'begin' || sql === 'commit' || sql === 'rollback') return result()
        if (sql.includes('for update')) return result([lockedRead])
        if (sql === 'select * from shipments where id = $1') return result([unlockedRead])
        if (sql === 'delete from shipments where id = $1') {
          state.shipmentDeleted = true
          return result()
        }
        if (sql.includes('insert into operation_logs')) return result()
        throw new Error(`Unexpected query: ${sql}`)
      }),
      release: vi.fn(),
    }
    const pool = {
      connect: vi.fn(async () => client),
      query: client.query,
    } as unknown as Queryable & TransactionCapable

    await expect(deleteShipment(pool, 'USER-ADMIN', 'SHIP-RACE')).rejects.toThrow('船期已录入库存，请先撤销库存录入后再删除')

    expect(queries.some((sql) => sql.includes('for update'))).toBe(true)
    expect(queries.some((sql) => sql === 'delete from shipments where id = $1')).toBe(false)
    expect(queries).toContain('rollback')
    expect(state.shipmentDeleted).toBe(false)
    expect(state.inventoryOnHandQtyTon).toBe(26)
  })
})

describe('undoShipmentInventoryEntry', () => {
  it('rejects undo when a concurrent alignment snapshot becomes visible under the inventory lock', async () => {
    const enteredShipment = shipmentRow({
      inventory_entered_at: '2026-06-02T08:00:00Z',
      inventory_entered_by: 'USER-ADMIN',
      inventory_entry_snapshot_id: 'IS-SHIP-RACE',
    })
    const queries: string[] = []
    const state = {
      inventoryLockHeldBeforeGuard: false,
      undoApplied: false,
      shipmentCleared: false,
      inventoryOnHandQtyTon: 40,
    }
    const client = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql)
        if (sql === 'begin' || sql === 'commit' || sql === 'rollback') return result()
        if (sql.includes('for update') && sql.includes('from shipments')) return result([enteredShipment])
        if (sql.startsWith('select pg_advisory_xact_lock')) {
          state.inventoryLockHeldBeforeGuard = true
          return result()
        }
        if (sql.includes('select exists(') && sql.includes('from inventory_snapshots newer')) {
          return result([{ has_newer: state.inventoryLockHeldBeforeGuard }])
        }
        if (sql === "select 1 from warehouses where id = $1 and status = 'active'") return result([{ '?column?': 1 }])
        if (sql === "select box_weight_kg from products where id = $1 and status = 'active' for share") return result([{ box_weight_kg: '16' }])
        if (sql.includes('from inventories') && sql.includes('for update')) {
          return result([
            {
              id: 'INV-SHIP-RACE',
              warehouse_id: 'WH-001',
              product_id: 'SKU-001',
              on_hand_qty_ton: String(state.inventoryOnHandQtyTon),
              allocated_qty_ton: '0.000',
              frozen_qty_ton: '0.000',
              safety_stock_qty_ton: '0.000',
              expiry_date: null,
              balance_date: '2026-06-02',
              update_source: 'manual_alignment',
              status: 'normal',
            },
          ])
        }
        if (sql.includes('insert into inventories')) {
          state.undoApplied = true
          state.inventoryOnHandQtyTon = 24
          return result()
        }
        if (sql.includes('insert into inventory_snapshots')) return result()
        if (sql.includes('inventory_entered_at = null')) {
          state.shipmentCleared = true
          return result([shipmentRow({ inventory_entered_at: null, inventory_entry_snapshot_id: null })])
        }
        if (sql.includes('insert into operation_logs')) return result()
        throw new Error(`Unexpected query: ${sql}`)
      }),
      release: vi.fn(),
    }
    const pool = {
      connect: vi.fn(async () => client),
      query: client.query,
    } as unknown as Queryable & TransactionCapable

    await expect(undoShipmentInventoryEntry(pool, 'USER-ADMIN', 'SHIP-RACE')).rejects.toThrow(
      '该库存已被后续调整覆盖，请先手动核对后再撤销',
    )

    const inventoryLockIndex = queries.findIndex((sql) => sql.startsWith('select pg_advisory_xact_lock'))
    const undoGuardIndex = queries.findIndex((sql) => sql.includes('select exists('))
    expect(inventoryLockIndex).toBeGreaterThan(-1)
    expect(undoGuardIndex).toBeGreaterThan(inventoryLockIndex)
    expect(queries).toContain('rollback')
    expect(state.undoApplied).toBe(false)
    expect(state.shipmentCleared).toBe(false)
    expect(state.inventoryOnHandQtyTon).toBe(40)
  })
})
