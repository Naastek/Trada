import ExcelJS from 'exceljs'
import { describe, expect, it, vi } from 'vitest'

import type { Queryable } from '../../shared/types.js'
import {
  confirmXsyShipmentImport,
  getXsyMappings,
  previewXsyShipmentImportResponse,
  putXsyMappings,
  xsyBusinessDate,
} from './shipmentXsyImportService.js'

async function workbookWithXsyRow(options: { quantityResult?: unknown; includeDirectory?: boolean; rows?: number; eta?: Date; plainBlankQuantity?: boolean } = {}) {
  const workbook = new ExcelJS.Workbook()
  workbook.addWorksheet('计划')
  const sheet = workbook.addWorksheet('XSY 2026')
  const headers = [
    "Buyer's Name", 'Sales Contract No', 'CIF PRICE', 'PRODUCT', 'PRODUCT 2', 'Vessel Name', 'Port of Loading', 'Year',
    'ETD POL', 'ETD POL (MONTH)', 'Port of Discharge', 'ETA POD', 'ETA POD (MONTH)', 'CARRIER', 'No. of FCLs',
    'Quantity (MT)', 'BC NO', 'BL NO.', 'AASTAR Invoice No', 'Shipment Remarks', 'Producer', 'Document Remarks',
    'AWB (INDO)', 'AWB (SIN)', 'CONTAINER TYPE', 'REMARK', 'ARRIVAL (WEEK)', 'PRODUCTION DATE', 'PRODUCTION (WEEK)',
  ]
  sheet.addRow(headers)
  const sourceRow = [
    'XSY', 'SC-1', 1000, 'External product', 'External product base', 'VESSEL 1', 'JKT', 2026,
    new Date('2026-07-01T00:00:00Z'), '', 'SHANGHAI', options.eta ?? new Date('2099-08-01T00:00:00Z'), '', 'Carrier', 2,
    options.plainBlankQuantity ? '' : { formula: '=broken()', result: options.quantityResult ?? '#N/A' }, 'BC-100', 'BL-1', 'INV-1', 'PLAN', '', '', '', '', "20'GP",
  ]
  for (let index = 0; index < (options.rows ?? 1); index += 1) sheet.addRow(sourceRow)
  if (options.includeDirectory !== false) {
    const directory = workbook.addWorksheet('Directory (2)')
    directory.addRow(['PRODUCT', 'CONTAINER TYPE', 'MT PER CTR'])
    directory.addRow(['External product base', "20'GP", 20])
  }
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

function queryable(query: (sql: string, values?: unknown[]) => unknown): Queryable {
  return { query: vi.fn(async (sql: string, values?: unknown[]) => query(sql, values)) } as unknown as Queryable
}

describe('XSY shipment workbook import', () => {
  it('uses the Asia/Shanghai business date across the UTC midnight boundary', () => {
    expect(xsyBusinessDate(new Date('2026-07-24T15:59:59.999Z'))).toBe('2026-07-24')
    expect(xsyBusinessDate(new Date('2026-07-24T16:00:00.000Z'))).toBe('2026-07-25')
  })

  it('uses Directory (2) to recalculate a cached #N/A Quantity (MT) formula without reading the first sheet', async () => {
    const pool = queryable((sql) => {
      if (sql.includes('from shipment_import_mappings')) return { rows: [], rowCount: 0 }
      if (sql.includes('from shipment_import_mapping_revisions')) return { rows: [], rowCount: 0 }
      if (sql.includes('from shipments where import_source_key')) return { rows: [], rowCount: 0 }
      throw new Error(`unexpected query: ${sql}`)
    })

    const response = await previewXsyShipmentImportResponse(pool, await workbookWithXsyRow())

    expect(response.source).toMatchObject({ kind: 'xsy', sheetName: 'XSY 2026', businessDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), formula: { recalculatedRows: 1, validRows: 1, missingRows: 0 } })
    expect(response.rows[0]).toMatchObject({ sourceRow: 2, disposition: 'blocked', reason: 'row_validation_failed', bookingNo: 'BC-100', productValue: 'External product', product2Value: 'External product base', portOfDischarge: 'SHANGHAI', quantityTon: '40.000', etd: '2026-07-01', eta: '2099-08-01' })
    expect(response.rows[0]).not.toHaveProperty('shipmentCode')
    expect(response.errors.map((issue) => issue.code)).toEqual(['XSY_PRODUCT_UNMAPPED', 'XSY_PORT_UNMAPPED'])
  })

  it('keeps a formula row blocking when the Directory (2) lookup is unavailable', async () => {
    const pool = queryable((sql) => {
      if (sql.includes('from shipment_import_mappings')) return { rows: [], rowCount: 0 }
      if (sql.includes('from shipment_import_mapping_revisions')) return { rows: [], rowCount: 0 }
      if (sql.includes('from shipments where import_source_key')) return { rows: [], rowCount: 0 }
      throw new Error(`unexpected query: ${sql}`)
    })

    const response = await previewXsyShipmentImportResponse(pool, await workbookWithXsyRow({ includeDirectory: false }))

    expect(response.source.formula).toEqual({ recalculatedRows: 0, validRows: 0, missingRows: 1 })
    expect(response.errors.map((issue) => issue.code)).toContain('XSY_QUANTITY_LOOKUP_MISSING')
  })

  it('uses the Directory value rather than a stale numeric formula cache', async () => {
    const pool = queryable((sql) => {
      if (sql.includes('from shipment_import_mappings')) return { rows: [], rowCount: 0 }
      if (sql.includes('from shipment_import_mapping_revisions')) return { rows: [], rowCount: 0 }
      if (sql.includes('from shipments where import_source_key')) return { rows: [], rowCount: 0 }
      throw new Error(`unexpected query: ${sql}`)
    })

    const response = await previewXsyShipmentImportResponse(pool, await workbookWithXsyRow({ quantityResult: 999 }))

    expect(response.rows[0]).toMatchObject({ quantityTon: '40.000', warningCodes: ['XSY_QUANTITY_CACHE_MISMATCH'] })
  })

  it('also recalculates a plain blank Quantity (MT) cell when the Directory lookup is available', async () => {
    const pool = queryable((sql) => {
      if (sql.includes('from shipment_import_mappings')) return { rows: [], rowCount: 0 }
      if (sql.includes('from shipment_import_mapping_revisions')) return { rows: [], rowCount: 0 }
      if (sql.includes('from shipments where import_source_key')) return { rows: [], rowCount: 0 }
      throw new Error(`unexpected query: ${sql}`)
    })

    const response = await previewXsyShipmentImportResponse(pool, await workbookWithXsyRow({ plainBlankQuantity: true }))

    expect(response.source.formula).toMatchObject({ recalculatedRows: 1, validRows: 1, missingRows: 0 })
    expect(response.rows[0]).toMatchObject({ quantityTon: '40.000' })
  })

  it('keeps exact duplicate supplier rows distinct in the preview', async () => {
    const pool = queryable((sql) => {
      if (sql.includes('from shipment_import_mappings')) {
        return {
          rows: [
            {
              kind: 'product',
              source_value: 'External product',
              normalized_value: 'EXTERNAL PRODUCT',
              resolution: 'mapped',
              target_id: 'PRODUCT-1',
              updated_at: new Date(),
              target_label: 'Product 1',
              target_active: true,
            },
            {
              kind: 'port',
              source_value: 'SHANGHAI',
              normalized_value: 'SHANGHAI',
              resolution: 'mapped',
              target_id: 'WAREHOUSE-1',
              updated_at: new Date(),
              target_label: 'Warehouse 1',
              target_active: true,
            },
          ],
          rowCount: 2,
        }
      }
      if (sql.includes('from shipment_import_mapping_revisions')) return { rows: [], rowCount: 0 }
      if (sql.includes('from shipments where import_source_key')) return { rows: [], rowCount: 0 }
      throw new Error(`unexpected query: ${sql}`)
    })
    const response = await previewXsyShipmentImportResponse(pool, await workbookWithXsyRow({ rows: 2 }))
    expect(response.rows).toHaveLength(2)
    expect(response.rows.map((row) => row.mode)).toEqual(['create', 'create'])
  })

  it('bounds public warnings when many historical rows carry out-of-scope issues', async () => {
    const pool = queryable((sql) => {
      if (sql.includes('from shipment_import_mappings')) return { rows: [], rowCount: 0 }
      if (sql.includes('from shipment_import_mapping_revisions')) return { rows: [], rowCount: 0 }
      if (sql.includes('from shipments where import_source_key')) return { rows: [], rowCount: 0 }
      throw new Error(`unexpected query: ${sql}`)
    })

    const response = await previewXsyShipmentImportResponse(
      pool,
      await workbookWithXsyRow({ rows: 105, eta: new Date('2020-01-01T00:00:00Z') }),
    )

    expect(response.warningCount).toBeGreaterThan(100)
    expect(response.warnings).toHaveLength(100)
    expect(response.rows[0]).toMatchObject({ disposition: 'out_of_scope', reason: 'historical_eta' })
  })

  it.each([
    {
      kind: 'product',
      sourceValue: 'External product',
      reason: 'product_mapping_ignored',
      remainingIssue: 'XSY_PORT_UNMAPPED',
    },
    {
      kind: 'port',
      sourceValue: 'SHANGHAI',
      reason: 'port_mapping_ignored',
      remainingIssue: 'XSY_PRODUCT_UNMAPPED',
    },
  ] as const)('skips a row ignored by its $kind mapping without letting its other issues block preview', async ({
    kind,
    sourceValue,
    reason,
    remainingIssue,
  }) => {
    const pool = queryable((sql) => {
      if (sql.includes('from shipment_import_mappings')) {
        return {
          rows: [{
            kind,
            source_value: sourceValue,
            normalized_value: sourceValue.toUpperCase(),
            resolution: 'ignored',
            target_id: null,
            updated_at: new Date('2026-07-01T00:00:00Z'),
            target_label: null,
            target_active: null,
          }],
          rowCount: 1,
        }
      }
      if (sql.includes('from shipment_import_mapping_revisions')) return { rows: [{ revision: 1 }], rowCount: 1 }
      if (sql.includes('from shipments where import_source_key')) return { rows: [], rowCount: 0 }
      throw new Error(`unexpected query: ${sql}`)
    })

    const response = await previewXsyShipmentImportResponse(
      pool,
      await workbookWithXsyRow({ includeDirectory: false }),
      { scope: 'all' },
    )

    expect(response).toMatchObject({
      blockingRows: 0,
      errorCount: 0,
      summary: { importRows: 0, errorRows: 0 },
    })
    expect(response.rows[0]).toMatchObject({ mode: 'skip', disposition: 'ignored', reason })
    expect(response.warnings.map((issue) => issue.code)).toContain(remainingIssue)
  })

  it('confirms an ignored row without treating its unrelated validation issues as blocking', async () => {
    const pool = queryable((sql) => {
      if (sql.includes('from shipment_import_mappings')) {
        return {
          rows: [{
            kind: 'product',
            source_value: 'External product',
            normalized_value: 'EXTERNAL PRODUCT',
            resolution: 'ignored',
            target_id: null,
            updated_at: new Date('2026-07-01T00:00:00Z'),
            target_label: null,
            target_active: null,
          }],
          rowCount: 1,
        }
      }
      if (sql.includes('from shipment_import_mapping_revisions')) return { rows: [{ revision: 1 }], rowCount: 1 }
      if (sql.includes('from shipments where import_source_key')) return { rows: [], rowCount: 0 }
      if (sql.includes('insert into operation_logs')) return { rows: [], rowCount: 1 }
      throw new Error(`unexpected query: ${sql}`)
    })

    const result = await confirmXsyShipmentImport(
      pool,
      'USER-1',
      await workbookWithXsyRow({ includeDirectory: false }),
      { scope: 'all', mappingRevision: 1 },
    )

    expect(result.summary).toMatchObject({ importRows: 0, createRows: 0, updateRows: 0, errorRows: 0 })
  })

  it('reads mappings and their revision under one shared transaction lock', async () => {
    const events: string[] = []
    const client = {
      async query(sql: string) {
        const normalizedSql = sql.replace(/\s+/g, ' ').trim()
        events.push(normalizedSql)
        if (normalizedSql === 'begin' || normalizedSql === 'commit' || normalizedSql === 'rollback') return { rows: [], rowCount: 0 }
        if (normalizedSql.includes('pg_advisory_xact_lock_shared')) return { rows: [], rowCount: 1 }
        if (normalizedSql.includes('from shipment_import_mappings')) return { rows: [], rowCount: 0 }
        if (normalizedSql.includes('from shipment_import_mapping_revisions')) return { rows: [{ revision: 7 }], rowCount: 1 }
        if (normalizedSql.includes('from shipments where import_source_key')) return { rows: [], rowCount: 0 }
        throw new Error(`unexpected query: ${normalizedSql}`)
      },
      release: vi.fn(),
    }
    const pool = {
      query: vi.fn(async () => {
        throw new Error('pool query must not be used')
      }),
      connect: vi.fn(async () => client),
    } as unknown as Queryable

    const response = await previewXsyShipmentImportResponse(pool, await workbookWithXsyRow())

    expect(response.source.mappingRevision).toBe(7)
    const begin = events.indexOf('begin')
    const lock = events.findIndex((event) => event.includes('pg_advisory_xact_lock_shared'))
    const mappings = events.findIndex((event) => event.includes('from shipment_import_mappings'))
    const revision = events.findIndex((event) => event.includes('from shipment_import_mapping_revisions'))
    const commit = events.indexOf('commit')
    expect(begin).toBeLessThan(lock)
    expect(lock).toBeLessThan(mappings)
    expect(mappings).toBeLessThan(revision)
    expect(revision).toBeLessThan(commit)
    expect(client.release).toHaveBeenCalledOnce()
  })

  it('marks stored mappings as stale when their target is missing or inactive', async () => {
    const client = {
      async query(sql: string) {
        const normalizedSql = sql.replace(/\s+/g, ' ').trim()
        if (normalizedSql === 'begin' || normalizedSql === 'commit' || normalizedSql === 'rollback') return { rows: [], rowCount: 0 }
        if (normalizedSql.includes('pg_advisory_xact_lock_shared')) return { rows: [], rowCount: 1 }
        if (normalizedSql.includes('from shipment_import_mappings')) {
          return {
            rows: [{
              kind: 'port',
              source_value: 'SHANGHAI',
              normalized_value: 'SHANGHAI',
              resolution: 'mapped',
              target_id: 'WAREHOUSE-OLD',
              updated_at: new Date('2026-07-22T10:00:00Z'),
              target_label: '旧上海仓',
              target_active: false,
            }],
            rowCount: 1,
          }
        }
        if (normalizedSql.includes('from shipment_import_mapping_revisions')) return { rows: [{ revision: 4 }], rowCount: 1 }
        throw new Error(`unexpected query: ${normalizedSql}`)
      },
      release: vi.fn(),
    }
    const pool = {
      query: vi.fn(async () => {
        throw new Error('pool query must not be used')
      }),
      connect: vi.fn(async () => client),
    } as unknown as Queryable

    const response = await getXsyMappings(pool)

    expect(response).toMatchObject({
      mappingRevision: 4,
      mappings: [{
        kind: 'port',
        sourceValue: 'SHANGHAI',
        resolution: 'stale',
        targetId: null,
        targetLabel: null,
      }],
    })
  })

  it('takes the exclusive source lock before confirm reads the mapping revision on an existing transaction client', async () => {
    const events: string[] = []
    const client = {
      async query(sql: string) {
        const normalizedSql = sql.replace(/\s+/g, ' ').trim()
        events.push(normalizedSql)
        if (normalizedSql.includes('pg_advisory_xact_lock(')) return { rows: [], rowCount: 1 }
        if (normalizedSql.includes('from shipment_import_mappings')) return { rows: [], rowCount: 0 }
        if (normalizedSql.includes('from shipment_import_mapping_revisions')) return { rows: [{ revision: 4 }], rowCount: 1 }
        if (normalizedSql.includes('from shipments where import_source_key')) return { rows: [], rowCount: 0 }
        throw new Error(`unexpected query: ${normalizedSql}`)
      },
      release: vi.fn(),
      connect: vi.fn(async () => {
        throw new Error('nested connect attempted')
      }),
    } as unknown as Queryable

    await expect(confirmXsyShipmentImport(
      client,
      'USER-1',
      await workbookWithXsyRow(),
      { scope: 'all', mappingRevision: 3 },
    )).rejects.toMatchObject({ status: 409 })

    const lock = events.findIndex((event) => event.includes('pg_advisory_xact_lock('))
    const mappings = events.findIndex((event) => event.includes('from shipment_import_mappings'))
    const revision = events.findIndex((event) => event.includes('from shipment_import_mapping_revisions'))
    expect(lock).toBeLessThan(mappings)
    expect(mappings).toBeLessThan(revision)
    expect(client.connect).not.toHaveBeenCalled()
  })

  it('allows many external product labels to be mapped to one active Stoka product and increments the revision', async () => {
    const calls: string[] = []
    const pool = queryable((sql) => {
      calls.push(sql)
      if (sql.includes('select id from products')) return { rows: [{ id: 'PRODUCT-1' }], rowCount: 1 }
      if (sql.includes('insert into shipment_import_mapping_revisions')) return { rows: [{ revision: 3 }], rowCount: 1 }
      if (sql.includes('from shipment_import_mappings')) return { rows: [], rowCount: 0 }
      if (sql.includes('from shipment_import_mapping_revisions')) return { rows: [{ revision: 3 }], rowCount: 1 }
      return { rows: [], rowCount: 1 }
    })

    const result = await putXsyMappings(pool, 'USER-1', {
      sourceKey: 'xsy',
      mappings: [
        { kind: 'product', sourceValue: 'External A', resolution: 'mapped', targetId: 'PRODUCT-1' },
        { kind: 'product', sourceValue: 'External B', resolution: 'mapped', targetId: 'PRODUCT-1' },
      ],
    })

    expect(result).toMatchObject({ sourceKey: 'xsy', mappingRevision: 3 })
    expect(calls.filter((sql) => sql.includes('insert into shipment_import_mappings'))).toHaveLength(2)
  })

  it('serializes mapping PUT under the exclusive source lock until its transaction commits', async () => {
    const events: string[] = []
    const client = {
      async query(sql: string) {
        const normalizedSql = sql.replace(/\s+/g, ' ').trim()
        events.push(normalizedSql)
        if (normalizedSql === 'begin' || normalizedSql === 'commit' || normalizedSql === 'rollback') return { rows: [], rowCount: 0 }
        if (normalizedSql.includes('pg_advisory_xact_lock(')) return { rows: [], rowCount: 1 }
        if (normalizedSql.includes('select id from products')) return { rows: [{ id: 'PRODUCT-1' }], rowCount: 1 }
        if (normalizedSql.includes('insert into shipment_import_mapping_revisions')) return { rows: [{ revision: 9 }], rowCount: 1 }
        if (normalizedSql.includes('from shipment_import_mappings')) return { rows: [], rowCount: 0 }
        if (normalizedSql.includes('from shipment_import_mapping_revisions')) return { rows: [{ revision: 9 }], rowCount: 1 }
        if (normalizedSql.includes('insert into shipment_import_mappings') || normalizedSql.includes('insert into operation_logs')) {
          return { rows: [], rowCount: 1 }
        }
        throw new Error(`unexpected query: ${normalizedSql}`)
      },
      release: vi.fn(),
    }
    const pool = {
      query: vi.fn(async () => {
        throw new Error('pool query must not be used')
      }),
      connect: vi.fn(async () => client),
    } as unknown as Queryable

    const result = await putXsyMappings(pool, 'USER-1', {
      sourceKey: 'xsy',
      mappings: [{ kind: 'product', sourceValue: 'External product', resolution: 'mapped', targetId: 'PRODUCT-1' }],
    })

    expect(result.mappingRevision).toBe(9)
    const lock = events.findIndex((event) => event.includes('pg_advisory_xact_lock('))
    const write = events.findIndex((event) => event.includes('insert into shipment_import_mappings'))
    const commit = events.indexOf('commit')
    expect(lock).toBeGreaterThan(events.indexOf('begin'))
    expect(lock).toBeLessThan(write)
    expect(write).toBeLessThan(commit)
    expect(client.release).toHaveBeenCalledOnce()
  })
})
