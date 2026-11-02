import { Button } from '@trada/ui/controls'
import { DisplayField } from '@trada/ui/form'
import { Stack } from '@trada/ui/layout'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import { useState } from 'react'
import type { DeliveryJob } from './api'

export function PrimaryDeliveryStatus({ jobs, recordId, canRetry, busy, onRetry }: {
  jobs: DeliveryJob[]; recordId?: string; canRetry: boolean; busy: boolean; onRetry: () => void
}) {
  const [details, setDetails] = useState(false)
  const visible = recordId ? jobs.filter(job => job.recordId === recordId) : jobs
  const label = (target: DeliveryJob['target']) => {
    const items = visible.filter(job => job.target === target)
    if (!items.length) return '暂无任务'
    if (items.some(job => job.state === 'failed')) return '失败'
    if (items.some(job => job.state === 'pending')) return '待同步'
    return '已完成'
  }
  return <>
    <Button onClick={() => setDetails(true)} aria-label="查看资料发送状态">应用同步：{label('projection')}，飞书备份：{label('backup')}</Button>
    <Modal open={details} title="资料发送状态" onClose={() => setDetails(false)}>
      <Stack>{(['projection', 'backup'] as const).map(target => {
        const items = visible.filter(job => job.target === target)
        const errors = [...new Set(items.flatMap(job => job.error ? [job.error] : []))]
        const completed = items.filter(job => job.state === 'succeeded' && job.finishedAt).sort((a, b) => b.finishedAt!.localeCompare(a.finishedAt!))[0]
        return <Stack key={target}><DisplayField label={target === 'backup' ? '飞书备份' : '应用同步'} value={label(target)} />
          {recordId && items[0] ? <DisplayField label="资料版本" value={String(items[0].version)} /> : null}
          {errors.map(error => <p className="inline-error" key={error}>{error}</p>)}
          {completed?.finishedAt ? <DisplayField label="最近完成" value={new Date(completed.finishedAt).toLocaleString('zh-CN')} /> : null}
        </Stack>
      })}</Stack>
      <ModalActions>{canRetry ? <Button loading={busy} onClick={onRetry}>重试发送</Button> : null}<Button onClick={() => setDetails(false)}>关闭</Button></ModalActions>
    </Modal>
  </>
}
