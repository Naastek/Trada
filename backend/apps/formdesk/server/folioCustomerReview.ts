import type { Router } from 'express'
import { callFolioConsumer, fetchFolioConsumerCatalog, type FolioConsumerRouteOptions } from './folioConsumerRoutes.js'
import type { Repository } from './repository.js'
import { HttpError } from './httpError.js'

export function registerFolioCustomerReview(router: Router, repository: Repository, options: FolioConsumerRouteOptions) {
  router.post('/folio-customer-reviews', async (request, response, next) => {
    try {
      const user = await options.authorize(request, 'customers', true)
      if (user.role !== 'admin') throw new HttpError(403, '请由管理员核对客户主体')
      const body = request.body as Record<string, unknown> | undefined
      if (!body || Array.isArray(body) || Object.keys(body).some(key => !['sourceRecordId', 'legacyGroupId', 'folioRecordId', 'recordVersion', 'expectedSource', 'confirmed'].includes(key)) || body.confirmed !== true) throw new HttpError(400, '请确认该客户记录对应所选公司')
      for (const key of ['sourceRecordId', 'legacyGroupId', 'folioRecordId']) if (typeof body[key] !== 'string' || !body[key].trim() || body[key].length > 200) throw new HttpError(400, '请选择需要核对的客户和公司')
      const sourceId = body.sourceRecordId as string
      const groupId = body.legacyGroupId as string
      const targetId = body.folioRecordId as string
      const source = repository.getFolioSourceRecord('customers', sourceId)
      if (!source) throw new HttpError(404, '客户记录不存在')
      const expected = body.expectedSource
      if (!expected || typeof expected !== 'object' || Array.isArray(expected) || Object.keys(expected).sort().join(',') !== 'name,shortName' || Object.values(expected).some(value => typeof value !== 'string')) throw new HttpError(400, '请刷新后重新核对客户资料')
      const data = await fetchFolioConsumerCatalog(options)
      const metadata = repository.getFolioBindingMetadata('customers', sourceId)
      const ownMappings = data.mappings.filter(item => item.sourceSystem === 'formdesk' && item.sourceTable === 'customers' && item.sourceRecordId === sourceId)
      const retry = metadata?.legacyGroupId === groupId && metadata.folioRecordId === targetId
      if (ownMappings.length !== 1 || !(ownMappings[0].recordId === groupId || retry && ownMappings[0].recordId === targetId)) throw new HttpError(409, '原集团关联已变化，请刷新后重新核对')
      if (!data.records.some(record => record.id === groupId && record.kind === 'groups')) throw new HttpError(409, '原集团资料不存在，请先核对资料来源')
      const target = data.records.find(record => record.id === targetId)
      if (!target || target.kind !== 'entities' || target.availability !== 'available' || ['停用', '归档'].includes(String(target.fields['资料状态'])) || !Array.isArray(target.fields['主体用途']) || !target.fields['主体用途'].includes('往来主体') || !Array.isArray(target.fields['往来角色']) || !target.fields['往来角色'].includes('客户')) throw new HttpError(409, '请选择使用中的客户公司主体')
      if (!Number.isSafeInteger(body.recordVersion) || body.recordVersion !== target.version) throw new HttpError(409, '公司资料已变化，请刷新后重新核对')
      if (data.mappings.some(item => item.sourceSystem === 'formdesk' && item.sourceTable === 'customers' && item.recordId === targetId && item.sourceRecordId !== sourceId)) throw new HttpError(409, '所选公司已关联其他客户，请先核对')
      const fields = { name: target.fields['全名'], shortName: target.fields['简称'] ?? '' }
      if (typeof fields.name !== 'string' || !fields.name.trim() || typeof fields.shortName !== 'string') throw new HttpError(409, '公司名称资料不完整')
      const values = { name: fields.name.trim(), shortName: fields.shortName.trim() }
      repository.provisionExistingFolioRecord('customers', sourceId, targetId, values, expected as Record<string, unknown>, { name: targetId, shortName: targetId }, user, groupId)
      const receipt = await callFolioConsumer(options, 'customer-reviews', { sourceRecordId: sourceId, legacyGroupId: groupId, folioRecordId: targetId, recordVersion: target.version, actorAuthUserId: (request as typeof request & { platformAccess?: { accountId: string } }).platformAccess?.accountId ?? `formdesk:${user.id}`, fields: values }) as Record<string, unknown>
      if (receipt?.registered !== true || receipt.sourceRecordId !== sourceId || receipt.folioRecordId !== targetId || receipt.legacyGroupId !== groupId) throw new HttpError(503, '无法确认核对结果，请保留选择并重试')
      repository.activateFolioRecord('customers', sourceId, user, values)
      response.json({ record: repository.getFolioSourceRecord('customers', sourceId) })
    } catch (error) { next(error) }
  })
}
