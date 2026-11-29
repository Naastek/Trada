import { errorMessage } from './errorMessage'
import { useEffect, useState } from 'react'
import { Button } from '@trada/ui/controls'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { inputDraftApi, type InputDraftAttachment } from './inputDraftApi'

export function DraftAttachmentPreview({ draftId, attachment }: { draftId?: string; attachment?: InputDraftAttachment }) {
  const [preview, setPreview] = useState<{ url: string; mime: string } | null>(null)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const attachmentId = attachment?.id
  useEffect(() => {
    const controller = new AbortController()
    let objectUrl: string | undefined
    setPreview(null)
    setError('')
    if (draftId && attachmentId) void inputDraftApi.previewAttachment(draftId, attachmentId, controller.signal).then(({ source, contentType }) => {
      if (controller.signal.aborted) return
      objectUrl = URL.createObjectURL(source)
      setPreview({ url: objectUrl, mime: contentType })
    }).catch(cause => { if (!controller.signal.aborted) setError(errorMessage(cause, '原件预览失败')) })
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [draftId, attachmentId, retry])
  return <section className="richer-input-preview" aria-label="对照原件">
    {!attachment ? <EmptyState title="对照原件填写" message="上传附件后可在这里查看，多个文件时选择本次主凭证。" /> : error ? <ErrorState message={error} action={<Button onClick={() => setRetry(value => value + 1)}>重试预览</Button>} /> : !preview ? <LoadingState motif="document" message="正在载入原件…" /> : <>
      <strong>{attachment.fileName}</strong>
      {preview.mime.startsWith('image/') ? <img src={preview.url} alt={attachment.fileName} /> : <iframe src={preview.url} title={`原件预览：${attachment.fileName}`} />}
    </>}
  </section>
}
