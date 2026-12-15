import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react'
import { AlertTriangle, Download, ExternalLink, Eye, EyeOff, FileText, Image, Trash2, Upload } from 'lucide-react'
import { Button, SegmentedControl, TextAction } from '@trada/ui/controls'
import { Field, FormGrid, NumericField, SelectField, TextAreaField } from '@trada/ui/form'
import { InlineStatus, MicroStatus } from '@trada/ui/states'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import { api, ApiError, toast } from '../api'
import { todayDateString } from '../draftBuilder'
import type {
  PactaReceiptFileSummary,
  PactaReceiptStatus,
  PactaReturnDisposition,
  PactaVarianceDisposition,
} from '../types'

const MAX_RECEIPT_FILE_BYTES = 10 * 1024 * 1024
const ALLOWED_RECEIPT_MIME_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg'])

const QUICK_PARTIAL_RECEIPT_REASONS = [
  '途中短少',
  '外箱破损',
  '温控/品质受损',
  '装卸压损',
  '清点差异',
] as const

const QUICK_RETURN_REASONS = [
  '外箱破损',
  '温控/品质异常',
  '效期不符',
  '客户仓爆仓拒收部分',
  '客户减量退回',
] as const

const QUICK_REJECT_REASONS = [
  '客户仓爆仓整单拒收',
  '温控/品质异常',
  '效期不符',
  '外箱严重破损',
  '送货超期/取消需求',
] as const

export type ReceiptActionKind = 'full_receipt' | 'partial_receipt' | 'partial_return' | 'rejected'
export type ReceiptModalMode = ReceiptActionKind | 'files_only' | 'edit'

