import crypto from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Router } from 'express'
import multer from 'multer'
import { env } from '../../env.js'
import { HttpError } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import type { Queryable, TransactionCapable } from '../../shared/types.js'
import { requireAuth, requireRole } from '../auth/permissions.js'
import { runCalculation } from '../calculation/calculationService.js'
import { logOperation } from '../operationLog/operationLogService.js'

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 30 * 1024 * 1024 } })
const restoreConfirmationText = '确认恢复'

const backupTables = [
  'products',
  'customers',
  'product_customer_bindings',
  'product_customer_substitutions',
  'warehouses',
  'parameters',
  'customer_plan_split_templates',
  'customer_plan_split_template_lines',
  'customer_plans',
  'customer_plan_splits',
  'actual_pickups',
  'business_calendar_days',
  'inventories',
  'inventory_snapshots',
  'shipments',
  'calculation_runs',
  'coverage_period_cells',
  'allocations',
  'shortages',
  'alerts',
  'warehouse_replenishment_requirements',
] as const

type BackupPayload = {
  schemaVersion: 3
  createdAt: string
  tables: Record<string, Record<string, unknown>[]>
}

const backupTableSet = new Set<string>(backupTables)
const optionalBackupTableSet = new Set<string>([
  'customer_plans',
  'customer_plan_splits',
  'customer_plan_split_templates',
  'customer_plan_split_template_lines',
  'actual_pickups',
  'business_calendar_days',
  'coverage_period_cells',
])
const retiredParameterKeys = new Set(['planning_horizon_days', 'safety_stock_days', 'shipment_delay_alert_days'])

function backupDir() {
  return path.resolve(env.BACKUP_DIR)
}

function safeFileName(name: string) {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_')
}

function canConnect(pool: Queryable): pool is Queryable & TransactionCapable {
  return typeof (pool as Partial<TransactionCapable>).connect === 'function'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isSafeIdentifier(value: string) {
  return /^[a-z_][a-z0-9_]*$/i.test(value)
}

function quoteIdentifier(value: string) {
  if (!isSafeIdentifier(value)) {
    throw new HttpError(400, '备份文件格式不正确')
  }
  return `"${value}"`
}

function parseBackupPayload(raw: string): BackupPayload {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new HttpError(400, '备份文件格式不正确')
  }

  if (!isRecord(parsed) || parsed.schemaVersion !== 3 || typeof parsed.createdAt !== 'string' || !isRecord(parsed.tables)) {
    throw new HttpError(400, '备份文件格式不正确')
  }

  const tableNames = Object.keys(parsed.tables)
  if (tableNames.some((table) => !backupTableSet.has(table))) {
    throw new HttpError(400, '备份文件格式不正确')
  }

  for (const table of backupTables) {
    const rows = parsed.tables[table]
    if (rows === undefined) {
      if (optionalBackupTableSet.has(table)) {
        parsed.tables[table] = []
        continue
      }
      throw new HttpError(400, '备份文件格式不正确')
    }
    if (!Array.isArray(rows)) {
      throw new HttpError(400, '备份文件格式不正确')
    }
    for (const row of rows) {
      if (!isRecord(row) || Object.keys(row).some((column) => !isSafeIdentifier(column))) {
        throw new HttpError(400, '备份文件格式不正确')
      }
    }
  }

  return parsed as BackupPayload
}

async function readBackupTableColumns(pool: Queryable): Promise<Map<string, Set<string>>> {
  const columnsByTable = new Map<string, Set<string>>()
  for (const table of backupTables) {
    const result = await pool.query<{ column_name: string }>(
      `select column_name
       from information_schema.columns
       where table_schema = 'public' and table_name = $1`,
      [table],
    )
    columnsByTable.set(table, new Set(result.rows.map((row) => row.column_name)))
  }
  return columnsByTable
}

