import { DataType, newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'
import { ensureCoreSchema } from '@trada/core-db/folio-read'
import type { RicherActor } from './domain.js'
import { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'

const admin: RicherActor = {
  authUserId: 'admin-1',
  username: 'admin',
  displayName: '管理员',
  role: 'admin',
  isPlatformAdmin: true,
}

const salesOwner: RicherActor = {
  authUserId: 'sales-1',
  username: 'sales1',
  displayName: '业务员一',
  role: 'sales',
  isPlatformAdmin: false,
}

const salesManager: RicherActor = {
  authUserId: 'manager-1',
  username: 'manager1',
  displayName: '主管',
  role: 'sales',
  isPlatformAdmin: false,
  subordinateAuthUserIds: ['sales-1'],
}

const otherSales: RicherActor = {
  authUserId: 'sales-2',
  username: 'sales2',
  displayName: '其他业务员',
  role: 'sales',
  isPlatformAdmin: false,
}

async function createContractLinkPostgresFixture() {
  const db = newDb()
  db.public.registerFunction({
    name: 'hashtextextended',
    args: [DataType.text, DataType.integer],
    returns: DataType.bigint,
    implementation: () => 0,
  })
  db.public.registerFunction({
    name: 'pg_advisory_xact_lock',
    args: [DataType.bigint],
    returns: DataType.integer,
    implementation: () => 0,
  })
  const { Pool } = db.adapters.createPg()
  const rawPool = new Pool()
  const executedSql: string[] = []
  const sanitizeSql = (sql: unknown) =>
    typeof sql === 'string'
      ? sql
          .replace(/\s+for\s+update(?:\s+of\s+[a-z0-9_,\s]+)?/gi, '')
          .replace(/\bwhere\s+true\s+and\s+/gi, 'where ')
      : sql
  const wrapQueryable = <T extends { query: (...args: unknown[]) => unknown }>(q: T): T => {
    const orig = q.query.bind(q)
    q.query = ((sql: unknown, ...rest: unknown[]) => {
      if (typeof sql === 'string') executedSql.push(sql)
      return orig(sanitizeSql(sql), ...rest)
    }) as T['query']
    return q
  }
  wrapQueryable(rawPool)
  const origConnect = rawPool.connect.bind(rawPool)
  rawPool.connect = (async () => wrapQueryable(await origConnect())) as typeof rawPool.connect
  await ensureCoreSchema(rawPool)

  await rawPool.query(`
    CREATE TABLE trade_deals (
      id text PRIMARY KEY,
      code text NOT NULL UNIQUE,
      owner_auth_user_id text NOT NULL,
      status text NOT NULL DEFAULT 'active',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE legal_contracts (
      id text PRIMARY KEY,
      deal_id text,
      direction text NOT NULL,
      contract_number text NOT NULL,
      status text NOT NULL DEFAULT 'effective',
      owner_auth_user_id text NOT NULL DEFAULT 'system',
      folio_contract_id text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE contract_links (
      id text PRIMARY KEY,
      deal_id text NOT NULL,
      purchase_contract_id text NOT NULL,
      sale_contract_id text NOT NULL,
      created_by_auth_user_id text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (purchase_contract_id, sale_contract_id)
    );
    CREATE TABLE audit_events (
      id text PRIMARY KEY,
      action text NOT NULL,
      actor_auth_user_id text NOT NULL,
      target_type text NOT NULL,
      target_id text NOT NULL,
      reason text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    INSERT INTO folio.contracts (id, code, title, contract_kind, document_nature, status, deleted_at, pre_delete_status) VALUES
      ('fc-po-1', 'FC-000001', '有效采购', 'purchase', 'formal', 'active', NULL, NULL),
      ('fc-so-1', 'FC-000002', '有效销售', 'sale', 'formal', 'active', NULL, NULL),
      ('fc-so-del', 'FC-000003', '已软删销售', 'sale', 'formal', 'deleted', now(), 'active');

    INSERT INTO trade_deals (id, code, owner_auth_user_id, status) VALUES
      ('deal-1', 'DL-001', 'sales-1', 'active'),
      ('deal-2', 'DL-002', 'sales-1', 'active'),
      ('deal-archived', 'DL-ARCH', 'sales-1', 'archived');

    INSERT INTO legal_contracts (id, deal_id, direction, contract_number, status, owner_auth_user_id, folio_contract_id) VALUES
      ('lc-po-1', 'deal-1', 'purchase', 'PO-001', 'effective', 'sales-1', 'fc-po-1'),
      ('lc-so-1', 'deal-1', 'sale', 'SO-001', 'effective', 'sales-1', 'fc-so-1'),
      ('lc-so-del', 'deal-1', 'sale', 'SO-DEL', 'effective', 'sales-1', 'fc-so-del'),
      ('lc-so-deal2', 'deal-2', 'sale', 'SO-002', 'effective', 'sales-1', NULL),
      ('lc-po-arch', 'deal-archived', 'purchase', 'PO-ARCH', 'effective', 'sales-1', NULL),
      ('lc-so-arch', 'deal-archived', 'sale', 'SO-ARCH', 'effective', 'sales-1', NULL);
  `)

  const repository = new PostgresRicherBusinessRepository(rawPool)
  return { pool: rawPool, repository, executedSql }
}

describe('PostgresRicherBusinessRepository.createContractLink targeted two-row lookup', () => {
  it('validates at most two contract rows without scanning child detail tables and enforces 400/404/409 semantics', async () => {
    const { pool, repository, executedSql } = await createContractLinkPostgresFixture()

    // 1. Unauthorized sales actor -> 404
    await expect(
      repository.createContractLink({ purchaseContractId: 'lc-po-1', saleContractId: 'lc-so-1' }, otherSales),
    ).rejects.toMatchObject({ status: 404, message: '合同不存在或无权访问' })

    // 2. Soft-deleted folio contract -> 404
    await expect(
      repository.createContractLink({ purchaseContractId: 'lc-po-1', saleContractId: 'lc-so-del' }, salesOwner),
    ).rejects.toMatchObject({ status: 404, message: '合同不存在或无权访问' })

    // 3. Non-existent contract -> 404
    await expect(
      repository.createContractLink({ purchaseContractId: 'lc-po-1', saleContractId: 'lc-missing' }, admin),
    ).rejects.toMatchObject({ status: 404, message: '合同不存在或无权访问' })

    // 4. Wrong direction (same direction or swapped) -> 400
    await expect(
      repository.createContractLink({ purchaseContractId: 'lc-po-1', saleContractId: 'lc-po-1' }, salesOwner),
    ).rejects.toMatchObject({ status: 400, message: '背靠背关系必须连接采购合同和销售合同' })
    await expect(
      repository.createContractLink({ purchaseContractId: 'lc-so-1', saleContractId: 'lc-po-1' }, salesOwner),
    ).rejects.toMatchObject({ status: 400, message: '背靠背关系必须连接采购合同和销售合同' })

    // 5. Different deals -> 400
    await expect(
      repository.createContractLink({ purchaseContractId: 'lc-po-1', saleContractId: 'lc-so-deal2' }, salesOwner),
    ).rejects.toMatchObject({ status: 400, message: '背靠背合同必须属于同一业务' })

    // 6. Archived deal -> 409
    await expect(
      repository.createContractLink({ purchaseContractId: 'lc-po-arch', saleContractId: 'lc-so-arch' }, salesOwner),
    ).rejects.toMatchObject({ status: 409, message: '已归档业务不能维护背靠背关系' })

    // 7. Subordinate visibility succeeds via targeted query without loading any child detail tables
    executedSql.length = 0
    const created = await repository.createContractLink(
      { purchaseContractId: 'lc-po-1', saleContractId: 'lc-so-1' },
      salesManager,
    )
    expect(created).toMatchObject({
      dealId: 'deal-1',
      purchaseContractId: 'lc-po-1',
      saleContractId: 'lc-so-1',
      createdByAuthUserId: salesManager.authUserId,
    })

    const forbiddenHeavyTables = [
      'legal_contract_revisions',
      'legal_contract_products',
      'contract_lines',
      'execution_bases',
      'price_intervals',
      'direct_costs',
      'contract_amount_items',
      'contract_legal_events',
      'executions',
    ]
    for (const table of forbiddenHeavyTables) {
      expect(executedSql.some((sql) => sql.includes(table))).toBe(false)
    }

    // Audit row was recorded
    const auditRows = (await pool.query('select action, target_type, target_id, actor_auth_user_id from audit_events')).rows
    expect(auditRows).toContainEqual({
      action: 'contract_link.created',
      target_type: 'contract_link',
      target_id: created.id,
      actor_auth_user_id: salesManager.authUserId,
    })

    // 8. Duplicate link -> 409
    await expect(
      repository.createContractLink({ purchaseContractId: 'lc-po-1', saleContractId: 'lc-so-1' }, salesOwner),
    ).rejects.toMatchObject({ status: 409, message: '该背靠背关系已经存在' })
  })
})
