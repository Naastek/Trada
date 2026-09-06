import { useEffect, useMemo, useState } from 'react'
import { Download, Eye, FileWarning, LoaderCircle, RefreshCw, Trash2, Upload } from 'lucide-react'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { TextAction } from '@trada/ui/controls'
import { FileInput } from '@trada/ui/form'
import { EmptyState, ErrorState, LoadingState, SuccessState } from '@trada/ui/states'

import {
  inputDraftApi,
  type InputDraftAttachment,
  type InputDraftAttachmentRole,
} from './inputDraftApi'
import './inputDraft.css'

type LocalAttachment = {
  localId: string
  file: File
  role: InputDraftAttachmentRole
  replacesAttachmentId?: string
  state: 'uploading' | 'failed' | 'saved'
  attachment?: InputDraftAttachment
  message?: string
}

const roles: Array<{ value: InputDraftAttachmentRole; label: string }> = [
  { value: 'main_contract', label: '主合同' },
  { value: 'quotation', label: '报价单' },
  { value: 'addendum', label: '补充协议' },
  { value: 'order', label: '订单' },
  { value: 'supporting', label: '补充材料' },
  { value: 'reconciliation_statement', label: '对账单' },
]

const byteLabel = (value: number) => value < 1024 * 1024 ? `${Math.ceil(value / 1024)} KB` : `${(value / (1024 * 1024)).toFixed(1)} MB`
const localId = () => globalThis.crypto?.randomUUID?.() ?? `local-attachment-${Date.now()}-${Math.random().toString(36).slice(2)}`

function fileAccepted(file: File) {
  const type = file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : file.name.toLowerCase().endsWith('.png') ? 'image/png' : file.name.toLowerCase().match(/\.jpe?g$/) ? 'image/jpeg' : '')
  if (!['application/pdf', 'image/png', 'image/jpeg'].includes(type)) return '只支持 PDF、PNG 或 JPEG 文件。'
  if (file.size === 0) return '文件不能为空。'
  if (file.size > 10 * 1024 * 1024) return '单个文件不能超过 10 MB。'
  return null
}