function normalizeBackupRow(table: (typeof backupTables)[number], row: Record<string, unknown>) {
  if (table === 'product_customer_bindings' && row.status !== undefined && row.status !== 'active') {
    return null
  }
  if (table === 'parameters') {
    const key = String(row.key ?? '')
    if (retiredParameterKeys.has(key)) {
      return null
    }
    if (key === 'safety_stock_ratio') {
      return {
        ...row,
        value_json: row.value_json === 0.1 || row.value_json === '0.1' ? 10 : row.value_json,
        label: '默认安全库存比例',
        category: 'inventory',
      }
    }
    if (key === 'planning_buffer_pct') {
      return { ...row, label: '计划安全库存放大比例', category: 'inventory' }
    }
    if (key === 'ciq_days') {
      return { ...row, label: 'CIQ 发证周期', category: 'time' }
    }
  }
  return row
}

function restoreColumnValue(table: (typeof backupTables)[number], column: string, value: unknown) {
  if (table === 'parameters' && column === 'value_json') {
    return JSON.stringify(value)
  }
  return value
}

async function withTransaction<T>(pool: Queryable, work: (client: Queryable) => Promise<T>) {
  if (!canConnect(pool)) {
    return work(pool)
  }
  const client = await pool.connect()
  try {
    await client.query('begin')
    const result = await work(client)
    await client.query('commit')
    return result
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release()
  }
}

async function readAllBackupTables(executor: Queryable): Promise<BackupPayload['tables']> {
  const tables: BackupPayload['tables'] = {}
  for (const table of backupTables) {
    const result = await executor.query(`select * from ${table}`)
    tables[table] = result.rows as Record<string, unknown>[]
  }
  return tables
}

