import type { SealLayer } from '../../shared/types'

export function layerLabel(layer: SealLayer) {
  if (layer.type === 'date') return layer.text || '日期'
  return layer.assetName || (layer.type === 'signature' ? '签名' : '印章')
}

export function formatMillimeters(value: number) {
  if (!Number.isFinite(value)) return '0'
  const rounded = Math.round(value * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

export function pageIndexFromElement(pageElement: HTMLElement) {
  const pageIndex = Number(pageElement.dataset.pageIndex)
  return Number.isInteger(pageIndex) ? pageIndex : null
}

