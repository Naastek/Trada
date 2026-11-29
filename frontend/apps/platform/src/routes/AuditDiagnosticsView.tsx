import { useCallback, useEffect, useMemo, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button, SegmentedControl } from '@trada/ui/controls'
import { SearchField } from '@trada/ui/form'
import { ErrorState, LoadingState, StatusBadge } from '@trada/ui/states'
import { Page } from '@trada/ui/surfaces'
import { DataTable, TableToolbar, type DataTableColumn } from '@trada/ui/table'
import {
  getSystemConnections,
  listLoginRecords,
  requestErrorMessage,
  type LoginRecord,
  type ModuleConnectionDiagnostic,
} from '../api'
import { formatFullDateTime, parseUserAgentDevice } from './passAuthModel'

type AuditTab = 'records' | 'connections'

export function AuditDiagnosticsView() {
  const [tab, setTab] = useState<AuditTab>('records')
  const [records, setRecords] = useState<LoginRecord[]>([])
  const [totalRecords, setTotalRecords] = useState(0)
  const [search, setSearch] = useState('')
  const [recordsLoading, setRecordsLoading] = useState(true)
  const [recordsError, setRecordsError] = useState('')

  const [connections, setConnections] = useState<ModuleConnectionDiagnostic[]>([])
  const [connLoading, setConnLoading] = useState(false)
  const [connError, setConnError] = useState('')

  const loadRecords = useCallback(async (queryText: string) => {
    setRecordsLoading(true)
    setRecordsError('')
    try {
      const res = await listLoginRecords({ q: queryText.trim() || undefined, limit: 100 })
      setRecords(res.records)
      setTotalRecords(res.total ?? res.records.length)
    } catch (err) {
      setRecordsError(requestErrorMessage(err, '无法加载登录记录'))
    } finally {
      setRecordsLoading(false)
    }
  }, [])

  const loadConnections = useCallback(async () => {
    setConnLoading(true)
    setConnError('')
    try {
      const res = await getSystemConnections()
      setConnections(res.connections)
    } catch (err) {
      setConnError(requestErrorMessage(err, '无法加载模块连接状态'))
    } finally {
      setConnLoading(false)
    }
  }, [])

  useEffect(() => {
    if (tab === 'records') void loadRecords(search)
  }, [tab, search, loadRecords])

  useEffect(() => {
    if (tab === 'connections' && connections.length === 0) {
      void loadConnections()
    }
  }, [tab, connections.length, loadConnections])

  const recordColumns = useMemo<DataTableColumn<LoginRecord>[]>(() => [
    {
      key: 'member',
      title: '成员',
      width: 'identity',
      getCellProps: () => ({ className: 'pa-cell-member' }),
      render: (rec) => (
        <div className="pa-member-inline">
          <strong className="pa-member-inline__name">{rec.displayName || rec.username}</strong>
          <span className="pa-member-inline__user">@{rec.username}</span>
        </div>
      ),
    },
    {
      key: 'loggedInAt',
      title: '登录时间',
      width: 'date',
      getCellProps: () => ({ className: 'pa-num' }),
      render: (rec) => formatFullDateTime(rec.loggedInAt),
    },
    {
      key: 'device',
      title: '终端设备',
      width: 'content',
      render: (rec) => parseUserAgentDevice(rec.userAgent),
    },
    {
      key: 'userAgent',
      title: '原始客户端',
      width: 'wide-content',
      getCellProps: (rec) => ({ className: 'pa-muted-text pa-ua-cell', title: rec.userAgent }),
      render: (rec) => rec.userAgent || '—',
    },
  ], [])

  const connectionColumns = useMemo<DataTableColumn<ModuleConnectionDiagnostic>[]>(() => [
    {
      key: 'label',
      title: '业务软件',
      width: 'identity',
      render: (conn) => <strong>{conn.label}</strong>,
    },
    {
      key: 'status',
      title: '连接状态',
      width: 'status',
      render: (conn) => (
        <StatusBadge
          blocker={conn.status !== 'ok' && conn.status !== 'unconfigured'}
          tone={conn.status === 'ok' ? 'ok' : conn.status === 'unconfigured' ? 'neutral' : 'danger'}
        >
          {conn.status === 'ok' ? '正常' : conn.status === 'unconfigured' ? '未配置' : '异常'}
        </StatusBadge>
      ),
    },
    {
      key: 'baseUrl',
      title: '内部接口地址',
      width: 'wide-content',
      getCellProps: () => ({ className: 'pa-num-muted' }),
      render: (conn) => (conn.baseUrl ? `${conn.baseUrl.origin}${conn.baseUrl.path}` : '—'),
    },
    {
      key: 'message',
      title: '诊断说明',
      width: 'wide-content',
      render: (conn) => conn.message,
    },
    {
      key: 'checkedAt',
      title: '检测时间',
      width: 'date',
      getCellProps: () => ({ className: 'pa-num-muted' }),
      render: (conn) => formatFullDateTime(conn.checkedAt),
    },
  ], [])

  return (
    <Page className="pa-page" title="登录与诊断">
      <div className="pa-view-topbar">
        <SegmentedControl
          ariaLabel="登录与诊断视图"
          options={[
            { value: 'records', label: '登录流水' },
            { value: 'connections', label: '模块连接状态' },
          ]}
          value={tab}
          onChange={(next) => setTab(next as AuditTab)}
        />
        {tab === 'connections' ? (
          <Button
            icon={<RefreshCw aria-hidden="true" size={14} />}
            loading={connLoading}
            onClick={() => void loadConnections()}
          >
            重新检测
          </Button>
        ) : null}
      </div>

      {tab === 'records' ? (
        <>
          <TableToolbar
            summary={`共 ${totalRecords} 条`}
            onReset={search.trim() ? () => setSearch('') : undefined}
          >
            <SearchField
              ariaLabel="搜索登录记录"
              className="pa-search-input"
              clearable
              placeholder="搜索姓名、用户名或设备信息"
              size="compact"
              value={search}
              onValueChange={setSearch}
            />
          </TableToolbar>

          {recordsLoading ? (
            <LoadingState message="正在加载登录流水..." />
          ) : recordsError ? (
            <ErrorState message={recordsError} action={<Button onClick={() => void loadRecords(search)}>重试</Button>} />
          ) : (
            <div className="pa-table-surface">
              <DataTable
                ariaLabel="登录流水"
                columns={recordColumns}
                emptyMessage="暂无匹配的登录记录。"
                rowClassName={() => 'pa-directory-row'}
                rowKey={(rec) => rec.id}
                rows={records}
                stickyFirstColumn
                tableClassName="pa-directory-table"
                viewportClassName="pa-table-scroll"
              />
            </div>
          )}
        </>
      ) : connLoading && connections.length === 0 ? (
        <LoadingState motif="sync" message="正在检测各业务模块连接..." />
      ) : connError ? (
        <ErrorState message={connError} action={<Button onClick={() => void loadConnections()}>重试</Button>} />
      ) : (
        <div className="pa-table-surface">
          <DataTable
            ariaLabel="模块连接状态"
            columns={connectionColumns}
            emptyMessage="暂无连接诊断数据。"
            rowClassName={() => 'pa-directory-row'}
            rowKey={(conn) => conn.moduleKey}
            rows={connections}
            stickyFirstColumn
            tableClassName="pa-directory-table"
            viewportClassName="pa-table-scroll"
          />
        </div>
      )}
    </Page>
  )
}
