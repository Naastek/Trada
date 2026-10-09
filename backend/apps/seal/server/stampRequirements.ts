import type { FeishuStampApprovalProof, SealCaseRecord, SealLayer } from '../shared/types.js'
import { HttpError } from './httpError.js'

export function stampRequirements(summary: Record<string, unknown>, allowedAssetIds: string[]) {
  const review = { requiredStampAssetIds: [] as string[], stampRequirementStatus: 'needs_review' as const }
  const allowed = new Set(allowedAssetIds)
  const raw = summary.feishuStampApproval
  if (raw === undefined) return allowed.size === 1
    ? { requiredStampAssetIds: [], stampRequirementStatus: 'legacy_single' as const }
    : review
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return review
  const proof = raw as Partial<FeishuStampApprovalProof>
  if (proof.version !== 1 || proof.source !== 'approval_definition' || typeof proof.widgetId !== 'string' || !proof.widgetId.trim()
    || !['checkbox', 'checkboxV2', 'radio', 'radioV2'].includes(proof.controlType ?? '') || !Array.isArray(proof.selectedElectronicOptions)) return review
  const options = proof.selectedElectronicOptions
  if (options.length === 0 || options.some((item) => !item || typeof item.optionId !== 'string' || !item.optionId.trim() || typeof item.assetId !== 'string' || !allowed.has(item.assetId))) return review
  const optionIds = new Set(options.map((item) => item.optionId))
  const assetIds = new Set(options.map((item) => item.assetId))
  if (optionIds.size !== options.length || assetIds.size !== options.length || assetIds.size !== allowed.size) return review
  const multiple = proof.controlType === 'checkbox' || proof.controlType === 'checkboxV2'
  if (!multiple && options.length !== 1) return review
  return { requiredStampAssetIds: multiple && options.length > 1 ? [...assetIds] : [], stampRequirementStatus: 'verified' as const }
}

export function assertStampCoverage(record: SealCaseRecord, validatedLayers: SealLayer[]) {
  if (record.source !== 'feishu') return
  const requirement = stampRequirements(record.summaryJson, record.allowedStampAssetIds)
  if (requirement.stampRequirementStatus === 'needs_review') throw new HttpError(409, '请先核验审批用章，再完成或归档当前附件')
  const used = new Set(validatedLayers.filter((layer) => layer.type === 'stamp').map((layer) => layer.assetId))
  if (requirement.requiredStampAssetIds.some((id) => !used.has(id))) throw new HttpError(409, '请在当前附件盖齐审批选定的电子印章')
}
