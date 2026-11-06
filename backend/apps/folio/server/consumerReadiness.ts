import type { DatabaseSync } from 'node:sqlite'

export function createConsumerReadiness(db: DatabaseSync) {
  db.exec(`create table if not exists folio_consumer_readiness (
    source_system text not null, source_table text not null, source_record_id text not null,
    business_ready integer not null, primary key(source_system,source_table,source_record_id)
  );
  create table if not exists folio_automatic_consumer_sources (
    source_system text not null, source_table text not null, source_record_id text not null,
    primary key(source_system,source_table,source_record_id)
  )`)
  return {
    automatic(app: string, table: string, id: string) {
      return Boolean(db.prepare('select 1 from folio_automatic_consumer_sources where source_system=? and source_table=? and source_record_id=?').get(app, table, id))
    },
    recordAutomatic(app: string, table: string, id: string) {
      db.prepare('insert into folio_automatic_consumer_sources values(?,?,?) on conflict do nothing').run(app, table, id)
    },
    ready(app: string, table: string, id: string) {
      const row = db.prepare('select business_ready from folio_consumer_readiness where source_system=? and source_table=? and source_record_id=?').get(app, table, id)
      return !row || Number(row.business_ready) === 1
    },
    record(app: string, table: string, id: string, ready: boolean) {
      db.prepare(`insert into folio_consumer_readiness values(?,?,?,?) on conflict(source_system,source_table,source_record_id)
        do update set business_ready=excluded.business_ready`).run(app, table, id, ready ? 1 : 0)
    },
  }
}