export function DraftAttachments({
  draftId,
  attachments,
  disabled = false,
  defaultRole = 'supporting',
  onPendingCountChange,
  uploadAttachment,
  removeAttachment,
}: {
  draftId?: string | null
  attachments: InputDraftAttachment[]
  disabled?: boolean
  defaultRole?: InputDraftAttachmentRole
  onPendingCountChange?: (count: number) => void
  uploadAttachment: (file: File, role: InputDraftAttachmentRole, replacesAttachmentId?: string) => Promise<InputDraftAttachment>
  removeAttachment: (attachmentId: string) => Promise<unknown>
}) {
  const [role, setRole] = useState<InputDraftAttachmentRole>(defaultRole)
  const [replacesAttachmentId, setReplacesAttachmentId] = useState('')
  const [localAttachments, setLocalAttachments] = useState<LocalAttachment[]>([])
  const [removingId, setRemovingId] = useState<string | null>(null)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const [fileActionError, setFileActionError] = useState<string | null>(null)
  const activeAttachments = useMemo(() => attachments.filter((attachment) => attachment.isCurrent), [attachments])
  const activeAttachmentIds = useMemo(() => new Set(activeAttachments.map((attachment) => attachment.id)), [activeAttachments])

  useEffect(() => {
    // Keep a successful local receipt until the parent has received its canonical server list.
    // Once that list contains the attachment, remove the receipt permanently so a later server
    // deletion cannot make an already-deleted local entry appear again.
    setLocalAttachments((current) => {
      const next = current.filter((item) => item.state !== 'saved' || !item.attachment || !activeAttachmentIds.has(item.attachment.id))
      return next.length === current.length ? current : next
    })
  }, [activeAttachmentIds])

  useEffect(() => {
    onPendingCountChange?.(localAttachments.filter((attachment) => attachment.state === 'uploading' || attachment.state === 'failed').length)
  }, [localAttachments, onPendingCountChange])

  const start = (item: LocalAttachment) => {
    setLocalAttachments((current) => current.map((candidate) => candidate.localId === item.localId ? { ...candidate, state: 'uploading', message: undefined } : candidate))
    void uploadAttachment(item.file, item.role, item.replacesAttachmentId).then((attachment) => {
      setLocalAttachments((current) => current.map((candidate) => candidate.localId === item.localId ? { ...candidate, state: 'saved', attachment } : candidate))
      if (item.replacesAttachmentId) setReplacesAttachmentId('')
    }).catch((cause) => {
      setLocalAttachments((current) => current.map((candidate) => candidate.localId === item.localId ? { ...candidate, state: 'failed', message: cause instanceof Error ? cause.message : '附件上传失败，请重试。' } : candidate))
    })
  }

  const addFiles = (files: File[]) => {
    const additions = files.map((file) => {
      const message = fileAccepted(file)
      return { localId: localId(), file, role, replacesAttachmentId: replacesAttachmentId || undefined, state: message ? 'failed' as const : 'uploading' as const, message: message ?? undefined }
    })
    setLocalAttachments((current) => [...current, ...additions])
    additions.filter((item) => !item.message).forEach(start)
  }

  const remove = (attachmentId: string) => {
    setRemovingId(attachmentId)
    setRemoveError(null)
    void removeAttachment(attachmentId).catch((cause) => {
      setRemoveError(cause instanceof Error ? cause.message : '删除附件失败，请重试。')
    }).finally(() => setRemovingId((current) => current === attachmentId ? null : current))
  }

  const openFile = (attachment: InputDraftAttachment, mode: 'preview' | 'download') => {
    if (!draftId) return
    setFileActionError(null)
    const request = mode === 'preview' ? inputDraftApi.previewAttachment(draftId, attachment.id) : inputDraftApi.downloadAttachment(draftId, attachment.id)
    void request.then(({ source }) => {
      const url = URL.createObjectURL(source)
      const link = document.createElement('a')
      link.href = url
      if (mode === 'preview') { link.target = '_blank'; link.rel = 'noreferrer' } else link.download = attachment.fileName
      document.body.append(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
    }).catch((cause) => setFileActionError(cause instanceof Error ? cause.message : '无法取得附件，请重试。'))
  }

  return (
    <section className="richer-draft-attachments" aria-label="草稿附件">
      <div className="richer-draft-attachments__heading">
        <div><h3>附件</h3><p>PDF、PNG 或 JPEG，单个文件不超过 10 MB。已保存文件刷新后可继续使用。</p></div>
        <span>{activeAttachments.length} 个已保存</span>
      </div>
      <div className="richer-draft-attachments__choices">
        <ChoiceSelectControl ariaLabel="附件类型" label="附件类型" selectedValues={[role]} onSelectedValuesChange={(values) => setRole((values[0] as InputDraftAttachmentRole) ?? 'supporting')} options={roles} sortOptions={false} disabled={disabled} />
        {activeAttachments.length ? <ChoiceSelectControl ariaLabel="替换的附件" label="替换已有附件（可选）" selectedValues={replacesAttachmentId ? [replacesAttachmentId] : []} onSelectedValuesChange={(values) => setReplacesAttachmentId(values[0] ?? '')} options={activeAttachments.map((attachment) => ({ value: attachment.id, label: attachment.fileName }))} allLabel="新增附件" sortOptions={false} disabled={disabled} /> : null}
      </div>
      <FileInput label="上传附件" files={localAttachments.filter((item) => item.state !== 'saved').map((item) => item.file)} multiple accept="application/pdf,image/png,image/jpeg" formats={['PDF', 'PNG', 'JPG']} placeholder="选择 PDF、PNG 或 JPEG 附件" instruction="选择、拖拽或粘贴附件" onFilesSelect={addFiles} disabled={disabled} />
      {removeError ? <ErrorState message={removeError} /> : null}
      {fileActionError ? <ErrorState message={fileActionError} /> : null}
      <div className="richer-draft-attachments__list">
        {!activeAttachments.length && !localAttachments.length ? <EmptyState title="尚未添加附件" message="附件会随已保存草稿恢复。" /> : null}
        {activeAttachments.map((attachment) => <article className="richer-draft-attachment" key={attachment.id}>
          <div className="richer-draft-attachment__meta"><strong>{attachment.fileName}</strong><span>{roles.find((option) => option.value === attachment.role)?.label ?? attachment.role} · {byteLabel(attachment.byteSize)} · 已保存</span></div>
          <div className="richer-draft-attachment__actions">
            <TextAction disabled={!draftId} icon={<Eye size={16} />} onClick={() => openFile(attachment, 'preview')}>预览</TextAction>
            <TextAction disabled={!draftId} icon={<Download size={16} />} onClick={() => openFile(attachment, 'download')}>下载</TextAction>
            <TextAction danger aria-label="删除附件" icon={<Trash2 size={16} />} disabled={disabled || removingId === attachment.id} onClick={() => remove(attachment.id)}>删除附件</TextAction>
          </div>
        </article>)}
        {localAttachments.map((item) => <article className={`richer-draft-attachment richer-draft-attachment--${item.state}`} key={item.localId}>
          <div className="richer-draft-attachment__meta"><strong>{item.file.name}</strong><span>{roles.find((option) => option.value === item.role)?.label} · {byteLabel(item.file.size)}</span></div>
          {item.state === 'uploading' ? <LoadingState message={<><LoaderCircle size={16} className="richer-draft-attachment__spinner" /> 正在上传</>} /> : null}
          {item.state === 'saved' ? <SuccessState message="已保存" /> : null}
          {item.state === 'failed' ? <div className="richer-draft-attachment__failure"><ErrorState message={item.message ?? '附件上传失败。'} /><TextAction icon={<RefreshCw size={16} />} disabled={disabled} onClick={() => start(item)}>重试上传</TextAction><TextAction danger icon={<FileWarning size={16} />} disabled={disabled} onClick={() => setLocalAttachments((current) => current.filter((candidate) => candidate.localId !== item.localId))}>移除</TextAction></div> : null}
        </article>)}
      </div>
      {!draftId && localAttachments.some((item) => item.state === 'uploading') ? <p className="richer-draft-attachments__notice"><Upload size={16} />正在先保存字段，再上传附件。</p> : null}
    </section>
  )
}
