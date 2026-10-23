import { normalizeBatchText } from '@trada/formdesk-domain/intake'
import { DELIVERY_DOCUMENT_DETAIL_LINE_COUNT, DOCUMENT_DETAIL_LINE_COUNT } from '../shared/documentLines.js'
import type { ResolvedDocumentLineItem } from '../shared/types.js'

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

export function slash(value: string | null | undefined): string {
  const normalized = typeof value === 'string' ? value.trim() : ''

  return normalized || '/'
}

export function slashDate(value: string | null | undefined): string {
  return slash(value).replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$1/$2/$3')
}

export function renderValue(value: string | null | undefined): string {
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

export function createEmptyResolvedLineItem(): ResolvedDocumentLineItem {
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

export function buildPickupRowsHtml(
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

export function buildDeliveryRowsHtml(lineItems: ResolvedDocumentLineItem[]): string {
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