export interface ReceiptModalTarget {
  mode: ReceiptModalMode
  fulfillmentLineId: string
  dispatchBatchId: string
  batchCode: string
  businessType?: 'normal_trade' | 'stockpile' | 'transfer' | 'sample'
  contractDirection?: 'purchase' | 'sale'
  hasSaleContract?: boolean
  productName: string
  packageUnit: string
  orderedBoxQty: number
  pickupBoxQty: number | null
  receivedBoxQty: number | null
  actualReceivedDate: string | null
  varianceReason: string | null
  varianceDisposition: PactaVarianceDisposition
  returnDisposition?: PactaReturnDisposition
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

function inferActionFromTarget(target: ReceiptModalTarget): ReceiptActionKind {
  if (
    target.mode === 'full_receipt' ||
    target.mode === 'partial_receipt' ||
    target.mode === 'partial_return' ||
    target.mode === 'rejected'
  ) {
    return target.mode
  }
  if (target.receiptStatus === 'rejected') return 'rejected'
  if (target.receiptStatus === 'partial_receipt') return 'partial_receipt'
  if (target.receiptStatus === 'partial_return') {
    return target.returnDisposition === 'damaged_loss' ? 'partial_receipt' : 'partial_return'
  }
  if (target.receiptStatus === 'received_with_variance') {
    if (target.receivedBoxQty === 0) return 'rejected'
    return target.returnDisposition === 'damaged_loss' ? 'partial_receipt' : 'partial_return'
  }
  return 'full_receipt'
}

function modalTitleFor(target: ReceiptModalTarget, actionKind: ReceiptActionKind): string {
  if (target.mode === 'files_only') return `收货单据 · ${target.batchCode}`
  if (target.mode === 'edit') return `更正收货结果 · ${target.batchCode}`
  if (actionKind === 'full_receipt') return `足额实收确认 · ${target.batchCode}`
  if (actionKind === 'partial_receipt') return `部分签收确认 · ${target.batchCode}`
  if (actionKind === 'partial_return') return `部分退货确认 · ${target.batchCode}`
  return `整单拒收确认 · ${target.batchCode}`
}

function filesSectionTitleFor(mode: ReceiptModalMode, actionKind: ReceiptActionKind): string {
  if (mode === 'files_only') return '收货单据附件'
  if (actionKind === 'full_receipt') return '签收单附件'
  if (actionKind === 'partial_receipt') return '签收单 / 短少货损凭证'
  if (actionKind === 'partial_return') return '签收单 / 部分退货凭证'
  return '整单拒收单 / 现场凭证'
}

export function ReceiptConfirmModal({
  target,
  onClose,
  onSaved,
  onFilesChanged,
  onOpenVarianceClaim,
}: {
  target: ReceiptModalTarget | null
  onClose: () => void
  onSaved: () => void | Promise<void>
  onFilesChanged?: () => void | Promise<void>
  onOpenVarianceClaim?: () => void
}) {
  const [actionKind, setActionKind] = useState<ReceiptActionKind>('full_receipt')
  const [receivedBoxQty, setReceivedBoxQty] = useState('')
  const [returnBoxQty, setReturnBoxQty] = useState('')
  const [actualReceivedDate, setActualReceivedDate] = useState(todayDateString())
  const [varianceReason, setVarianceReason] = useState('')
  const [varianceDisposition, setVarianceDisposition] = useState<PactaVarianceDisposition>('keep_open')
  const [returnDisposition, setReturnDisposition] = useState<PactaReturnDisposition>('reusable')
  const [files, setFiles] = useState<PactaReceiptFileSummary[]>([])
  const [previewFileId, setPreviewFileId] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [dragActive, setDragActive] = useState(false)
  const [deletingFileId, setDeletingFileId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const effectivePickupQty = target ? (target.pickupBoxQty ?? target.orderedBoxQty) : 0

  useEffect(() => {
    if (!target) return
    const pickup = target.pickupBoxQty ?? target.orderedBoxQty
    const initialAction = inferActionFromTarget(target)
    setActionKind(initialAction)

    if (initialAction === 'full_receipt') {
      setReceivedBoxQty(String(pickup))
      setReturnBoxQty('0')
    } else if (initialAction === 'rejected') {
      setReceivedBoxQty('0')
      setReturnBoxQty(String(pickup))
    } else {
      const existingRec =
        target.receivedBoxQty != null && target.receivedBoxQty > 0 && target.receivedBoxQty < pickup
          ? target.receivedBoxQty
          : null
      if (existingRec != null) {
        setReceivedBoxQty(String(existingRec))
        setReturnBoxQty(String(pickup - existingRec))
      } else {
        setReceivedBoxQty('')
        setReturnBoxQty('')
      }
    }

    setActualReceivedDate(target.actualReceivedDate || todayDateString())
    setVarianceReason(target.varianceReason || '')
    setVarianceDisposition(target.varianceDisposition || 'keep_open')
    setReturnDisposition(
      initialAction === 'partial_receipt'
        ? 'damaged_loss'
        : initialAction === 'partial_return'
          ? 'reusable'
          : target.returnDisposition || 'reusable',
    )
    setFiles(target.receiptFiles ?? [])
    setPreviewFileId(null)
    setError('')
  }, [target])

  const handleSwitchActionKind = (next: ReceiptActionKind) => {
    setActionKind(next)
    setError('')
    if (next === 'full_receipt') {
      setReceivedBoxQty(String(effectivePickupQty))
      setReturnBoxQty('0')
      setReturnDisposition('reusable')
    } else if (next === 'rejected') {
      setReceivedBoxQty('0')
      setReturnBoxQty(String(effectivePickupQty))
    } else {
      setReturnDisposition(next === 'partial_receipt' ? 'damaged_loss' : 'reusable')
      const currentRec = Number.parseInt(receivedBoxQty, 10)
      if (!Number.isInteger(currentRec) || currentRec <= 0 || currentRec >= effectivePickupQty) {
        setReceivedBoxQty('')
        setReturnBoxQty('')
      } else {
        setReturnBoxQty(String(effectivePickupQty - currentRec))
      }
    }
  }

  const handleReturnQtyChange = (val: string) => {
    setReturnBoxQty(val)
    const parsed = Number.parseInt(val, 10)
    if (val.trim() === '' || !Number.isInteger(parsed)) {
      setReceivedBoxQty('')
      return
    }
    const nextRec = effectivePickupQty - parsed
    setReceivedBoxQty(nextRec >= 0 ? String(nextRec) : '')
  }

  const handleReceivedQtyChange = (val: string) => {
    setReceivedBoxQty(val)
    const parsed = Number.parseInt(val, 10)
    if (val.trim() === '' || !Number.isInteger(parsed)) {
      setReturnBoxQty('')
      return
    }
    const nextRet = effectivePickupQty - parsed
    setReturnBoxQty(nextRet >= 0 ? String(nextRet) : '')
  }

  const uploadFiles = useCallback(
    async (selected: File[]) => {
      if (!target || !selected.length) return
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
          toast(`已上传 ${uploadedCount} 份收货单据附件`)
          await onFilesChanged?.()
        }
      } catch (cause) {
        setError(cause instanceof ApiError ? cause.message : '上传单据附件失败')
      } finally {
        setUploading(false)
      }
    },
    [target, onFilesChanged],
  )

