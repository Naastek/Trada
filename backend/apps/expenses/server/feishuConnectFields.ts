import type { FeishuApi } from './feishuApi.js'
import { queryInstanceCandidate } from './feishuApi.js'
import { activityMetadata,activityTypeCategory,activityTypeMatchesCategory,type ConnectRequirement } from './feishuFormHelpers.js'
import type { FeishuConnection } from './feishuTypes.js'

function matchesConnectScope(requirement: ConnectRequirement, candidate: ReturnType<typeof queryInstanceCandidate>) {
  // Feishu returns both identifiers for the same definition. Current controls store the code.
  return requirement.notLimitScope || requirement.definitionIds.includes(candidate.approvalCode) || requirement.definitionIds.includes(candidate.definitionId)
}

export async function buildConnectFields({ requiredConnectFields, connection, categoryOptions, previewDetails, feishuUserId, api, activityMetadataFor, connectMetadataBudgetMs }: {
  requiredConnectFields: ConnectRequirement[]
  connection: FeishuConnection
  categoryOptions: Record<string, string>
  previewDetails: Array<{ category: string; groupId?: string; groupLabel?: string }>
  feishuUserId: string
  api: FeishuApi
  activityMetadataFor: (connection: FeishuConnection, instanceCode: string) => Promise<ReturnType<typeof activityMetadata>>
  connectMetadataBudgetMs?: number
}) {
const queriedInstances = requiredConnectFields.length ? await api.queryApprovalInstances(connection, feishuUserId) : []
let candidates = queriedInstances.map(queryInstanceCandidate).filter((candidate) => candidate.instanceCode && candidate.userId === feishuUserId && candidate.status.toUpperCase() === 'APPROVED')
const activityCategoryOptionIds = new Set(Object.entries(categoryOptions).filter(([category]) => ['招待费', '团建费'].includes(activityTypeCategory(category))).map(([, optionId]) => optionId))
const travelCategoryOptionIds = new Set(Object.entries(categoryOptions).filter(([category]) => category.replace(/\s+/g, '') === '差旅费').map(([, optionId]) => optionId))
const isActivityRequirement = (requirement: ConnectRequirement) => requirement.categoryOptionIds.some((optionId) => activityCategoryOptionIds.has(optionId))
const isTravelRequirement = (requirement: ConnectRequirement) => requirement.categoryOptionIds.some((optionId) => travelCategoryOptionIds.has(optionId))
const metadataCandidatesByInstance = new Map<string, ReturnType<typeof queryInstanceCandidate>>()
for (const requirement of requiredConnectFields.filter((entry) => isActivityRequirement(entry) || isTravelRequirement(entry))) {
  candidates
    .filter((candidate) => matchesConnectScope(requirement, candidate))
    .sort((left, right) => right.startTime.localeCompare(left.startTime))
    .slice(0, 100)
    .forEach((candidate) => metadataCandidatesByInstance.set(candidate.instanceCode, candidate))
}
const metadataCandidates = [...metadataCandidatesByInstance.values()]
const activityMetadataByInstance = new Map<string, ReturnType<typeof activityMetadata>>()
const metadataLoadFailuresByInstance = new Map<string, typeof candidates[number]>()
const metadataDeadline = Date.now() + Math.max(1, connectMetadataBudgetMs ?? 10_000)
const recordMetadataFailures = (failedCandidates: typeof metadataCandidates) => {
  for (const candidate of failedCandidates) {
    metadataLoadFailuresByInstance.set(candidate.instanceCode, candidate)
  }
}
for (let index = 0; index < metadataCandidates.length; index += 5) {
  const chunk = metadataCandidates.slice(index, index + 5)
  const remainingBudgetMs = metadataDeadline - Date.now()
  if (remainingBudgetMs <= 0) {
    recordMetadataFailures(metadataCandidates.slice(index))
    break
  }
  const pendingDetails = Promise.allSettled(chunk.map(async (candidate) => [candidate.instanceCode, await activityMetadataFor(connection, candidate.instanceCode)] as const))
  let timeout: ReturnType<typeof setTimeout> | undefined
  const details = await Promise.race([
    pendingDetails,
    new Promise<null>((resolve) => { timeout = setTimeout(() => resolve(null), remainingBudgetMs) }),
  ]).finally(() => { if (timeout) clearTimeout(timeout) })
  if (!details) {
    recordMetadataFailures(metadataCandidates.slice(index))
    break
  }
  for (const [detailIndex, detail] of details.entries()) {
    if (detail.status === 'fulfilled') activityMetadataByInstance.set(detail.value[0], detail.value[1])
    else {
      recordMetadataFailures([chunk[detailIndex]!])
    }
  }
}
candidates = candidates.map((candidate) => ({ ...candidate, ...activityMetadataByInstance.get(candidate.instanceCode) }))
const connectFields = requiredConnectFields.flatMap((requirement) => {
  const rows = previewDetails.filter((row) => requirement.categoryOptionIds.length === 0 || requirement.categoryOptionIds.includes(categoryOptions[row.category]))
  const categories = [...new Set(rows.map((row) => row.category))]
  const activityRequirement = isActivityRequirement(requirement)
  const travelRequirement = isTravelRequirement(requirement)
  const optionsFor = (category = '') => candidates
    .filter((candidate) => matchesConnectScope(requirement, candidate))
    .filter((candidate) => !activityRequirement || Boolean(candidate.activityType) && (!category || activityTypeMatchesCategory(candidate.activityType, category)))
    .sort((left, right) => right.startTime.localeCompare(left.startTime))
    .slice(0, 100)
    .map((candidate) => ({
      instanceCode: candidate.instanceCode, approvalCode: candidate.approvalCode, approvalName: candidate.approvalName || requirement.name,
      title: candidate.title, serialId: candidate.serialId, status: candidate.status, startTime: candidate.startTime, endTime: candidate.endTime,
      activityType: candidate.activityType, activityDescription: candidate.activityDescription,
      travelReason: candidate.travelReason, travelItinerary: candidate.travelItinerary,
    }))
  const options = optionsFor()
  const metadataLoadFailures = [...metadataLoadFailuresByInstance.values()].filter((candidate) => matchesConnectScope(requirement, candidate)).length
  const loadWarning = activityRequirement && metadataLoadFailures
    ? `有 ${metadataLoadFailures} 条活动经费申请暂时无法读取，已隐藏；请稍后重新打开本窗口。`
    : travelRequirement && metadataLoadFailures
      ? `有 ${metadataLoadFailures} 条差旅/出差申请详情暂时无法读取，已保留审批编号；请稍后重新打开本窗口。`
      : ''
  if (requirement.placement === 'topLevel') return [{ widgetId: requirement.widgetId, selectionKey: requirement.widgetId, name: requirement.name, required: requirement.required, placement: requirement.placement, groupId: undefined, categories, options, loadWarning }]
  return rows.map(({ category, groupId, groupLabel }) => {
    const optionsByCategory = optionsFor(category)
    const approvalName = [...new Set(optionsByCategory.map((option) => option.approvalName).filter(Boolean))].sort((left, right) => left.localeCompare(right, 'zh-CN')).join(' / ') || requirement.name
    return { widgetId: requirement.widgetId, selectionKey: groupId ? `${requirement.widgetId}:${categoryOptions[category]}:${groupId}` : `${requirement.widgetId}:${categoryOptions[category]}`, ...(groupId ? { groupId } : {}), name: `${category}${groupLabel ? ` · ${groupLabel}` : ''} → ${approvalName}`, required: requirement.required, placement: requirement.placement, categories: [category], options: optionsByCategory, loadWarning }
  })
})
return connectFields
}
