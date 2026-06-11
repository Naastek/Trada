import { OperationLogRow, operationActorLabel, AppData } from '../../types'
import { Page, Panel, DataTable } from '../../components/Primitives'
export function LogsPage({ data }: { data: AppData }) {
  return (
    <Page eyebrow="LOG" title="操作日志" description="查看关键业务修改、权限同步、备份恢复和人工调整记录。">
      <Panel title="最近 300 条操作">
        <DataTable rows={data.logs as unknown as Record<string, unknown>[]} columns={[
          { key: 'time', title: '时间', render: (row) => String(row.created_at).slice(0, 19).replace('T', ' ') },
          { key: 'user', title: '操作人', render: (row) => operationActorLabel(row as OperationLogRow) },
          { key: 'action', title: '动作', render: (row) => String(row.action_type) },
          { key: 'object', title: '对象', render: (row) => `${row.object_type} / ${row.object_id}` },
          { key: 'reason', title: '原因', render: (row) => String(row.reason ?? '-') },
        ]} />
      </Panel>
    </Page>
  )
}
