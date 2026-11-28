import { useState, type ReactNode } from 'react'
import { historyModule, historyModules, valueText } from './historyValue'
import { TextAction } from '@trada/ui/controls'
import { DataTable, type DataTableColumn } from '@trada/ui/table'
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
function actorName(change: HistoryChange, actor: Actor) {
  if (change.actor.displayName) return change.actor.displayNameSource === 'directory' ? `${change.actor.displayName}（当前账号名称）` : change.actor.displayName
  if (change.actor.authUserId === actor.authUserId) return `${actor.displayName}（当前账号名称）`
  if (change.actor.authUserId?.startsWith('system:')) return '系统'
  if (change.actor.authUserId) return `账号 ${change.actor.authUserId}（姓名未记录）`
  return change.evidence.kind === 'snapshot' ? '未记录操作者' : '操作者未取得'
}
function summaryTime(change: HistoryChange) {
  if (change.evidence.kind === 'snapshot') return `快照记录时间：${time(change.detectedAt)}`
  return change.occurredAt ? `操作时间：${time(change.occurredAt)}` : `接收时间：${time(change.detectedAt)}（操作时间未取得）`
}
function title(change: HistoryChange) {
  if (change.evidence.kind === 'event') return '飞书变更记录'
  if (change.evidence.kind === 'snapshot') return '资料快照'
  return actions[change.action]
}
function snapshotEvidence(change: HistoryChange) {
  if (change.origin.system === 'folio' && change.actor.authUserId && !change.actor.authUserId.startsWith('system:')) return '这是本地修订快照，保留账号标识和修订记录时间；未保存当时姓名或实际操作时间。'
  if (change.origin.system === 'feishu') {
    const missing = [change.actor.displayName || change.actor.externalUserId ? '' : '操作者', change.occurredAt ? '' : '实际修改时间'].filter(Boolean)
    return `这是飞书同步快照，记录 Folio 检测到资料状态的时间；不代表一次可确认的资料操作。${missing.length ? `上游未提供${missing.join('和')}。` : ''}`
  }
  return '这是系统或历史资料快照，保留资料状态和快照记录时间；不代表一次可确认的资料操作。'
}


export type FolioChangeColumnFilters = {
  when?: ReactNode
  module?: ReactNode
  change?: ReactNode
  actor?: ReactNode
}

