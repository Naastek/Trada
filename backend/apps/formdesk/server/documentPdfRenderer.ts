import { buildStyles } from './documentPdfStyles.js'
import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import type {
  ExportDocumentSide,
  ResolvedDocumentDraft,
  SignatureLayer,
} from '../shared/types.js'
import { buildDeliveryRowsHtml, buildPickupRowsHtml, escapeHtml, renderValue, slash, slashDate } from './documentPdfRows.js'

const execFileAsync = promisify(execFile)
const CHROME_CANDIDATES = [
  process.env.CHROME_BIN?.trim() ?? '',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
]
const PDF_SAFE_SVG_FONT_FAMILY =
  'MiSans, STHeiti, Songti SC, WenQuanYi Micro Hei, Microsoft YaHei, SimHei, sans-serif'
const TYPE3_PRONE_SVG_FONTS = /\b(?:IBM Plex(?: Sans| Serif)?|PingFang SC)\b/i

function normalizeSvgFontFamiliesForPdf(svg: string): string {
  return svg.replace(/font-family=(["'])([^"']*)(["'])/gi, (match, openingQuote, fontFamily, closingQuote) => {
    if (!TYPE3_PRONE_SVG_FONTS.test(fontFamily)) {
      return match
    }

    return `font-family=${openingQuote}${PDF_SAFE_SVG_FONT_FAMILY}${closingQuote}`
  })
}

