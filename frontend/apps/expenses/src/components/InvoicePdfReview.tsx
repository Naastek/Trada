import { ScrollArea } from '@trada/ui/scrollArea'
import { DocumentViewportToolbar, EvidenceMarker, type EvidenceTone } from '@trada/ui/evidence'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PDFPageProxy } from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { Button } from '@trada/ui/controls'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { highlightedIndexes } from './invoicePdfHighlight'
import { nextPdfReviewPageNumber, pdfReviewDisplayScale, pdfReviewFitScale } from './invoicePdfRender'

export type ReviewEvidenceField = 'category' | 'amount' | 'taxAmount'

type PositionedText = {
  field?: ReviewEvidenceField
  height: number
  highlighted: boolean
  left: number
  text: string
  top: number
  width: number
}

type RenderPage = {
  height: number
  page: PDFPageProxy
  positionedText: PositionedText[]
  width: number
}
const MAX_VISUAL_REVIEW_PAGES = 20

function withRetryToken(url: string, retryRevision: number) {
  return retryRevision > 0 ? `${url}${url.includes('?') ? '&' : '?'}retry=${retryRevision}` : url
}

async function preparePage(page: PDFPageProxy, terms: string[], amountTerms: string[], util: typeof import('pdfjs-dist').Util, sourceTerms: Record<ReviewEvidenceField, string[]>): Promise<RenderPage> {
  const viewport = page.getViewport({ scale: pdfReviewDisplayScale() })
  const content = await page.getTextContent().catch(() => null)
  const textItems = (content?.items ?? []).filter((item): item is typeof item & { str: string; transform: number[]; width: number; height: number } => 'str' in item)
  const highlighted = highlightedIndexes(textItems.map((item) => item.str), terms, amountTerms)
  const fieldMatches = (Object.keys(sourceTerms) as ReviewEvidenceField[]).map(field => ({ field, indexes: highlightedIndexes(textItems.map(item => item.str), field === 'category' ? sourceTerms[field] : [], field === 'category' ? [] : sourceTerms[field]) }))
  const positionedText = textItems.map((item, index) => {
    const matches = fieldMatches.filter(match => match.indexes.has(index)).map(match => match.field)
    const transform = util.transform(viewport.transform, item.transform)
    const height = Math.max(8, Math.hypot(transform[2] ?? 0, transform[3] ?? 0) || item.height * viewport.scale)
    return {
      field: matches.length === 1 ? matches[0] : undefined,
      height,
      highlighted: highlighted.has(index),
      left: transform[4] ?? 0,
      text: item.str,
      top: (transform[5] ?? 0) - height,
      width: Math.max(2, item.width * viewport.scale),
    }
  })
  return { height: viewport.height, page, positionedText, width: viewport.width }
}

function PdfReviewPage({ activeEvidenceField, evidenceTone = 'neutral', onEvidenceSelect, active, availableHeight, availableWidth, data, infoBandText, loaded, onError, onRendered, readablePreviewUrl, zoom = 1 }: { activeEvidenceField?: ReviewEvidenceField | null; evidenceTone?: EvidenceTone; onEvidenceSelect?: (field: ReviewEvidenceField) => void; active: boolean; availableHeight: number; availableWidth: number; data: RenderPage; infoBandText: string; loaded: boolean; onError: () => void; onRendered: (pageNumber: number) => void; readablePreviewUrl: (pageNumber: number) => string; zoom?: number }) {
  const fitScale = pdfReviewFitScale(data.width, data.height, availableWidth, availableHeight) * zoom
  return <div className="invoice-pdf-review__sheet" style={{ width: data.width * fitScale }}>
    <div className="invoice-pdf-review__page" style={{ height: data.height * fitScale, width: data.width * fitScale }}>
      {active || loaded ? <img alt="" aria-hidden="true" src={readablePreviewUrl(data.page.pageNumber)} style={{ objectFit: 'contain' }} onError={onError} onLoad={() => onRendered(data.page.pageNumber)} /> : null}
      <div className="invoice-pdf-review__text-layer" aria-label={`第 ${data.page.pageNumber} 页票面文字高亮`} style={{ height: data.height, transform: `scale(${fitScale})`, width: data.width }}>
        {data.positionedText.map((item, index) => {
          const style = { height: item.height, left: item.left, top: item.top, width: item.width }
          return item.highlighted && item.field && onEvidenceSelect ? <EvidenceMarker
            key={`${index}-${item.text}`} label={`第 ${data.page.pageNumber} 页原文匹配：${item.text}，返回${({ category: '类别', amount: '金额', taxAmount: '税额' })[item.field]}字段`}
            active={activeEvidenceField === item.field} className="invoice-pdf-review__match is-highlighted" style={style} tone={evidenceTone}
            onActivate={() => onEvidenceSelect(item.field!)}><span data-evidence-field={item.field}>{item.text}</span></EvidenceMarker>
            : <span aria-label={item.highlighted ? `识别位置：${item.text}` : undefined} className={item.highlighted ? 'is-highlighted' : ''} key={`${index}-${item.text}`} style={style}>{item.text}</span>
        })}
      </div>
    </div>
    {infoBandText ? <div aria-label="PDF 下方信息栏" className="invoice-pdf-review__info-band"><strong>发票信息</strong><span>{infoBandText}</span></div> : null}
  </div>
}

