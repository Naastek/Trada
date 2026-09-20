import { DatabaseSync } from 'node:sqlite'
import type { Repository } from './repository.js'
import type { FeishuClient, FeishuConfig } from './feishuClient.js'
import type { VerifiedFeishuDeletion } from './feishuDeletionEvents.js'
import { convertDeletionSnapshot } from './deletionSnapshot.js'

type InboxRow = { event_id: string; action_index: number; payload_json: string }

/** Shares Folio's database so its event evidence is included in every backup. */
export function createDeletionEventInbox(sqlitePath: string, repository: Repository, client: FeishuClient, config: FeishuConfig) {
  const db = new DatabaseSync(sqlitePath)
  db.exec(`pragma busy_timeout=5000;
    create table if not exists folio_feishu_deletion_inbox (
      event_id text not null, action_index integer not null,
      payload_json text not null, received_at text not null, processed_at text,
      attempts integer not null default 0, error text,
      primary key(event_id, action_index)
    );`)
  let running: Promise<void> | null = null
  function enqueue(deletion: VerifiedFeishuDeletion) {
    // The caller must have verified the event envelope. No token or signature is persisted.
    db.prepare('insert into folio_feishu_deletion_inbox(event_id,action_index,payload_json,received_at) values(?,?,?,?) on conflict(event_id,action_index) do nothing')
      .run(deletion.eventId, deletion.actionIndex, JSON.stringify(deletion), new Date().toISOString())
  }
  async function processRows() {
    const rows = db.prepare('select event_id,action_index,payload_json from folio_feishu_deletion_inbox where processed_at is null order by received_at limit 100').all() as InboxRow[]
    for (const row of rows) {
      try {
        const deletion = JSON.parse(row.payload_json) as VerifiedFeishuDeletion
        const local = repository.findRecordByExternalId(deletion.kind, deletion.recordId)
        if (local) {
          let name: Awaited<ReturnType<FeishuClient['resolveUserName']>> | null = null
          if (deletion.operator) { try { name = await client.resolveUserName(deletion.operator) } catch { /* Stable verified operator identity remains sufficient evidence. */ } }
          const snapshot = deletion.beforeValue?.length
            ? convertDeletionSnapshot(config, deletion.kind, deletion.beforeValue, await client.listFields(deletion.kind))
            : { beforeFields: null, restoreBlockReason: null }
          repository.recordExternalDeletionEvidence({
            recordId: local.id,
            externalId: deletion.recordId,
            // This inbox is entered only after callback verification. Keep the
            // upstream event and stable operator identity through confirmation.
            eventId: deletion.eventId,
            actionIndex: deletion.actionIndex,
            operator: deletion.operator,
            actorName: name?.name ?? null,
            occurredAt: deletion.updateTime ? new Date(deletion.updateTime * 1000).toISOString() : null,
            ...snapshot,
          })
        }
        // Unknown or superseded external identities remain in the inbox audit,
        // but may never be assigned to a same-name Folio record.
        db.prepare('update folio_feishu_deletion_inbox set processed_at=?,attempts=attempts+1,error=null where event_id=? and action_index=?')
          .run(new Date().toISOString(), row.event_id, row.action_index)
      } catch {
        db.prepare('update folio_feishu_deletion_inbox set attempts=attempts+1,error=? where event_id=? and action_index=?')
          .run('删除事件处理未完成，将自动重试', row.event_id, row.action_index)
      }
    }
  }
  return {
    enqueue,
    process() {
      if (!running) running = processRows().finally(() => { running = null })
      return running
    },
    async close() { if (running) await running; db.close() },
  }
}
