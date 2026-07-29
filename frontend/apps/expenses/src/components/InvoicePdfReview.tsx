import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PDFPageProxy } from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { highlightedIndexes } from './invoicePdfHighlight'
import { nextPdfReviewPageNumber, pdfReviewCanvasMetrics, pdfReviewDisplayScale, pdfReviewFitScale, pdfReviewPixelRatio } from './invoicePdfRender'

type PositionedText = {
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
  pixelRatio: number
  positionedText: PositionedText[]
  width: number
}
const MAX_VISUAL_REVIEW_PAGES = 20

async function preparePage(page: PDFPageProxy, terms: string[], amountTerms: string[], util: typeof import('pdfjs-dist').Util): Promise<RenderPage> {
  const viewport = page.getViewport({ scale: pdfReviewDisplayScale() })
  const content = await page.getTextContent()
  const textItems = content.items.filter((item): item is typeof item & { str: string; transform: number[]; width: number; height: number } => 'str' in item)
  const highlighted = highlightedIndexes(textItems.map((item) => item.str), terms, amountTerms)
  const positionedText = textItems.map((item, index) => {
    const transform = util.transform(viewport.transform, item.transform)
    const height = Math.max(8, Math.hypot(transform[2] ?? 0, transform[3] ?? 0) || item.height * viewport.scale)
    return {
      height,
      highlighted: highlighted.has(index),
      left: transform[4] ?? 0,
      text: item.str,
      top: (transform[5] ?? 0) - height,
      width: Math.max(2, item.width * viewport.scale),
    }
  })
  return { height: viewport.height, page, pixelRatio: 1, positionedText, width: viewport.width }
}

function PdfReviewPage({ active, availableHeight, availableWidth, data, onError, onRendered }: { active: boolean; availableHeight: number; availableWidth: number; data: RenderPage; onError: () => void; onRendered: (pageNumber: number) => void }) {
  useEffect(() => {
    if (!active) return
    const canvas = document.querySelector<HTMLCanvasElement>(`canvas[data-pdf-page="${data.page.pageNumber}"]`)
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return
    const metrics = pdfReviewCanvasMetrics(data.width, data.height, data.pixelRatio)
    canvas.width = metrics.pixelWidth
    canvas.height = metrics.pixelHeight
    const renderTask = data.page.render({ canvas, canvasContext: context, viewport: data.page.getViewport({ scale: metrics.renderScale }) })
    void renderTask.promise
      .then(() => onRendered(data.page.pageNumber))
      .catch((error: unknown) => {
        if (!(error instanceof Error) || error.name !== 'RenderingCancelledException') onError()
      })
    return () => { void renderTask.cancel() }
  }, [active, data, onError, onRendered])

  const fitScale = pdfReviewFitScale(data.width, data.height, availableWidth, availableHeight)
  return <div className="invoice-pdf-review__page" style={{ height: data.height * fitScale, width: data.width * fitScale }}>
    <canvas aria-hidden="true" data-pdf-page={data.page.pageNumber} />
    <div className="invoice-pdf-review__text-layer" aria-label={`第 ${data.page.pageNumber} 页票面文字高亮`} style={{ height: data.height, transform: `scale(${fitScale})`, width: data.width }}>
      {data.positionedText.map((item, index) => <span
        aria-label={item.highlighted ? `识别位置：${item.text}` : undefined}
        className={item.highlighted ? 'is-highlighted' : ''}
        key={`${index}-${item.text}`}
        style={{ height: item.height, left: item.left, top: item.top, width: item.width }}
      >{item.text}</span>)}
    </div>
  </div>
}

