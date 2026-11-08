import { receiverWarehouseCandidates } from '../../../shared/draftModel'
import type { BootstrapPayload, DraftLineItem } from '../../../shared/types'

// 只描述现有匹配结果，不参与仓库选择或字段写入。
export function receivingFeedback(bootstrap: BootstrapPayload, customerId: string, values: Partial<DraftLineItem>, legacyGroup = false, recognitionAttempted = false) {
  const candidates = receiverWarehouseCandidates(bootstrap, customerId, values.receiverWarehouseName || values.destinationName || '')
  const selected = candidates.find(row => row.id === values.receiverWarehouseId) ?? (candidates.length === 1 ? candidates[0] : undefined)
  const manual = values.receiverManualFields?.length ? ' 手工填写已保留，请核对。' : ''
  let description: string
  if (bootstrap.receivingRelationsError) return { candidates: [], error: '收货资料加载失败，暂时无法匹配。请刷新重试；已填内容保留。', description: undefined }
  if (!(values.receiverWarehouseName || values.destinationName || '').trim()) description = recognitionAttempted ? '未识别到目的地，请填写收货仓或到达城市。' : ''
  else if (!customerId || legacyGroup) description = '到达城市或仓名已保留，请选择具体客户公司，匹配收货人、电话和地址。'
  else if (!candidates.length) description = '未找到匹配仓库，请核对仓名与客户，或手工填写收货资料。'
  else if (!selected) description = '有多个同名仓库，请在“确认收货仓库”中选择。'
  else {
    const missing = ([['receiverName', '收货人'], ['receiverPhone', '收货电话'], ['receiverAddress', '收货地址']] as const)
      .filter(([key]) => !values[key]?.trim()).map(([, label]) => label)
    description = missing.length ? `请补充${missing.join('、')}。` : ''
  }
  return { candidates, description: (description + manual).trim() || undefined, error: undefined }
}
