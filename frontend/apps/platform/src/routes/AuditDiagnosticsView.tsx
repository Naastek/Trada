import { useCallback, useEffect, useMemo, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, SegmentedControl } from '@trada/ui/controls'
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
import { useAutoRefresh } from '../components/useAutoRefresh'
import { platformConnectionsCache, platformLoginRecordsCache } from '../dataCache'
import { formatFullDateTime, parseUserAgentDevice } from './passAuthModel'

type AuditTab = 'records' | 'connections'
type LoginRecordActionFilter = 'all' | 'login_success' | 'trusted_session_resume' | 'login_failed'

const ALL_LOGIN_RECORD_ACTIONS = ['login_success', 'trusted_session_resume', 'login_failed'] as const

function loginActionLabel(action: string | undefined): string {
  if (action === 'trusted_session_resume') return '免密续期'
  if (action === 'login_failed') return '登录失败'
  return '密码登录'
}

function loginActionTone(action: string | undefined): 'ok' | 'info' | 'danger' {
  if (action === 'trusted_session_resume') return 'info'
  if (action === 'login_failed') return 'danger'
  return 'ok'
}

export function AuditDiagnosticsView() {
  const [tab, setTab] = useState<AuditTab>('records')
  const [actionFilter, setActionFilter] = useState<LoginRecordActionFilter>('all')
  const [records, setRecords] = useState<LoginRecord[]>(() => platformLoginRecordsCache.read() ?? [])
  const [recordsLoading, setRecordsLoading] = useState(() => platformLoginRecordsCache.read() === null)
  const [recordsRefreshing, setRecordsRefreshing] = useState(false)
  const [recordsError, setRecordsError] = useState('')

  const [connections, setConnections] = useState<ModuleConnectionDiagnostic[]>(() => platformConnectionsCache.read() ?? [])
  const [connLoading, setConnLoading] = useState(false)
  const [connError, setConnError] = useState('')

  const loadRecords = useCallback(async (
    filter: LoginRecordActionFilter,
    options?: { silent?: boolean; manual?: boolean },
  ) => {
    const silent = options?.silent === true
    const manual = options?.manual === true
    const cached = filter === 'all' ? platformLoginRecordsCache.read() : null
    if (manual) {
      setRecordsRefreshing(true)
    } else if (!silent && !cached) {
      setRecordsLoading(true)
    }
    if (!silent) setRecordsError('')
    try {
      const actions = filter === 'all' ? [...ALL_LOGIN_RECORD_ACTIONS] : [filter]
      const res = await listLoginRecords({ actions, limit: 100 })
      if (filter === 'all') platformLoginRecordsCache.write(res.records)
      setRecords(res.records)
      if (!silent) setRecordsError('')
    } catch (err) {
      if (!silent && !cached) setRecordsError(requestErrorMessage(err, '无法加载登录记录'))
    } finally {
      if (manual) setRecordsRefreshing(false)
      if (!silent) setRecordsLoading(false)
    }
  }, [])

  const loadConnections = useCallback(async () => {
    const cached = platformConnectionsCache.read()
    if (!cached) setConnLoading(true)
    setConnError('')
    try {
      const res = await getSystemConnections()
      platformConnectionsCache.write(res.connections)
      setConnections(res.connections)
    } catch (err) {
      if (!cached) setConnError(requestErrorMessage(err, '无法加载模块连接状态'))
    } finally {
      setConnLoading(false)
    }
  }, [])

  useEffect(() => {
    if (tab === 'records') void loadRecords(actionFilter)
  }, [tab, actionFilter, loadRecords])

  useAutoRefresh({
    enabled: tab === 'records' && !recordsLoading,
    onRefresh: () => loadRecords(actionFilter, { silent: true }),
  })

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
      getValue: (rec) => `${rec.displayName || rec.username} @${rec.username}`,
      getCellProps: () => ({ className: 'pa-cell-member' }),
      render: (rec) => (
        <div className="pa-member-inline">
          <strong className="pa-member-inline__name">{rec.displayName || rec.username}</strong>
          <span className="pa-member-inline__user">@{rec.username}</span>
        </div>
      ),
    },
    {
      key: 'action',
      title: '类型',
      width: 'status',
      filterType: 'enum',
      getValue: (rec) => loginActionLabel(rec.action),
      render: (rec) => (
        <StatusBadge tone={loginActionTone(rec.action)}>
          {loginActionLabel(rec.action)}
        </StatusBadge>
      ),
    },
    {
      key: 'loggedInAt',
      title: '时间',
      width: 'date',
      filterType: 'date',
      getValue: (rec) => rec.loggedInAt,
      getCellProps: () => ({ className: 'pa-num' }),
      render: (rec) => formatFullDateTime(rec.loggedInAt),
    },
    {
      key: 'device',
      title: '终端设备',
      width: 'content',
      getValue: (rec) => rec.deviceName || parseUserAgentDevice(rec.userAgent),
      render: (rec) => rec.deviceName || parseUserAgentDevice(rec.userAgent),
    },
    {
      key: 'userAgent',
      title: '原始客户端',
      width: 'wide-content',
      getValue: (rec) => rec.userAgent || '',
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
        {tab === 'records' ? (
          <Button
            icon={<RefreshCw aria-hidden="true" size={14} />}
            loading={recordsRefreshing}
            onClick={() => void loadRecords(actionFilter, { manual: true })}
          >
            刷新
          </Button>
        ) : (
          <Button
            icon={<RefreshCw aria-hidden="true" size={14} />}
            loading={connLoading}
            onClick={() => void loadConnections()}
          >
            重新检测
          </Button>
        )}
      </div>

      {tab === 'records' ? (
        <>
          <TableToolbar
            summary={`共 ${records.length} 条`}
            onReset={actionFilter !== 'all' ? () => setActionFilter('all') : undefined}
          >
            <ChoiceSelectControl
              allLabel="全部类型"
              label="登录类型"
              options={[
                { value: 'login_success', label: '密码登录' },
                { value: 'trusted_session_resume', label: '免密续期' },
                { value: 'login_failed', label: '登录失败' },
              ]}
              selectedValues={actionFilter === 'all' ? [] : [actionFilter]}
              sortOptions={false}
              onSelectedValuesChange={(values) => {
                setActionFilter((values[0] as LoginRecordActionFilter | undefined) ?? 'all')
              }}
            />
          </TableToolbar>
          {recordsError ? (
            <ErrorState message={recordsError} action={<Button onClick={() => void loadRecords(actionFilter)}>重试</Button>} />
          ) : (
            <div className="pa-table-surface">
              <DataTable
                ariaLabel="登录流水"
                columns={recordColumns}
                emptyMessage="暂无匹配的登录记录。"
                loading={recordsLoading}
                loadingMessage="正在加载登录流水..."
                rowClassName={() => 'pa-directory-row'}
                rowKey={(rec) => rec.id}
                rows={records}
                stickyFirstColumn
                tableClassName="pa-directory-table"
                tableId="platform.audit_login_records"
                viewMode="compact"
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
            tableId="platform.audit_connections"
            viewMode="compact"
            viewportClassName="pa-table-scroll"
          />
        </div>
      )}
    </Page>
  )
}
