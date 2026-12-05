import { act, fireEvent, render, waitFor, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InvoicePdfReview } from './InvoicePdfReview'

const pdf = vi.hoisted(() => {
  const page = {
    pageNumber: 1,
    getTextContent: vi.fn(async () => ({ items: [] })),
    getViewport: vi.fn(() => ({ height: 920, scale: 1.55, transform: [1, 0, 0, 1, 0, 0], width: 1_480 })),
  }
  return {
    document: { getPage: vi.fn(async (pageNumber: number) => ({ ...page, pageNumber })), numPages: 1 },
    getDocument: vi.fn(),
    page,
  }
})

vi.mock('pdfjs-dist', () => ({
  getDocument: pdf.getDocument,
  GlobalWorkerOptions: { workerSrc: '' },
  Util: { transform: vi.fn(() => [1, 0, 0, 1, 10, 30]) },
}))

describe('InvoicePdfReview responsive page fit', () => {
  let clientHeight = 618
  let clientWidth = 1_048
  let notifyResize: (() => void) | undefined

  beforeEach(() => {
    pdf.document.numPages = 1
    pdf.document.getPage.mockClear()
    pdf.getDocument.mockReset().mockImplementation(() => ({ destroy: vi.fn(async () => undefined), promise: Promise.resolve(pdf.document) }))
    pdf.page.getTextContent.mockReset().mockResolvedValue({ items: [] })
    vi.stubGlobal('fetch', vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(1), ok: true })))
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) {
        notifyResize = callback
      }
      disconnect() {}
      observe() {}
      unobserve() {}
    })
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('invoice-pdf-review') ? clientHeight : 0
    })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('invoice-pdf-review') ? clientWidth : 0
    })
    const nativeComputedStyle = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
      const style = nativeComputedStyle(element)
      style.padding = '14px'
      return style
    })
  })

  afterEach(() => {
    notifyResize = undefined
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('links a unique text match back to its field without submitting or changing PDF coordinates', async () => {
    pdf.page.getTextContent.mockResolvedValue({ items: [{ str: '48.00', transform: [1, 0, 0, 1, 10, 30], width: 40, height: 10 }] } as never)
    const onEvidenceSelect = vi.fn()
    const { container } = render(<InvoicePdfReview activeEvidenceField="amount" onEvidenceSelect={onEvidenceSelect} amountCents={4800} category={null} itemTypeKeys={[]} onStatusChange={vi.fn()} readablePreviewUrl={() => '/preview.png'} title="发票" url="/invoice.pdf" />)
    const marker = await screen.findByRole('button', { name: '第 1 页原文匹配：48.00，返回金额字段' })
    expect(marker).toHaveAttribute('type', 'button')
    expect(marker).toHaveAttribute('aria-pressed', 'true')
    expect(marker.style.left).toBe('10px')
    fireEvent.click(marker)
    expect(onEvidenceSelect).toHaveBeenCalledExactlyOnceWith('amount')
    expect(container.querySelector('.invoice-pdf-review__sheet')).toBeTruthy()
  })

  it('keeps ambiguous equal amount/tax matches as passive highlights', async () => {
    pdf.page.getTextContent.mockResolvedValue({ items: [{ str: '48.00', transform: [1, 0, 0, 1, 10, 30], width: 40, height: 10 }] } as never)
    const onEvidenceSelect = vi.fn()
    const { container } = render(<InvoicePdfReview onEvidenceSelect={onEvidenceSelect} amountCents={4800} taxAmountCents={4800} category={null} itemTypeKeys={[]} onStatusChange={vi.fn()} readablePreviewUrl={() => '/preview.png'} title="发票" url="/invoice.pdf" />)
    await waitFor(() => expect(container.querySelector('span.is-highlighted')).toBeTruthy())
    expect(container.querySelector('.trada-evidence-marker')).toBeNull()
    expect(onEvidenceSelect).not.toHaveBeenCalled()
  })

  it('keeps the PDF page and coordinate layer height-fitted together after a narrow-screen resize and ignores zero-sized hidden measurements', async () => {
    const { container } = render(<InvoicePdfReview amountCents={4_800} category="交通费" itemTypeKeys={['出租车']} onStatusChange={vi.fn()} readablePreviewUrl={(pageNumber) => `/readable-preview.png?page=${pageNumber}`} showToolbar title="发票预览" url="/invoice.pdf" />)

    const page = await waitFor(() => {
      const element = container.querySelector<HTMLElement>('.invoice-pdf-review__page')
      expect(element).not.toBeNull()
      return element!
    })
    const readablePreview = page.querySelector<HTMLImageElement>('img')
    expect(readablePreview).not.toBeNull()
    expect(readablePreview).toHaveAttribute('src', '/readable-preview.png?page=1')
    expect(readablePreview?.style.objectFit).toBe('contain')
    expect(screen.getByRole('button', { name: '适配页高' })).toBeInTheDocument()

    // Initial availableHeight = 618 - 28 = 590; scale = 590 / 920
    const textLayer = container.querySelector<HTMLElement>('.invoice-pdf-review__text-layer')!
    expect(Number.parseFloat(page.style.height)).toBeCloseTo(590, 0)
    expect(Number.parseFloat(page.style.width)).toBeLessThanOrEqual(1_020)
    expect(textLayer.style.transform).toBe(`scale(${590 / 920})`)

    // Hidden mount reporting 0x0 must NOT corrupt the fitted dimensions
    clientWidth = 0
    clientHeight = 0
    act(() => notifyResize?.())
    expect(Number.parseFloat(page.style.height)).toBeCloseTo(590, 0)

    // Narrow-screen resize updates height fit cleanly (availableHeight = 468 - 28 = 440)
    clientWidth = 728
    clientHeight = 468
    act(() => notifyResize?.())

    await waitFor(() => {
      expect(Number.parseFloat(page.style.height)).toBeCloseTo(440, 0)
      expect(textLayer.style.transform).toBe(`scale(${440 / 920})`)
    })

    // Browser page zoom shortcuts must never be prevented
    const zoomEvent = new KeyboardEvent('keydown', { key: '=', ctrlKey: true, bubbles: true, cancelable: true })
    window.dispatchEvent(zoomEvent)
    expect(zoomEvent.defaultPrevented).toBe(false)
  })

  it('loads server-rendered PDF pages sequentially before marking the review ready', async () => {
    pdf.document.numPages = 2
    const onStatusChange = vi.fn()
    const { container } = render(<InvoicePdfReview amountCents={4_800} category="交通费" itemTypeKeys={['出租车']} onStatusChange={onStatusChange} readablePreviewUrl={(pageNumber) => `/readable-preview.png?page=${pageNumber}`} title="发票预览" url="/invoice.pdf" />)

    const firstPage = await waitFor(() => {
      const images = container.querySelectorAll<HTMLImageElement>('.invoice-pdf-review__page > img')
      expect(images).toHaveLength(1)
      return images[0]!
    })
    expect(firstPage).toHaveAttribute('src', '/readable-preview.png?page=1')
    expect(onStatusChange).not.toHaveBeenCalledWith('ready')

    fireEvent.load(firstPage)
    const secondPage = await waitFor(() => {
      const images = container.querySelectorAll<HTMLImageElement>('.invoice-pdf-review__page > img')
      expect(images).toHaveLength(2)
      return images[1]!
    })
    expect(secondPage).toHaveAttribute('src', '/readable-preview.png?page=2')
    expect(onStatusChange).not.toHaveBeenCalledWith('ready')

    fireEvent.load(secondPage)
    await waitFor(() => expect(onStatusChange).toHaveBeenCalledWith('ready'))
  })

  it('still shows the server-rendered page when PDF text extraction fails', async () => {
    pdf.page.getTextContent.mockRejectedValueOnce(new Error('missing embedded font'))
    const onStatusChange = vi.fn()
    const { container } = render(<InvoicePdfReview amountCents={4_800} category="交通费" itemTypeKeys={['出租车']} onStatusChange={onStatusChange} readablePreviewUrl={() => '/readable-preview.png'} title="发票预览" url="/invoice.pdf" />)

    const readablePreview = await waitFor(() => {
      const image = container.querySelector<HTMLImageElement>('.invoice-pdf-review__page > img')
      expect(image).not.toBeNull()
      return image!
    })
    fireEvent.load(readablePreview)

    await waitFor(() => expect(onStatusChange).toHaveBeenCalledWith('ready'))
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it('does not request a new invoice preview with stale pages while its PDF is still loading', async () => {
    pdf.document.numPages = 2
    const firstPreviewUrl = vi.fn((pageNumber: number) => `/first-preview.png?page=${pageNumber}`)
    const secondPreviewUrl = vi.fn((pageNumber: number) => `/second-preview.png?page=${pageNumber}`)
    const view = render(<InvoicePdfReview amountCents={4_800} category="交通费" itemTypeKeys={['出租车']} onStatusChange={vi.fn()} readablePreviewUrl={firstPreviewUrl} title="第一张发票" url="/first.pdf" />)

    const firstPage = await waitFor(() => {
      const image = view.container.querySelector<HTMLImageElement>('.invoice-pdf-review__page > img')
      expect(image).not.toBeNull()
      return image!
    })
    fireEvent.load(firstPage)
    const secondPage = await waitFor(() => {
      const images = view.container.querySelectorAll<HTMLImageElement>('.invoice-pdf-review__page > img')
      expect(images).toHaveLength(2)
      return images[1]!
    })
    fireEvent.load(secondPage)
    await waitFor(() => expect(firstPreviewUrl).toHaveBeenCalledWith(2))

    pdf.getDocument.mockImplementationOnce(() => ({ destroy: vi.fn(async () => undefined), promise: new Promise(() => undefined) }))
    view.rerender(<InvoicePdfReview amountCents={9_900} category="招待费" itemTypeKeys={['餐饮']} onStatusChange={vi.fn()} readablePreviewUrl={secondPreviewUrl} title="第二张发票" url="/second.pdf" />)

    expect(secondPreviewUrl).not.toHaveBeenCalled()
    expect(view.container.querySelectorAll('.invoice-pdf-review__page')).toHaveLength(0)
  })

  it('retries a failed rendered page in place without closing the review', async () => {
    const onStatusChange = vi.fn()
    const { container } = render(<InvoicePdfReview amountCents={4_800} category="交通费" itemTypeKeys={['出租车']} onStatusChange={onStatusChange} readablePreviewUrl={(pageNumber) => `/readable-preview.png?page=${pageNumber}`} title="发票预览" url="/invoice.pdf" />)
    const failedPage = await waitFor(() => {
      const image = container.querySelector<HTMLImageElement>('.invoice-pdf-review__page > img')
      expect(image).not.toBeNull()
      return image!
    })

    fireEvent.error(failedPage)
    expect(onStatusChange).toHaveBeenCalledWith('error')
    const retryButton = container.querySelector<HTMLButtonElement>('button')
    expect(retryButton).toHaveTextContent('重新加载票面')
    fireEvent.click(retryButton!)

    const retriedPage = await waitFor(() => {
      const image = container.querySelector<HTMLImageElement>('.invoice-pdf-review__page > img')
      expect(image).toHaveAttribute('src', '/readable-preview.png?page=1&retry=1')
      return image!
    })
    fireEvent.load(retriedPage)
    await waitFor(() => expect(onStatusChange).toHaveBeenLastCalledWith('ready'))
  })
  it('aborts an in-flight source download on unmount and does not create a late PDF worker', async () => {
    let resolveDownload!: (response: Response) => void
    const arrayBuffer = vi.fn(async () => new ArrayBuffer(1))
    vi.mocked(fetch).mockImplementationOnce(() => new Promise((resolve) => { resolveDownload = resolve }))
    const view = render(<InvoicePdfReview amountCents={4800} category="交通费" itemTypeKeys={[]} onStatusChange={vi.fn()} readablePreviewUrl={() => '/preview.png'} title="发票" url="/slow.pdf" />)
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    const signal = vi.mocked(fetch).mock.calls[0]![1]!.signal!
    view.unmount()
    expect(signal.aborted).toBe(true)
    await act(async () => resolveDownload({ ok: true, arrayBuffer } as unknown as Response))
    expect(arrayBuffer).not.toHaveBeenCalled()
    expect(pdf.getDocument).not.toHaveBeenCalled()
  })

  it('does not create a worker after an evicted source finishes reading its body', async () => {
    let resolveBody!: (data: ArrayBuffer) => void
    const arrayBuffer = vi.fn(() => new Promise<ArrayBuffer>((resolve) => { resolveBody = resolve }))
    vi.mocked(fetch).mockResolvedValueOnce({ ok: true, arrayBuffer } as unknown as Response)
    const view = render(<InvoicePdfReview amountCents={4800} category="交通费" itemTypeKeys={[]} onStatusChange={vi.fn()} readablePreviewUrl={() => '/preview.png'} title="发票" url="/slow.pdf" />)
    await waitFor(() => expect(arrayBuffer).toHaveBeenCalled())
    view.unmount()
    await act(async () => resolveBody(new ArrayBuffer(1)))
    expect(pdf.getDocument).not.toHaveBeenCalled()
  })

})
