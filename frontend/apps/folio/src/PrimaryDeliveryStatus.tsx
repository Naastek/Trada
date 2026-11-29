import { Server } from 'lucide-react'
import { formatDateTime } from '@trada/ui/format'
import { FeishuMark, SyncStatusBar, SyncStatusReadout } from '@trada/ui/syncStatus'
import type { DeliveryJob } from './api'

const targets = [
  { key: 'projection', label: '应用同步', icon: <Server size={16} aria-hidden="true" /> },
  { key: 'backup', label: '飞书备份', icon: <FeishuMark /> },
] as const

export function PrimaryDeliveryStatus({ jobs, detailsSuspended }: {
  jobs: DeliveryJob[]
  detailsSuspended: boolean
}) {
  return <SyncStatusBar label="资料发送状态">
    {targets.map(target => {
      const items = jobs.filter(job => job.target === target.key)
      const failures = items.filter(job => job.state === 'failed').length
      const pending = items.filter(job => job.state === 'pending').length
      const latest = items.filter(job => job.state === 'succeeded' && job.finishedAt)
        .sort((a, b) => b.finishedAt!.localeCompare(a.finishedAt!))[0]?.finishedAt
      const value = failures ? '失败' : pending ? '待同步' : items.length ? '已完成' : '无任务'
      const detail = [
        failures ? `${failures} 项发送失败。` : '',
        pending ? `${pending} 项待发送。` : '',
        latest ? `最近完成：${formatDateTime(latest, { timeZone: 'Asia/Shanghai' })}。` : '',
      ].filter(Boolean).join(' ') || `${target.label}${value}。`
      return <span key={target.key} role="status"><SyncStatusReadout
        detailsSuspended={detailsSuspended}
        icon={target.icon}
        label={`${target.label}：${value}`}
        value={value}
        detail={detail}
        tone={failures ? 'danger' : 'default'}
      /></span>
    })}
  </SyncStatusBar>
}
