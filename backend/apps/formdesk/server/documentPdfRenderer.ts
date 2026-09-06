import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { normalizeBatchText } from '@trada/formdesk-domain/intake'

import {
  DELIVERY_DOCUMENT_DETAIL_LINE_COUNT,
  DOCUMENT_DETAIL_LINE_COUNT,
} from '../shared/documentLines.js'
import type {
  ExportDocumentSide,
  ResolvedDocumentDraft,
  ResolvedDocumentLineItem,
  SignatureLayer,
} from '../shared/types.js'

const execFileAsync = promisify(execFile)
const A4_LANDSCAPE_WIDTH_MM = 297
const A4_LANDSCAPE_HEIGHT_MM = 210
const CHROME_CANDIDATES = [
  process.env.CHROME_BIN?.trim() ?? '',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
]
// Chrome prints PingFang SC and IBM Plex as Type 3 fonts on macOS, which many PDF editors cannot edit.
const PDF_SANS_FONT_STACK =
  '"MiSans", "STHeiti", "Songti SC", "WenQuanYi Micro Hei", "Microsoft YaHei", "SimHei", sans-serif'
const PDF_SERIF_FONT_STACK =
  '"MiSans", "STHeiti", "Songti SC", "WenQuanYi Micro Hei", "Microsoft YaHei", "SimHei", serif'
const PDF_SAFE_SVG_FONT_FAMILY =
  'MiSans, STHeiti, Songti SC, WenQuanYi Micro Hei, Microsoft YaHei, SimHei, sans-serif'
const TYPE3_PRONE_SVG_FONTS = /\b(?:IBM Plex(?: Sans| Serif)?|PingFang SC)\b/i

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function slash(value: string | null | undefined): string {
  const normalized = typeof value === 'string' ? value.trim() : ''

  return normalized || '/'
}

function slashDate(value: string | null | undefined): string {
  return slash(value).replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$1/$2/$3')
}

function renderValue(value: string | null | undefined): string {
  const normalized = typeof value === 'string' ? value.trim() : ''
  const displayValue = normalized || '&nbsp;'
  const emptyClass = !normalized || normalized === '/' ? ' paper-value-text--empty' : ''

  return `<span class="paper-value-text${emptyClass}">${normalized ? escapeHtml(normalized) : displayValue}</span>`
}

function renderMultilineValue(value: string | null | undefined): string {
  const normalized = typeof value === 'string' ? value.trim() : ''
  const displayValue = normalized
    ? escapeHtml(normalized).replace(/\r?\n/g, '<br />')
    : '&nbsp;'
  const emptyClass = !normalized || normalized === '/' ? ' paper-value-text--empty' : ''

  return `<span class="paper-value-text paper-value-text--multiline${emptyClass}">${displayValue}</span>`
}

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

function createEmptyResolvedLineItem(): ResolvedDocumentLineItem {
  return {
    productId: '',
    productName: '/',
    productSpecification: '/',
    productUnit: '/',
    vehicleNumber: '/',
    vehicleType: '/',
    driverName: '/',
    driverPhone: '/',
    driverIdCard: '/',
    pickupTonnage: '',
    deliveryTonnage: '',
    pickupQuantity: '',
    deliveryQuantity: '',
    shipmentQuantity: '',
    batch: '',
    pickupNotes: '',
    deliveryNotes: '',
  }
}

