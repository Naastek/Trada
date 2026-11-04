import type { DatabaseSync } from 'node:sqlite'
import type { SealAuditLog, SealCaseRecord, SealLayer, SealProfile } from '../shared/types.js'
import { assertStampCoverage, stampRequirements } from './stampRequirements.js'
import { roleFromDatabase } from './permissions.js'

export interface CaseRow {
  id: string
  title: string
  seal_reason: string
  status: string
  operator_auth_user_id: string
  operator_username: string
  operator_display_name: string
  approval_proof_path: string
  approval_proof_file_name: string
  source_file_path: string
  source_file_name: string
  normalized_pdf_path: string
  preview_pdf_path: string
  archived_pdf_path: string
  page_count: number
  layers_json: string
  oa_external_ref: string
  analysis_status: string
  summary_json: string
  created_at: string
  updated_at: string
  archived_at: string
  source: string
  company_name: string
  company_folder_id: string
  feishu_connection_id: string
  feishu_instance_code: string
  feishu_batch_id: string
  allowed_stamp_asset_ids_json: string
  layers_revision: number
  attachment_index?: number
  completion_status?: string
  completed_layers_revision?: number
  batch_attachment_count?: number
  batch_has_split_owners?: number
}


export interface AuditRow {
  id: string
  case_id: string
  actor_auth_user_id: string
  actor_username: string
  actor_display_name: string
  action: string
  detail_json: string
  created_at: string
}

function jsonArray(value: string): SealLayer[] {
  try {
    const parsed = JSON.parse(value) as unknown

    return Array.isArray(parsed) ? parsed as SealLayer[] : []
  } catch {
    return []
  }
}

export function jsonObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown

    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function stringArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

export const CASE_BATCH_METADATA_COLUMNS = 'batch_summary.batch_attachment_count, batch_summary.batch_has_split_owners'

const CASE_BATCH_METADATA_JOIN = `left join (
            select feishu_batch_id, count(*) as batch_attachment_count,
                   count(distinct operator_auth_user_id) > 1 as batch_has_split_owners
            from seal_cases batch_case
            where feishu_batch_id <> ''
            group by feishu_batch_id
          ) batch_summary on batch_summary.feishu_batch_id = `
export const CASE_BATCH_METADATA_JOIN_C = `${CASE_BATCH_METADATA_JOIN}c.feishu_batch_id`
export const CASE_BATCH_METADATA_JOIN_CASES = `${CASE_BATCH_METADATA_JOIN}seal_cases.feishu_batch_id`

export function mapCase(row: CaseRow): SealCaseRecord {
  const record: SealCaseRecord = {
    id: row.id,
    title: row.title,
    sealReason: row.seal_reason,
    status: row.status === 'archived' ? 'archived' : row.status === 'closed' ? 'closed' : row.status === 'ready' ? 'ready' : 'draft',
    operatorAuthUserId: row.operator_auth_user_id,
    operatorUsername: row.operator_username,
    operatorDisplayName: row.operator_display_name,
    approvalProofPath: row.approval_proof_path,
    approvalProofFileName: row.approval_proof_file_name,
    sourceFilePath: row.source_file_path,
    sourceFileName: row.source_file_name,
    normalizedPdfPath: row.normalized_pdf_path,
    previewPdfPath: row.preview_pdf_path,
    archivedPdfPath: row.archived_pdf_path,
    pageCount: row.page_count,
    layers: jsonArray(row.layers_json),
    oaExternalRef: row.oa_external_ref,
    analysisStatus: row.analysis_status,
    summaryJson: jsonObject(row.summary_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at,
    source: row.source === 'feishu' ? 'feishu' : 'manual',
    companyName: row.company_name,
    companyFolderId: row.company_folder_id,
    feishuConnectionId: row.feishu_connection_id,
    feishuInstanceCode: row.feishu_instance_code,
    feishuBatchId: row.feishu_batch_id,
    ...(row.source === 'feishu' && row.feishu_batch_id && row.batch_attachment_count !== undefined ? {
      feishuBatchAttachmentCount: row.batch_attachment_count,
      feishuBatchHasSplitOwners: row.batch_has_split_owners === 1,
    } : {}),
    ...(row.source === 'feishu' && row.attachment_index !== undefined ? {
      feishuAttachmentIndex: row.attachment_index,
      feishuCompletionStatus: row.status === 'archived' || row.completion_status === 'archived' ? 'archived' as const
        : row.completion_status === 'completed' && row.completed_layers_revision === (row.layers_revision ?? 0) ? 'completed' as const : 'pending' as const,
    } : {}),
    allowedStampAssetIds: stringArray(row.allowed_stamp_asset_ids_json),
    ...(row.source === 'feishu' ? stampRequirements(jsonObject(row.summary_json), stringArray(row.allowed_stamp_asset_ids_json)) : {}),
    layersRevision: row.layers_revision ?? 0,
  }
  if (record.feishuCompletionStatus === 'completed') {
    try {
      assertStampCoverage(record, record.layers)
    } catch {
      record.feishuCompletionStatus = 'pending'
    }
  }
  return record
}

export function mapCases(rows: CaseRow[]): SealCaseRecord[] {
  const records: SealCaseRecord[] = []
  for (const row of rows) {
    records.push(mapCase(row))
  }
  return records
}

export function mapAudit(row: AuditRow): SealAuditLog {
  return {
    id: row.id,
    caseId: row.case_id,
    actorAuthUserId: row.actor_auth_user_id,
    actorUsername: row.actor_username,
    actorDisplayName: row.actor_display_name,
    action: row.action,
    detail: jsonObject(row.detail_json),
    createdAt: row.created_at,
  }
}

export function mapProfile(row: Omit<SealProfile, 'role' | 'status'> & { role: string; status: string }): SealProfile {
  return {
    ...row,
    role: roleFromDatabase(row.role),
    status: row.status === 'inactive' ? 'inactive' : 'active',
  }
}

export function indexCase(db: DatabaseSync, record: SealCaseRecord) {
  const assetNames = record.layers
    .map((layer) => layer.assetName ?? '')
    .filter(Boolean)
    .join(' ')
  db.prepare('delete from seal_cases_fts where case_id = ?').run(record.id)
  db.prepare(
    `insert into seal_cases_fts(case_id, title, seal_reason, operator, source_file_name, asset_names, content)
     values(?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    record.id,
    record.title,
    record.sealReason,
    `${record.operatorUsername} ${record.operatorDisplayName}`,
    record.sourceFileName,
    assetNames,
    '',
  )
}


