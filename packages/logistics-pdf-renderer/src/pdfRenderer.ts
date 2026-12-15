import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import {
  buildDeliveryRowsHtml,
  buildDocumentHtml as buildPureDocumentHtml,
  buildPickupRowsHtml,
  buildStyles,
  createEmptyResolvedLineItem,
  escapeHtml,
  normalizeSvgFontFamiliesForPdf,
  renderValue,
  slash,
  slashDate,
  type BuildDocumentHtmlOptions,
} from '@trada/formdesk-domain/documentHtml'
import type { ExportDocumentSide, ResolvedDocumentDraft } from '@trada/formdesk-domain/types'

export {
  buildDeliveryRowsHtml,
  buildPickupRowsHtml,
  buildStyles,
  createEmptyResolvedLineItem,
  escapeHtml,
  normalizeSvgFontFamiliesForPdf,
  renderValue,
  slash,
  slashDate,
}

const execFileAsync = promisify(execFile)
const CHROME_CANDIDATES = [
  process.env.CHROME_BIN?.trim() ?? '',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
]

export function normalizeSigningLayerImageUrlForPdf(imageUrl: string): string {
  if (!imageUrl.startsWith('data:image/svg+xml')) {
    return imageUrl
  }

  const payloadStart = imageUrl.indexOf(',')

  if (payloadStart === -1) {
    return imageUrl
  }

  const metadata = imageUrl.slice(0, payloadStart)
  const payload = imageUrl.slice(payloadStart + 1)
  const isBase64 = metadata.toLowerCase().includes(';base64')

  try {
    const svg = isBase64 ? Buffer.from(payload, 'base64').toString('utf8') : decodeURIComponent(payload)
    const normalizedSvg = normalizeSvgFontFamiliesForPdf(svg)

    if (normalizedSvg === svg) {
      return imageUrl
    }

    const normalizedPayload = isBase64
      ? Buffer.from(normalizedSvg, 'utf8').toString('base64')
      : encodeURIComponent(normalizedSvg)

    return `${metadata},${normalizedPayload}`
  } catch {
    return imageUrl
  }
}

export type RenderDocumentHtmlOptions = Omit<BuildDocumentHtmlOptions, 'normalizeSigningImageUrl'>

export function buildDocumentHtml(
  resolved: ResolvedDocumentDraft,
  side: ExportDocumentSide,
  options: RenderDocumentHtmlOptions = {},
): string {
  return buildPureDocumentHtml(resolved, side, {
    ...options,
    normalizeSigningImageUrl: normalizeSigningLayerImageUrlForPdf,
  })
}

async function resolveChromeExecutable(): Promise<string> {
  for (const candidate of CHROME_CANDIDATES) {
    if (!candidate) {
      continue
    }

    try {
      await access(candidate)
      return candidate
    } catch {
      // continue
    }
  }

  throw new Error('服务器缺少可用的 Chrome/Chromium，无法生成正式 PDF。')
}

export interface PdfWorkspace {
  htmlPath: string
  pdfPath: string
  workspace: string
}

interface PdfQueueItem<T> {
  reject: (error: unknown) => void
  resolve: (value: T) => void
  task: () => Promise<T>
}

export interface PdfRenderer {
  close: () => Promise<void>
  render: (
    resolved: ResolvedDocumentDraft,
    side: ExportDocumentSide,
    htmlOptions?: RenderDocumentHtmlOptions,
  ) => Promise<Buffer>
}

export interface PdfRendererDependencies {
  buildHtml?: (
    resolved: ResolvedDocumentDraft,
    side: ExportDocumentSide,
    htmlOptions?: RenderDocumentHtmlOptions,
  ) => string
  concurrency?: number
  createWorkspace?: (side: ExportDocumentSide) => Promise<PdfWorkspace>
  execFile?: (file: string, args: string[], options: { maxBuffer: number; timeout?: number }) => Promise<unknown>
  readFile?: (path: string) => Promise<Buffer>
  removeWorkspace?: (workspace: string) => Promise<void>
  renderTimeoutMs?: number
  resolveChromeExecutable?: () => Promise<string>
  writeFile?: (path: string, data: string, encoding: BufferEncoding) => Promise<void>
}

async function createChromeCliWorkspace(side: ExportDocumentSide): Promise<PdfWorkspace> {
  const workspace = await mkdtemp(join(tmpdir(), 'trada-logistics-pdf-'))

  return {
    htmlPath: join(workspace, `${side}.html`),
    pdfPath: join(workspace, `${side}.pdf`),
    workspace,
  }
}

class ChromeCliPdfRenderer implements PdfRenderer {
  private readonly buildHtml: (
    resolved: ResolvedDocumentDraft,
    side: ExportDocumentSide,
    htmlOptions?: RenderDocumentHtmlOptions,
  ) => string
  private readonly concurrency: number
  private readonly renderTimeoutMs: number
  private readonly createWorkspace: (side: ExportDocumentSide) => Promise<PdfWorkspace>
  private readonly execFile: (file: string, args: string[], options: { maxBuffer: number; timeout?: number }) => Promise<unknown>
  private readonly readFile: (path: string) => Promise<Buffer>
  private readonly removeWorkspace: (workspace: string) => Promise<void>
  private readonly resolveChromeExecutable: () => Promise<string>
  private readonly writeFile: (path: string, data: string, encoding: BufferEncoding) => Promise<void>