export function InvoicePdfReview({ activeEvidenceField, evidenceTone = 'neutral', onEvidenceSelect, amountCents, category, infoBandText = '', itemTypeKeys, onStatusChange, readablePreviewUrl, showToolbar = false, taxAmountCents, title, url }: { activeEvidenceField?: ReviewEvidenceField | null; evidenceTone?: EvidenceTone; onEvidenceSelect?: (field: ReviewEvidenceField) => void; amountCents: number | null | undefined; category: string | null; infoBandText?: string; itemTypeKeys: string[]; onStatusChange: (status: 'loading' | 'ready' | 'error') => void; readablePreviewUrl: (pageNumber: number) => string; showToolbar?: boolean; taxAmountCents?: number | null; title: string; url: string }) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [pageSet, setPageSet] = useState<{ sourceUrl: string; pages: RenderPage[] }>({ sourceUrl: '', pages: [] })
  const [renderedPages, setRenderedPages] = useState<Set<number>>(new Set())
  const [viewport, setViewport] = useState({ height: 0, width: 0 })
  const [zoom, setZoom] = useState(1)
  const [currentPage, setCurrentPage] = useState(1)
  const [error, setError] = useState('')
  const [retryRevision, setRetryRevision] = useState(0)
  const handleRenderError = useCallback(() => {
    setError('PDF 票面加载中断，请重新加载票面。')
    onStatusChange('error')
  }, [onStatusChange])
  const handleRetry = useCallback(() => {
    setError('')
    setRenderedPages(new Set())
    setRetryRevision((current) => current + 1)
    onStatusChange('loading')
  }, [onStatusChange])
  const handlePageRendered = useCallback((pageNumber: number) => {
    setRenderedPages((current) => new Set(current).add(pageNumber))
  }, [])
  const terms = useMemo(() => [
    category ?? '',
    ...itemTypeKeys,
  ], [category, itemTypeKeys])
  const amountTerms = useMemo(() => [amountCents, taxAmountCents].flatMap((cents) => cents == null ? [] : [(cents / 100).toFixed(2), String(cents / 100)]), [amountCents, taxAmountCents])
  const sourceTerms = useMemo(() => ({ category: terms, amount: amountCents == null ? [] : [(amountCents / 100).toFixed(2), String(amountCents / 100)], taxAmount: taxAmountCents == null ? [] : [(taxAmountCents / 100).toFixed(2), String(taxAmountCents / 100)] }), [amountCents, taxAmountCents, terms])
  const pages = pageSet.sourceUrl === url ? pageSet.pages : []
  const activePageNumber = nextPdfReviewPageNumber(pages, renderedPages)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const updateViewport = () => {
      if (container.clientHeight <= 0 || container.clientWidth <= 0) return
      const styles = window.getComputedStyle(container)
      const horizontalPadding = Number.parseFloat(styles.paddingLeft) + Number.parseFloat(styles.paddingRight)
      const verticalPadding = Number.parseFloat(styles.paddingTop) + Number.parseFloat(styles.paddingBottom)
      const nextHeight = Math.max(1, container.clientHeight - verticalPadding)
      const nextWidth = Math.max(1, container.clientWidth - horizontalPadding)
      setViewport((current) => current.height === nextHeight && current.width === nextWidth ? current : { height: nextHeight, width: nextWidth })
    }
    updateViewport()
    const observer = new ResizeObserver(updateViewport)
    observer.observe(container)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    let loadingTask: ReturnType<(typeof import('pdfjs-dist'))['getDocument']> | undefined
    setPageSet({ sourceUrl: url, pages: [] })
    setRenderedPages(new Set())
    setError('')
    onStatusChange('loading')
    void import('pdfjs-dist').then(async ({ getDocument, GlobalWorkerOptions, Util }) => {
      if (cancelled) return
      GlobalWorkerOptions.workerSrc = pdfWorkerUrl
      const response = await fetch(url, { credentials: 'include', signal: controller.signal })
      if (cancelled) return
      if (!response.ok) throw new Error('PDF preview request failed')
      const data = await response.arrayBuffer()
      if (cancelled) return
      loadingTask = getDocument({ data })
      const nextDocument = await loadingTask.promise
      if (cancelled) return
      if (nextDocument.numPages > MAX_VISUAL_REVIEW_PAGES) throw new Error(`PDF 超过 ${MAX_VISUAL_REVIEW_PAGES} 页，请拆分后重新上传再提交。`)
      const prepared: RenderPage[] = []
      for (let pageNumber = 1; pageNumber <= nextDocument.numPages; pageNumber += 1) {
        if (cancelled) return
        const page = await nextDocument.getPage(pageNumber)
        if (cancelled) return
        prepared.push(await preparePage(page, terms, amountTerms, Util, sourceTerms))
      }
      if (!cancelled) setPageSet({ sourceUrl: url, pages: prepared })
    }).catch((cause: unknown) => {
      if (!cancelled) {
        setError(cause instanceof Error && cause.message.startsWith('PDF 超过') ? cause.message : 'PDF 票面加载中断，请重新加载票面。')
        onStatusChange('error')
      }
    })
    return () => {
      cancelled = true
      controller.abort()
      void loadingTask?.destroy()
    }
  }, [amountTerms, onStatusChange, retryRevision, sourceTerms, terms, url])

  useEffect(() => {
    if (pages.length > 0 && renderedPages.size === pages.length) onStatusChange('ready')
  }, [onStatusChange, pages.length, renderedPages])

  useEffect(() => {
    const container = containerRef.current
    const marker = activeEvidenceField ? container?.querySelector<HTMLElement>(`[data-evidence-field="${activeEvidenceField}"]`) : null
    if (container && marker) {
      const offset = marker.getBoundingClientRect().top - container.getBoundingClientRect().top
      if (offset < 0 || offset > container.clientHeight) container.scrollBy({ top: offset - container.clientHeight / 2, behavior: 'auto' })
    }
  }, [activeEvidenceField, pageSet])

  const scrollToPage = useCallback((pageNumber: number) => {
    setCurrentPage(pageNumber)
    const container = containerRef.current
    const sheet = container?.querySelectorAll<HTMLElement>('.invoice-pdf-review__sheet')[pageNumber - 1]
    if (container && sheet) {
      const offset = sheet.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop
      container.scrollTo({ top: Math.max(0, offset - 8), behavior: 'smooth' })
    }
  }, [])

  const infoBandReserve = infoBandText ? 56 : 0
  const pageAvailableHeight = viewport.height > 0 ? Math.max(120, viewport.height - infoBandReserve) : 0

  return <div className="invoice-pdf-review__shell">
    {showToolbar && !error && pages.length > 0 ? <DocumentViewportToolbar enableShortcuts page={currentPage} pageCount={pages.length} zoom={zoom} onFitHeight={() => setZoom(1)} onPageChange={scrollToPage} onZoomChange={setZoom} /> : null}
    <ScrollArea className="invoice-pdf-review-scroll-area" viewportClassName="invoice-pdf-review" ref={containerRef} viewportProps={{ "aria-label": title, "tabIndex": 0 }}>
      {error ? <ErrorState action={<Button onClick={handleRetry}>重新加载票面</Button>} message={error} /> : pages.length ? pages.map((page) => <PdfReviewPage activeEvidenceField={activeEvidenceField} active={page.page.pageNumber === activePageNumber} availableHeight={pageAvailableHeight || page.height} availableWidth={viewport.width || page.width} data={page} evidenceTone={evidenceTone} infoBandText={infoBandText} key={page.page.pageNumber} loaded={renderedPages.has(page.page.pageNumber)} onError={handleRenderError} onEvidenceSelect={onEvidenceSelect} onRendered={handlePageRendered} readablePreviewUrl={(pageNumber) => withRetryToken(readablePreviewUrl(pageNumber), retryRevision)} zoom={zoom} />) : <LoadingState motif="document" message="正在渲染 PDF 票面与识别位置…" />}
    </ScrollArea>
  </div>
}
