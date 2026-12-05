import { ScrollArea } from '@trada/ui/scrollArea'
import type { EvidenceTone } from '@trada/ui/evidence'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { batchItemFileUrl, batchItemReadablePreviewUrl, type BatchItem } from '../api/client'
import { InvoicePdfReview, type ReviewEvidenceField } from './InvoicePdfReview'

type PreviewStatus = 'loading' | 'ready' | 'error'
const EMPTY_ITEM_TYPES: string[] = []

function previewKey(batchId: string, item: BatchItem) {
  // Recognition and edits invalidate both readiness and highlights.
  return JSON.stringify([batchId, item.id, item.updated_at, item.amount_cents, item.tax_amount_cents, item.classification_category, item.matched_item_type_keys])
}

function PreviewSlot({ active, batchId, evidenceTone, infoBandText, item, onSlotStatusChange, activeEvidenceField, onEvidenceSelect, slotKey }: {
  active: boolean
  activeEvidenceField?: ReviewEvidenceField | null
  evidenceTone?: EvidenceTone
  onEvidenceSelect?: (field: ReviewEvidenceField) => void
  batchId: string
  infoBandText: string
  item: BatchItem
  slotKey: string
  onSlotStatusChange: (itemId: string, slotKey: string, status: PreviewStatus) => void
}) {
  const [status, setStatus] = useState<PreviewStatus>('loading')
  const imgRef = useRef<HTMLImageElement | null>(null)
  const isImagePreview = item.media_type.startsWith('image/') || (item.media_type === 'application/pdf' && item.matched_item_type_keys?.includes('铁路电子客票'))

  useEffect(() => {
    if (isImagePreview && imgRef.current?.complete && imgRef.current.naturalWidth > 0) {
      setStatus('ready')
    }
  }, [isImagePreview, slotKey])

  useEffect(() => {
    if (active) onSlotStatusChange(item.id, slotKey, status)
  }, [active, item.id, onSlotStatusChange, slotKey, status])

  return <div hidden={!active}>
    {isImagePreview
      ? <ScrollArea className="submission-review__image-review-scroll-area" viewportClassName="submission-review__image-review"><img alt={`发票预览：${item.original_filename}`} ref={imgRef} onError={() => setStatus('error')} onLoad={() => setStatus('ready')} src={item.media_type === 'application/pdf' ? batchItemReadablePreviewUrl(batchId, item.id) : batchItemFileUrl(batchId, item.id)} /><div aria-label="PDF 下方信息栏" className="invoice-pdf-review__info-band"><strong>发票信息</strong><span>{infoBandText}</span></div></ScrollArea>
      : <InvoicePdfReview activeEvidenceField={active ? activeEvidenceField : undefined} evidenceTone={evidenceTone} onEvidenceSelect={active ? onEvidenceSelect : undefined} amountCents={item.amount_cents} category={item.classification_category} infoBandText={infoBandText} itemTypeKeys={item.matched_item_type_keys ?? EMPTY_ITEM_TYPES} onStatusChange={setStatus} readablePreviewUrl={(pageNumber) => batchItemReadablePreviewUrl(batchId, item.id, pageNumber)} showToolbar={active} taxAmountCents={item.tax_amount_cents} title={`发票预览：${item.original_filename}`} url={batchItemFileUrl(batchId, item.id)} />}
  </div>
}

/** Modal-owned, bounded look-ahead; never preloads the whole batch. */
export function SubmissionReviewPreview({ batchId, currentIndex, evidenceTone, infoBandText, items, onStatusChange, activeEvidenceField, onEvidenceSelect }: {
  activeEvidenceField?: ReviewEvidenceField | null
  evidenceTone?: EvidenceTone
  onEvidenceSelect?: (field: ReviewEvidenceField) => void
  batchId: string
  currentIndex: number
  infoBandText: string
  items: BatchItem[]
  onStatusChange: (status: PreviewStatus, itemId?: string) => void
}) {
  const currentItem = items[currentIndex]!
  const currentKey = previewKey(batchId, currentItem)
  const currentKeyRef = useRef(currentKey)
  useLayoutEffect(() => {
    currentKeyRef.current = currentKey
  }, [currentKey])
  const nextItem = items[currentIndex + 1]
  const nextKey = nextItem ? previewKey(batchId, nextItem) : ''
  const [preparedKeys, setPreparedKeys] = useState<string[]>([])
  const [activeState, setActiveState] = useState({ key: '', status: 'loading' as PreviewStatus })
  const handleSlotStatusChange = useCallback((slotItemId: string, slotKey: string, status: PreviewStatus) => {
    if (slotKey !== currentKeyRef.current) return
    setActiveState((previous) => previous.key === slotKey && previous.status === status ? previous : { key: slotKey, status })
    onStatusChange(status, slotItemId)
  }, [onStatusChange])

  useEffect(() => {
    const ready = activeState.key === currentKey && activeState.status === 'ready'
    setPreparedKeys((previous) => {
      const adjacent = items.slice(Math.max(0, currentIndex - 1), currentIndex + 2).map((item) => previewKey(batchId, item))
      const next = adjacent.filter((key) => key === currentKey || previous.includes(key) || (ready && key === nextKey))
      return next.length === previous.length && next.every((key, index) => key === previous[index]) ? previous : next
    })
  }, [activeState, batchId, currentIndex, currentKey, items, nextKey])

  return items.slice(Math.max(0, currentIndex - 1), currentIndex + 2).map((item) => {
    const key = previewKey(batchId, item)
    const active = key === currentKey
    if (!active && !preparedKeys.includes(key)) return null
    return <PreviewSlot activeEvidenceField={activeEvidenceField} evidenceTone={evidenceTone} onEvidenceSelect={onEvidenceSelect} active={active} batchId={batchId} infoBandText={active ? infoBandText : ''} item={item} key={key} slotKey={key} onSlotStatusChange={handleSlotStatusChange} />
  })
}
