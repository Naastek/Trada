import { ScrollArea } from '@trada/ui/scrollArea'
import { CheckCircle2, CircleDotDashed, FileText, FolderArchive } from 'lucide-react'
import { useEffect, useState, type KeyboardEvent } from 'react'
import type { FeishuBatchAttachment } from '../../shared/types'

type AttachmentStatus = '已完成' | '编辑中' | '待处理' | '已归档'

function statusFor(item: FeishuBatchAttachment, activeCaseId: string, dirty: boolean): AttachmentStatus {
  if (item.completionStatus === 'archived') return '已归档'
  if (item.case.id === activeCaseId && dirty) return '编辑中'
  if (item.completionStatus === 'completed') return '已完成'
  return item.case.layers.length > 0 ? '编辑中' : '待处理'
}

function iconFor(status: AttachmentStatus) {
  if (status === '已归档') return <FolderArchive aria-hidden="true" size={15} />
  if (status === '已完成') return <CheckCircle2 aria-hidden="true" size={15} />
  return status === '编辑中' ? <CircleDotDashed aria-hidden="true" size={15} /> : <FileText aria-hidden="true" size={15} />
}

export function FeishuBatchAttachmentSelector({
  attachments,
  activeCaseId,
  dirty,
  disabled,
  onSelect,
}: {
  attachments: FeishuBatchAttachment[]
  activeCaseId: string
  dirty: boolean
  disabled?: boolean
  onSelect: (caseId: string) => void
}) {
  const ordered = [...attachments].sort((left, right) => left.attachmentIndex - right.attachmentIndex)
  const [focusedCaseId, setFocusedCaseId] = useState(activeCaseId)

  useEffect(() => {
    setFocusedCaseId(activeCaseId)
  }, [activeCaseId])

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const targetIndex = event.key === 'ArrowDown' || event.key === 'ArrowRight'
      ? (index + 1) % ordered.length
      : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
        ? (index - 1 + ordered.length) % ordered.length
        : event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? ordered.length - 1
            : null
    if (targetIndex === null) return
    event.preventDefault()
    const targetCaseId = ordered[targetIndex].case.id
    setFocusedCaseId(targetCaseId)
    const target = document.getElementById(`feishu-batch-attachment-${targetCaseId}`)
    target?.focus()
  }

  return (
    <nav aria-label="飞书审批附件" className="feishu-batch-selector">
      <div className="feishu-batch-selector__heading">
        <strong>审批附件</strong>
        <span>{ordered.length} 个文件</span>
      </div>
      <ScrollArea className="feishu-batch-selector__tabs-scroll-area" viewportClassName="feishu-batch-selector__tabs"  viewportProps={{ "aria-label": "飞书审批附件列表", "aria-orientation": "vertical", "role": "tablist" }}>
        {ordered.map((attachment, index) => {
          const active = attachment.case.id === activeCaseId
          const status = statusFor(attachment, activeCaseId, dirty)
          return (
            <button
              aria-controls="seal-pdf-workspace"
              aria-selected={active}
              className={`feishu-batch-attachment${active ? ' feishu-batch-attachment--active' : ''}`}
              disabled={disabled}
              id={`feishu-batch-attachment-${attachment.case.id}`}
              key={attachment.case.id}
              onClick={() => {
                setFocusedCaseId(attachment.case.id)
                onSelect(attachment.case.id)
              }}
              onKeyDown={(event) => onKeyDown(event, index)}
              role="tab"
              tabIndex={attachment.case.id === focusedCaseId ? 0 : -1}
              type="button"
            >
              <span className={`feishu-batch-attachment__icon feishu-batch-attachment__icon--${status}`}>{iconFor(status)}</span>
              <span className="feishu-batch-attachment__content">
                <span className="feishu-batch-attachment__title">附件 {attachment.attachmentIndex}</span>
                <span className="feishu-batch-attachment__file">{attachment.case.sourceFileName || attachment.case.title}</span>
              </span>
              <span className={`feishu-batch-attachment__status feishu-batch-attachment__status--${status}`}>{status}</span>
            </button>
          )
        })}
      </ScrollArea>
    </nav>
  )
}
