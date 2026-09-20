import { useState } from 'react'
import { valueText } from './historyValue'
import { TextAction } from '@trada/ui/controls'
import type { Actor, Catalog, FolioRecord, HistoryChange } from './api'

const actions: Record<HistoryChange['action'], string> = {
  created: '新增资料', updated: '修改资料', synced_from_feishu: '同步记录',
  deleted: '删除资料', restored: '恢复资料', conflict_resolved: '处理冲突',
}
const apps: Record<string, string> = { formdesk: 'FormDesk', stoka: 'Stoka', richer: 'Richer' }
function time(value: string | null) {
  if (!value || Number.isNaN(new Date(value).getTime())) return '时间未取得'
  return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium', hour12: false }).format(new Date(value))
}
function origin(change: HistoryChange) {
  if (change.origin.system === 'folio') return 'Folio'
  if (change.origin.system === 'feishu') return '飞书'
  if (change.origin.system === 'application') return apps[change.origin.app ?? ''] ?? '业务应用'
  return '系统'
}


export function FolioChangeList({ changes, catalogs, records, actor, showRecord = false, onOpenRecord }: { changes: HistoryChange[]; catalogs: Catalog[]; records: FolioRecord[]; actor: Actor; showRecord?: boolean; onOpenRecord?: (id: string) => void }) {
  const [expanded, setExpanded] = useState<string | null>(null)
  return <ol className="folio-history__list">{changes.map(change => {
      const catalog = catalogs.find(item => item.key === change.record.kind) ?? { key: change.record.kind, label: '资料', nameField: '', fields: [] }
      const open = expanded === change.id
      const name = change.actor.displayName || (change.actor.authUserId === actor.authUserId ? actor.displayName : '操作者未取得')
      return <li key={change.id}>
        <div className="folio-history__summary">
          {showRecord ? <TextAction className="folio-history__record" onClick={() => onOpenRecord?.(change.record.id)}>{change.record.label}</TextAction> : null}
          <strong>{change.evidence.kind === 'event' ? '飞书变更记录' : actions[change.action]} · {origin(change)}</strong>
          <span>{change.version ? `版本 ${change.version} · ` : ''}{name} · {time(change.occurredAt)}</span>
          <TextAction aria-expanded={open} onClick={() => setExpanded(open ? null : change.id)}>{open ? '收起内容' : '查看内容'}</TextAction>
        </div>
        {open ? <div className="folio-history__details">
          <dl className="folio-history__meta">
            <div><dt>资料</dt><dd>{change.record.code ? `${change.record.code} · ` : ''}{change.record.label}</dd></div>
            <div><dt>记录时间</dt><dd>{time(change.detectedAt)}</dd></div>
            {change.actor.externalUserId ? <div><dt>飞书用户标识</dt><dd>{change.actor.externalUserId.openId ?? change.actor.externalUserId.userId ?? change.actor.externalUserId.unionId}</dd></div> : !change.actor.displayName && change.actor.authUserId && change.actor.authUserId !== actor.authUserId ? <div><dt>用户标识</dt><dd>{change.actor.authUserId}</dd></div> : null}
          </dl>
          {change.evidence.kind === 'snapshot' ? <p className="folio-history__evidence">同步或历史快照，可能不包含期间的每一次修改。</p> : null}
          {change.evidence.kind !== 'snapshot' && change.evidence.note ? <p className="folio-history__evidence">{change.evidence.note}</p> : null}
          {change.fieldChanges.length ? <div className="table-viewport folio-history__table-wrap"><table className="folio-history__table" aria-label="字段修改对照"><thead><tr><th scope="col">字段</th><th scope="col">修改前</th><th scope="col">修改后</th></tr></thead><tbody>{change.fieldChanges.map((field, index) => <tr key={`${field.field}:${index}`}><th scope="row">{field.label}</th><td>{valueText(field.before, field.beforeKnown, field.field, catalog, catalogs, records)}</td><td>{valueText(field.after, field.afterKnown, field.field, catalog, catalogs, records)}</td></tr>)}</tbody></table></div> : <p>未取得字段变更明细。</p>}
        </div> : null}
      </li>
    })}</ol>
}
