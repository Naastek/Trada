import { act, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InvoicePdfReview } from './InvoicePdfReview'

const pdf = vi.hoisted(() => {
  const page = {
    pageNumber: 1,
    getTextContent: vi.fn(async () => ({ items: [] })),
    getViewport: vi.fn(() => ({ height: 920, scale: 1.55, transform: [1, 0, 0, 1, 0, 0], width: 1_480 })),
    render: vi.fn(() => ({ cancel: vi.fn(), promise: Promise.resolve() })),
  }
  return {
    document: { getPage: vi.fn(async () => page), numPages: 1 },
    page,
  }
})

vi.mock('pdfjs-dist', () => ({
  getDocument: vi.fn(() => ({ destroy: vi.fn(async () => undefined), promise: Promise.resolve(pdf.document) })),
  GlobalWorkerOptions: { workerSrc: '' },
  Util: { transform: vi.fn() },
}))

describe('InvoicePdfReview responsive page fit', () => {
  let clientHeight = 618
  let clientWidth = 1_048
  let notifyResize: (() => void) | undefined

  beforeEach(() => {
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
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      paddingBottom: '14px',
      paddingLeft: '14px',
      paddingRight: '14px',
      paddingTop: '14px',
    } as CSSStyleDeclaration)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D)
  })

  afterEach(() => {
    notifyResize = undefined
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('keeps the PDF page and coordinate layer fitted together after a narrow-screen resize', async () => {
    const { container } = render(<InvoicePdfReview amountCents={4_800} category="交通费" itemTypeKeys={['出租车']} onStatusChange={vi.fn()} title="发票预览" url="/invoice.pdf" />)

    const page = await waitFor(() => {
      const element = container.querySelector<HTMLElement>('.invoice-pdf-review__page')
      expect(element).not.toBeNull()
      return element!
    })
    const textLayer = container.querySelector<HTMLElement>('.invoice-pdf-review__text-layer')!
    expect(Number.parseFloat(page.style.width)).toBeLessThanOrEqual(1_020)
    expect(Number.parseFloat(page.style.height)).toBeLessThanOrEqual(590)
    expect(textLayer.style.transform).toBe(`scale(${590 / 920})`)

    clientWidth = 728
    clientHeight = 468
    act(() => notifyResize?.())

    await waitFor(() => {
      expect(Number.parseFloat(page.style.width)).toBeLessThanOrEqual(700)
      expect(Number.parseFloat(page.style.height)).toBeLessThanOrEqual(440)
      expect(textLayer.style.transform).toBe(`scale(${700 / 1_480})`)
    })
  })
})
