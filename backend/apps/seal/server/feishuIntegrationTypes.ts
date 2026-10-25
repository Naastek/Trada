import type { StoredFileInput } from './repository.js'
import type { FeishuApprovalOptionControl } from '../shared/types.js'

export interface FeishuConnectionConfig {
  id: string
  name: string
  appId: string
  appSecret: string
  verificationToken: string
  tenantKey?: string
  approvalCode: string
  oauthRedirectUrl: string
  enabled?: boolean
  fields: {
    company: string
    stampTypes: string
    reason: string
    attachments: string
    title?: string
  }
  companyOptions: Record<string, { companyName: string; folderId?: string }>
  stampOptions?: Record<string, { assetId: string; stampName?: string }>
  stampMappings?: Record<string, Record<string, { assetId: string; stampName?: string }>>
  ignoredStampOptionIds?: string[]
  ignoredStampOptionLabels?: Record<string, string>
}

export interface FeishuFormWidget {
  id?: string
  name?: string
  type?: string
  ext?: unknown
  value?: unknown
}

export interface FeishuApprovalInstance {
  approval_code?: string
  instance_code?: string
  user_id?: string
  open_id?: string
  status?: string
  start_time?: string | number
  form?: string | FeishuFormWidget[]
}

export interface FeishuApprovalDefinition {
  form?: unknown
}

export interface FeishuUserInfo {
  user_id?: string
  open_id?: string
  name?: string
  tenant_key?: string
}

export interface FeishuApiClient {
  subscribeApproval(connection: FeishuConnectionConfig): Promise<void>
  getApprovalDefinitionOptions(connection: FeishuConnectionConfig): Promise<FeishuApprovalOptionControl[]>
  getApprovalInstance(connection: FeishuConnectionConfig, instanceCode: string): Promise<FeishuApprovalInstance>
  exchangeOauthCode(connection: FeishuConnectionConfig, code: string): Promise<string>
  getUserInfo(userAccessToken: string): Promise<FeishuUserInfo>
  downloadAttachment(connection: FeishuConnectionConfig, value: unknown): Promise<StoredFileInput>
}
