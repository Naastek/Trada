import { DataType, newDb } from 'pg-mem'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Pool } from 'pg'

/** Real isolated SQL for the master-data portion of the PostgreSQL contract. */
export function createAutomaticFolioTestPool() {
  const db = newDb({ autoCreateForeignKeyIndices: true })
  db.public.registerFunction({ name: 'hashtext', args: [DataType.text], returns: DataType.integer, implementation: () => 1 })
  db.public.registerFunction({ name: 'pg_advisory_xact_lock', args: [DataType.integer], returns: DataType.integer, implementation: () => 1 })
  db.public.registerOperator({ operator: '~', left: DataType.text, right: DataType.text, returns: DataType.bool, implementation: (value: string, pattern: string) => new RegExp(pattern).test(value) })
  const wanted = ['audit_events', 'categories', 'customer_groups', 'own_entities', 'parties', 'party_roles', 'party_contacts', 'products']
  for (const file of ['0000_easy_madripoor.sql', '0001_regular_sage.sql', '0007_tough_bloodaxe.sql', '0016_yielding_revanche.sql']) {
    const sql = readFileSync(fileURLToPath(new URL(`../../drizzle/${file}`, import.meta.url)), 'utf8')
    for (const statement of sql.split('--> statement-breakpoint')) {
      const match = statement.trim().match(/^CREATE TABLE "([^"]+)"/)
      if (match && wanted.includes(match[1])) db.public.none(statement)
    }
  }
  db.public.none(`create unique index uq_customer_groups_name on customer_groups(name);
    create unique index uq_own_entities_name on own_entities(name);
    create unique index uq_own_entities_tax_id on own_entities(tax_id) where tax_id is not null;
    create unique index uq_products_code on products(code);
    alter table products add constraint products_category_id_categories_id_fk foreign key(category_id) references categories(id);
    alter table parties add column customer_group_id text references customer_groups(id);
    create table folio_source_bindings(id text primary key,source_table text not null,source_id text not null,folio_record_id text not null,
      field_bindings jsonb not null,record_versions jsonb not null,created_by_auth_user_id text,binding_fingerprint text,status text not null default 'pending',
      created_at timestamptz not null default now(),updated_at timestamptz not null default now(),unique(source_table,source_id),unique(source_table,folio_record_id));
    create table folio_source_availability(source_table text,source_id text,availability text,updated_at timestamptz default now(),primary key(source_table,source_id));`)
  db.public.none(readFileSync(fileURLToPath(new URL('../../drizzle/0033_folio_automatic_intake.sql', import.meta.url)), 'utf8'))
  return new (db.adapters.createPg().Pool)() as unknown as Pool
}
