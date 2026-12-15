import { buildDeliveryRowsHtml, buildPickupRowsHtml, escapeHtml, renderValue, slash, slashDate } from './documentPdfRows.js'
import { buildStyles } from './documentPdfStyles.js'
import type { ExportDocumentSide, ResolvedDocumentDraft, SignatureLayer } from './documentTypes.js'

export { buildDeliveryRowsHtml, buildPickupRowsHtml, createEmptyResolvedLineItem, escapeHtml, renderValue, slash, slashDate } from './documentPdfRows.js'
export { buildStyles } from './documentPdfStyles.js'

export const PDF_SAFE_SVG_FONT_FAMILY =
  'MiSans, STHeiti, Songti SC, WenQuanYi Micro Hei, Microsoft YaHei, SimHei, sans-serif'
const TYPE3_PRONE_SVG_FONTS = /\b(?:IBM Plex(?: Sans| Serif)?|PingFang SC)\b/i

export function normalizeSvgFontFamiliesForPdf(svg: string): string {
  return svg.replace(/font-family=(["'])([^"']*)(["'])/gi, (match, openingQuote, fontFamily, closingQuote) => {
    if (!TYPE3_PRONE_SVG_FONTS.test(fontFamily)) {
      return match
    }

    return `font-family=${openingQuote}${PDF_SAFE_SVG_FONT_FAMILY}${closingQuote}`
  })
}

function defaultNormalizeSigningLayerImageUrl(imageUrl: string): string {
  if (!imageUrl.startsWith('data:image/svg+xml')) {
    return imageUrl
  }
  const payloadStart = imageUrl.indexOf(',')
  if (payloadStart === -1) return imageUrl
  const metadata = imageUrl.slice(0, payloadStart)
  const payload = imageUrl.slice(payloadStart + 1)
  if (metadata.toLowerCase().includes(';base64')) {
    return imageUrl
  }
  try {
    const svg = decodeURIComponent(payload)
    const normalizedSvg = normalizeSvgFontFamiliesForPdf(svg)
    return normalizedSvg === svg ? imageUrl : `${metadata},${encodeURIComponent(normalizedSvg)}`
  } catch {
    return imageUrl
  }
}

export interface BuildDocumentHtmlOptions {
  normalizeSigningImageUrl?: (imageUrl: string) => string
  titlePrefix?: string
  fillDateLabel?: string
  showDeliveryIssueDate?: boolean
}

function renderSignatureLayers(layers: SignatureLayer[], normalizeImageUrl: (url: string) => string): string {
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
          <img alt="${escapeHtml(layer.name)}" src="${escapeHtml(normalizeImageUrl(layer.imageUrl))}" />
        </div>
      `,
    )
    .join('')
}

function buildPickupHtml(
  resolved: ResolvedDocumentDraft,
  normalizeImageUrl: (url: string) => string,
  fillDateLabel: string,
): string {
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
          <span>${escapeHtml(fillDateLabel)}：</span>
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
          ${renderSignatureLayers(draft.signatureLayers.pickup, normalizeImageUrl)}
        </div>
      </footer>
    </article>
  `
}

function buildDeliveryHtml(
  resolved: ResolvedDocumentDraft,
  normalizeImageUrl: (url: string) => string,
  options: { fillDateLabel: string; showDeliveryIssueDate: boolean },
): string {
  const draft = resolved.deliveryDocument
  const issueDateValue = slashDate(draft.fillDate ?? resolved.pickupDocument.fillDate)
  const driverRowHtml = options.showDeliveryIssueDate
    ? `<tr>
              <th>司机</th>
              <td>${renderValue(slash(draft.driverName))}</td>
              <th>司机电话</th>
              <td>${renderValue(slash(draft.driverPhone))}</td>
              <th>${escapeHtml(options.fillDateLabel)}</th>
              <td>${renderValue(issueDateValue)}</td>
            </tr>`
    : `<tr>
              <th>司机</th>
              <td colspan="2">${renderValue(slash(draft.driverName))}</td>
              <th>司机电话</th>
              <td colspan="2">${renderValue(slash(draft.driverPhone))}</td>
            </tr>`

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
            ${driverRowHtml}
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
          ${renderSignatureLayers(draft.signatureLayers.delivery, normalizeImageUrl)}
        </div>
      </footer>
    </article>
  `
}

export function buildDocumentHtml(
  resolved: ResolvedDocumentDraft,
  side: ExportDocumentSide,
  options: BuildDocumentHtmlOptions = {},
): string {
  const titlePrefix = options.titlePrefix ?? '制单台'
  const normalizeImageUrl = options.normalizeSigningImageUrl ?? defaultNormalizeSigningLayerImageUrl
  const fillDateLabel = options.fillDateLabel ?? '填写日期'
  const showDeliveryIssueDate = options.showDeliveryIssueDate ?? false
  const title = `${titlePrefix}-${side === 'pickup' ? '提货单' : '送货单'}`
  const content = side === 'pickup'
    ? buildPickupHtml(resolved, normalizeImageUrl, fillDateLabel)
    : buildDeliveryHtml(resolved, normalizeImageUrl, { fillDateLabel, showDeliveryIssueDate })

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