  useEffect(() => {
    if (!target) return
    const handlePaste = (event: ClipboardEvent) => {
      const items = Array.from(event.clipboardData?.items ?? [])
      const pastedFiles: File[] = []
      for (const item of items) {
        if (item.kind === 'file') {
          const f = item.getAsFile()
          if (f) {
            const ext = f.type === 'image/jpeg' ? 'jpg' : f.type === 'application/pdf' ? 'pdf' : 'png'
            const named = f.name ? f : new File([f], `pasted-receipt-${Date.now()}.${ext}`, { type: f.type })
            pastedFiles.push(named)
          }
        }
      }
      if (pastedFiles.length > 0) {
        event.preventDefault()
        void uploadFiles(pastedFiles)
      }
    }
    window.addEventListener('paste', handlePaste)
    return () => window.removeEventListener('paste', handlePaste)
  }, [target, uploadFiles])

  const handleFileInputChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(event.target.files ?? [])
    event.target.value = ''
    await uploadFiles(selected)
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragActive(false)
    const dropped = Array.from(event.dataTransfer.files ?? [])
    if (dropped.length > 0) {
      void uploadFiles(dropped)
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
      toast(`已移除单据附件「${file.fileName}」`)
      await onFilesChanged?.()
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : '移除单据附件失败')
    } finally {
      setDeletingFileId(null)
    }
  }

  const isStockpileOnly = Boolean(
    target && (target.businessType === 'stockpile' || (target.hasSaleContract === false && target.contractDirection === 'purchase')),
  )

  const handleSubmit = async () => {
    if (!target || target.mode === 'files_only') return

    let finalQty: number
    if (actionKind === 'full_receipt') {
      finalQty = effectivePickupQty
    } else if (actionKind === 'rejected') {
      finalQty = 0
      if (!varianceReason.trim()) {
        setError('请填写整单拒收原因')
        return
      }
    } else if (actionKind === 'partial_receipt') {
      const qty = Number.parseInt(receivedBoxQty, 10)
      if (!Number.isInteger(qty) || qty <= 0 || qty >= effectivePickupQty) {
        setError(
          `部分签收的${isStockpileOnly ? '实际入仓' : '客户实签'}数量须在 1 至 ${Math.max(1, effectivePickupQty - 1)} ${target.packageUnit}之间`,
        )
        return
      }
      if (!varianceReason.trim()) {
        setError('请填写短少/货损原因')
        return
      }
      finalQty = qty
    } else {
      const qty = Number.parseInt(receivedBoxQty, 10)
      if (!Number.isInteger(qty) || qty <= 0 || qty >= effectivePickupQty) {
        setError(`部分退货的客户实收数量须在 1 至 ${Math.max(1, effectivePickupQty - 1)} ${target.packageUnit}之间`)
        return
      }
      if (!varianceReason.trim()) {
        setError('请填写部分退货原因')
        return
      }
      finalQty = qty
    }

    const effectiveReturnDisposition: PactaReturnDisposition =
      actionKind === 'partial_receipt'
        ? 'damaged_loss'
        : actionKind === 'partial_return' || actionKind === 'full_receipt'
          ? 'reusable'
          : returnDisposition

    setSaving(true)
    setError('')
    try {
      await api.recordReceipt(target.fulfillmentLineId, {
        receivedBoxQty: finalQty,
        actualReceivedDate: actualReceivedDate || todayDateString(),
        varianceReason: varianceReason.trim() || null,
        varianceDisposition:
          actionKind === 'full_receipt' || isStockpileOnly ? 'keep_open' : varianceDisposition,
        receiptMode: actionKind,
        returnDisposition: effectiveReturnDisposition,
      })
      const successMsg =
        actionKind === 'full_receipt'
          ? `已确认足额实收 ${finalQty} ${target.packageUnit}，合同余量已同步更新`
          : actionKind === 'rejected'
            ? `已确认整单拒收（实收 0 ${target.packageUnit}），合同余量已同步更新`
            : actionKind === 'partial_receipt'
              ? `已确认部分签收（${isStockpileOnly ? '实入' : '实签'} ${finalQty} / 短少 ${effectivePickupQty - finalQty} ${target.packageUnit}）`
              : `已确认部分退货（实收 ${finalQty} / 退回 ${effectivePickupQty - finalQty} ${target.packageUnit}）`
      toast(successMsg)
      onClose()
      await onSaved()
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : '收货确认失败')
    } finally {
      setSaving(false)
    }
  }

  const previewFile = previewFileId ? files.find((f) => f.fileId === previewFileId) ?? null : null
  const isFilesOnly = target?.mode === 'files_only'
  const isEditMode = target?.mode === 'edit'
  const reasonChips =
    actionKind === 'rejected'
      ? QUICK_REJECT_REASONS
      : actionKind === 'partial_receipt'
        ? QUICK_PARTIAL_RECEIPT_REASONS
        : QUICK_RETURN_REASONS

  return (
    <Modal
      open={Boolean(target)}
      onClose={onClose}
      title={target ? modalTitleFor(target, actionKind) : '收货确认'}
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
              <span>实际提货量</span>
              <strong>
                {effectivePickupQty} {target.packageUnit}
              </strong>
            </div>
            {target.orderedBoxQty !== effectivePickupQty ? (
              <div className="pacta-summary-metric">
                <span>原订单量</span>
                <strong>
                  {target.orderedBoxQty} {target.packageUnit}
                </strong>
              </div>
            ) : null}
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

          {!isFilesOnly ? (
            <>
              {isEditMode ? (
                <SegmentedControl
                  ariaLabel="收货结果类型"
                  value={actionKind}
                  onChange={(v) => handleSwitchActionKind(v as ReceiptActionKind)}
                  options={[
                    { value: 'full_receipt', label: '足额实收' },
                    { value: 'partial_receipt', label: '部分签收' },
                    { value: 'partial_return', label: '部分退货' },
                    { value: 'rejected', label: '整单拒收' },
                  ]}
                />
              ) : null}

              {actionKind === 'full_receipt' ? (
                <>
                  <div className="pacta-receipt-banner">
                    <span>{isStockpileOnly ? '实际入仓数量（锁定足额）' : '客户实收数量（锁定足额）'}</span>
                    <strong>
                      {effectivePickupQty} {target.packageUnit}（足额实收）
                    </strong>
                  </div>
                  <FormGrid>
                    <Field
                      label={isStockpileOnly ? '实际入仓日期' : '实际签收日期'}
                      type="date"
                      value={actualReceivedDate}
                      onChange={setActualReceivedDate}
                    />
                  </FormGrid>
                  <TextAreaField
                    label="签收备注（选填）"
                    value={varianceReason}
                    onChange={setVarianceReason}
                    rows={2}
                    placeholder="可填写签收补充说明（足额实收可留空）"
                  />
                </>
              ) : null}

              {actionKind === 'partial_receipt' ? (
                <>
                  <div className="pacta-receipt-banner pacta-receipt-banner--warning" role="note">
                    <span>
                      {isStockpileOnly
                        ? '上游供应商仍按原实提量全额结算，备库仓仅按实际入仓数量入账（防止途损虚增库存），差额途损可向物流单独索赔。'
                        : '上游应付 / 备库出库仍按原发运量足额结算，差额货款直接计入当单毛利损耗，可在订单费用或货损索赔中向物流单独追偿。'}
                    </span>
                  </div>
                  <FormGrid>
                    <NumericField
                      label={`${isStockpileOnly ? '实际入仓数量' : '客户实签数量'}（${target.packageUnit}）`}
                      value={receivedBoxQty}
                      onChange={handleReceivedQtyChange}
                      required
                    />
                    <NumericField
                      label={`${isStockpileOnly ? '途损短少数量' : '短少/货损数量'}（${target.packageUnit}）`}
                      value={returnBoxQty}
                      onChange={handleReturnQtyChange}
                      required
                    />
                    <Field
                      label={isStockpileOnly ? '实际入仓日期' : '实际签收日期'}
                      type="date"
                      value={actualReceivedDate}
                      onChange={setActualReceivedDate}
                    />
                    {!isStockpileOnly ? (
                      <SelectField
                        label="销售合同余量处理"
                        value={varianceDisposition}
                        onChange={(v) => setVarianceDisposition((v as PactaVarianceDisposition) || 'keep_open')}
                        options={[
                          { value: 'keep_open', label: '保留待补发（释放未签收余量）' },
                          { value: 'close_as_fulfilled', label: '视同履约结清（不再补发）' },
                        ]}
                        showEmptyOption={false}
                      />
                    ) : null}
                  </FormGrid>

                  <div>
                    <div className="pacta-reason-chips" aria-label="快捷短少/货损原因">
                      {reasonChips.map((chip) => (
                        <button
                          key={chip}
                          type="button"
                          className={`pacta-reason-chip${varianceReason === chip ? ' pacta-reason-chip--active' : ''}`}
                          onClick={() => setVarianceReason(chip)}
                        >
                          {chip}
                        </button>
                      ))}
                    </div>
                    <TextAreaField
                      label={isStockpileOnly ? '途损/短少原因' : '短少/货损原因'}
                      value={varianceReason}
                      onChange={setVarianceReason}
                      rows={2}
                      required
                      placeholder="请点选上方标签或填写具体短少/货损原因"
                    />
                  </div>
                </>
              ) : null}

              {actionKind === 'partial_return' ? (
                <>
                  <div className="pacta-receipt-banner" role="note">
                    <span>
                      好货退回上游或拉回仓库待重发，上下游采购/销售按实收数量同步缩量并回冲港口仓可用库存。
                    </span>
                  </div>
                  <FormGrid>
                    <NumericField
                      label={`退货数量（${target.packageUnit}）`}
                      value={returnBoxQty}
                      onChange={handleReturnQtyChange}
                      required
                    />
                    <NumericField
                      label={`客户实收数量（${target.packageUnit}）`}
                      value={receivedBoxQty}
                      onChange={handleReceivedQtyChange}
                      required
                    />
                    <Field
                      label="实际签收日期"
                      type="date"
                      value={actualReceivedDate}
                      onChange={setActualReceivedDate}
                    />
                    {!isStockpileOnly ? (
                      <SelectField
                        label="销售合同余量处理"
                        value={varianceDisposition}
                        onChange={(v) => setVarianceDisposition((v as PactaVarianceDisposition) || 'keep_open')}
                        options={[
                          { value: 'keep_open', label: '释放未收货余量（后续需补发）' },
                          { value: 'close_as_fulfilled', label: '不再补发（按已履约结清）' },
                        ]}
                        showEmptyOption={false}
                      />
                    ) : null}
                  </FormGrid>

                  <div>
                    <div className="pacta-reason-chips" aria-label="快捷退货原因">
                      {reasonChips.map((chip) => (
                        <button
                          key={chip}
                          type="button"
                          className={`pacta-reason-chip${varianceReason === chip ? ' pacta-reason-chip--active' : ''}`}
                          onClick={() => setVarianceReason(chip)}
                        >
                          {chip}
                        </button>
                      ))}
                    </div>
                    <TextAreaField
                      label="退货原因"
                      value={varianceReason}
                      onChange={setVarianceReason}
                      rows={2}
                      required
                      placeholder="请点选上方标签或填写具体退货原因"
                    />
                  </div>
                </>
              ) : null}

              {actionKind === 'rejected' ? (
                <>
                  <div className="pacta-receipt-banner pacta-receipt-banner--danger">
                    <span>整单拒收数量（实收锁定为 0）</span>
                    <strong>
                      客户实收：0 {target.packageUnit} · 整单拒收：{effectivePickupQty} {target.packageUnit}
                    </strong>
                  </div>
                  <FormGrid>
                    <Field
                      label="拒收日期"
                      type="date"
                      value={actualReceivedDate}
                      onChange={setActualReceivedDate}
                    />
                    <SelectField
                      label="销售合同余量处理"
                      value={varianceDisposition}
                      onChange={(v) => setVarianceDisposition((v as PactaVarianceDisposition) || 'keep_open')}
                      options={[
                        { value: 'keep_open', label: '释放未收货余量（后续需补发）' },
                        { value: 'close_as_fulfilled', label: '不再补发（按已履约结清）' },
                      ]}
                      showEmptyOption={false}
                    />
                  </FormGrid>

                  <div className="pacta-return-disposition" role="radiogroup" aria-label="退回货物处理口径">
                    <span className="pacta-return-disposition__label">退回货物处理（上游采购口径）</span>
                    <div className="pacta-return-disposition__options">
                      <label
                        className={`pacta-return-disposition__card${returnDisposition === 'reusable' ? ' pacta-return-disposition__card--selected' : ''}`}
                      >
                        <input
                          type="radio"
                          name="returnDisposition"
                          value="reusable"
                          checked={returnDisposition === 'reusable'}
                          onChange={() => setReturnDisposition('reusable')}
                        />
                        <span>
                          <strong>退回可用</strong>
                          <span className="pacta-return-disposition__card-desc">
                            整车拉回仓库待重发或退供应商，释放采购额度与采购成本
                          </span>
                        </span>
                      </label>
                      <label
                        className={`pacta-return-disposition__card${returnDisposition === 'damaged_loss' ? ' pacta-return-disposition__card--selected' : ''}`}
                      >
                        <input
                          type="radio"
                          name="returnDisposition"
                          value="damaged_loss"
                          checked={returnDisposition === 'damaged_loss'}
                          onChange={() => setReturnDisposition('damaged_loss')}
                        />
                        <span>
                          <strong>破损折损</strong>
                          <span className="pacta-return-disposition__card-desc">
                            整车货毁报废无法重发，保留全额采购应付并推入货损索赔待办
                          </span>
                        </span>
                      </label>
                    </div>
                  </div>

                  <div>
                    <div className="pacta-reason-chips" aria-label="快捷拒收原因">
                      {reasonChips.map((chip) => (
                        <button
                          key={chip}
                          type="button"
                          className={`pacta-reason-chip${varianceReason === chip ? ' pacta-reason-chip--active' : ''}`}
                          onClick={() => setVarianceReason(chip)}
                        >
                          {chip}
                        </button>
                      ))}
                    </div>
                    <TextAreaField
                      label="拒收原因"
                      value={varianceReason}
                      onChange={setVarianceReason}
                      rows={2}
                      required
                      placeholder="请点选上方标签或填写整单拒收原因"
                    />
                  </div>
                </>
              ) : null}
            </>
          ) : null}

          <div
            className={`pacta-receipt-files pacta-receipt-dropzone${dragActive ? ' pacta-receipt-dropzone--active' : ''}`}
            onDragOver={(e) => {
              e.preventDefault()
              setDragActive(true)
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={handleDrop}
          >
            <div className="pacta-receipt-files__header">
              <div className="pacta-receipt-files__title-group">
                <span className="pacta-receipt-files__title">
                  {filesSectionTitleFor(target.mode, actionKind)}
                </span>
                <MicroStatus tone={files.length > 0 ? 'ok' : 'neutral'}>
                  {files.length > 0 ? `已上传 ${files.length} 份` : '未上传'}
                </MicroStatus>
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/pdf,image/png,image/jpeg,.pdf,.png,.jpg,.jpeg"
                multiple
                aria-label="选择收货单据附件"
                className="pacta-sr-only"
                onChange={(e) => void handleFileInputChange(e)}
              />
              <Button
                variant="secondary"
                icon={<Upload size={14} aria-hidden="true" />}
                loading={uploading}
                onClick={() => fileInputRef.current?.click()}
              >
                上传单据（PDF / 图片）
              </Button>
            </div>
            <p className="pacta-cell-secondary">
              支持点击选择、拖拽上传或直接粘贴（Ctrl/Cmd+V）签收照片 / 退货单 / 拒收凭证，单文件不超过 10 MB，事后也可随时补传。
            </p>

            {files.length > 0 ? (
              <ul className="pacta-receipt-files__list" aria-label="已上传收货单据列表">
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
              <div className="pacta-receipt-files__preview" aria-label={`单据预览：${previewFile.fileName}`}>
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
            {onOpenVarianceClaim && target.receiptStatus !== 'pending_receipt' ? (
              <Button
                variant="secondary"
                icon={<AlertTriangle size={14} aria-hidden="true" />}
                onClick={onOpenVarianceClaim}
              >
                登记货损赔付
              </Button>
            ) : null}
            <Button onClick={onClose}>关闭</Button>
            {!isFilesOnly ? (
              <Button
                variant={actionKind === 'rejected' ? 'danger' : 'primary'}
                loading={saving}
                onClick={() => void handleSubmit()}
              >
                {isEditMode
                  ? '保存更正并同步合同余量'
                  : actionKind === 'full_receipt'
                    ? '确认足额实收'
                    : actionKind === 'partial_receipt'
                      ? '确认部分签收'
                      : actionKind === 'partial_return'
                        ? '确认部分退货'
                        : '确认整单拒收'}
              </Button>
            ) : null}
          </ModalActions>
        </div>
      ) : null}
    </Modal>
  )
}
