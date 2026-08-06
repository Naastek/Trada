import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

describe('Richer PostgreSQL persistence contract', () => {
  const migration = readFileSync(fileURLToPath(new URL('../drizzle/0001_regular_sage.sql', import.meta.url)), 'utf8').toLowerCase()
  const idempotencyMigration = readFileSync(fileURLToPath(new URL('../drizzle/0002_natural_human_torch.sql', import.meta.url)), 'utf8').toLowerCase()
  const contractMigration = readFileSync(fileURLToPath(new URL('../drizzle/0003_vengeful_squadron_supreme.sql', import.meta.url)), 'utf8').toLowerCase()
  const contractLifecycleMigration = readFileSync(fileURLToPath(new URL('../drizzle/0004_silly_dust.sql', import.meta.url)), 'utf8').toLowerCase()
  const contractDocumentHeadMigration = readFileSync(fileURLToPath(new URL('../drizzle/0005_little_talisman.sql', import.meta.url)), 'utf8').toLowerCase()
  const repository = readFileSync(fileURLToPath(new URL('./postgresBusinessRepository.ts', import.meta.url)), 'utf8').toLowerCase()

  it('uses exact numeric columns, immutable evidence tables, and indexed foreign keys', () => {
    expect(migration).toContain('numeric(18, 6)')
    expect(migration).toContain('numeric(18, 2)')
    expect(migration).toContain('create table "profit_snapshots"')
    expect(migration).toContain('uq_profit_snapshots_execution_revision')
    expect(migration).toContain('uq_settlement_revisions_number')
    expect(migration).toContain('idx_executions_deal_date')
    expect(migration).toContain('idx_freight_allocations_execution')
    expect(migration).not.toMatch(/drop table|drop column|truncate /)
    expect(idempotencyMigration).toContain('create table "idempotency_requests"')
    expect(idempotencyMigration).toContain('uq_idempotency_requests_operation_key')
    expect(contractMigration).toContain('uq_legal_contracts_identity')
    expect(contractLifecycleMigration).toContain('create table "legal_contract_revisions"')
    expect(contractLifecycleMigration).toContain('update "documents" set "root_document_id" = "id"')
    expect(contractLifecycleMigration).toContain('update "legal_contracts" set "status" = \'draft\'')
    expect(contractLifecycleMigration).not.toContain("then 'effective'")
    expect(contractLifecycleMigration).toContain('历史合同迁移')
    expect(contractLifecycleMigration).not.toMatch(/drop table|drop column|truncate /)
    expect(contractDocumentHeadMigration).toContain('create table "contract_document_heads"')
    expect(contractDocumentHeadMigration).toContain('"contract_id" text primary key not null')
    expect(contractDocumentHeadMigration).toContain('unique("document_id")')
    expect(contractDocumentHeadMigration).not.toMatch(/drop table|drop column|truncate /)
  })

  it('locks aggregate rows and keeps multi-table financial writes transactional', () => {
    expect(repository).toContain("await client.query('begin')")
    expect(repository).toContain('for update')
    expect(repository).toContain("await client.query('commit')")
    expect(repository).toContain("await client.query('rollback')")
    expect(repository).toContain('set local statement_timeout')
    expect(repository).toContain('idempotency_key')
    expect(repository).toContain('pg_advisory_xact_lock')
    expect(repository).toContain('request_fingerprint')
    expect(repository).toContain('order by id for update')
    expect(repository).toContain("'revenueamount',ps.revenue_amount::text")
    expect(repository).toContain('select d.id,d.root_document_id,d.version from contract_document_heads h join documents d on d.id=h.document_id where h.contract_id=$1 for update')
    expect(repository).toContain('insert into contract_document_heads(contract_id,document_id,updated_at)')
  })
})
