import type { SealCaseRecord } from '../../shared/types'

export function TaskAttachmentNames({ attachments }: { attachments: SealCaseRecord[] }) {
  return (
    <div className="task-attachment-names">
      {attachments.map((attachment) => <span key={attachment.id}>{attachment.sourceFileName || '未记录附件名称'}</span>)}
    </div>
  )
}
