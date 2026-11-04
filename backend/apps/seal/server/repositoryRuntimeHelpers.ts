import { randomUUID } from 'node:crypto'
import type { SealAssetVersion,SealCaseInput,SealCaseRecord } from '../shared/types.js'
import { HttpError } from './httpError.js'
import { type SealPermissionKey } from './permissions.js'
import type { AssetImageCropInput,SealActor } from './repository.js'
import { WORKING_PAPER_VERSION } from './workingPaper.js'


export function nowIso(): string {
  return new Date().toISOString()
}

export function createId(prefix: string): string {
  return `${prefix}-${randomUUID()}`
}

export function safeFileName(value: string): string {
  const normalized = value.trim().replace(/[\\/:*?"<>|]+/g, '_')

  return normalized || 'file'
}

export function normalizeAssetDefaultRotation(value: unknown, fallback = 0) {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value < -180 || value > 180) {
    throw new HttpError(400, '默认旋转角度必须在 -180 到 180 度之间')
  }

  return Math.round(value * 10) / 10
}

export function normalizeAssetImageCrop(value: AssetImageCropInput) {
  const entries = [value.xRatio, value.yRatio, value.widthRatio, value.heightRatio]
  if (entries.some((entry) => typeof entry !== 'number' || !Number.isFinite(entry))) {
    throw new HttpError(400, '裁剪范围无效')
  }
  if (value.xRatio < 0 || value.yRatio < 0 || value.widthRatio <= 0 || value.heightRatio <= 0) {
    throw new HttpError(400, '裁剪范围无效')
  }
  if (value.xRatio + value.widthRatio > 1.000001 || value.yRatio + value.heightRatio > 1.000001) {
    throw new HttpError(400, '裁剪范围超出图片边界')
  }

  return value
}

export function assertDraft(record: SealCaseRecord) {
  if (record.status === 'archived' || record.status === 'closed') {
    throw new HttpError(409, record.status === 'closed' ? '已关闭的任务不能修改' : '正式归档后不能修改')
  }
}

export function assertWorkingPaperPrepared(record: SealCaseRecord) {
  if (record.summaryJson.workingPaperVersion !== WORKING_PAPER_VERSION) {
    throw new HttpError(409, '请重新打开工作台，完成 A4 工作文档准备后再继续')
  }
}

export function assertManualCase(record: SealCaseRecord) {
  if (record.source === 'feishu') {
    throw new HttpError(409, '飞书审批导入的用印任务不能修改申请信息或附件')
  }
}

export function normalizeCaseInput(input: SealCaseInput) {
  const title = input.title?.trim()
  const sealReason = input.sealReason?.trim()

  if (!title) {
    throw new HttpError(400, '用印标题不能为空')
  }

  if (!sealReason) {
    throw new HttpError(400, '用印事由不能为空')
  }

  return { title, sealReason, oaExternalRef: input.oaExternalRef?.trim() ?? '' }
}

export function assertCanMaintainAsset(asset: SealAssetVersion, actor: SealActor, can: (key: SealPermissionKey) => boolean) {
  if (asset.kind === 'stamp' && !can('asset.stamp.manage')) {
    throw new HttpError(403, '仅管理员可维护公共印章')
  }
  if (asset.kind === 'signature' && !can('asset.signature.manage')) {
    throw new HttpError(403, 'Seal 权限不足：个人签名维护')
  }
  if (asset.kind === 'signature' && asset.ownerAuthUserId !== actor.authUserId) {
    throw new HttpError(403, '无权维护其他用户的签名')
  }
}

export function assertCanMaintainAssetFolder(can: (key: SealPermissionKey) => boolean) {
  if (!can('asset.folder.manage')) {
    throw new HttpError(403, '仅管理员可维护印章文件夹')
  }
}

export function normalizeAssetFolderName(value: unknown) {
  const name = typeof value === 'string' ? value.trim() : ''
  if (!name) {
    throw new HttpError(400, '文件夹名称不能为空')
  }

  return name.slice(0, 80)
}
