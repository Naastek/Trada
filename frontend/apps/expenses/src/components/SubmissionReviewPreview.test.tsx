import { fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SubmissionReviewPreview } from './SubmissionReviewPreview'
import type { BatchItem } from '../api/client'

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
  Util: { transform: vi.fn() },
}))


const items = Array.from({ length: 5 }, (_, index) => ({
  id: `invoice-${index}`, original_filename: `${index}.pdf`, media_type: 'application/pdf',
  updated_at: 'v1', amount_cents: 4800, classification_category: '交通费', matched_item_type_keys: ['出租车'],
} as BatchItem))

describe('submission preview look-ahead', () => {
  beforeEach(() => {
    pdf.document.numPages = 1
    pdf.getDocument.mockReset().mockImplementation(() => ({ destroy: vi.fn(async () => undefined), promise: Promise.resolve(pdf.document) }))
    pdf.page.getTextContent.mockReset().mockResolvedValue({ items: [] })
    vi.stubGlobal('fetch', vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(1), ok: true })))
    vi.stubGlobal('ResizeObserver', class { disconnect() {} observe() {} })
  })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  function setup() {
    const onStatusChange = vi.fn()
    const props = { batchId: 'batch-1', currentIndex: 0, items, infoBandText: '当前发票信息', onStatusChange }
    const view = render(<SubmissionReviewPreview {...props} />)
    const image = async (index: number, page = 1) => waitFor(() => {
      const img = view.container.querySelector<HTMLImageElement>(`img[src*="/invoice-${index}/readable-preview${page > 1 ? `?page=${page}` : ''}"]`)
      expect(img).not.toBeNull()
      return img!
    })
    return { ...view, image, props, onStatusChange }
  }

  it('warms only the next invoice after all current pages load and reuses the loaded nodes in both directions', async () => {
    pdf.document.numPages = 2
    const view = setup()
    const first = await view.image(0)
    expect(fetch).toHaveBeenCalledTimes(1)
    fireEvent.load(first)
    expect(fetch).toHaveBeenCalledTimes(1)
    fireEvent.load(await view.image(0, 2))
    const next = await view.image(1)
    expect(next.closest('[hidden]')).not.toBeNull()
    expect(view.onStatusChange).toHaveBeenLastCalledWith('ready', 'invoice-0')
    expect(fetch).toHaveBeenCalledTimes(2)
    fireEvent.load(next)
    fireEvent.load(await view.image(1, 2))
    expect(fetch).toHaveBeenCalledTimes(2)
    view.rerender(<SubmissionReviewPreview {...view.props} currentIndex={1} />)
    expect(await view.image(1)).toBe(next)
    expect(next.closest('[hidden]')).toBeNull()
    expect(view.onStatusChange).toHaveBeenLastCalledWith('ready', 'invoice-1')
    await view.image(2)
    view.rerender(<SubmissionReviewPreview {...view.props} />)
    expect(await view.image(0)).toBe(first)
    expect(pdf.getDocument).toHaveBeenCalledTimes(3)
    expect(view.container.querySelectorAll('.invoice-pdf-review')).toHaveLength(2)
  })

  it('keeps a prefetch failure isolated until selected, and retry still waits for the page image', async () => {
    const view = setup()
    fireEvent.load(await view.image(0))
    fireEvent.error(await view.image(1))
    expect(view.onStatusChange).toHaveBeenLastCalledWith('ready', 'invoice-0')
    view.rerender(<SubmissionReviewPreview {...view.props} currentIndex={1} />)
    expect(view.onStatusChange).toHaveBeenLastCalledWith('error', 'invoice-1')
    fireEvent.click(view.container.querySelector('button')!)
    const retried = await view.image(1)
    expect(retried.src).toContain('retry=1')
    expect(view.onStatusChange).toHaveBeenLastCalledWith('loading', 'invoice-1')
    fireEvent.load(retried)
    await waitFor(() => expect(view.onStatusChange).toHaveBeenLastCalledWith('ready', 'invoice-1'))
  })

  it('invalidates edited invoice readiness and retains only three adjacent documents', async () => {
    const view = setup()
    fireEvent.load(await view.image(0))
    fireEvent.load(await view.image(1))
    view.rerender(<SubmissionReviewPreview {...view.props} currentIndex={1} />)
    fireEvent.load(await view.image(2))
    view.rerender(<SubmissionReviewPreview {...view.props} currentIndex={2} />)
    await view.image(3)
    expect(view.container.querySelectorAll('.invoice-pdf-review')).toHaveLength(3)
    expect(view.container.querySelector('img[src*="/invoice-0/"]')).toBeNull()
    const changed = items.map((item, i) => i === 2 ? { ...item, updated_at: 'v2', amount_cents: 5000 } : item)
    view.rerender(<SubmissionReviewPreview {...view.props} currentIndex={2} items={changed} />)
    expect(view.onStatusChange).toHaveBeenLastCalledWith('loading', 'invoice-2')
    fireEvent.load(await view.image(2))
    await waitFor(() => expect(view.onStatusChange).toHaveBeenLastCalledWith('ready', 'invoice-2'))
  })

  it('ignores a late image event from an evicted invoice after a jump', async () => {
    const view = setup()
    const old = await view.image(0)
    view.rerender(<SubmissionReviewPreview {...view.props} currentIndex={4} />)
    fireEvent.load(old)
    expect(view.onStatusChange).toHaveBeenLastCalledWith('loading', 'invoice-4')
    const current = await view.image(4)
    expect(view.container.querySelectorAll('.invoice-pdf-review')).toHaveLength(1)
    fireEvent.load(current)
    await waitFor(() => expect(view.onStatusChange).toHaveBeenLastCalledWith('ready', 'invoice-4'))
  })
})
