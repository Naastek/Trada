import { Download, FilePlus2, Pencil, RefreshCw, RotateCcw, Trash2, type LucideIcon } from 'lucide-react'
import { operationActorLabel, type AppData, type OperationLogRow } from '../../types'
import { Button, DataTable, Page, Panel } from '../../components/Primitives'

type OperationActionTone = 'create' | 'update' | 'delete' | 'sync' | 'restore' | 'neutral'

const actionMeta: Record<OperationActionTone, { label: string; Icon: LucideIcon }> = {
  create: { label: '新增', Icon: FilePlus2 },
  update: { label: '修改', Icon: Pencil },
  delete: { label: '删除', Icon: Trash2 },
  sync: { label: '同步', Icon: RefreshCw },
  restore: { label: '恢复', Icon: RotateCcw },
  neutral: { label: '记录', Icon: Pencil },
}

function operationActionTone(actionType: string): OperationActionTone {
  const action = actionType.toLowerCase()
  if (action.includes('restore') || action.includes('recover') || actionType.includes('恢复')) return 'restore'
  if (action.includes('delete') || action.includes('remove') || action.includes('cancel') || actionType.includes('删除') || actionType.includes('取消')) return 'delete'
  if (action.includes('sync') || action.includes('permission') || action.includes('role') || actionType.includes('同步') || actionType.includes('权限') || actionType.includes('角色')) return 'sync'
  if (action.includes('create') || action.includes('add') || action.includes('import') || actionType.includes('新增') || actionType.includes('导入')) return 'create'
  if (action.includes('update') || action.includes('edit') || action.includes('adjust') || action.includes('change') || actionType.includes('修改') || actionType.includes('调整')) return 'update'
  return 'neutral'
}

function OperationActionChip({ actionType }: { actionType: string }) {
  const tone = operationActionTone(actionType)
  const meta = actionMeta[tone]
  const Icon = meta.Icon
  return (
    <span className={`operation-action-chip operation-action-chip--${tone}`} title={actionType}>
      <Icon size={13} aria-hidden="true" />
      {meta.label}
    </span>
  )
}

function actorInitial(label: string) {
  if (!label || label === '-') return '系'
  return Array.from(label.trim())[0] ?? '系'
}

function OperationActorCell({ row }: { row: OperationLogRow }) {
  const label = operationActorLabel(row)
  return (
    <span className="operation-actor-cell">
      <span className="operation-actor-avatar" aria-hidden="true">{actorInitial(label)}</span>
      <span className="operation-actor-copy">
        <strong>{label}</strong>
        <small>{row.username ? `@${row.username}` : '平台 / 系统'}</small>
      </span>
    </span>
  )
}

function OperationObjectCell({ row }: { row: OperationLogRow }) {
  return (
    <span className="operation-object-cell">
      <strong>{row.object_type}</strong>
      <small>{row.object_id}</small>
    </span>
  )
}

function csvCell(value: unknown) {
  return `"${String(value ?? '').replace(/"/g, '""')}"`
}

function downloadOperationLogs(logs: OperationLogRow[]) {
  const rows = [
    ['时间', '操作人', '动作', '对象类型', '对象 ID', '原因'],
    ...logs.map((row) => [
      row.created_at.slice(0, 19).replace('T', ' '),
      operationActorLabel(row),
      row.action_type,
      row.object_type,
      row.object_id,
      row.reason ?? '-',
    ]),
  ]
  const csv = rows.map((row) => row.map(csvCell).join(',')).join('\n')
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `stoka-operation-logs-${new Date().toISOString().slice(0, 10)}.csv`
  link.click()
  URL.revokeObjectURL(url)
}

export function LogsPage({ data }: { data: AppData }) {
  return (
    <Page
      eyebrow="OPERATION LOGS"
      title="操作日志"
      description="查看关键业务修改、权限同步、备份恢复和人工调整记录。默认展示最近 300 条。"
      action={<Button variant="primary" icon={<Download size={15} />} onClick={() => downloadOperationLogs(data.logs)}>导出日志</Button>}
    >
      <Panel title="最近 300 条" hint="按发生时间倒序展示，保留操作语义、对象和原因。">
        <DataTable
          ariaLabel="操作日志"
          rows={data.logs as unknown as Record<string, unknown>[]}
          columns={[
            { key: 'time', title: '时间', render: (row) => <span className="operation-time-cell">{String(row.created_at).slice(0, 19).replace('T', ' ')}</span> },
            { key: 'user', title: '操作人', render: (row) => <OperationActorCell row={row as unknown as OperationLogRow} /> },
            { key: 'action', title: '动作', render: (row) => <OperationActionChip actionType={String(row.action_type)} /> },
            { key: 'object', title: '对象', render: (row) => <OperationObjectCell row={row as unknown as OperationLogRow} /> },
            { key: 'reason', title: '原因', render: (row) => <span className="operation-reason-cell">{String(row.reason ?? '-')}</span> },
          ]}
        />
      </Panel>
    </Page>
  )
}
