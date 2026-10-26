import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { PdfWorkspace, type PdfWorkspaceDropTool } from './PdfWorkspace'
import type { SealAssetVersion, SealLayer } from '../../shared/types'

vi.mock('pdfjs-dist/build/pdf.worker.mjs?url', () => ({ default: '/pdf.worker.mjs' }))

const pdfMocks = vi.hoisted(() => ({
  getDocument: vi.fn((input: unknown) => ({
    input,
    promise: Promise.resolve({
      numPages: 2,
      getPage: async (pageNumber: number) => ({
        getViewport: pdfMocks.getViewport,
        render: (input: unknown) => {
          return {
            promise: pdfMocks.render(input).then(() => pageNumber),
          }
        },
      }),
    }),
  })),
  getViewport: vi.fn(({ scale }: { scale: number }) => ({
    height: 841.89 * scale,
    width: 595.28 * scale,
  })),
  render: vi.fn(),
}))

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  getDocument: pdfMocks.getDocument,
}))

const assets: SealAssetVersion[] = [
  {
    id: 'asset-version-stamp',
    assetId: 'asset-stamp',
    kind: 'stamp',
    name: '合同专用章',
    folderId: '',
    ownerAuthUserId: '',
    imageHash: 'hash',
    widthPx: 240,
    heightPx: 240,
    defaultRotation: 0,
    enabled: true,
    createdAt: '2026-06-18T00:00:00.000Z',
  },
]

const stampLayer: SealLayer = {
  id: 'layer-stamp',
  type: 'stamp',
  placement: 'normal',
  pageIndex: 0,
  assetId: 'asset-stamp',
  assetVersionId: 'asset-version-stamp',
  assetName: '合同专用章',
  xRatio: 0.42,
  yRatio: 0.4,
  widthRatio: 40 / 210,
  heightRatio: 40 / 297,
  rotation: 0,
}

const consecutiveLayers: SealLayer[] = [
  {
    ...stampLayer,
    id: 'layer-consecutive-1',
    placement: 'consecutive',
    groupId: 'group-consecutive',
    pageIndex: 0,
    xRatio: 1 - (40 / 210) / 2,
    widthRatio: (40 / 210) / 2,
    heightRatio: 40 / 297,
    clip: { xRatio: 0, widthRatio: 0.5 },
  },
  {
    ...stampLayer,
    id: 'layer-consecutive-2',
    placement: 'consecutive',
    groupId: 'group-consecutive',
    pageIndex: 1,
    xRatio: 1 - (40 / 210) / 2,
    widthRatio: (40 / 210) / 2,
    heightRatio: 40 / 297,
    clip: { xRatio: 0.5, widthRatio: 0.5 },
  },
]

const rotatedConsecutiveLayers = consecutiveLayers.map((layer) => ({
  ...layer,
  rotation: 28,
}))

const fitToWorkspaceScale = (640 - 32) / 595.28

function latestRenderedScale() {
  const renderedScales = pdfMocks.getViewport.mock.calls
    .map(([input]) => input.scale)
    .filter((scale) => scale !== 1)
  return renderedScales.at(-1) ?? 0
}

function renderWorkspace(
  overrides: Partial<React.ComponentProps<typeof PdfWorkspace>> = {},
) {
  const onChangeLayer = vi.fn()
  const onDropTool = vi.fn()
  const onActivePageChange = vi.fn()
  const onPageSizesChange = vi.fn()
  const onSelectLayer = vi.fn()

  const view = render(
    <PdfWorkspace
      assets={assets}
      layers={[stampLayer]}
      pdfUrl="/trada/seal/api/cases/case-1/pdf"
      selectedLayer={stampLayer}
      selectedLayerId={stampLayer.id}
      selectedLayerWidth={40}
      onChangeLayer={onChangeLayer}
      onDropTool={onDropTool}
      onActivePageChange={onActivePageChange}
      onPageSizesChange={onPageSizesChange}
      onSelectLayer={onSelectLayer}
      {...overrides}
    />,
  )

  const rerenderWorkspace = (nextOverrides: Partial<React.ComponentProps<typeof PdfWorkspace>>) => {
    view.rerender(
      <PdfWorkspace
        assets={assets}
        layers={[stampLayer]}
        pdfUrl="/trada/seal/api/cases/case-1/pdf"
        selectedLayer={stampLayer}
        selectedLayerId={stampLayer.id}
        selectedLayerWidth={40}
        onChangeLayer={onChangeLayer}
        onDropTool={onDropTool}
        onActivePageChange={onActivePageChange}
        onPageSizesChange={onPageSizesChange}
        onSelectLayer={onSelectLayer}
        {...overrides}
        {...nextOverrides}
      />,
    )
  }

  return { container: view.container, onActivePageChange, onChangeLayer, onDropTool, onPageSizesChange, onSelectLayer, rerenderWorkspace, unmount: view.unmount }
}

