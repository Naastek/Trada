import { errorMessage } from './errorMessage'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Download, Eye, FileWarning, LoaderCircle, RefreshCw, Sparkles, Trash2, Upload, X } from 'lucide-react'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, TextAction } from '@trada/ui/controls'
import { FloatingPopover } from '@trada/ui/floating'
import { FileInput } from '@trada/ui/form'
import { ErrorState, LoadingState, SuccessState } from '@trada/ui/states'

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

export type DraftAttachmentsAiProps = {
  enabled: boolean
  visionReady: boolean
  modelLabel?: string
  recognizing: boolean
  hasResult?: boolean
  error?: string
  popoverOpen?: boolean
  onPopoverOpenChange?: (open: boolean) => void
  onRecognize: (attachmentId?: string) => void
  resultSlot?: ReactNode
}

const ALL_ROLES: Array<{ value: InputDraftAttachmentRole; label: string }> = [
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
  allowedRoles,
  title = '附件',
  compact = false,
  uploadLabel = '上传合同附件',
  onPendingCountChange,
  uploadAttachment,
  removeAttachment,
  aiRecognition,
  duplicateBanner,
}: {
  draftId?: string | null
  attachments: InputDraftAttachment[]
  disabled?: boolean
  defaultRole?: InputDraftAttachmentRole
  allowedRoles?: InputDraftAttachmentRole[]
  title?: string
  compact?: boolean
  uploadLabel?: string
  onPendingCountChange?: (count: number) => void
  uploadAttachment: (file: File, role: InputDraftAttachmentRole, replacesAttachmentId?: string) => Promise<InputDraftAttachment>
  removeAttachment: (attachmentId: string) => Promise<unknown>
  aiRecognition?: DraftAttachmentsAiProps
  duplicateBanner?: ReactNode
}) {
  const roleOptions = useMemo(
    () => allowedRoles?.length ? ALL_ROLES.filter((item) => allowedRoles.includes(item.value)) : ALL_ROLES,
    [allowedRoles],
  )
  const [role, setRole] = useState<InputDraftAttachmentRole>(defaultRole)
  const [replacesAttachmentId, setReplacesAttachmentId] = useState('')
  const [localAttachments, setLocalAttachments] = useState<LocalAttachment[]>([])
  const [removingId, setRemovingId] = useState<string | null>(null)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const [fileActionError, setFileActionError] = useState<string | null>(null)
  const [dragActive, setDragActive] = useState(false)
  const aiAnchorRef = useRef<HTMLDivElement | null>(null)
  const compactFileInputRef = useRef<HTMLInputElement | null>(null)
  const activeAttachments = useMemo(() => attachments.filter((attachment) => attachment.isCurrent), [attachments])
  const activeAttachmentIds = useMemo(() => new Set(activeAttachments.map((attachment) => attachment.id)), [activeAttachments])

  useEffect(() => {
    if (compact) setRole(defaultRole)
  }, [compact, defaultRole])

  useEffect(() => {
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
      setLocalAttachments((current) => current.map((candidate) => candidate.localId === item.localId ? { ...candidate, state: 'failed', message: errorMessage(cause, '附件上传失败，请重试。') } : candidate))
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
      setRemoveError(errorMessage(cause, '删除附件失败，请重试。'))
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
    }).catch((cause) => setFileActionError(errorMessage(cause, '无法取得附件，请重试。')))
  }

  const aiReady = Boolean(aiRecognition?.enabled && aiRecognition?.visionReady)
  const hasPopoverResult = Boolean(aiRecognition?.resultSlot)
  const popoverOpen = Boolean(aiRecognition?.popoverOpen && hasPopoverResult)

  return (
    <section className={`richer-draft-attachments${compact ? ' richer-draft-attachments--compact' : ''}`} aria-label="草稿附件">
      {compact ? (
        <div className="richer-draft-attachments__compact-bar">
          <label
            className={`richer-compact-upload${dragActive ? ' is-dragover' : ''}${disabled ? ' is-disabled' : ''}`}
            onDragOver={(event) => {
              if (disabled) return
              event.preventDefault()
              setDragActive(true)
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(event) => {
              event.preventDefault()
              setDragActive(false)
              if (disabled) return
              const dropped = Array.from(event.dataTransfer.files ?? [])
              if (dropped.length) addFiles(dropped)
            }}
            onPaste={(event) => {
              if (disabled) return
              const pasted = Array.from(event.clipboardData.files ?? [])
              if (pasted.length) {
                event.preventDefault()
                addFiles(pasted)
              }
            }}
          >
            <input
              ref={compactFileInputRef}
              type="file"
              multiple
              accept="application/pdf,image/png,image/jpeg"
              disabled={disabled}
              className="sr-only"
              onChange={(event) => {
                const picked = Array.from(event.target.files ?? [])
                if (picked.length) addFiles(picked)
                event.target.value = ''
              }}
            />
            <Upload aria-hidden="true" size={15} />
            <span>{uploadLabel}</span>
          </label>
          {aiRecognition ? (
            <div ref={aiAnchorRef} className="richer-ai-recognition__trigger">
              <Button
                aria-label="AI 识别上传文件"
                disabled={disabled || aiRecognition.recognizing || activeAttachments.length === 0 || !aiReady}
                icon={<Sparkles aria-hidden="true" size={15} />}
                variant={aiRecognition.error ? 'primary' : 'secondary'}
                onClick={() => aiRecognition.onRecognize()}
              >
                {aiRecognition.recognizing ? '正在识别…' : aiRecognition.error ? '重新识别' : aiRecognition.hasResult ? '再次识别' : 'AI 识别'}
              </Button>
              {hasPopoverResult && aiRecognition.onPopoverOpenChange ? (
                <Button
                  variant="secondary"
                  aria-expanded={popoverOpen}
                  onClick={() => aiRecognition.onPopoverOpenChange?.(!popoverOpen)}
                >
                  {popoverOpen ? '收起识别结果' : '查看识别结果'}
                </Button>
              ) : null}
            </div>
          ) : null}
          {aiRecognition && !aiReady ? <span className="richer-ai-recognition__configuration">识别服务暂不可用</span> : null}
        </div>
      ) : (
        <>
          <div className="richer-draft-attachments__bar">
            <div className="richer-draft-attachments__title">
              <h3>{title}</h3>
              {activeAttachments.length > 0 ? <span>{activeAttachments.length} 份</span> : null}
            </div>
            <div className="richer-draft-attachments__toolbar">
              <ChoiceSelectControl
                ariaLabel="附件类型"
                label="附件类型"
                selectedValues={[role]}
                onSelectedValuesChange={(values) => setRole((values[0] as InputDraftAttachmentRole) ?? defaultRole)}
                options={roleOptions}
                sortOptions={false}
                disabled={disabled}
              />
              {activeAttachments.length > 0 ? (
                <ChoiceSelectControl
                  ariaLabel="替换的附件"
                  label="替换已有附件（可选）"
                  selectedValues={replacesAttachmentId ? [replacesAttachmentId] : []}
                  onSelectedValuesChange={(values) => setReplacesAttachmentId(values[0] ?? '')}
                  options={activeAttachments.map((attachment) => ({ value: attachment.id, label: attachment.fileName }))}
                  allLabel="新增附件"
                  sortOptions={false}
                  disabled={disabled}
                />
              ) : null}
              {aiRecognition ? (
                <div ref={aiAnchorRef} className="richer-ai-recognition__trigger">
                  <Button
                    aria-label="AI 识别上传文件"
                    disabled={disabled || aiRecognition.recognizing || activeAttachments.length === 0 || !aiReady}
                    icon={<Sparkles aria-hidden="true" size={15} />}
                    variant={aiRecognition.error ? 'primary' : 'secondary'}
                    onClick={() => aiRecognition.onRecognize()}
                  >
                    {aiRecognition.recognizing ? '正在识别…' : aiRecognition.error ? '重新识别' : aiRecognition.hasResult ? '再次识别' : 'AI 识别'}
                  </Button>
                  {hasPopoverResult && aiRecognition.onPopoverOpenChange ? (
                    <Button
                      variant="secondary"
                      aria-expanded={popoverOpen}
                      onClick={() => aiRecognition.onPopoverOpenChange?.(!popoverOpen)}
                    >
                      {popoverOpen ? '收起识别结果' : '查看识别结果'}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
          {aiRecognition && !aiReady ? <p className="richer-ai-recognition__configuration">识别服务暂不可用</p> : null}
          <FileInput
            label="上传附件"
            files={localAttachments.filter((item) => item.state !== 'saved').map((item) => item.file)}
            multiple
            accept="application/pdf,image/png,image/jpeg"
            formats={['PDF', 'PNG', 'JPG']}
            placeholder=""
            instruction="选择、拖拽或粘贴附件"
            onFilesSelect={addFiles}
            disabled={disabled}
          />
        </>
      )}
      {removeError ? <ErrorState message={removeError} /> : null}
      {fileActionError ? <ErrorState message={fileActionError} /> : null}
      {duplicateBanner}
      {activeAttachments.length > 0 || localAttachments.length > 0 ? (
        <div className="richer-draft-attachments__list">
          {activeAttachments.map((attachment) => (
            <article className="richer-draft-attachment" key={attachment.id}>
              <div className="richer-draft-attachment__meta">
                <strong>{attachment.fileName}</strong>
                <span>{ALL_ROLES.find((option) => option.value === attachment.role)?.label ?? attachment.role} · {byteLabel(attachment.byteSize)}</span>
              </div>
              <div className="richer-draft-attachment__actions">
                {aiRecognition ? (
                  <TextAction
                    disabled={disabled || aiRecognition.recognizing || !aiReady}
                    icon={<Sparkles size={15} />}
                    onClick={() => aiRecognition.onRecognize(attachment.id)}
                  >
                    {aiRecognition.recognizing ? '识别中…' : 'AI 识别此文件'}
                  </TextAction>
                ) : null}
                <TextAction disabled={!draftId} icon={<Eye size={16} />} onClick={() => openFile(attachment, 'preview')}>预览</TextAction>
                <TextAction disabled={!draftId} icon={<Download size={16} />} onClick={() => openFile(attachment, 'download')}>下载</TextAction>
                <TextAction danger aria-label="删除附件" icon={<Trash2 size={16} />} disabled={disabled || removingId === attachment.id} onClick={() => remove(attachment.id)}>删除附件</TextAction>
              </div>
            </article>
          ))}
          {localAttachments.map((item) => (
            <article className={`richer-draft-attachment richer-draft-attachment--${item.state}`} key={item.localId}>
              <div className="richer-draft-attachment__meta">
                <strong>{item.file.name}</strong>
                <span>{ALL_ROLES.find((option) => option.value === item.role)?.label} · {byteLabel(item.file.size)}</span>
              </div>
              {item.state === 'uploading' ? <LoadingState message={<><LoaderCircle size={16} className="richer-draft-attachment__spinner" /> 正在上传</>} /> : null}
              {item.state === 'saved' ? <SuccessState message="已保存" /> : null}
              {item.state === 'failed' ? (
                <div className="richer-draft-attachment__failure">
                  <ErrorState message={item.message ?? '附件上传失败。'} />
                  <TextAction icon={<RefreshCw size={16} />} disabled={disabled} onClick={() => start(item)}>重试上传</TextAction>
                  <TextAction danger icon={<FileWarning size={16} />} disabled={disabled} onClick={() => setLocalAttachments((current) => current.filter((candidate) => candidate.localId !== item.localId))}>移除</TextAction>
                </div>
              ) : null}
            </article>
          ))}
        </div>
      ) : null}
      {!draftId && localAttachments.some((item) => item.state === 'uploading') ? <p className="richer-draft-attachments__notice"><Upload size={16} />正在先保存字段，再上传附件。</p> : null}
      {aiRecognition?.onPopoverOpenChange ? (
        <FloatingPopover
          open={popoverOpen}
          onClose={() => aiRecognition.onPopoverOpenChange?.(false)}
          anchorRef={aiAnchorRef}
          placement="bottom-end"
          width="auto"
          role="dialog"
          label="AI 识别结果"
          className="richer-ai-recognition__popover"
        >
          <div className="richer-ai-recognition__popover-head">
            <strong>AI 识别结果</strong>
            <Button
              variant="secondary"
              aria-label="关闭识别结果"
              icon={<X size={15} />}
              onClick={() => aiRecognition.onPopoverOpenChange?.(false)}
            >
              关闭
            </Button>
          </div>
          {aiRecognition.resultSlot}
        </FloatingPopover>
      ) : aiRecognition?.resultSlot}
    </section>
  )
}
