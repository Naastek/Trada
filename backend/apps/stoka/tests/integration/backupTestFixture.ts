import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { afterEach, beforeEach } from 'vitest'
import { createApp as createStokaApp } from '../../server/createApp'
import { createProduct } from '../../server/modules/masterData/masterDataService'
import type { Queryable } from '../../server/shared/types'
import { createListeningTestServer } from '../fixtures/testApp'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'

type CreateAppOptions = Parameters<typeof createStokaApp>[0]

// Each test file calls this once; its directory and cleanup hooks stay file-local.
export function registerBackupTestFixture(onDirectoryChange?: (directory: string) => void) {
  let testBackupDirectory = ''

  beforeEach(async () => {
    testBackupDirectory = await mkdtemp(path.join(os.tmpdir(), 'trada-stoka-backup-test-'))
    onDirectoryChange?.(testBackupDirectory)
  })

  async function cleanupBackupTestDirectory() {
    const directory = testBackupDirectory
    if (!directory) return
    try {
      await rm(directory, { force: true, recursive: true })
      testBackupDirectory = ''
      onDirectoryChange?.('')
    } catch (error) {
      throw new Error(`Failed to remove Stoka backup test directory: ${directory}`, { cause: error })
    }
  }

  afterEach(async () => {
    await cleanupBackupTestDirectory()
  })

  function createApp(options: CreateAppOptions = {}) {
    return createStokaApp({
      ...options,
      ...(options.backupDirectory ? {} : { backupDirectory: testBackupDirectory }),
    })
  }

  return { createApp, cleanupBackupTestDirectory }
}

export async function createBackupFixtureProduct(pool: Queryable, input: Record<string, unknown>) {
  return createProduct(pool, 'USER-ADMIN', input)
}

export async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const server = typeof app === 'function'
    ? await createListeningTestServer(app as ReturnType<typeof createStokaApp>)
    : app
  const agent = request.agent(server)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
}

export function createBusinessBackupTables() {
  return [
    'product_units',
    'pending_product_specifications',
    'folio_source_bindings',
    'folio_source_availability',
    'folio_business_snapshots',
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
    'plan_analysis_month_baselines',
    'plan_amplification_publications',
    'actual_pickups',
    'feishu_inventory_settings',
    'feishu_bitable_settings',
    'feishu_bitable_sync_runs',
    'business_calendar_days',
    'inventories',
    'inventory_snapshots',
    'shipments',
    'shipment_schedule_snapshots',
    'shipment_schedule_lines',
    'shipment_import_mapping_revisions',
    'shipment_import_mappings',
    'calculation_runs',
    'coverage_period_cells',
    'allocations',
    'shortages',
    'alerts',
    'warehouse_replenishment_requirements',
  ].sort()
}