function normalizeSigningLayerImageUrlForPdf(imageUrl: string): string {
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

function renderSignatureLayers(layers: SignatureLayer[]): string {
  return layers
    .filter((layer) => layer.imageUrl.startsWith('data:image/'))
    .map((layer, index) => ({ layer, index }))
    .sort((left, right) => (left.layer.kind === 'stamp' ? 1 : 0) - (right.layer.kind === 'stamp' ? 1 : 0) || left.index - right.index)
    .map((entry) => entry.layer)
    .map(
      (layer) => `
        <div
          class="signature-layer-static"
          style="left:${layer.x}px;top:${layer.y}px;width:${layer.width}px;height:${layer.height}px;z-index:${layer.kind === 'stamp' ? 30 : 20};transform:rotate(${layer.rotation}deg)"
        >
          <img alt="${escapeHtml(layer.name)}" src="${escapeHtml(normalizeSigningLayerImageUrlForPdf(layer.imageUrl))}" />
        </div>
      `,
    )
    .join('')
}

function buildPickupHtml(resolved: ResolvedDocumentDraft): string {
  const draft = resolved.pickupDocument

  return `
    <article class="paper-sheet pickup-sheet">
      <header class="pickup-sheet__header">
        <div class="pickup-sheet__service-company">${
          draft.serviceCompanyName.trim() ? `<span>${escapeHtml(draft.serviceCompanyName)}</span>` : ''
        }</div>
        <h2>${escapeHtml(draft.title)}</h2>
        <div class="pickup-sheet__company-row">
          <span class="pickup-sheet__company">${escapeHtml(slash(draft.upstreamCompanyName))}</span>
          <span>：</span>
        </div>
        <p>本公司现委派以下车辆前往贵公司提取货物，请予以办理相关提货手续。</p>
      </header>

      <div class="paper-table-shell pickup-sheet__table-shell">
        <table class="paper-table pickup-sheet__table">
          <colgroup>
            <col class="pickup-sheet__col pickup-sheet__col--seq" />
            <col class="pickup-sheet__col pickup-sheet__col--plate" />
            <col class="pickup-sheet__col pickup-sheet__col--product" />
            <col class="pickup-sheet__col pickup-sheet__col--spec" />
            <col class="pickup-sheet__col pickup-sheet__col--tonnage" />
            <col class="pickup-sheet__col pickup-sheet__col--quantity" />
            <col class="pickup-sheet__col pickup-sheet__col--driver" />
            <col class="pickup-sheet__col pickup-sheet__col--phone" />
            <col class="pickup-sheet__col pickup-sheet__col--id-card" />
            <col class="pickup-sheet__col pickup-sheet__col--warehouse" />
            <col class="pickup-sheet__col pickup-sheet__col--batch" />
            <col class="pickup-sheet__col pickup-sheet__col--notes" />
          </colgroup>
          <thead>
            <tr>
              <th>序号</th>
              <th>汽车号</th>
              <th>产品名称</th>
              <th>规格</th>
              <th>提货吨数</th>
              <th>提货件数</th>
              <th>司机姓名</th>
              <th>司机电话</th>
              <th>司机身份证号码</th>
              <th>提货仓库</th>
              <th>批次</th>
              <th>备注</th>
            </tr>
          </thead>
          <tbody>
            ${buildPickupRowsHtml(draft.lineItems, draft.pickupWarehouseName)}
          </tbody>
        </table>
      </div>

      <section class="pickup-sheet__meta-bar">
        <div class="pickup-sheet__meta-item pickup-sheet__meta-item--contract">
          <span>关联上游采购合同编号（${draft.contractRequired ? '必填' : '选填'}）：</span>
          <strong>${escapeHtml(slash(draft.contractNumber))}</strong>
        </div>
        <div class="pickup-sheet__meta-item">
          <span>提货日期：</span>
          <span class="pickup-sheet__operator-value">${escapeHtml(slashDate(draft.pickupDate))}</span>
        </div>
        <div class="pickup-sheet__meta-item">
          <span>填写日期：</span>
          <span class="pickup-sheet__operator-value">${escapeHtml(slashDate(draft.fillDate))}</span>
        </div>
      </section>

      <section class="pickup-sheet__instructions">
        <p>请填写您的联系方式，以便我司与您取得联系</p>
        <p>公司公章及合同章有效，个人客户须签字并按手印。</p>
        <p>如需变更提货信息，请先填写原信息，在备注一栏标明作废，在第二行中填写变更后的相关信息</p>
      </section>

      <footer class="pickup-sheet__footer">
        <div class="signature-canvas pickup-sheet__signature-canvas">
          <div class="pickup-sheet__signature-grid">
            <div class="pickup-sheet__signature-cell pickup-sheet__signature-cell--seal">
              <span class="pickup-sheet__signature-label">客户盖章</span>
            </div>
            <div class="pickup-sheet__signature-cell pickup-sheet__signature-cell--seal">
              <span class="pickup-sheet__signature-label">委托方盖章</span>
            </div>
            <div class="pickup-sheet__signature-cell">
              <span class="pickup-sheet__signature-label">负责人签字</span>
              ${
                draft.signatureLayers.pickup.some((layer) => layer.kind === 'signature' && Boolean(layer.imageUrl.trim()))
                  ? ''
                  : renderValue(draft.operatorName)
              }
            </div>
            <div class="pickup-sheet__signature-cell pickup-sheet__signature-cell--phone">
              <span class="pickup-sheet__signature-label">负责人联系电话</span>
              ${renderValue(draft.operatorPhone)}
            </div>
          </div>
          ${renderSignatureLayers(draft.signatureLayers.pickup)}
        </div>
      </footer>
    </article>
  `
}

function buildDeliveryHtml(resolved: ResolvedDocumentDraft): string {
  const draft = resolved.deliveryDocument

  return `
    <article class="paper-sheet delivery-sheet">
      <header class="delivery-sheet__header">
        <h2>${draft.serviceCompanyName.trim() ? escapeHtml(draft.serviceCompanyName) : '&nbsp;'}</h2>
        <h3>${escapeHtml(draft.title)}</h3>
      </header>

      <div class="paper-table-shell">
        <table class="paper-table delivery-sheet__meta delivery-sheet__meta--dispatch">
          <colgroup>
            <col class="delivery-sheet__col delivery-sheet__col--label" />
            <col class="delivery-sheet__col delivery-sheet__col--wide" />
            <col class="delivery-sheet__col delivery-sheet__col--label" />
            <col class="delivery-sheet__col delivery-sheet__col--compact" />
            <col class="delivery-sheet__col delivery-sheet__col--label" />
            <col class="delivery-sheet__col delivery-sheet__col--wide" />
          </colgroup>
          <tbody>
            <tr>
              <th>客户</th>
              <td>${renderValue(slash(draft.customerName))}</td>
              <th>下游销售合同编号</th>
              <td>${renderValue(slash(draft.downstreamContractNumber))}</td>
              <th>发货日期</th>
              <td>${renderValue(slashDate(draft.shippingDate))}</td>
            </tr>
            <tr>
              <th>到货日期</th>
              <td>${renderValue(slashDate(draft.arrivalDate))}</td>
              <th>收货人</th>
              <td>${renderValue(slash(draft.receiverName))}</td>
              <th>收货电话</th>
              <td>${renderValue(slash(draft.receiverPhone))}</td>
            </tr>
            <tr>
              <th>客户收货时间</th>
              <td>${renderValue(slash(draft.customerReceivingTime))}</td>
              <th>车号</th>
              <td>${renderValue(slash(draft.vehicleNumber))}</td>
              <th>车型</th>
              <td>${renderValue(slash(draft.vehicleType))}</td>
            </tr>
            <tr>
              <th>司机</th>
              <td colspan="2">${renderValue(slash(draft.driverName))}</td>
              <th>司机电话</th>
              <td colspan="2">${renderValue(slash(draft.driverPhone))}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="paper-table-shell">
        <table class="paper-table delivery-sheet__meta delivery-sheet__meta--receiver">
          <colgroup>
            <col class="delivery-sheet__col delivery-sheet__col--receiver-title" />
            <col class="delivery-sheet__col delivery-sheet__col--label" />
            <col class="delivery-sheet__col delivery-sheet__col--mid" />
            <col class="delivery-sheet__col delivery-sheet__col--label" />
            <col class="delivery-sheet__col delivery-sheet__col--wide" />
          </colgroup>
          <tbody>
            <tr>
              <th rowspan="3">发运信息</th>
              <th>发货仓</th>
              <td>${renderValue(slash(draft.originName))}</td>
              <th>送达仓</th>
              <td>${renderValue(slash(draft.receiverWarehouseName))}</td>
            </tr>
            <tr>
              <th>目的地城市</th>
              <td colspan="3">${renderValue(slash(draft.destinationName))}</td>
            </tr>
            <tr>
              <th>收货地址</th>
              <td class="paper-cell--wrap" colspan="3">${renderValue(slash(draft.receiverAddress))}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <section class="delivery-sheet__detail-wrap">
        <div class="paper-table-shell delivery-sheet__detail-shell">
          <table class="paper-table delivery-sheet__detail">
            <colgroup>
              <col class="delivery-sheet__col delivery-sheet__col--seq" />
              <col class="delivery-sheet__col delivery-sheet__col--product" />
              <col class="delivery-sheet__col delivery-sheet__col--spec" />
              <col class="delivery-sheet__col delivery-sheet__col--unit" />
              <col class="delivery-sheet__col delivery-sheet__col--tonnage" />
              <col class="delivery-sheet__col delivery-sheet__col--quantity" />
              <col class="delivery-sheet__col delivery-sheet__col--batch" />
              <col class="delivery-sheet__col delivery-sheet__col--notes" />
            </colgroup>
            <thead>
              <tr>
                <th>序号</th>
                <th>品名</th>
                <th>规格</th>
                <th>单位</th>
                <th>送货吨数</th>
                <th>送货件数</th>
                <th>批次</th>
                <th>备注</th>
              </tr>
            </thead>
            <tbody>
              ${buildDeliveryRowsHtml(draft.lineItems)}
              <tr class="delivery-sheet__total-row">
                <td colspan="5">合计</td>
                <td>${renderValue(draft.totalShipmentQuantity)}</td>
                <td colspan="2">&nbsp;</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <footer class="delivery-sheet__footer">
        <div class="signature-canvas delivery-sheet__signature-canvas">
          <div class="delivery-sheet__signature-grid">
            <div class="delivery-sheet__signature-slot delivery-sheet__signature-slot--seal"><span>客户盖章</span></div>
            <div class="delivery-sheet__signature-slot delivery-sheet__signature-slot--seal"><span>发货方盖章</span></div>
            <div class="delivery-sheet__signature-slot"><span>收货人（签字）</span></div>
            <div class="delivery-sheet__signature-slot"><span>配送人（签字）</span></div>
          </div>
          ${renderSignatureLayers(draft.signatureLayers.delivery)}
        </div>
      </footer>
    </article>
  `
}

export function buildDocumentHtml(resolved: ResolvedDocumentDraft, side: ExportDocumentSide): string {
  const title = `制单台-${side === 'pickup' ? '提货单' : '送货单'}`
  const content = side === 'pickup' ? buildPickupHtml(resolved) : buildDeliveryHtml(resolved)

  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(title)}</title>
    <style>${buildStyles()}</style>
  </head>
  <body>
    ${content}
  </body>
</html>`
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

interface PdfWorkspace {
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
  render: (resolved: ResolvedDocumentDraft, side: ExportDocumentSide) => Promise<Buffer>
}

export interface PdfRendererDependencies {
  buildHtml?: (resolved: ResolvedDocumentDraft, side: ExportDocumentSide) => string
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
  const workspace = await mkdtemp(join(tmpdir(), 'formdesk-pdf-'))

  return {
    htmlPath: join(workspace, `${side}.html`),
    pdfPath: join(workspace, `${side}.pdf`),
    workspace,
  }
}

class ChromeCliPdfRenderer implements PdfRenderer {
  private readonly buildHtml: (resolved: ResolvedDocumentDraft, side: ExportDocumentSide) => string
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
    this.buildHtml = dependencies.buildHtml ?? buildDocumentHtml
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

  render(resolved: ResolvedDocumentDraft, side: ExportDocumentSide): Promise<Buffer> {
    return this.enqueue(() => this.renderWithChromeCli(resolved, side))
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
  ): Promise<Buffer> {
    let workspace: string | null = null

    try {
      const chrome = await this.getChromeExecutable()
      const paths = await this.createWorkspace(side)
      workspace = paths.workspace

      await this.writeFile(paths.htmlPath, this.buildHtml(resolved, side), 'utf8')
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
): Promise<Buffer> {
  return pdfRenderer.render(resolved, side)
}