async function snapshotBackupTables(pool: Queryable): Promise<BackupPayload['tables']> {
  // Read every table inside a single REPEATABLE READ, READ ONLY transaction so
  // the exported backup is an internally consistent snapshot. Reading table by
  // table off the shared pool would otherwise pull each table from a different
  // connection at a different point in time and could capture a torn state that
  // violates cross-table invariants (e.g. a plan split referencing a customer
  // that does not yet appear in the customers table).
  if (!canConnect(pool)) {
    return readAllBackupTables(pool)
  }
  const client = await pool.connect()
  try {
    await client.query('begin isolation level repeatable read read only')
    const tables = await readAllBackupTables(client)
    await client.query('commit')
    return tables
  } catch (error) {
    await client.query('rollback').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

async function createBackup(pool: Queryable, userId: string | undefined, backupType: 'manual' | 'pre_restore') {
  await mkdir(backupDir(), { recursive: true })
  const tables = await snapshotBackupTables(pool)

  const payload: BackupPayload = {
    schemaVersion: 3,
    createdAt: new Date().toISOString(),
    tables,
  }
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-')
  const fileName = `${backupType}-stoka-${stamp}.json`
  const filePath = path.join(backupDir(), fileName)
  const body = JSON.stringify(payload, null, 2)
  await writeFile(filePath, body)
  const fileStats = await stat(filePath)
  const checksum = crypto.createHash('sha256').update(body).digest('hex')
  const id = createId('BACKUP')
  await pool.query(
    `insert into backup_files
      (id, file_name, file_path, file_size_bytes, checksum, backup_type, status, created_by, completed_at, message)
     values ($1, $2, $3, $4, $5, $6, 'completed', $7, now(), $8)`,
    [id, fileName, filePath, fileStats.size, checksum, backupType, userId ?? null, '备份完成'],
  )
  await logOperation(pool, {
    userId,
    actionType: 'create',
    objectType: 'backup',
    objectId: id,
    newValue: { fileName, backupType, checksum },
  })
  return { id, fileName, filePath, fileSizeBytes: fileStats.size, checksum, backupType, status: 'completed' }
}

async function readBackup(pool: Queryable, id: string): Promise<BackupPayload> {
  const result = await pool.query<{ file_path: string }>('select file_path from backup_files where id = $1', [id])
  const row = result.rows[0]
  if (!row) {
    throw new HttpError(404, '备份文件不存在')
  }
  const body = await readFile(row.file_path, 'utf8')
  return parseBackupPayload(body)
}

async function restoreBackup(pool: Queryable, backupId: string, userId: string | undefined) {
  const payload = await readBackup(pool, backupId)
  const preRestore = await createBackup(pool, userId, 'pre_restore')
  const jobId = createId('RESTORE')

  await withTransaction(pool, async (client) => {
    const columnsByTable = await readBackupTableColumns(client)
    await client.query(
      `insert into restore_jobs
        (id, backup_file_id, status, requested_by, pre_restore_backup_file_id, started_at, message)
       values ($1, $2, 'running', $3, $4, now(), '恢复中')`,
      [jobId, backupId, userId ?? null, preRestore.id],
    )
    for (const table of [...backupTables].reverse()) {
      await client.query(`delete from ${table}`)
    }
    for (const table of backupTables) {
      const rows = payload.tables[table] ?? []
      for (const row of rows) {
        const normalizedRow = normalizeBackupRow(table, row)
        if (!normalizedRow) continue
        const tableColumns = columnsByTable.get(table) ?? new Set<string>()
        const columns = Object.keys(normalizedRow).filter((column) => tableColumns.has(column))
        if (columns.length === 0) continue
        const placeholders = columns.map((_, index) => `$${index + 1}`).join(', ')
        await client.query(
          `insert into ${table} (${columns.map(quoteIdentifier).join(', ')}) values (${placeholders})`,
          columns.map((column) => restoreColumnValue(table, column, normalizedRow[column])),
        )
      }
    }
    await client.query(
      `update restore_jobs set status = 'completed', completed_at = now(), message = '恢复完成' where id = $1`,
      [jobId],
    )
  })

  await logOperation(pool, {
    userId,
    actionType: 'restore',
    objectType: 'backup',
    objectId: backupId,
    newValue: { restoreJobId: jobId, preRestoreBackupFileId: preRestore.id },
  })
  const calculation = await runCalculation(pool, { userId: userId ?? null })
  return {
    id: jobId,
    backupFileId: backupId,
    preRestoreBackupFileId: preRestore.id,
    calculationRunId: calculation.calculationRunId,
    status: 'completed',
  }
}

export function createBackupRoutes() {
  const router = Router()

  router.get('/backups', requireAuth, requireRole('admin'), async (request, response, next) => {
    try {
      const result = await request.pool.query('select * from backup_files order by created_at desc')
      response.json({ rows: result.rows })
    } catch (error) {
      next(error)
    }
  })

  router.post('/backups', requireAuth, requireRole('admin'), async (request, response, next) => {
    try {
      response.status(201).json({ row: await createBackup(request.pool, request.currentUser?.id, 'manual') })
    } catch (error) {
      next(error)
    }
  })

  router.post('/backups/import', requireAuth, requireRole('admin'), upload.single('file'), async (request, response, next) => {
    try {
      if (!request.file) {
        response.status(400).json({ message: '请选择备份文件' })
        return
      }
      const payload = parseBackupPayload(request.file.buffer.toString('utf8'))
      await mkdir(backupDir(), { recursive: true })
      const id = createId('BACKUP')
      const fileName = `imported-${Date.now()}-${safeFileName(request.file.originalname || 'backup.json')}`
      const filePath = path.join(backupDir(), fileName)
      const body = JSON.stringify(payload, null, 2)
      await writeFile(filePath, body)
      const fileStats = await stat(filePath)
      const checksum = crypto.createHash('sha256').update(body).digest('hex')
      await request.pool.query(
        `insert into backup_files
          (id, file_name, file_path, file_size_bytes, checksum, backup_type, status, created_by, completed_at, message)
         values ($1, $2, $3, $4, $5, 'imported', 'completed', $6, now(), '导入完成')`,
        [id, fileName, filePath, fileStats.size, checksum, request.currentUser?.id ?? null],
      )
      await logOperation(request.pool, {
        userId: request.currentUser?.id,
        actionType: 'import',
        objectType: 'backup',
        objectId: id,
        newValue: { fileName, fileSizeBytes: fileStats.size, checksum },
      })
      response.status(201).json({ row: { id, fileName, filePath, fileSizeBytes: fileStats.size, checksum } })
    } catch (error) {
      next(error)
    }
  })

  router.post('/backups/:id/restore', requireAuth, requireRole('admin'), async (request, response, next) => {
    try {
      if (!isRecord(request.body) || request.body.confirmation !== restoreConfirmationText) {
        throw new HttpError(400, `请输入${restoreConfirmationText}后再恢复备份`)
      }
      response.json({ row: await restoreBackup(request.pool, String(request.params.id), request.currentUser?.id) })
    } catch (error) {
      next(error)
    }
  })

  return router
}