export function InvoicePdfReview({ amountCents, category, itemTypeKeys, onStatusChange, title, url }: { amountCents: number | null | undefined; category: string | null; itemTypeKeys: string[]; onStatusChange: (status: 'loading' | 'ready' | 'error') => void; title: string; url: string }) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [pages, setPages] = useState<RenderPage[]>([])
  const [renderedPages, setRenderedPages] = useState<Set<number>>(new Set())
  const [viewport, setViewport] = useState({ height: 0, width: 0 })
  const [error, setError] = useState('')
  const handleRenderError = useCallback(() => {
    setError('PDF 票面渲染失败，请关闭窗口后重试。')
    onStatusChange('error')
  }, [onStatusChange])
  const handlePageRendered = useCallback((pageNumber: number) => {
    setRenderedPages((current) => new Set(current).add(pageNumber))
  }, [])
  const terms = useMemo(() => [
    category ?? '',
    ...itemTypeKeys,
  ], [category, itemTypeKeys])
  const amountTerms = useMemo(() => amountCents == null ? [] : [(amountCents / 100).toFixed(2), String(amountCents / 100)], [amountCents])
  const activePageNumber = nextPdfReviewPageNumber(pages, renderedPages)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const updateViewport = () => {
      const styles = window.getComputedStyle(container)
      const horizontalPadding = Number.parseFloat(styles.paddingLeft) + Number.parseFloat(styles.paddingRight)
      const verticalPadding = Number.parseFloat(styles.paddingTop) + Number.parseFloat(styles.paddingBottom)
      setViewport({
        height: Math.max(1, container.clientHeight - verticalPadding),
        width: Math.max(1, container.clientWidth - horizontalPadding),
      })
    }
    updateViewport()
    const observer = new ResizeObserver(updateViewport)
    observer.observe(container)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    let cancelled = false
    let loadingTask: ReturnType<(typeof import('pdfjs-dist'))['getDocument']> | undefined
    setPages([])
    setRenderedPages(new Set())
    setError('')
    onStatusChange('loading')
    void import('pdfjs-dist').then(async ({ getDocument, GlobalWorkerOptions, Util }) => {
      GlobalWorkerOptions.workerSrc = pdfWorkerUrl
      const response = await fetch(url, { credentials: 'include' })
      if (!response.ok) throw new Error('PDF preview request failed')
      loadingTask = getDocument({ data: await response.arrayBuffer() })
      const nextDocument = await loadingTask.promise
      if (cancelled) return
      if (nextDocument.numPages > MAX_VISUAL_REVIEW_PAGES) throw new Error(`PDF 超过 ${MAX_VISUAL_REVIEW_PAGES} 页，请拆分后重新上传再提交。`)
      const prepared: RenderPage[] = []
      for (let pageNumber = 1; pageNumber <= nextDocument.numPages; pageNumber += 1) prepared.push(await preparePage(await nextDocument.getPage(pageNumber), terms, amountTerms, Util))
      if (!cancelled) {
        const pixelRatio = pdfReviewPixelRatio(prepared, window.devicePixelRatio || 1)
        setPages(prepared.map((page) => ({ ...page, pixelRatio })))
      }
    }).catch((cause: unknown) => {
      if (!cancelled) {
        setError(cause instanceof Error && cause.message.startsWith('PDF 超过') ? cause.message : 'PDF 票面渲染失败，请关闭窗口后重试。')
        onStatusChange('error')
      }
    })
    return () => {
      cancelled = true
      void loadingTask?.destroy()
    }
  }, [amountTerms, onStatusChange, terms, url])

  useEffect(() => {
    if (pages.length > 0 && renderedPages.size === pages.length) onStatusChange('ready')
  }, [onStatusChange, pages.length, renderedPages])

  return <div aria-label={title} className="invoice-pdf-review" ref={containerRef} tabIndex={0}>
    {error ? <p role="alert">{error}</p> : pages.length ? pages.map((page) => <PdfReviewPage active={page.page.pageNumber === activePageNumber} availableHeight={viewport.height || page.height} availableWidth={viewport.width || page.width} data={page} key={page.page.pageNumber} onError={handleRenderError} onRendered={handlePageRendered} />) : <p role="status">正在渲染 PDF 票面与识别位置…</p>}
  </div>
}
