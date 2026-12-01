import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { Download, ExternalLink, Eye, EyeOff, FileText, Image, Trash2, Upload } from 'lucide-react'
import { Button, TextAction } from '@trada/ui/controls'
import { Field, FormGrid, NumericField, SelectField, TextAreaField } from '@trada/ui/form'
import { InlineStatus, MicroStatus } from '@trada/ui/states'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import { api, ApiError, toast } from '../api'
import { todayDateString } from '../draftBuilder'
import type {
  PactaReceiptFileSummary,
  PactaReceiptStatus,
  PactaVarianceDisposition,
} from '../types'

const MAX_RECEIPT_FILE_BYTES = 10 * 1024 * 1024
const ALLOWED_RECEIPT_MIME_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg'])

export interface ReceiptModalTarget {
  fulfillmentLineId: string
  dispatchBatchId: string
  batchCode: string
  productName: string
  packageUnit: string
  orderedBoxQty: number
  pickupBoxQty: number | null
  receivedBoxQty: number | null
  actualReceivedDate: string | null
  varianceReason: string | null
  varianceDisposition: PactaVarianceDisposition
  receiptStatus: PactaReceiptStatus
  receiptFiles: PactaReceiptFileSummary[]
  counterpartyLabel?: string | null
  vehicleNumber?: string | null
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function inferMimeType(file: File): string {
  if (file.type) return file.type.toLowerCase()
  const lower = file.name.toLowerCase()
  if (lower.endsWith('.pdf')) return 'application/pdf'
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  return ''
}

export function ReceiptConfirmModal({
  target,
  onClose,
  onSaved,
  onFilesChanged,
}: {
  target: ReceiptModalTarget | null
  onClose: () => void
  onSaved: () => void | Promise<void>
  onFilesChanged?: () => void | Promise<void>
}) {
  const [receivedBoxQty, setReceivedBoxQty] = useState('')
  const [actualReceivedDate, setActualReceivedDate] = useState(todayDateString())
  const [varianceReason, setVarianceReason] = useState('')
  const [varianceDisposition, setVarianceDisposition] = useState<PactaVarianceDisposition>('keep_open')
  const [files, setFiles] = useState<PactaReceiptFileSummary[]>([])
  const [previewFileId, setPreviewFileId] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [deletingFileId, setDeletingFileId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!target) return
    setReceivedBoxQty(String(target.receivedBoxQty ?? target.pickupBoxQty ?? target.orderedBoxQty))
    setActualReceivedDate(target.actualReceivedDate || todayDateString())
    setVarianceReason(target.varianceReason || '')
    setVarianceDisposition(target.varianceDisposition || 'keep_open')
    setFiles(target.receiptFiles ?? [])
    setPreviewFileId(null)
    setError('')
  }, [target])

  const handleFileInputChange = async (event: ChangeEvent<HTMLInputElement>) => {
    if (!target) return
    const selected = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (!selected.length) return

    setError('')
    setUploading(true)
    let uploadedCount = 0
    try {
      for (const file of selected) {
        const mime = inferMimeType(file)
        if (!ALLOWED_RECEIPT_MIME_TYPES.has(mime)) {
          setError(`「${file.name}」格式不支持，仅支持 PDF、PNG 或 JPEG`)
          continue
        }
        if (file.size <= 0 || file.size > MAX_RECEIPT_FILE_BYTES) {
          setError(`「${file.name}」大小超出限制（单文件须不超过 10 MB）`)
          continue
        }
        const res = await api.uploadReceiptFile(target.fulfillmentLineId, file)
        const updatedLine = res.batch.lines.find((l) => l.id === target.fulfillmentLineId)
        if (updatedLine?.receiptFiles) {
          setFiles(updatedLine.receiptFiles)
        } else {
          setFiles((prev) =>
            prev.some((f) => f.id === res.receiptFile.id) ? prev : [res.receiptFile, ...prev],
          )
        }
        uploadedCount += 1
      }
      if (uploadedCount > 0) {
        toast(`已上传 ${uploadedCount} 份签收单附件`)
        await onFilesChanged?.()
      }
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : '上传签收单附件失败')
    } finally {
      setUploading(false)
    }
  }

  const handleDeleteFile = async (file: PactaReceiptFileSummary) => {
    if (!target) return
    setDeletingFileId(file.id)
    setError('')
    try {
      const res = await api.deleteReceiptFile(target.fulfillmentLineId, file.id)
      const updatedLine = res.batch.lines.find((l) => l.id === target.fulfillmentLineId)
      if (updatedLine?.receiptFiles) {
        setFiles(updatedLine.receiptFiles)
      } else {
        setFiles((prev) => prev.filter((item) => item.id !== file.id))
      }
      if (previewFileId === file.fileId) setPreviewFileId(null)
      toast(`已移除签收单附件「${file.fileName}」`)
      await onFilesChanged?.()
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : '移除签收单附件失败')
    } finally {
      setDeletingFileId(null)
    }
  }

  const handleSubmit = async () => {
    if (!target) return
    const qty = Number.parseInt(receivedBoxQty, 10)
    if (!Number.isInteger(qty) || qty < 0) {
      setError('实收数量必须是非负整数')
      return
    }
    setSaving(true)
    setError('')
    try {
      await api.recordReceipt(target.fulfillmentLineId, {
        receivedBoxQty: qty,
        actualReceivedDate: actualReceivedDate || todayDateString(),
        varianceReason: varianceReason.trim() || null,
        varianceDisposition,
      })
      toast(`已确认实收 ${qty} ${target.packageUnit}，合同余量已实时更新`)
      onClose()
      await onSaved()
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : '实收确认失败')
    } finally {
      setSaving(false)
    }
  }

  const previewFile = previewFileId ? files.find((f) => f.fileId === previewFileId) ?? null : null
  const isAlreadyReceived = target ? target.receiptStatus !== 'pending_receipt' : false

  return (
    <Modal
      open={Boolean(target)}
      onClose={onClose}
      title={target ? `实收确认与签收单 · ${target.batchCode}` : '实收确认与签收单'}
      mobilePresentation="sheet"
    >
      {target ? (
        <div className="pacta-form-stack">
          <div className="pacta-summary-strip">
            <div className="pacta-summary-metric">
              <span>产品</span>
              <strong>{target.productName}</strong>
            </div>
            <div className="pacta-summary-metric">
              <span>发运订单量</span>
              <strong>
                {target.orderedBoxQty} {target.packageUnit}
              </strong>
            </div>
            <div className="pacta-summary-metric">
              <span>实际提货量</span>
              <strong>
                {target.pickupBoxQty ?? target.orderedBoxQty} {target.packageUnit}
              </strong>
            </div>
            {target.counterpartyLabel ? (
              <div className="pacta-summary-metric">
                <span>往来方 / 车牌</span>
                <strong>
                  {target.counterpartyLabel}
                  {target.vehicleNumber ? ` · ${target.vehicleNumber}` : ''}
                </strong>
              </div>
            ) : null}
          </div>

          {error ? <InlineStatus status="error" message={error} /> : null}

          <FormGrid>
            <NumericField
              label={`客户实收数量（${target.packageUnit}）`}
              value={receivedBoxQty}
              onChange={setReceivedBoxQty}
              required
            />
            <Field
              label="实际签收日期"
              type="date"
              value={actualReceivedDate}
              onChange={setActualReceivedDate}
            />
            <SelectField
              label="短少途损余量处理"
              value={varianceDisposition}
              onChange={(v) => setVarianceDisposition((v as PactaVarianceDisposition) || 'keep_open')}
              options={[
                { value: 'keep_open', label: '按实收计履约，释放短少余量' },
                { value: 'close_as_fulfilled', label: '不再补发，短少按已履约结清' },
              ]}
              showEmptyOption={false}
            />
          </FormGrid>

          <TextAreaField
            label="途损 / 差异原因说明"
            value={varianceReason}
            onChange={setVarianceReason}
            rows={2}
            placeholder="如：运输途中破损 1 箱（足额实收可留空）"
          />

          <div className="pacta-receipt-files">
            <div className="pacta-receipt-files__header">
              <div className="pacta-receipt-files__title-group">
                <span className="pacta-receipt-files__title">签收单附件</span>
                <MicroStatus tone={files.length > 0 ? 'ok' : 'neutral'}>
                  {files.length > 0 ? `已上传 ${files.length} 份` : '未上传'}
                </MicroStatus>
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/pdf,image/png,image/jpeg,.pdf,.png,.jpg,.jpeg"
                multiple
                aria-label="选择签收单附件"
                className="pacta-sr-only"
                onChange={(e) => void handleFileInputChange(e)}
              />
              <Button
                variant="secondary"
                icon={<Upload size={14} aria-hidden="true" />}
                loading={uploading}
                onClick={() => fileInputRef.current?.click()}
              >
                上传签收单（PDF / 图片）
              </Button>
            </div>
            <p className="pacta-cell-secondary">
              支持多张签收照片（PNG / JPEG）或 PDF 扫描件，单文件不超过 10 MB，上传后自动留档。
            </p>

            {files.length > 0 ? (
              <ul className="pacta-receipt-files__list" aria-label="已上传签收单列表">
                {files.map((file) => {
                  const isImage = file.mimeType.startsWith('image/')
                  const isPreviewing = previewFileId === file.fileId
                  const inlineUrl = api.receiptFileUrl(target.fulfillmentLineId, file.fileId, { inline: true })
                  const downloadUrl = api.receiptFileUrl(target.fulfillmentLineId, file.fileId)
                  return (
                    <li key={file.id} className="pacta-receipt-files__item">
                      <div className="pacta-receipt-files__meta">
                        {isImage ? (
                          <Image size={15} aria-hidden="true" className="pacta-receipt-files__icon" />
                        ) : (
                          <FileText size={15} aria-hidden="true" className="pacta-receipt-files__icon" />
                        )}
                        <div className="pacta-cell-stack">
                          <span className="pacta-cell-primary">{file.fileName}</span>
                          <span className="pacta-cell-secondary">{formatFileSize(file.byteSize)}</span>
                        </div>
                      </div>
                      <div className="pacta-receipt-files__actions">
                        <TextAction
                          icon={
                            isPreviewing ? (
                              <EyeOff size={13} aria-hidden="true" />
                            ) : (
                              <Eye size={13} aria-hidden="true" />
                            )
                          }
                          onClick={() => setPreviewFileId(isPreviewing ? null : file.fileId)}
                        >
                          {isPreviewing ? '收起预览' : '预览'}
                        </TextAction>
                        <a
                          href={inlineUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="pacta-receipt-files__link"
                        >
                          <ExternalLink size={13} aria-hidden="true" />
                          <span>新窗口</span>
                        </a>
                        <a
                          href={downloadUrl}
                          download={file.fileName}
                          className="pacta-receipt-files__link"
                        >
                          <Download size={13} aria-hidden="true" />
                          <span>下载</span>
                        </a>
                        <TextAction
                          danger
                          disabled={deletingFileId === file.id}
                          icon={<Trash2 size={13} aria-hidden="true" />}
                          onClick={() => void handleDeleteFile(file)}
                        >
                          删除
                        </TextAction>
                      </div>
                    </li>
                  )
                })}
              </ul>
            ) : null}

            {previewFile ? (
              <div className="pacta-receipt-files__preview" aria-label={`签收单预览：${previewFile.fileName}`}>
                {previewFile.mimeType.startsWith('image/') ? (
                  <img
                    src={api.receiptFileUrl(target.fulfillmentLineId, previewFile.fileId, { inline: true })}
                    alt={previewFile.fileName}
                    className="pacta-receipt-files__preview-img"
                  />
                ) : (
                  <iframe
                    src={api.receiptFileUrl(target.fulfillmentLineId, previewFile.fileId, { inline: true })}
                    title={previewFile.fileName}
                    className="pacta-receipt-files__preview-pdf"
                  />
                )}
              </div>
            ) : null}
          </div>

          <ModalActions>
            <Button onClick={onClose}>关闭</Button>
            <Button variant="primary" loading={saving} onClick={() => void handleSubmit()}>
              {isAlreadyReceived ? '更新实收并同步合同余量' : '确认实收并同步合同余量'}
            </Button>
          </ModalActions>
        </div>
      ) : null}
    </Modal>
  )
}
