import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button, SegmentedControl } from '@trada/ui/controls'
import { SearchField } from '@trada/ui/form'
import { ScrollArea } from '@trada/ui/scrollArea'
import { ErrorState, LoadingState, StatusBadge } from '@trada/ui/states'
import { Page } from '@trada/ui/surfaces'
import { TableEmptyState, TableToolbar } from '@trada/ui/table'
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
              <ScrollArea className="pa-table-scroll" viewportClassName="table-viewport">
                <table aria-label="登录流水" className="data-table trada-data-table--sticky-first-col pa-directory-table">
                  <thead>
                    <tr>
                      <th scope="col">成员</th>
                      <th scope="col">登录时间</th>
                      <th scope="col">终端设备</th>
                      <th scope="col">原始客户端</th>
                    </tr>
                  </thead>
                  <tbody>
                    {records.length === 0 ? (
                      <TableEmptyState colSpan={4} message="暂无匹配的登录记录。" />
                    ) : (
                      records.map((rec) => (
                        <tr key={rec.id} className="pa-directory-row">
                          <td className="pa-cell-member">
                            <div className="pa-member-inline">
                              <strong className="pa-member-inline__name">{rec.displayName || rec.username}</strong>
                              <span className="pa-member-inline__user">@{rec.username}</span>
                            </div>
                          </td>
                          <td className="pa-num">{formatFullDateTime(rec.loggedInAt)}</td>
                          <td>{parseUserAgentDevice(rec.userAgent)}</td>
                          <td className="pa-muted-text pa-ua-cell" title={rec.userAgent}>
                            {rec.userAgent || '—'}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </ScrollArea>
            </div>
          )}
        </>
      ) : connLoading && connections.length === 0 ? (
        <LoadingState message="正在检测各业务模块连接..." />
      ) : connError ? (
        <ErrorState message={connError} action={<Button onClick={() => void loadConnections()}>重试</Button>} />
      ) : (
        <div className="pa-table-surface">
          <ScrollArea className="pa-table-scroll" viewportClassName="table-viewport">
            <table aria-label="模块连接状态" className="data-table trada-data-table--sticky-first-col pa-directory-table">
              <thead>
                <tr>
                  <th scope="col">业务软件</th>
                  <th scope="col">连接状态</th>
                  <th scope="col">内部接口地址</th>
                  <th scope="col">诊断说明</th>
                  <th scope="col">检测时间</th>
                </tr>
              </thead>
              <tbody>
                {connections.length === 0 ? (
                  <TableEmptyState colSpan={5} message="暂无连接诊断数据。" />
                ) : (
                  connections.map((conn) => (
                    <tr key={conn.moduleKey} className="pa-directory-row">
                      <td><strong>{conn.label}</strong></td>
                      <td>
                        <StatusBadge
                          blocker={conn.status !== 'ok' && conn.status !== 'unconfigured'}
                          tone={conn.status === 'ok' ? 'ok' : conn.status === 'unconfigured' ? 'neutral' : 'danger'}
                        >
                          {conn.status === 'ok' ? '正常' : conn.status === 'unconfigured' ? '未配置' : '异常'}
                        </StatusBadge>
                      </td>
                      <td className="pa-num-muted">
                        {conn.baseUrl ? `${conn.baseUrl.origin}${conn.baseUrl.path}` : '—'}
                      </td>
                      <td>{conn.message}</td>
                      <td className="pa-num-muted">{formatFullDateTime(conn.checkedAt)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </ScrollArea>
        </div>
      )}
    </Page>
  )
}
