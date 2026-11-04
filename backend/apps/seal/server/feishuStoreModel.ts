import type { FeishuApprovalBatch, FeishuApprovalFieldMapping, FeishuCompanyOptionMapping, FeishuConnectionMapping, FeishuStampOptionMapping } from '../shared/types.js'
import type { QueuedFeishuEvent } from './feishuStoreContracts.js'

export interface BatchRow {
  id: string
  connection_id: string
  approval_code: string
  instance_code: string
  applicant_feishu_user_id: string
  operator_auth_user_id: string
  company_name: string
  seal_reason: string
  status: string
  error_message: string
  created_at: string
  updated_at: string
}

export interface EventRow {
  id: string
  connection_id: string
  approval_code: string
  instance_code: string
  applicant_feishu_user_id: string
  status: string
  attempts: number
  error_message: string
  created_at: string
  updated_at: string
}

export interface ConnectionMappingRow {
  connection_id: string
  fields_json: string
  company_options_json: string
  stamp_mappings_json: string
  updated_by_auth_user_id: string
  updated_at: string
}

export function mapConnectionMapping(row: ConnectionMappingRow): FeishuConnectionMapping {
  const serializedFields = JSON.parse(row.fields_json) as FeishuApprovalFieldMapping & {
    ignoredStampOptionIds?: unknown
    ignoredStampOptionLabels?: unknown
  }
  const ignoredStampOptionIds = Array.isArray(serializedFields.ignoredStampOptionIds)
    ? serializedFields.ignoredStampOptionIds.filter((optionId): optionId is string => typeof optionId === 'string' && Boolean(optionId.trim()))
    : []
  const rawLabels = serializedFields.ignoredStampOptionLabels
  const ignoredStampOptionLabels = rawLabels && typeof rawLabels === 'object' && !Array.isArray(rawLabels)
    ? Object.fromEntries(Object.entries(rawLabels).flatMap(([optionId, label]) =>
      ignoredStampOptionIds.includes(optionId) && typeof label === 'string' && label.trim() ? [[optionId, label.trim()]] : [],
    ))
    : {}
  return {
    connectionId: row.connection_id,
    fields: {
      company: serializedFields.company,
      stampTypes: serializedFields.stampTypes,
      reason: serializedFields.reason,
      attachments: serializedFields.attachments,
      title: serializedFields.title,
    },
    companyOptions: JSON.parse(row.company_options_json) as Record<string, FeishuCompanyOptionMapping>,
    stampMappings: JSON.parse(row.stamp_mappings_json) as Record<string, Record<string, FeishuStampOptionMapping>>,
    ignoredStampOptionIds,
    ignoredStampOptionLabels,
    updatedByAuthUserId: row.updated_by_auth_user_id,
    updatedAt: row.updated_at,
  }
}

export function mapBatch(row: BatchRow): FeishuApprovalBatch {
  return {
    id: row.id,
    connectionId: row.connection_id,
    approvalCode: row.approval_code,
    instanceCode: row.instance_code,
    applicantFeishuUserId: row.applicant_feishu_user_id,
    operatorAuthUserId: row.operator_auth_user_id,
    companyName: row.company_name,
    sealReason: row.seal_reason,
    status: row.status === 'failed' ? 'failed' : row.status === 'processing' ? 'processing' : 'imported',
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function mapEvent(row: EventRow): QueuedFeishuEvent {
  const status = row.status === 'complete'
    ? 'complete'
    : row.status === 'processing'
      ? 'processing'
      : row.status === 'terminal'
        ? 'terminal'
        : row.status === 'failed'
          ? 'failed'
          : 'pending'
  return {
    id: row.id,
    connectionId: row.connection_id,
    approvalCode: row.approval_code,
    instanceCode: row.instance_code,
    applicantFeishuUserId: row.applicant_feishu_user_id,
    attempts: row.attempts,
    status,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