export function FolioChangeList({ changes, catalogs, records, actor, showRecord = false, showHeadWhenEmpty = false, columnFilters, onOpenRecord, renderSnapshot }: { changes: HistoryChange[]; catalogs: Catalog[]; records: FolioRecord[]; actor: Actor; showRecord?: boolean; showHeadWhenEmpty?: boolean; columnFilters?: FolioChangeColumnFilters; onOpenRecord?: (id: string) => void; renderSnapshot?: (version: number) => ReactNode }) {
  const [expanded, setExpanded] = useState<string | null>(null)
  const [snapshotId, setSnapshotId] = useState<string | null>(null)
  const headings: Array<{ key: string; label: string; filter?: ReactNode }> = [
    { key: 'when', label: '时间', filter: columnFilters?.when },
    { key: 'module', label: '资料模块', filter: columnFilters?.module },
    { key: 'record', label: '资料' },
    { key: 'change', label: '变更摘要', filter: columnFilters?.change },
    { key: 'actor', label: '操作者', filter: columnFilters?.actor },
  ]
  const hasFilters = Boolean(columnFilters && (columnFilters.when || columnFilters.module || columnFilters.change || columnFilters.actor))
  return <>
    {showRecord && (changes.length > 0 || showHeadWhenEmpty) ? <div className="folio-history__columns folio-history__head" aria-hidden={hasFilters ? undefined : true} role={hasFilters ? 'group' : undefined} aria-label={hasFilters ? '修改记录列筛选' : undefined}>
      {headings.map(heading => (
        <span key={heading.key} className="folio-history__head-cell">
          <span>{heading.label}</span>
          {heading.filter}
        </span>
      ))}
    </div> : null}
    <ol className="folio-history__list">{changes.map(change => {
      const module = historyModules.get(historyModule(change, records)) ?? '模块未记录'
      const isSnapshot = change.evidence.kind === 'snapshot'
      const catalog = catalogs.find(item => item.key === change.record.kind) ?? { key: change.record.kind, label: '资料', nameField: '', fields: [] }
      const open = expanded === change.id
      const snapshot = open && change.version ? renderSnapshot?.(change.version) : null
      const showSnapshot = Boolean(snapshot) && snapshotId === change.id
      const name = actorName(change, actor)
      return <li key={change.id}>
        <div className={showRecord ? 'folio-history__columns folio-history__entry' : 'folio-history__summary'}>
          {showRecord ? <>
            <div className="folio-history__when"><span>{time(isSnapshot ? change.detectedAt : change.occurredAt ?? change.detectedAt)}</span>
              {isSnapshot || !change.occurredAt ? <small>{isSnapshot ? '快照记录时间' : '接收时间'}</small> : null}
            </div>
            <span className="folio-history__module">{module}</span>
            <TextAction className="folio-history__record" onClick={() => onOpenRecord?.(change.record.id)}>{change.record.label}</TextAction>
            <strong className="folio-history__change">{isSnapshot && change.origin.system === 'system' ? '系统快照' : title(change)}</strong>
            <span className="folio-history__actor">{name}</span>
          </> : <>
            <strong>{title(change)}，{origin(change)}</strong>
            <span>{change.version ? `版本 ${change.version}，` : ''}{name}，{summaryTime(change)}</span>
          </>}
          <TextAction aria-expanded={open} onClick={() => { setExpanded(open ? null : change.id); setSnapshotId(null) }}>{open ? '收起内容' : '查看内容'}</TextAction>
        </div>
        {open ? <div className="folio-history__details">
          <dl className="folio-history__meta">
            {showRecord ? <>
              <div><dt>资料模块</dt><dd>{module}</dd></div>
              <div><dt>来源</dt><dd>{origin(change)}</dd></div>
              <div><dt>版本</dt><dd>{change.version ?? '未记录'}</dd></div>
            </> : null}
            <div><dt>资料</dt><dd>{change.record.code ? `${change.record.code}，` : ''}{change.record.label}</dd></div>
            {change.evidence.kind === 'snapshot' ? <><div><dt>快照记录时间</dt><dd>{time(change.detectedAt)}</dd></div>{change.origin.system === 'feishu' && change.occurredAt ? <div><dt>上游提供时间</dt><dd>{time(change.occurredAt)}</dd></div> : null}</> : <><div><dt>操作时间</dt><dd>{time(change.occurredAt)}</dd></div><div><dt>接收时间</dt><dd>{time(change.detectedAt)}</dd></div></>}
            {change.actor.displayNameSource === 'directory' || !change.actor.displayName && change.actor.authUserId === actor.authUserId ? <div><dt>操作者名称</dt><dd>当前账号名称；历史记录未保存当时名称。</dd></div> : null}
            {change.actor.externalUserId ? <div><dt>飞书用户标识</dt><dd>{change.actor.externalUserId.openId ?? change.actor.externalUserId.userId ?? change.actor.externalUserId.unionId}</dd></div> : change.actor.authUserId && !change.actor.authUserId.startsWith('system:') ? <div><dt>账号标识</dt><dd>{change.actor.authUserId}</dd></div> : null}
          </dl>
          {change.evidence.kind === 'snapshot' ? <p className="folio-history__evidence">{snapshotEvidence(change)}</p> : null}
          {change.evidence.kind !== 'snapshot' && change.evidence.note ? <p className="folio-history__evidence">{change.evidence.note}</p> : null}
          {snapshot ? <div className="folio-history__toolbar">
            <TextAction aria-pressed={!showSnapshot} onClick={() => setSnapshotId(null)}>字段对照</TextAction>
            <TextAction aria-pressed={showSnapshot} onClick={() => setSnapshotId(change.id)}>版本 {change.version} 完整快照</TextAction>
          </div> : null}
          {showSnapshot ? snapshot : change.fieldChanges.length ? (
            <DataTable
              ariaLabel={isSnapshot ? '快照字段对照' : '字段修改对照'}
              columns={[
                { key: 'field', title: '字段', width: 'identity', isRowHeader: true, render: (field) => field.label },
                {
                  key: 'before',
                  title: isSnapshot ? '前次记录' : '修改前',
                  width: 'wide-content',
                  render: (field) => valueText(field.before, field.beforeKnown, field.field, catalog, catalogs, records),
                },
                {
                  key: 'after',
                  title: isSnapshot ? '本次记录' : '修改后',
                  width: 'wide-content',
                  render: (field) => valueText(field.after, field.afterKnown, field.field, catalog, catalogs, records),
                },
              ] satisfies DataTableColumn<HistoryChange['fieldChanges'][number]>[]}
              rowKey={(field, index) => `${field.field}:${index}`}
              rows={change.fieldChanges}
              stickyFirstColumn
              tableClassName="folio-history__table"
              viewportClassName="folio-history__table-wrap"
            />
          ) : <p>{isSnapshot ? '未取得快照字段明细。' : '未取得字段变更明细。'}</p>}
        </div> : null}
      </li>
    })}</ol>
  </>
}