describe('PdfWorkspace editor interactions', () => {
  it('keeps date baseline and font size in PDF points when zooming', async () => {
    const date: SealLayer = { ...stampLayer, type: 'date', id: 'date', text: '2026-09-04', heightRatio: 0.035, rotation: 30 }
    const { container } = renderWorkspace({ layers: [date], selectedLayer: date, selectedLayerId: date.id })
    await waitFor(() => expect(container.querySelector('.seal-layer svg text')).not.toBeNull())
    const text = container.querySelector('.seal-layer svg text')!
    const svg = text.parentElement!
    const height = 841.89 * 0.035
    expect(Number(text.getAttribute('y'))).toBeCloseTo(height * 0.76)
    expect(Number(text.getAttribute('font-size'))).toBeCloseTo(height * 0.55)
    const viewBox = svg.getAttribute('viewBox')
    const size = text.getAttribute('font-size')
    fireEvent.click(screen.getByRole('button', { name: '放大预览' }))
    await waitFor(() => expect(pdfMocks.render.mock.calls.length).toBeGreaterThan(2))
    expect(container.querySelector('.seal-layer svg')?.getAttribute('viewBox')).toBe(viewBox)
    expect(container.querySelector('.seal-layer svg text')?.getAttribute('font-size')).toBe(size)
  })

  beforeEach(() => {
    HTMLElement.prototype.scrollIntoView = vi.fn()
    pdfMocks.getDocument.mockClear()
    pdfMocks.getViewport.mockClear()
    pdfMocks.getViewport.mockImplementation(({ scale }: { scale: number }) => ({
      height: 841.89 * scale,
      width: 595.28 * scale,
    }))
    pdfMocks.render.mockClear()
    pdfMocks.render.mockResolvedValue(undefined)
    Object.defineProperty(window, 'devicePixelRatio', {
      configurable: true,
      value: 1,
    })
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      value: vi.fn(() => ({ drawImage: vi.fn() })),
    })
    Object.defineProperty(HTMLCanvasElement.prototype, 'toDataURL', {
      configurable: true,
      value: vi.fn(() => 'data:image/png;base64,thumb'),
    })
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get() {
        return this.classList?.contains('pdf-page-scroll') ? 640 : 0
      },
    })
  })

  it('starts fitted to the workspace width and zooms the rendered preview from that baseline', async () => {
    renderWorkspace()

    expect(await screen.findByText('100%')).toBeInTheDocument()
    await waitFor(() =>
      expect(latestRenderedScale()).toBeCloseTo(fitToWorkspaceScale, 3),
    )

    fireEvent.click(screen.getByRole('button', { name: '放大预览' }))
    expect(await screen.findByText('110%')).toBeInTheDocument()
    await waitFor(() =>
      expect(latestRenderedScale()).toBeCloseTo(fitToWorkspaceScale * 1.1, 3),
    )

    fireEvent.click(screen.getByRole('button', { name: '缩小预览' }))
    expect(await screen.findByText('100%')).toBeInTheDocument()
    await waitFor(() =>
      expect(latestRenderedScale()).toBeCloseTo(fitToWorkspaceScale, 3),
    )
  })

  it('zooms the rendered preview without refetching the PDF or reporting unchanged page sizes', async () => {
    const { onPageSizesChange } = renderWorkspace()

    await waitFor(() => expect(onPageSizesChange).toHaveBeenCalledTimes(1))
    expect(pdfMocks.getDocument).toHaveBeenCalledTimes(1)

    onPageSizesChange.mockClear()
    pdfMocks.getDocument.mockClear()
    fireEvent.click(screen.getByRole('button', { name: '放大预览' }))

    expect(await screen.findByText('110%')).toBeInTheDocument()
    await waitFor(() =>
      expect(latestRenderedScale()).toBeCloseTo(fitToWorkspaceScale * 1.1, 3),
    )
    expect(pdfMocks.getDocument).not.toHaveBeenCalled()
    expect(onPageSizesChange).not.toHaveBeenCalled()
  })

  it('uses trackpad pinch gestures to zoom the PDF preview without zooming the browser page', async () => {
    const { container } = renderWorkspace()

    expect(await screen.findByText('100%')).toBeInTheDocument()
    const scrollArea = container.querySelector('.pdf-page-scroll') as HTMLElement
    const zoomIn = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      clientX: 320,
      clientY: 240,
      ctrlKey: true,
      deltaY: -40,
    })

    scrollArea.dispatchEvent(zoomIn)

    expect(zoomIn.defaultPrevented).toBe(true)
    expect(await screen.findByText('108%')).toBeInTheDocument()
    await waitFor(() =>
      expect(latestRenderedScale()).toBeCloseTo(fitToWorkspaceScale * 1.08, 3),
    )

    const zoomOut = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      clientX: 320,
      clientY: 240,
      ctrlKey: true,
      deltaY: 40,
    })
    scrollArea.dispatchEvent(zoomOut)

    expect(zoomOut.defaultPrevented).toBe(true)
    expect(await screen.findByText('100%')).toBeInTheDocument()
  })

  it('keeps Safari pinch zoom inside the PDF preview instead of zooming the browser page', async () => {
    const { container } = renderWorkspace()

    expect(await screen.findByText('100%')).toBeInTheDocument()
    const scrollArea = container.querySelector('.pdf-page-scroll') as HTMLElement
    const gestureStart = new Event('gesturestart', { bubbles: true, cancelable: true })
    Object.defineProperties(gestureStart, {
      clientX: { value: 320 },
      clientY: { value: 240 },
      scale: { value: 1 },
    })
    const gestureChange = new Event('gesturechange', { bubbles: true, cancelable: true })
    Object.defineProperties(gestureChange, {
      clientX: { value: 320 },
      clientY: { value: 240 },
      scale: { value: 1.2 },
    })
    const gestureEnd = new Event('gestureend', { bubbles: true, cancelable: true })

    scrollArea.dispatchEvent(gestureStart)
    scrollArea.dispatchEvent(gestureChange)
    scrollArea.dispatchEvent(gestureEnd)

    expect(gestureStart.defaultPrevented).toBe(true)
    expect(gestureChange.defaultPrevented).toBe(true)
    expect(gestureEnd.defaultPrevented).toBe(true)
    expect(await screen.findByText('120%')).toBeInTheDocument()
    await waitFor(() =>
      expect(latestRenderedScale()).toBeCloseTo(fitToWorkspaceScale * 1.2, 3),
    )
  })

  it('forgets a cancelled Safari pinch focal point before the next gesture', async () => {
    const { container } = renderWorkspace()

    expect(await screen.findByText('100%')).toBeInTheDocument()
    const scrollArea = container.querySelector('.pdf-page-scroll') as HTMLElement
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    scrollArea.scrollLeft = 100
    scrollArea.scrollTop = 80
    const safariGesture = (type: string, clientX: number, clientY: number, scale = 1) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperties(event, {
        clientX: { value: clientX },
        clientY: { value: clientY },
        scale: { value: scale },
      })
      return event
    }

    fireEvent(scrollArea, safariGesture('gesturestart', 200, 160))
    fireEvent(scrollArea, safariGesture('gestureend', 200, 160))
    fireEvent(scrollArea, safariGesture('gesturestart', 300, 200))
    fireEvent(scrollArea, safariGesture('gesturechange', 300, 200, 1.2))
    fireEvent(scrollArea, safariGesture('gestureend', 300, 200))

    expect(await screen.findByText('120%')).toBeInTheDocument()
    await waitFor(() => expect(scrollArea.scrollLeft).toBeCloseTo(180, 0))
    expect(scrollArea.scrollTop).toBeCloseTo(136, 0)
  })

  it('binds trackpad zoom after an empty workspace receives its first PDF', async () => {
    const { container, rerenderWorkspace } = renderWorkspace({ pdfUrl: '' })

    expect(await screen.findByText('上传合同后开始预览')).toBeInTheDocument()
    rerenderWorkspace({ pdfUrl: '/trada/seal/api/cases/case-1/pdf' })
    expect(await screen.findByText('100%')).toBeInTheDocument()

    const scrollArea = container.querySelector('.pdf-page-scroll') as HTMLElement
    const gesture = new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -40 })
    scrollArea.dispatchEvent(gesture)

    expect(gesture.defaultPrevented).toBe(true)
    expect(await screen.findByText('108%')).toBeInTheDocument()
  })

  it('coalesces a continuous pinch gesture and keeps its first focal point anchored', async () => {
    const { container } = renderWorkspace()

    expect(await screen.findByText('100%')).toBeInTheDocument()
    const scrollArea = container.querySelector('.pdf-page-scroll') as HTMLElement
    await waitFor(() => expect(pdfMocks.render).toHaveBeenCalledTimes(2))
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    scrollArea.scrollLeft = 100
    scrollArea.scrollTop = 80
    pdfMocks.render.mockClear()

    scrollArea.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 200, clientY: 160, ctrlKey: true, deltaY: -40 }))
    scrollArea.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 200, clientY: 160, ctrlKey: true, deltaY: -40 }))

    expect(await screen.findByText('116%')).toBeInTheDocument()
    await waitFor(() => expect(scrollArea.scrollLeft).toBeCloseTo(148, 0))
    expect(scrollArea.scrollTop).toBeCloseTo(118.4, 0)
    await waitFor(() => expect(pdfMocks.render).toHaveBeenCalledTimes(2))
  })

  it('coalesces visual pinch updates into one animation frame while the high-resolution redraw is deferred', async () => {
    const { container } = renderWorkspace()

    expect(await screen.findByText('100%')).toBeInTheDocument()
    const scrollArea = container.querySelector('.pdf-page-scroll') as HTMLElement
    const pageContent = container.querySelector('.pdf-page-stage__content') as HTMLElement
    const requestFrameSpy = vi.spyOn(window, 'requestAnimationFrame')
    const previousFrameCount = requestFrameSpy.mock.calls.length

    for (let index = 0; index < 6; index += 1) {
      scrollArea.dispatchEvent(new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        clientX: 240,
        clientY: 180,
        ctrlKey: true,
        deltaY: -5,
      }))
    }

    expect(requestFrameSpy.mock.calls.length - previousFrameCount).toBe(1)
    expect(pageContent.style.transform).toBe('')
    expect(screen.getByText('100%')).toBeInTheDocument()
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    expect(pageContent.style.transform).toBe('scale(1.06)')
    expect(await screen.findByText('106%')).toBeInTheDocument()
    await waitFor(() => expect(pageContent.style.transform).toBe(''))
    requestFrameSpy.mockRestore()
  })

  it('keeps live pinch scale monotonic when the previous high-resolution redraw is still running', async () => {
    const { container } = renderWorkspace()

    expect(await screen.findByText('100%')).toBeInTheDocument()
    const scrollArea = container.querySelector('.pdf-page-scroll') as HTMLElement
    const pageContent = container.querySelector('.pdf-page-stage__content') as HTMLElement
    await waitFor(() => expect(pdfMocks.render).toHaveBeenCalledTimes(2))
    pdfMocks.render.mockClear()
    let finishRedraw: (() => void) | undefined
    pdfMocks.render.mockImplementationOnce(() => new Promise<void>((resolve) => {
      finishRedraw = resolve
    }))

    scrollArea.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 240, clientY: 180, ctrlKey: true, deltaY: -40 }))
    expect(await screen.findByText('108%')).toBeInTheDocument()
    await waitFor(() => expect(finishRedraw).toBeTypeOf('function'))

    scrollArea.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 240, clientY: 180, ctrlKey: true, deltaY: -40 }))
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

    expect(pageContent.style.transform).toBe('scale(1.16)')
    finishRedraw?.()
    expect(await screen.findByText('116%')).toBeInTheDocument()
    await waitFor(() => expect(pageContent.style.transform).toBe(''))
  })

  it('clears a cancelled pinch focal point before the next gesture begins elsewhere', async () => {
    const { container } = renderWorkspace()

    expect(await screen.findByText('100%')).toBeInTheDocument()
    const scrollArea = container.querySelector('.pdf-page-scroll') as HTMLElement
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    scrollArea.scrollLeft = 100
    scrollArea.scrollTop = 80

    scrollArea.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 200, clientY: 160, ctrlKey: true, deltaY: -40 }))
    scrollArea.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 200, clientY: 160, ctrlKey: true, deltaY: 40 }))
    await new Promise((resolve) => setTimeout(resolve, 60))

    scrollArea.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 300, clientY: 200, ctrlKey: true, deltaY: -40 }))

    expect(await screen.findByText('108%')).toBeInTheDocument()
    await waitFor(() => expect(scrollArea.scrollLeft).toBeCloseTo(132, 0))
    expect(scrollArea.scrollTop).toBeCloseTo(102.4, 0)
  })

  it('pans the PDF workspace by grabbing and dragging an empty part of the page', async () => {
    const { container, onChangeLayer } = renderWorkspace()

    const page = await screen.findByRole('region', { name: '第 1 页' })
    const scrollArea = container.querySelector('.pdf-page-scroll') as HTMLElement
    scrollArea.scrollLeft = 120
    scrollArea.scrollTop = 200

    fireEvent.pointerDown(page, { button: 0, clientX: 300, clientY: 320, pointerId: 1 })
    expect(scrollArea).toHaveClass('pdf-page-scroll--panning')

    fireEvent.pointerMove(window, { clientX: 250, clientY: 260, pointerId: 1 })
    expect(scrollArea.scrollLeft).toBe(170)
    expect(scrollArea.scrollTop).toBe(260)
    expect(onChangeLayer).not.toHaveBeenCalled()

    fireEvent.pointerUp(window, { pointerId: 1 })
    expect(scrollArea).not.toHaveClass('pdf-page-scroll--panning')
  })

  it('removes page-pan listeners when the workspace unmounts mid-drag', async () => {
    const { container, unmount } = renderWorkspace()

    const page = await screen.findByRole('region', { name: '第 1 页' })
    const scrollArea = container.querySelector('.pdf-page-scroll') as HTMLElement
    scrollArea.scrollLeft = 60
    scrollArea.scrollTop = 90
    fireEvent.pointerDown(page, { button: 0, clientX: 300, clientY: 320, pointerId: 1 })

    unmount()
    fireEvent.pointerMove(window, { clientX: 200, clientY: 200, pointerId: 1 })

    expect(scrollArea.scrollLeft).toBe(60)
    expect(scrollArea.scrollTop).toBe(90)
  })

  it('keeps page panning bound to the pointer that grabbed the page', async () => {
    const { container } = renderWorkspace()

    const page = await screen.findByRole('region', { name: '第 1 页' })
    const scrollArea = container.querySelector('.pdf-page-scroll') as HTMLElement
    scrollArea.scrollLeft = 40
    scrollArea.scrollTop = 70
    fireEvent.pointerDown(page, { button: 0, clientX: 300, clientY: 320, pointerId: 1 })

    fireEvent.pointerMove(window, { clientX: 200, clientY: 200, pointerId: 2 })
    fireEvent.pointerUp(window, { pointerId: 2 })
    expect(scrollArea.scrollLeft).toBe(40)
    expect(scrollArea.scrollTop).toBe(70)
    expect(scrollArea).toHaveClass('pdf-page-scroll--panning')

    fireEvent.pointerMove(window, { clientX: 250, clientY: 260, pointerId: 1 })
    expect(scrollArea.scrollLeft).toBe(90)
    expect(scrollArea.scrollTop).toBe(130)
    fireEvent.pointerUp(window, { pointerId: 1 })
    expect(scrollArea).not.toHaveClass('pdf-page-scroll--panning')
  })

  it('renders the PDF canvas at the screen pixel density while keeping its fitted CSS size', async () => {
    Object.defineProperty(window, 'devicePixelRatio', {
      configurable: true,
      value: 2,
    })

    const { container } = renderWorkspace()

    await waitFor(() => expect(pdfMocks.render).toHaveBeenCalled())
    const canvas = container.querySelector('.pdf-render-stack canvas') as HTMLCanvasElement
    const cssWidth = Number.parseFloat(canvas.style.width)
    const cssHeight = Number.parseFloat(canvas.style.height)
    expect(canvas.width).toBeGreaterThanOrEqual(Math.floor(cssWidth * 2))
    expect(canvas.width).toBeLessThanOrEqual(Math.floor(cssWidth * 2) + 1)
    expect(canvas.height).toBeGreaterThanOrEqual(Math.floor(cssHeight * 2))
    expect(canvas.height).toBeLessThanOrEqual(Math.floor(cssHeight * 2) + 1)
    expect(pdfMocks.render).toHaveBeenCalledWith(expect.objectContaining({
      transform: [2, 0, 0, 2, 0, 0],
    }))
  })

  it('caps backing-canvas pixels for unusually tall PDF pages', async () => {
    pdfMocks.getViewport.mockImplementation(({ scale }: { scale: number }) => ({
      height: 100_000 * scale,
      width: 100 * scale,
    }))

    const { container } = renderWorkspace()

    await waitFor(() => expect(pdfMocks.render).toHaveBeenCalled())
    const canvas = container.querySelector('.pdf-render-stack canvas') as HTMLCanvasElement
    expect(canvas.width * canvas.height).toBeLessThanOrEqual(4_000_000)
  })

  it('moves selected-layer scale and rotate controls into the floating toolbar', async () => {
    const { onChangeLayer } = renderWorkspace()

    expect(await screen.findByLabelText('40mm 参考框：合同专用章')).toBeInTheDocument()
    expect(screen.queryByLabelText('缩放 合同专用章')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('旋转 合同专用章')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '缩小图层' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '放大图层' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '逆时针旋转图层' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '顺时针旋转图层' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '骑缝章效果预览' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '放大图层' }))
    expect(onChangeLayer).toHaveBeenCalledWith(
      stampLayer.id,
      {
        xRatio: expect.closeTo(stampLayer.xRatio, 5), yRatio: expect.closeTo(stampLayer.yRatio, 5),
        widthRatio: expect.closeTo(stampLayer.widthRatio * 1.08, 5),
        heightRatio: expect.closeTo(stampLayer.heightRatio * 1.08, 5),
      },
      false,
    )

    fireEvent.click(screen.getByRole('button', { name: '顺时针旋转图层' }))
    expect(onChangeLayer).toHaveBeenCalledWith(stampLayer.id, { rotation: 5 }, false)
  })

  it('resizes a selected stamp using its corner handle and stops on pointer cancellation', async () => {
    const { onChangeLayer, unmount } = renderWorkspace()
    const page = await screen.findByLabelText('第 1 页')
    vi.spyOn(page, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 630, bottom: 891, width: 630, height: 891, x: 0, y: 0, toJSON: () => ({}) })
    const handle = screen.getByRole('button', { name: '从右下角缩放 合同专用章' })
    fireEvent.pointerDown(handle, { clientX: 300, clientY: 300, pointerId: 1, button: 0 })
    fireEvent.pointerMove(window, { clientX: 360, clientY: 360, pointerId: 2 })
    expect(onChangeLayer).not.toHaveBeenCalled()
    fireEvent.pointerMove(window, { clientX: 360, clientY: 360, pointerId: 1 })
    expect(onChangeLayer).toHaveBeenCalledWith(stampLayer.id, {
      xRatio: expect.closeTo(stampLayer.xRatio, 5), yRatio: expect.closeTo(stampLayer.yRatio, 5),
      widthRatio: expect.closeTo(60 / 210, 5), heightRatio: expect.closeTo(60 / 297, 5),
    })
    onChangeLayer.mockClear()
    fireEvent.pointerCancel(window, { pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 390, clientY: 390, pointerId: 1 })
    expect(onChangeLayer).not.toHaveBeenCalled()
    fireEvent.pointerDown(handle, { clientX: 300, clientY: 300, pointerId: 1, button: 0 })
    unmount()
    fireEvent.pointerMove(window, { clientX: 390, clientY: 390, pointerId: 1 })
    expect(onChangeLayer).not.toHaveBeenCalled()
  })

  it('offers exact width input, rejects invalid widths, and applies a proportional resize', async () => {
    const { onChangeLayer } = renderWorkspace()
    fireEvent.click(screen.getByRole('button', { name: '设置图层尺寸' }))
    const field = await screen.findByLabelText('宽度（mm）')
    expect(field).toHaveValue('40')
    fireEvent.change(field, { target: { value: '-1' } })
    fireEvent.click(screen.getByRole('button', { name: '应用尺寸' }))
    expect(screen.getByRole('alert')).toHaveTextContent('宽度须在')
    expect(onChangeLayer).not.toHaveBeenCalled()
    fireEvent.change(field, { target: { value: '80' } })
    fireEvent.click(screen.getByRole('button', { name: '应用尺寸' }))
    expect(onChangeLayer).toHaveBeenCalledWith(stampLayer.id, {
      xRatio: expect.closeTo(stampLayer.xRatio, 5), yRatio: expect.closeTo(stampLayer.yRatio, 5),
      widthRatio: expect.closeTo(80 / 210, 5), heightRatio: expect.closeTo(80 / 297, 5),
    }, false)
  })

  it('repositions exact input within the page while corner keyboard scaling remains anchored', async () => {
    const layer = { ...stampLayer, xRatio: 0.7 }
    const { onChangeLayer } = renderWorkspace({ layers: [layer], selectedLayer: layer })
    await screen.findByLabelText('第 1 页')
    fireEvent.click(screen.getByRole('button', { name: '设置图层尺寸' }))
    fireEvent.change(await screen.findByLabelText('宽度（mm）'), { target: { value: '80' } })
    fireEvent.click(screen.getByRole('button', { name: '应用尺寸' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(onChangeLayer).toHaveBeenLastCalledWith(layer.id, expect.objectContaining({ xRatio: expect.closeTo(1 - 80 / 210, 6), widthRatio: expect.closeTo(80 / 210, 6) }), false)
    fireEvent.keyDown(screen.getByRole('button', { name: '从右下角缩放 合同专用章' }), { key: 'ArrowRight' })
    expect(onChangeLayer).toHaveBeenLastCalledWith(layer.id, expect.objectContaining({ xRatio: expect.closeTo(0.7, 6), widthRatio: expect.closeTo(43.2 / 210, 6) }))
  })

  it('continues enlarging a bottom-right stamp across successive toolbar clicks', async () => {
    let layer = { ...stampLayer, xRatio: 1 - stampLayer.widthRatio, yRatio: 1 - stampLayer.heightRatio }
    const { container, onChangeLayer, rerenderWorkspace } = renderWorkspace({ layers: [layer], selectedLayer: layer })
    await screen.findByLabelText('第 1 页')
    const reveal = vi.fn()
    const frame = container.querySelector('.seal-layer--selected') as HTMLElement
    frame.scrollIntoView = reveal
    for (let index = 1; index <= 5; index++) {
      fireEvent.click(screen.getByRole('button', { name: '放大图层' }))
      layer = { ...layer, ...onChangeLayer.mock.calls.at(-1)![1] }
      expect(layer.widthRatio * 210).toBeCloseTo(40 * 1.08 ** index, 5)
      expect(layer.xRatio + layer.widthRatio).toBeCloseTo(1, 5)
      expect(layer.yRatio + layer.heightRatio).toBeCloseTo(1, 5)
      rerenderWorkspace({ layers: [layer], selectedLayer: layer, selectedLayerWidth: layer.widthRatio * 210 })
    }
    expect(reveal).toHaveBeenCalledTimes(5)
    expect(reveal).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
  })

  it('inputs the complete consecutive stamp width and preserves its group update', async () => {
    const { onChangeLayer } = renderWorkspace({ layers: consecutiveLayers, selectedLayer: consecutiveLayers[0], selectedLayerId: consecutiveLayers[0].id })
    fireEvent.click(screen.getByRole('button', { name: '设置图层尺寸' }))
    fireEvent.change(await screen.findByLabelText('整章宽度（mm）'), { target: { value: '60' } })
    fireEvent.click(screen.getByRole('button', { name: '应用尺寸' }))
    expect(onChangeLayer).toHaveBeenCalledWith(consecutiveLayers[0].id, {
      widthRatio: expect.closeTo(30 / 210, 5), heightRatio: expect.closeTo(60 / 297, 5),
    }, true)
    expect(screen.queryByRole('button', { name: '从右下角缩放 合同专用章' })).not.toBeInTheDocument()
  })

  it('rejects a consecutive width that would overflow a smaller page in the group', async () => {
    const layers = consecutiveLayers.map((layer, index) => index === 0 ? { ...layer, widthRatio: 20 / 738, heightRatio: 40 / 1185 } : layer)
    const { onChangeLayer } = renderWorkspace({ layers, selectedLayer: layers[0], selectedLayerId: layers[0].id, selectedLayerWidth: 40 })
    fireEvent.click(screen.getByRole('button', { name: '设置图层尺寸' }))
    fireEvent.change(await screen.findByLabelText('整章宽度（mm）'), { target: { value: '400' } })
    fireEvent.click(screen.getByRole('button', { name: '应用尺寸' }))
    expect(screen.getByRole('alert')).toHaveTextContent('151.2mm')
    expect(onChangeLayer).not.toHaveBeenCalled()
  })

  it('uses the thumbnail strip controls to hide and show the page thumbnails', async () => {
    renderWorkspace()

    expect(await screen.findByLabelText('PDF 右侧工具栏')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '展开图层操作' })).not.toBeInTheDocument()

    const thumbnailNavigation = screen.getByRole('navigation', { name: 'PDF 页面导航' })
    const rightToolbar = screen.getByLabelText('PDF 右侧工具栏')
    const hideThumbnails = within(thumbnailNavigation).getByRole('button', { name: '隐藏页面缩略图' })
    expect(rightToolbar).not.toContainElement(hideThumbnails)

    fireEvent.click(hideThumbnails)
    const collapsedRail = screen.getByLabelText('PDF 缩略图折叠栏')
    const showThumbnails = within(collapsedRail).getByRole('button', { name: '显示页面缩略图' })
    expect(rightToolbar).not.toContainElement(showThumbnails)
    expect(screen.queryByRole('button', { name: '第 1 页缩略图' })).not.toBeInTheDocument()

    fireEvent.click(showThumbnails)
    expect(await screen.findByRole('button', { name: '第 1 页缩略图' })).toBeInTheDocument()
  })

  it('shows a floating stacked preview when a consecutive seal layer is active', async () => {
    renderWorkspace({
      layers: consecutiveLayers,
      selectedLayer: consecutiveLayers[0],
      selectedLayerId: consecutiveLayers[0].id,
      selectedLayerWidth: 20,
    })

    const preview = await screen.findByRole('region', { name: '骑缝章效果预览' })

    expect(preview).toHaveTextContent('2 页叠页')
    expect(preview).toHaveTextContent('整章 40mm')
    expect(preview).toHaveTextContent('每页 20mm')
    expect(within(preview).getByRole('button', { name: '放大骑缝章' })).toBeInTheDocument()
    expect(within(preview).getByRole('button', { name: '顺时针旋转骑缝章' })).toBeInTheDocument()
    expect(within(preview).getByLabelText('骑缝章完整印面')).toBeInTheDocument()
    expect(within(preview).getAllByLabelText(/第 \d 页右侧切片/)).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: '隐藏骑缝章预览' }))
    expect(screen.queryByRole('region', { name: '骑缝章效果预览' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '显示骑缝章预览' }))
    expect(await screen.findByRole('region', { name: '骑缝章效果预览' })).toBeInTheDocument()
  })

  it('separates preview, selected-layer, and consecutive-seal controls in the right toolbar', async () => {
    renderWorkspace({
      layers: [stampLayer, ...consecutiveLayers],
      selectedLayer: consecutiveLayers[0],
      selectedLayerId: consecutiveLayers[0].id,
      selectedLayerWidth: 20,
    })

    const toolbar = await screen.findByLabelText('PDF 右侧工具栏')
    expect(within(toolbar).getByRole('group', { name: 'PDF 预览缩放' })).toBeInTheDocument()
    expect(within(toolbar).getByRole('group', { name: '选中图层操作' })).toBeInTheDocument()
    expect(within(toolbar).getByRole('group', { name: '骑缝章预览' })).toBeInTheDocument()
    expect(within(toolbar).getByText('预览')).toBeInTheDocument()
    expect(within(toolbar).getByText('编辑')).toBeInTheDocument()
    expect(within(toolbar).getByRole('button', { name: '隐藏骑缝章预览' })).toHaveTextContent('骑缝章')
    expect(within(toolbar).queryByText('骑')).not.toBeInTheDocument()
  })

  it('renders consecutive seal preview as right-edge slices ordered by page', async () => {
    renderWorkspace({
      layers: consecutiveLayers,
      selectedLayer: consecutiveLayers[0],
      selectedLayerId: consecutiveLayers[0].id,
      selectedLayerWidth: 40,
    })

    const preview = await screen.findByRole('region', { name: '骑缝章效果预览' })
    const edgeStack = within(preview).getByLabelText('右侧骑缝章页边叠放')
    const edgeSlices = within(edgeStack).getAllByLabelText(/第 \d 页右侧切片/)

    expect(edgeSlices.map((slice) => slice.getAttribute('aria-label'))).toEqual(['第 1 页右侧切片', '第 2 页右侧切片'])
  })

  it('rotates the whole consecutive seal image before clipping each page slice', async () => {
    renderWorkspace({
      layers: rotatedConsecutiveLayers,
      selectedLayer: rotatedConsecutiveLayers[0],
      selectedLayerId: rotatedConsecutiveLayers[0].id,
      selectedLayerWidth: 40,
    })

    await screen.findByRole('region', { name: '骑缝章效果预览' })
    const selectedSurface = screen.getAllByRole('button', { name: '调整 合同专用章' })[0]
    const selectedLayerElement = selectedSurface.closest('.seal-layer') as HTMLElement
    const selectedImage = within(selectedLayerElement).getByRole('img', { name: '合同专用章' })

    expect(selectedLayerElement).toHaveStyle({ transform: 'none' })
    expect(selectedImage).toHaveStyle({ transform: 'rotate(28deg)' })
  })

  it('renders page thumbnails and lets operators jump to another page without changing layout width', async () => {
    const { onActivePageChange } = renderWorkspace()

    const firstPage = await screen.findByRole('button', { name: '第 1 页缩略图' })
    const secondPage = await screen.findByRole('button', { name: '第 2 页缩略图' })

    expect(firstPage).toHaveAttribute('aria-current', 'page')
    fireEvent.click(secondPage)
    expect(secondPage).toHaveAttribute('aria-current', 'page')
    expect(onActivePageChange).toHaveBeenLastCalledWith(1)
  })

  it('tracks the most visible PDF page while the operator scrolls the preview', async () => {
    const { onActivePageChange } = renderWorkspace()
    const scrollArea = await screen.findByRole('region', { name: 'PDF 页面画布，可拖动平移或使用触摸板缩放' })
    const firstPage = await screen.findByLabelText('第 1 页')
    const secondPage = await screen.findByLabelText('第 2 页')

    vi.spyOn(scrollArea, 'getBoundingClientRect').mockReturnValue({
      bottom: 700, height: 600, left: 0, right: 800, top: 100, width: 800, x: 0, y: 100, toJSON: () => ({}),
    })
    vi.spyOn(firstPage, 'getBoundingClientRect').mockReturnValue({
      bottom: 180, height: 800, left: 100, right: 700, top: -620, width: 600, x: 100, y: -620, toJSON: () => ({}),
    })
    vi.spyOn(secondPage, 'getBoundingClientRect').mockReturnValue({
      bottom: 990, height: 800, left: 100, right: 700, top: 190, width: 600, x: 100, y: 190, toJSON: () => ({}),
    })

    fireEvent.scroll(scrollArea)

    await waitFor(() => expect(onActivePageChange).toHaveBeenLastCalledWith(1))
    expect(screen.getByRole('button', { name: '第 2 页缩略图' })).toHaveAttribute('aria-current', 'page')
  })

  it('uses project-owned scrollbar controls and hides them after scrolling becomes idle', async () => {
    const { container } = renderWorkspace()
    const viewport = await screen.findByRole('region', { name: 'PDF 页面画布，可拖动平移或使用触摸板缩放' })
    const root = viewport.closest('.trada-scroll-area')

    expect(root).toBeInTheDocument()
    Object.defineProperties(viewport, { clientHeight: { configurable: true, value: 200 }, clientWidth: { configurable: true, value: 300 }, scrollHeight: { configurable: true, value: 600 }, scrollWidth: { configurable: true, value: 900 } })
    fireEvent.scroll(viewport)
    await waitFor(() => expect(within(root as HTMLElement).getByRole('scrollbar', { name: '纵向滚动' })).toHaveAttribute('aria-valuemax', '400'))
    expect(within(root as HTMLElement).getByRole('scrollbar', { name: '纵向滚动' })).toBeInTheDocument()
    expect(within(root as HTMLElement).getByRole('scrollbar', { name: '横向滚动' })).toBeInTheDocument()
    expect(container.querySelector('.pdf-page-scroll-shell')).toBe(root)

    vi.useFakeTimers()
    try {
      fireEvent.scroll(viewport)
      expect(root).toHaveAttribute('data-scrollbars-visible', 'true')

      vi.advanceTimersByTime(801)
      expect(root).toHaveAttribute('data-scrollbars-visible', 'false')
    } finally {
      vi.useRealTimers()
    }
  })

  it('moves an overflowing layer to the geometrically targeted page under the drag pointer', async () => {
    const { onChangeLayer, rerenderWorkspace } = renderWorkspace()
    const firstPage = await screen.findByLabelText('第 1 页')
    const secondPage = await screen.findByLabelText('第 2 页')
    const surface = screen.getByRole('button', { name: '调整 合同专用章' })

    vi.spyOn(firstPage, 'getBoundingClientRect').mockReturnValue({
      bottom: 900,
      height: 800,
      left: 100,
      right: 700,
      top: 100,
      width: 600,
      x: 100,
      y: 100,
      toJSON: () => ({}),
    })
    vi.spyOn(secondPage, 'getBoundingClientRect').mockReturnValue({
      bottom: 1800,
      height: 800,
      left: 100,
      right: 700,
      top: 1000,
      width: 600,
      x: 100,
      y: 1000,
      toJSON: () => ({}),
    })
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: vi.fn(() => surface),
    })

    fireEvent.pointerDown(surface, { clientX: 400, clientY: 500 })
    fireEvent.pointerMove(window, { clientX: 400, clientY: 1200 })
    const movedLayer = { ...stampLayer, ...onChangeLayer.mock.calls.at(-1)![1] }
    rerenderWorkspace({ layers: [movedLayer], selectedLayer: movedLayer })
    fireEvent.pointerMove(window, { clientX: 460, clientY: 1280 })
    expect(onChangeLayer).toHaveBeenLastCalledWith(stampLayer.id, {
      pageIndex: 1, xRatio: expect.closeTo(stampLayer.xRatio + 0.1, 2), yRatio: expect.closeTo(0.25, 2),
    }, false)
    fireEvent.pointerUp(window)

    expect(onChangeLayer).toHaveBeenCalledWith(
      stampLayer.id,
      {
        pageIndex: 1,
        xRatio: expect.closeTo(stampLayer.xRatio, 2),
        yRatio: expect.closeTo(0.15, 2),
      },
      false,
    )
  })

  it('clamps dragged layer top-left ratios so the whole layer stays on page', async () => {
    const { onChangeLayer } = renderWorkspace()
    const firstPage = await screen.findByLabelText('第 1 页')
    const surface = screen.getByRole('button', { name: '调整 合同专用章' })

    vi.spyOn(firstPage, 'getBoundingClientRect').mockReturnValue({
      bottom: 900,
      height: 800,
      left: 100,
      right: 700,
      top: 100,
      width: 600,
      x: 100,
      y: 100,
      toJSON: () => ({}),
    })

    fireEvent.pointerDown(surface, { clientX: 400, clientY: 500 })
    fireEvent.pointerMove(window, { clientX: 900, clientY: 1200 })
    fireEvent.pointerUp(window)

    expect(onChangeLayer).toHaveBeenCalledWith(
      stampLayer.id,
      {
        pageIndex: 0,
        xRatio: expect.closeTo(1 - stampLayer.widthRatio, 5),
        yRatio: expect.closeTo(1 - stampLayer.heightRatio, 5),
      },
      false,
    )
  })

  it('accepts right-panel tool drops and reports page-relative placement', async () => {
    const { onDropTool } = renderWorkspace()
    const page = await screen.findByLabelText('第 1 页')
    vi.spyOn(page, 'getBoundingClientRect').mockReturnValue({
      bottom: 900,
      height: 800,
      left: 100,
      right: 700,
      top: 100,
      width: 600,
      x: 100,
      y: 100,
      toJSON: () => ({}),
    })

    fireEvent.drop(page, {
      clientX: 400,
      clientY: 500,
      dataTransfer: {
        getData: (type: string) => (type === 'application/x-seal-tool' ? 'date' satisfies PdfWorkspaceDropTool : ''),
      },
    })

    expect(onDropTool).toHaveBeenCalledWith({
      pageIndex: 0,
      tool: 'date',
      xRatio: expect.closeTo(0.5, 2),
      yRatio: expect.closeTo(0.5, 2),
    })
  })

  it('ignores the removed final-page stamp drop tool', async () => {
    const { onDropTool } = renderWorkspace()
    const page = await screen.findByLabelText('第 1 页')

    fireEvent.drop(page, {
      dataTransfer: {
        getData: (type: string) => (type === 'application/x-seal-tool' ? 'final-stamp' : ''),
      },
    })

    expect(onDropTool).not.toHaveBeenCalled()
  })
})