  private activeCount = 0
  private cachedChromeExecutable: Promise<string> | null = null
  private readonly idleResolvers: Array<() => void> = []
  private readonly queue: Array<PdfQueueItem<Buffer>> = []

  constructor(dependencies: PdfRendererDependencies = {}) {
    this.buildHtml =
      dependencies.buildHtml ??
      ((resolved, side, htmlOptions) => buildDocumentHtml(resolved, side, htmlOptions))
    this.concurrency = Math.max(1, Math.floor(dependencies.concurrency ?? 1))
    this.renderTimeoutMs = Math.max(1_000, Math.floor(dependencies.renderTimeoutMs ?? 60_000))
    this.createWorkspace = dependencies.createWorkspace ?? createChromeCliWorkspace
    this.execFile = dependencies.execFile ?? execFileAsync
    this.readFile = dependencies.readFile ?? readFile
    this.removeWorkspace =
      dependencies.removeWorkspace ??
      (async (workspace) => {
        await rm(workspace, { recursive: true, force: true })
      })
    this.resolveChromeExecutable = dependencies.resolveChromeExecutable ?? resolveChromeExecutable
    this.writeFile = dependencies.writeFile ?? writeFile
  }

  async close(): Promise<void> {
    await this.waitForIdle()
    this.cachedChromeExecutable = null
  }

  render(
    resolved: ResolvedDocumentDraft,
    side: ExportDocumentSide,
    htmlOptions?: RenderDocumentHtmlOptions,
  ): Promise<Buffer> {
    return this.enqueue(() => this.renderWithChromeCli(resolved, side, htmlOptions))
  }

  private enqueue(task: () => Promise<Buffer>): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      this.queue.push({ reject, resolve, task })
      this.runNext()
    })
  }

  private getChromeExecutable(): Promise<string> {
    if (!this.cachedChromeExecutable) {
      const chromeExecutable = this.resolveChromeExecutable().catch((error: unknown) => {
        if (this.cachedChromeExecutable === chromeExecutable) {
          this.cachedChromeExecutable = null
        }

        throw error
      })

      this.cachedChromeExecutable = chromeExecutable
    }

    return this.cachedChromeExecutable
  }

  private notifyIdleIfNeeded() {
    if (this.activeCount > 0 || this.queue.length > 0) {
      return
    }

    for (const resolve of this.idleResolvers.splice(0)) {
      resolve()
    }
  }

  private runNext() {
    while (this.activeCount < this.concurrency) {
      const item = this.queue.shift()

      if (!item) {
        this.notifyIdleIfNeeded()
        return
      }

      this.activeCount += 1
      void item
        .task()
        .then(item.resolve, item.reject)
        .finally(() => {
          this.activeCount -= 1
          this.runNext()
        })
    }
  }

  private async waitForIdle(): Promise<void> {
    if (this.activeCount === 0 && this.queue.length === 0) {
      return
    }

    await new Promise<void>((resolve) => {
      this.idleResolvers.push(resolve)
    })
  }

  private async renderWithChromeCli(
    resolved: ResolvedDocumentDraft,
    side: ExportDocumentSide,
    htmlOptions?: RenderDocumentHtmlOptions,
  ): Promise<Buffer> {
    let workspace: string | null = null

    try {
      const chrome = await this.getChromeExecutable()
      const paths = await this.createWorkspace(side)
      workspace = paths.workspace

      await this.writeFile(paths.htmlPath, this.buildHtml(resolved, side, htmlOptions), 'utf8')
      await this.execFile(
        chrome,
        [
          '--headless=new',
          '--disable-gpu',
          '--no-sandbox',
          '--no-first-run',
          '--no-default-browser-check',
          '--no-pdf-header-footer',
          `--print-to-pdf=${paths.pdfPath}`,
          paths.htmlPath,
        ],
        { maxBuffer: 10 * 1024 * 1024, timeout: this.renderTimeoutMs },
      )

      return await this.readFile(paths.pdfPath)
    } catch (error) {
      if (error instanceof Error) {
        throw new Error(`正式 PDF 生成失败：${error.message}`)
      }

      throw new Error('正式 PDF 生成失败。')
    } finally {
      if (workspace) {
        await this.removeWorkspace(workspace)
      }
    }
  }
}

export function createPdfRenderer(dependencies: PdfRendererDependencies = {}): PdfRenderer {
  return new ChromeCliPdfRenderer(dependencies)
}

const pdfRenderer = createPdfRenderer()

export async function closePdfRenderer(): Promise<void> {
  await pdfRenderer.close()
}

export async function renderDocumentPdf(
  resolved: ResolvedDocumentDraft,
  side: ExportDocumentSide,
  htmlOptions?: RenderDocumentHtmlOptions,
): Promise<Buffer> {
  return pdfRenderer.render(resolved, side, htmlOptions)
}