function renderSignatureLayers(layers: SignatureLayer[]): string {
  return layers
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

function buildPickupRowsHtml(
  lineItems: ResolvedDocumentLineItem[],
  pickupWarehouseName: string,
): string {
  return Array.from({ length: DOCUMENT_DETAIL_LINE_COUNT }, (_, index) => lineItems[index] ?? createEmptyResolvedLineItem())
    .map((lineItem, index) => {
      const hasLineContent = Boolean(lineItem.productId)
      const renderSharedCell = index === 0 || hasLineContent
      const quantityDisplay =
        lineItem.pickupQuantity.trim() && lineItem.productUnit !== '/'
          ? `${lineItem.pickupQuantity} ${lineItem.productUnit}`
          : slash(lineItem.pickupQuantity)

      return `
        <tr>
          <td>${index + 1}</td>
          <td>${renderSharedCell ? renderValue(slash(lineItem.vehicleNumber)) : '&nbsp;'}</td>
          <td>${renderValue(lineItem.productName === '/' ? '' : lineItem.productName)}</td>
          <td>${renderValue(lineItem.productSpecification === '/' ? '' : lineItem.productSpecification)}</td>
          <td>${renderValue(lineItem.pickupTonnage)}</td>
          <td>${renderValue(quantityDisplay === '/' ? '' : quantityDisplay)}</td>
          <td>${renderSharedCell ? renderValue(slash(lineItem.driverName)) : '&nbsp;'}</td>
          <td>${renderSharedCell ? renderValue(slash(lineItem.driverPhone)) : '&nbsp;'}</td>
          <td>${renderSharedCell ? renderValue(slash(lineItem.driverIdCard)) : '&nbsp;'}</td>
          <td>${renderSharedCell ? renderValue(slash(pickupWarehouseName)) : '&nbsp;'}</td>
          <td class="paper-cell--batch">${renderSharedCell ? renderMultilineValue(normalizeBatchText(slash(lineItem.batch))) : '&nbsp;'}</td>
          <td class="paper-cell--wrap">${renderValue(lineItem.pickupNotes)}</td>
        </tr>
      `
    })
    .join('')
}

function buildDeliveryRowsHtml(lineItems: ResolvedDocumentLineItem[]): string {
  return Array.from({ length: DELIVERY_DOCUMENT_DETAIL_LINE_COUNT }, (_, index) => lineItems[index] ?? createEmptyResolvedLineItem())
    .map((lineItem, index) => {
      const hasLineContent = Boolean(lineItem.productId)
      const renderBatchCell = index === 0 || hasLineContent

      return `
        <tr>
          <td>${index + 1}</td>
          <td>${renderValue(lineItem.productName === '/' ? '' : lineItem.productName)}</td>
          <td>${renderValue(lineItem.productSpecification === '/' ? '' : lineItem.productSpecification)}</td>
          <td>${renderValue(lineItem.productUnit === '/' ? '' : lineItem.productUnit)}</td>
          <td>${renderValue(lineItem.deliveryTonnage)}</td>
          <td>${renderValue(lineItem.deliveryQuantity)}</td>
          <td class="paper-cell--batch">${renderBatchCell ? renderMultilineValue(normalizeBatchText(slash(lineItem.batch))) : '&nbsp;'}</td>
          <td class="paper-cell--wrap">${renderValue(lineItem.deliveryNotes)}</td>
        </tr>
      `
    })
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
              ${renderValue(draft.operatorName)}
            </div>
            <div class="pickup-sheet__signature-cell pickup-sheet__signature-cell--phone">
              <span class="pickup-sheet__signature-label">联系电话</span>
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

function buildStyles(): string {
  return `
    @page {
      size: A4 landscape;
      margin: 0;
    }

    * {
      box-sizing: border-box;
    }

    html, body {
      margin: 0;
      padding: 0;
      width: ${A4_LANDSCAPE_WIDTH_MM}mm;
      height: ${A4_LANDSCAPE_HEIGHT_MM}mm;
      background: #ffffff;
      color: #1f1a15;
      font-family: ${PDF_SANS_FONT_STACK};
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }

    body {
      display: block;
    }

    .paper-sheet {
      position: relative;
      display: grid;
      width: 100%;
      height: 100%;
      padding: 0.68rem 0.82rem 0.74rem;
      border: 0;
      border-radius: 0.42rem;
      background: #fff;
      color: #1f1a15;
      overflow: hidden;
    }

    .paper-table-shell {
      overflow: hidden;
      border: 1px solid #7d725f;
      border-radius: 0.56rem;
      background: #fff;
    }

    .paper-table {
      width: 100%;
      height: 100%;
      border-collapse: separate;
      border-spacing: 0;
      table-layout: fixed;
      font-size: 0.76rem;
      background: transparent;
    }

    .paper-table th,
    .paper-table td {
      padding: 0.28rem 0.18rem;
      border-right: 1px solid #ddd3c4;
      border-bottom: 1px solid #ddd3c4;
      text-align: center;
      vertical-align: middle;
      line-height: 1.22;
      white-space: nowrap;
      word-break: normal;
    }

    .paper-table tr:last-child > th,
    .paper-table tr:last-child > td {
      border-bottom: 0;
    }

    .paper-table tr > th:last-child,
    .paper-table tr > td:last-child {
      border-right: 0;
    }

    .delivery-sheet__meta--receiver tr:last-child > td:last-child {
      border-right: 1px solid #ddd3c4;
    }

    .paper-table th {
      background: #f4efe6;
      font-weight: 700;
      color: #2c241b;
    }

    .paper-cell--wrap {
      white-space: normal !important;
      word-break: break-word;
    }

    .paper-cell--wrap .paper-value-text {
      white-space: normal;
      word-break: break-word;
    }

    .paper-cell--batch,
    .paper-cell--batch .paper-value-text--multiline {
      white-space: normal;
      word-break: keep-all;
    }

    .paper-value-text.paper-value-text--multiline {
      display: inline-block;
    }

    .paper-value-text {
      display: inline-flex;
      width: 100%;
      min-height: 1.08rem;
      align-items: center;
      justify-content: center;
      color: inherit;
      line-height: 1.08;
    }

    .paper-value-text--empty {
      color: rgba(20, 25, 23, 0.55);
    }

    .pickup-sheet {
      grid-template-rows: auto minmax(0, 1fr) auto auto auto;
      gap: 0.28rem;
    }

    .pickup-sheet__service-company {
      font-size: 0.96rem;
      font-weight: 700;
      letter-spacing: 0.12em;
      color: #665945;
    }

    .pickup-sheet__header {
      display: grid;
      justify-items: center;
      gap: 0.16rem;
      padding-top: 0.08rem;
    }

    .pickup-sheet__header h2 {
      margin: 0;
      font-family: ${PDF_SERIF_FONT_STACK};
      font-size: 1.34rem;
      font-weight: 700;
      letter-spacing: 0.08em;
      color: #2b241b;
    }

    .pickup-sheet__header p {
      margin: 0;
      width: 100%;
      font-size: 0.68rem;
      line-height: 1.32;
      color: #4d4336;
    }

    .pickup-sheet__company {
      display: block;
      width: 100%;
      font-size: 0.84rem;
      font-weight: 700;
      text-align: left;
      color: #352c22;
    }

    .pickup-sheet__company-row {
      display: flex;
      width: 100%;
      align-items: center;
      gap: 0.22rem;
      font-size: 0.74rem;
      color: #493f31;
    }

    .pickup-sheet__table-shell {
      display: flex;
      min-height: 0;
    }

    .pickup-sheet__table th,
    .pickup-sheet__table td,
    .delivery-sheet__meta th,
    .delivery-sheet__meta td,
    .delivery-sheet__detail th,
    .delivery-sheet__detail td {
      padding: 0.24rem 0.18rem;
      font-size: 0.67rem;
    }

    .delivery-sheet__detail th,
    .delivery-sheet__detail td {
      padding: 0.18rem 0.12rem;
      font-size: 0.6rem;
    }

    .pickup-sheet__table tbody tr td {
      height: 1.06rem;
    }

    .pickup-sheet__col--seq { width: 4.1%; }
    .pickup-sheet__col--plate { width: 8.8%; }
    .pickup-sheet__col--product { width: 10%; }
    .pickup-sheet__col--spec { width: 7%; }
    .pickup-sheet__col--tonnage { width: 6%; }
    .pickup-sheet__col--quantity { width: 6%; }
    .pickup-sheet__col--driver { width: 6.2%; }
    .pickup-sheet__col--phone { width: 9%; }
    .pickup-sheet__col--id-card { width: 15%; }
    .pickup-sheet__col--warehouse { width: 6.5%; }
    .pickup-sheet__col--batch { width: 11%; }
    .pickup-sheet__col--notes { width: 10.4%; }

    .pickup-sheet__meta-bar {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto auto;
      align-items: center;
      gap: 0.42rem;
      padding: 0.34rem 0.54rem;
      border: 1px solid #bdb29f;
      background: #faf7f1;
      font-size: 0.68rem;
      line-height: 1.2;
      color: #453b2f;
    }

    .pickup-sheet__meta-item {
      display: inline-flex;
      min-width: 0;
      align-items: center;
      gap: 0.24rem;
      white-space: nowrap;
    }

    .pickup-sheet__meta-item--contract {
      min-width: 0;
      justify-content: flex-start;
    }

    .pickup-sheet__meta-item:not(.pickup-sheet__meta-item--contract) {
      min-width: 8.8rem;
      justify-content: flex-end;
    }

    .pickup-sheet__meta-bar strong {
      font-size: 0.78rem;
      font-weight: 700;
      white-space: nowrap;
      color: #2e261d;
    }

    .pickup-sheet__instructions {
      display: grid;
      gap: 0.08rem;
      min-height: 0;
      padding: 0.28rem 0.42rem;
      border: 1px solid rgba(188, 86, 86, 0.34);
      background: #fff9f8;
      color: #a14d4d;
      font-size: 0.62rem;
      font-weight: 700;
      line-height: 1.28;
    }

    .pickup-sheet__instructions p {
      margin: 0;
    }

    .pickup-sheet__footer,
    .delivery-sheet__footer {
      min-height: 0;
      margin-top: auto;
    }

    .signature-canvas {
      position: relative;
      overflow: visible;
      border: 1px solid #7d725f;
      border-radius: 0.68rem;
      background: #fff;
    }

    .pickup-sheet__signature-canvas {
      min-height: 8.2rem;
      height: 8.2rem;
      padding: 0;
      background: #fff;
    }

    .pickup-sheet__signature-grid {
      position: absolute;
      inset: 0;
      z-index: 1;
      display: grid;
      grid-template-columns: 1.25fr 1.25fr 0.85fr 0.85fr;
    }

    .pickup-sheet__signature-cell {
      display: flex;
      min-width: 0;
      flex-direction: column;
      justify-content: space-between;
      gap: 0.34rem;
      padding: 0.5rem 0.54rem 0.4rem;
      border-right: 1px solid #ded5c7;
    }

    .pickup-sheet__signature-cell:last-child {
      border-right: 0;
    }

    .pickup-sheet__signature-label {
      font-size: 0.66rem;
      font-weight: 700;
      color: #5b4f40;
    }

    .delivery-sheet {
      grid-template-rows: auto auto auto minmax(5.1rem, 1fr) auto;
      gap: 0.18rem;
    }

    .delivery-sheet > .paper-table-shell + .paper-table-shell {
      border-top: 1px solid #7d725f;
    }

    .delivery-sheet__header {
      display: grid;
      justify-items: center;
      gap: 0.14rem;
      padding-top: 0.08rem;
      padding-bottom: 0.12rem;
    }

    .delivery-sheet__header h2 {
      margin: 0;
      font-size: 0.96rem;
      font-weight: 700;
      letter-spacing: 0.12em;
      color: #665945;
    }

    .delivery-sheet__header h3 {
      margin: 0;
      font-family: ${PDF_SERIF_FONT_STACK};
      font-size: 1.4rem;
      font-weight: 700;
      letter-spacing: 0.08em;
      color: #2b241b;
    }

    .delivery-sheet__meta th[rowspan] {
      background: #f4efe6;
      letter-spacing: 0.08em;
      color: #5a4e40;
    }

    .delivery-sheet__detail-wrap {
      display: grid;
      align-content: stretch;
      min-height: 0;
      margin-top: 0.08rem;
    }

    .delivery-sheet__detail-shell {
      display: flex;
      min-height: 0;
    }

    .delivery-sheet__col--label { width: 8.5%; }
    .delivery-sheet__col--wide { width: 24%; }
    .delivery-sheet__col--compact { width: 14%; }
    .delivery-sheet__col--receiver-title { width: 10%; }
    .delivery-sheet__col--mid { width: 18%; }
    .delivery-sheet__col--seq { width: 5%; }
    .delivery-sheet__col--product { width: 20%; }
    .delivery-sheet__col--spec { width: 14%; }
    .delivery-sheet__col--unit { width: 7%; }
    .delivery-sheet__col--tonnage { width: 13%; }
    .delivery-sheet__col--quantity { width: 13%; }
    .delivery-sheet__col--batch { width: 13%; }
    .delivery-sheet__col--notes { width: 15%; }

    .delivery-sheet__detail tbody tr td {
      height: 1.08rem;
    }

    .delivery-sheet__total-row td {
      height: 0.7rem;
      padding-top: 0.1rem;
      padding-bottom: 0.1rem;
      background: #faf6ef;
      color: #3c3126;
      font-size: 0.72rem;
      font-weight: 700;
    }

    .delivery-sheet__signature-canvas {
      min-height: 6.9rem;
      height: 6.9rem;
      padding: 0;
      background: #fff;
    }

    .delivery-sheet__signature-grid {
      position: absolute;
      inset: 0;
      z-index: 1;
      display: grid;
      grid-template-columns: 1.2fr 1.2fr 1fr 1fr;
    }

    .delivery-sheet__signature-slot {
      display: flex;
      align-items: flex-start;
      justify-content: flex-start;
      padding: 0.5rem 0.54rem;
      border-right: 1px solid #ded5c7;
      font-size: 0.68rem;
      font-weight: 700;
      color: #5b4f40;
    }

    .delivery-sheet__signature-slot:last-child {
      border-right: 0;
    }

    .signature-layer-static {
      position: absolute;
      z-index: 20;
      display: flex;
      align-items: center;
      justify-content: center;
      transform-origin: center;
    }

    .signature-layer-static img {
      width: 100%;
      height: 100%;
      object-fit: contain;
      user-select: none;
    }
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
