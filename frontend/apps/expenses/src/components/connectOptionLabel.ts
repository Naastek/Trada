import type { FeishuConnectOption } from '../api/client'

export function connectOptionLabel(option: FeishuConnectOption) {
  const timestamp = option.startTime ? Number(option.startTime) : Number.NaN
  const startDate = Number.isFinite(timestamp) && !Number.isNaN(new Date(timestamp).getTime()) ? new Date(timestamp).toLocaleDateString('zh-CN') : ''
  return [
    option.approvalName,
    option.travelReason ? `出差事由：${option.travelReason}` : '',
    option.travelItinerary ? `出差行程：${option.travelItinerary}` : '',
    option.activityType ? `活动经费类型：${option.activityType}` : '',
    option.activityDescription ? `活动说明：${option.activityDescription}` : '',
    option.title,
    option.serialId ? `#${option.serialId}` : '',
    startDate,
  ].filter(Boolean).join('，')
}
