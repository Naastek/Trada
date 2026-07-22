import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { Panel } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'

import { fetchFeishuInbox, type FeishuInboxNotification } from '../api/client'

function errorMessage(error: unknown) { return error instanceof Error ? error.message : '审批通知加载失败' }
function formatTime(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value || '-' : new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', hour12: false }).format(date)
}

export function FeishuInboxPage() {
  const [notifications, setNotifications] = useState<FeishuInboxNotification[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const load = useCallback(async () => {
    setLoading(true); setError('')
    try { setNotifications((await fetchFeishuInbox()).notifications) }
    catch (cause) { setNotifications([]); setError(errorMessage(cause)) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { void load() }, [load])

  return <Panel title="审批通知" hint="这里只显示当前登录用户从 Expenses 发起的飞书审批；上传成功和最终审批通过会分别形成一条通知。" actions={<Button disabled={loading} icon={<RefreshCw size={15} />} onClick={() => void load()}>刷新通知</Button>}>
    {loading ? <LoadingState message="正在加载审批通知" /> : error ? <ErrorState message={error} action={<Button onClick={() => void load()}>重试</Button>} /> : notifications.length ? <div className="table-wrap table-viewport"><table>
      <thead><tr><th>时间</th><th>通知</th><th>审批实例</th><th>说明</th></tr></thead>
      <tbody>{notifications.map((notification) => <tr key={notification.id}><td>{formatTime(notification.occurredAt)}</td><td><span className={`feishu-notification-kind feishu-notification-kind--${notification.type}`}>{notification.title}</span></td><td><code>{notification.instanceCode}</code></td><td>{notification.message}</td></tr>)}</tbody>
    </table></div> : <EmptyState message="暂无审批通知。通过 Expenses 成功上传第一笔飞书审批后，会在这里看到进度。" />}
  </Panel>
}
