import { isDeepStrictEqual } from 'node:util'
import { catalogFor, type AttachmentValue } from './catalog.js'
import { externalLinks, textCell } from './feishuCodec.js'
import { FEISHU_AUTO_NUMBER_PREFIXES, LEGACY_AUTO_NUMBER_PREFIXES, FeishuError, FOLIO_KINDS, matchesAutoNumber, type AutoNumberKind, type FeishuKind, type ExternalField, type ExternalRecord, type createFeishuClient, type FeishuBackupConfig } from './feishuClient.js'
import { locationCode } from './primaryStore.js'
import type { Repository } from './repository.js'
import type { ProjectionFailure, ProjectionStatus, ProjectionSummary } from './projectionService.js'

const idField = 'Folio ID'
const codeField = 'Folio编号'
const locationCodeFields = ['地点编号', '仓库编号', codeField]
const versionField = 'Folio版本'
const availabilityField = 'Folio状态'
const lifecycleField = '资料状态'
type Projection = { run(): Promise<ProjectionSummary>; status(): ProjectionStatus }
const scalar = (value: unknown) => value === undefined || value === null ? null : textCell(value)

/** Folio owns business fields. Configured automatic numbers are assigned by Feishu. */
export function createPrimaryService(repository: Repository, client: ReturnType<typeof createFeishuClient<FeishuBackupConfig>> | null, projection?: Projection, automatic?: { run(): Promise<{ errors: number; error: string; failures?: ProjectionFailure[] }> }) {
  const store = repository.primary
  if (!store || repository.readModel) throw new Error('Folio 正式资料服务要求独立的正式资料库')
  if (client && !client.config.tables.skus && !repository.unifiedProducts) throw new Error('退役飞书旧规格表需要已完成产品合并的正式资料库')
  // Products have no parent links, and unified product receipts gate production readiness.
  const deliveryKinds: readonly FeishuKind[] = ['products', ...FOLIO_KINDS.filter(kind =>
    kind !== 'products' && (!repository.unifiedProducts || kind !== 'skus'))]
  let inFlight: Promise<unknown> | null = null
  function status() {
    const deliveries = store!.jobs().filter(job => !repository.unifiedProducts || job.kind !== 'skus')
    return { configured: Boolean(client), running: Boolean(inFlight), conflicts: [], counts: {},
      primary: { deliveries, backupConfigured: Boolean(client) },
      ...(projection ? { projection: projection.status() } : {}),
    }
  }
  async function project() {
    const jobs = status().primary.deliveries.filter(job => job.target === 'projection' && (automatic || job.state !== 'succeeded'))
    if (!jobs.length) return { status: 'succeeded', errors: 0, conflicts: 0 }
    try {
      const intake = await automatic?.run()
      const result = await projection?.run()
      const failures = [...(result?.failures ?? []), ...(intake?.failures ?? [])]
      for (const job of jobs) {
        const failed = failures.find(entry => entry.recordId === job.recordId || !entry.recordId)
        const error = failed?.error ?? (
          !result || result.status === 'unconfigured' ? '应用同步尚未配置' :
          result.status === 'failed' && !result.failures || intake?.errors && !intake.failures ? '应用同步未完成，请重试' : null
        )
        store!.finish(job.recordId, 'projection', job.version, error ? 'failed' : 'succeeded', error)
      }
      return intake?.errors ? { ...result, status: 'failed', errors: (result?.errors ?? 0) + intake.errors, conflicts: result?.conflicts ?? 0 } : result ?? { status: 'unconfigured', errors: 0, conflicts: 0 }
    } catch { for (const job of jobs) store!.finish(job.recordId, 'projection', job.version, 'failed', '应用同步失败，请重试'); return { status: 'failed', errors: 1, conflicts: 0 } }
  }
  function assertSchema(kind: FeishuKind, fields: ExternalField[]) {
    const required: Array<{ name: string; type: number }> = []
    const definitions = catalogFor(kind, repository.unifiedProducts).fields
    const types: Record<string, number[]> = { text: [1], number: [2], select: [3], multiSelect: [4], link: [18, 21], attachment: [17], date: [5] }
    const byName = new Map(fields.map(field => [field.field_name, field.type]))
    const supportsCodeIdentity = kind === 'groups' || kind === 'entities' || kind === 'products'
    const statusOptions = fields.find(field => field.field_name === lifecycleField)?.property?.options
    const unifiedStatus = kind === 'locations' || (supportsCodeIdentity && ['使用中', '停用'].every(name =>
      statusOptions?.some(option => option.name === name)))
    const writesAvailability = kind !== 'locations' && (!unifiedStatus || byName.has(availabilityField))
    if (writesAvailability) required.push({ name: availabilityField, type: 1 })
    const writesId = kind !== 'locations' && (!supportsCodeIdentity || byName.has(idField))
    const writesVersion = kind !== 'locations' && (!supportsCodeIdentity || byName.has(versionField))
    if (writesId) required.push({ name: idField, type: 1 })
    if (writesVersion) required.push({ name: versionField, type: 2 })
    const existingLocationCodeFields = locationCodeFields.filter(name => byName.has(name))
    const codeColumns = kind === 'locations' && existingLocationCodeFields.length ? existingLocationCodeFields : [codeField]
    const autoKind: AutoNumberKind | null = kind !== 'skus' && store!.usesAutoNumber(kind) ? kind : null
    const autoConfig = autoKind ? client?.config.tables[autoKind].autoNumber : undefined
    const autoColumn = autoConfig && fields.find(field => field.field_id === autoConfig.fieldId && field.type === 1005)?.field_name
    if (autoKind && (!autoConfig || !autoColumn)) throw new FeishuError('飞书原生自动编号字段与备份配置不一致')
    const automaticNumber = autoKind && autoColumn && autoConfig ? { kind: autoKind, column: autoColumn, approvedChanges: autoConfig.approvedChanges } : null
    if (!automaticNumber) required.push(...codeColumns.map(name => ({ name, type: 1 })))
    const formulas = new Map<string, string>()
    const aliases = new Map<string, string>()
    const omitted = new Set<string>()
    if (kind === 'entities' && !byName.has('全名') && byName.get('主体全名') === 1) aliases.set('全名', '主体全名')
    if (kind === 'locations') {
      if (!byName.has('所在地区')) omitted.add('所在地区')
      if (byName.has('地点名称')) aliases.set('仓库名称', '地点名称')
    }
    if (kind === 'products' && repository.unifiedProducts) {
      if (byName.get('净含量单位') === 3) aliases.set('计量单位', '净含量单位')
      if (byName.get('原规格描述') === 20) formulas.set('规格名称', '原规格描述')
      if (byName.get('规格名称') === 20 && !formulas.has('规格名称')) formulas.set('规格名称', '规格名称')
      if (!byName.has('每包装净重') && !byName.has('净重单位') && aliases.has('计量单位')) {
        omitted.add('每包装净重')
        omitted.add('净重单位')
      }
      if (byName.get('产品全名') === 20) formulas.set('产品全名', '产品全名')
      else if (!byName.has('产品全名') && byName.get('关联名称') === 20) formulas.set('产品全名', '关联名称')
    }
    if (required.some(item => byName.get(item.name) !== item.type) || definitions.some(item => !formulas.has(item.name) && !omitted.has(item.name) && !types[item.type].includes(byName.get(aliases.get(item.name) ?? item.name) ?? -1))) throw new FeishuError('飞书备份表结构不完整，请核对备份字段配置')
    return { formulas, aliases, omitted, codeColumns, writesId, writesVersion, unifiedStatus, writesAvailability, automaticNumber }
  }
  async function backup() {
    const jobs = status().primary.deliveries.filter(job => job.target === 'backup')
    if (!jobs.length) return
    try {
      if (!client) throw new FeishuError('飞书备份尚未完整配置')
      // Validate every destination before the first external mutation.
      const snapshots = new Map<FeishuKind, ExternalRecord[]>()
      const schemas = new Map<FeishuKind, ReturnType<typeof assertSchema>>()
      const warehouseIdentity = (value: unknown) => {
        const code = scalar(value)
        return typeof code === 'string' ? locationCode(code) : code
      }
      for (const kind of deliveryKinds) {
        const schema = assertSchema(kind, await client.listFields(kind))
        schemas.set(kind, schema)
        const rows = await client.listRecords(kind)
        if (rows.some(row => !row.record_id || !row.fields) || new Set(rows.map(row => row.record_id)).size !== rows.length) throw new FeishuError('飞书备份分页不完整')
        const identityColumn = schema.automaticNumber?.column ?? (schema.writesId ? idField : schema.codeColumns[0])
        const identities = rows.flatMap(row => { const id = kind === 'locations' ? warehouseIdentity(row.fields[identityColumn]) : scalar(row.fields[identityColumn]); return id ? [id] : [] })
        if (new Set(identities).size !== identities.length) throw new FeishuError('飞书存在重复的 Folio 备份身份，请核对')
        snapshots.set(kind, rows)
      }
      for (const kind of deliveryKinds) for (const job of jobs.filter(item => item.kind === kind)) {
        try {
          const record = repository.getSyncRecord(kind, job.recordId)
          const snapshotVersion = record.version
          const receipt = store!.receipt(record.id, record.externalId)
          const rows = snapshots.get(kind)!
          const { formulas, aliases, omitted, codeColumns, writesId, writesVersion, unifiedStatus, writesAvailability, automaticNumber } = schemas.get(kind)!
          const warehouse = kind === 'locations'
          const codeIdentity = warehouse ? warehouseIdentity : scalar
          if (!automaticNumber && !writesId && !record.code) throw new FeishuError('资料缺少正式编号')
          const marked = automaticNumber ? undefined : rows.find(row => writesId
            ? scalar(row.fields[idField]) === record.id
            : codeIdentity(row.fields[codeColumns[0]]) === record.code)
          let bound = rows.find(row => row.record_id === receipt.externalId)
          if (!bound && receipt.externalId && (!writesId || !marked)) {
            bound = await client.getRecordIfExists(kind, receipt.externalId) ?? undefined
            if (!bound && !marked && !automaticNumber) store!.remoteDeleted(record.id)
          }
          if (!writesId && bound && marked && bound.record_id !== marked.record_id) {
            throw new FeishuError('正式编号与飞书备份收据指向不同记录')
          }
          const prior = marked ?? bound
          const prefix = automaticNumber && FEISHU_AUTO_NUMBER_PREFIXES[automaticNumber.kind]
          const legacyPrefix = automaticNumber && LEGACY_AUTO_NUMBER_PREFIXES[automaticNumber.kind]
          const legacyCode = record.code && legacyPrefix && matchesAutoNumber(legacyPrefix, record.code) ? record.code : null
          const readAutoNumber = (row: ExternalRecord, column: string, prefix: string, expected: string | null) => {
            const code = scalar(row.fields[column])
            if (typeof code !== 'string' || !matchesAutoNumber(prefix, code) || (expected && code !== expected)) {
              throw new FeishuError('飞书自动编号与已核对的资料编号不一致')
            }
            return code
          }
          const expectedNumber = automaticNumber && legacyCode && legacyPrefix
            ? automaticNumber.approvedChanges[legacyCode] ?? `${prefix}${legacyCode.slice(legacyPrefix.length)}`
            : record.code
          if (automaticNumber && prefix) {
            if (prior) {
              readAutoNumber(prior, automaticNumber.column, prefix, expectedNumber)
              if (legacyCode && (automaticNumber.column === codeField || scalar(prior.fields[codeField]) !== legacyCode)) {
                throw new FeishuError('资料原编号与飞书原行不一致')
              }
            } else if (receipt.externalId || record.code) throw new FeishuError('已编号资料缺少原飞书记录')
          }
          if (prior && scalar(prior.fields[idField]) !== null && scalar(prior.fields[idField]) !== record.id) throw new FeishuError('备份记录已属于其他 Folio 资料')
          if ((!writesId || automaticNumber) && prior) {
            const codes = codeColumns.map(column => codeIdentity(prior.fields[column])).filter(Boolean)
            if (!automaticNumber && (!codes.length || codes.some(code => code !== record.code))) {
              throw new FeishuError('飞书资料编号与正式编号不一致')
            }
            const owner = store!.backupOwner(prior.record_id)
            if (owner && owner !== record.id) throw new FeishuError('飞书备份记录已绑定其他资料')
          }
          const currentReceipt = store!.receipt(record.id)
          const definitions = catalogFor(kind, repository.unifiedProducts).fields
          const values: Record<string, unknown> = record.fields
          const archived = values[lifecycleField] === '归档' || record.availability === 'archived'
          const encoded: Record<string, unknown> = {}
          if (writesAvailability) encoded[availabilityField] = archived ? 'archived' : 'available'
          if (writesId) encoded[idField] = record.id
          if (writesVersion) encoded[versionField] = snapshotVersion
          if (warehouse && omitted.has('所在地区') && values['所在地区']) throw new FeishuError('飞书仓库表缺少所在地区字段')
          if (!automaticNumber) for (const column of codeColumns) encoded[column] = record.code
          if (omitted.has('每包装净重') && values['每包装净重'] != null && !['g', 'kg', 'MT'].includes(String(values['计量单位']))) {
            throw new FeishuError('飞书备份缺少独立净重字段')
          }
          for (const field of definitions) {
            if (formulas.has(field.name) || omitted.has(field.name)) continue
            const column = aliases.get(field.name) ?? field.name
            const value = field.name === lifecycleField
              ? (unifiedStatus ? (archived ? '停用' : '使用中') : (archived ? '归档' : '正常'))
              : field.type === 'multiSelect' && values[field.name] == null ? [] : values[field.name]
            if (field.type === 'link') encoded[column] = (value as string[]).map(id => {
              const parentJob = store!.jobs().find(item => item.recordId === id && item.target === 'backup')
              const parentReceipt = store!.receipt(id)
              if (!parentReceipt.externalId || parentJob?.state !== 'succeeded' || parentReceipt.version !== parentJob.version) throw new FeishuError('关联资料备份未完成，请先重试关联资料')
              return parentReceipt.externalId
            })
            else if (field.type === 'attachment') {
              encoded[column] = []
              for (const file of value as AttachmentValue[]) {
                const local = store!.download(file.fileToken)
                let token = local.remoteToken
                if (!token) { token = (await client.uploadAttachment({ data: local.data, name: local.name, type: local.type })).fileToken; store!.bindFile(file.fileToken, token) }
                ;(encoded[column] as unknown[]).push({ file_token: token })
              }
            } else encoded[column] = value
          }
          if (!prior && currentReceipt.createAttempted) throw new FeishuError('飞书新增结果待核对，已暂停重复创建')
          if (!prior) store!.markCreate(record.id, true)
          let written: ExternalRecord
          try { written = prior ? await client.updateRecord(kind, prior.record_id, encoded) : await client.createRecord(kind, encoded, currentReceipt.operationId) }
          catch (error) { if (!prior && error instanceof FeishuError && !error.uncertain) store!.markCreate(record.id, false); throw error }
          if ((!writesId || automaticNumber) && prior && written.record_id !== prior.record_id) throw new FeishuError('飞书写回记录与目标不一致')
          if (automaticNumber) {
            const owner = store!.backupOwner(written.record_id)
            if (owner && owner !== record.id) throw new FeishuError('飞书备份记录已绑定其他资料')
          }
          // Persist a known identity before readback; an unknown create stays paused for reconciliation.
          store!.bind(record.id, written.record_id, 0)
          const readback = await client.getRecord(kind, written.record_id)
          if ((writesId && scalar(readback.fields[idField]) !== record.id)
            || (writesVersion && Number(readback.fields[versionField]) !== snapshotVersion)
            || (writesAvailability && scalar(readback.fields[availabilityField]) !== encoded[availabilityField])
            || (!automaticNumber && codeColumns.some(column => scalar(readback.fields[column]) !== record.code))) throw new FeishuError('飞书备份结果未通过核对')
          const issued = automaticNumber && prefix ? readAutoNumber(readback, automaticNumber.column, prefix, expectedNumber) : null
          for (const field of definitions) {
            if (omitted.has(field.name)) continue
            const column = aliases.get(field.name) ?? field.name
            const formula = formulas.get(field.name)
            if (formula) {
              const remote = readback.fields[formula]
              // Bitable may wrap formula text in a typed result.
              const result = remote && typeof remote === 'object' && !Array.isArray(remote) && 'value' in remote
                ? remote.value : remote
              if (scalar(result) !== values[field.name]) throw new FeishuError('飞书备份公式结果未通过核对')
              continue
            }
            const remote = readback.fields[column]
            const expected = encoded[column]
            const actual = field.type === 'link' ? externalLinks(remote) : field.type === 'attachment' ? (remote as Array<{ file_token: string }> ?? []).map(file => file.file_token).sort() : field.type === 'multiSelect' ? [...(remote as string[] ?? [])].sort() : field.type === 'number' ? remote == null ? null : Number(remote) : scalar(remote)
            const wanted = field.type === 'link' ? [...expected as string[]].sort() : field.type === 'attachment' ? (expected as Array<{ file_token: string }>).map(file => file.file_token).sort() : field.type === 'multiSelect' ? [...expected as string[]].sort() : expected
            if (!isDeepStrictEqual(actual, wanted)) throw new FeishuError('飞书备份字段未通过核对')
          }
          if (automaticNumber && issued && issued !== record.code) store!.adoptAutoNumber(automaticNumber.kind, record.id, written.record_id, record.code, issued)
          store!.bind(record.id, written.record_id, snapshotVersion)
          store!.finish(record.id, 'backup', snapshotVersion, 'succeeded')
        } catch (error) { store!.finish(job.recordId, 'backup', job.version, 'failed', error instanceof FeishuError && error.message === '飞书新增结果待核对，已暂停重复创建' ? error.message : '飞书备份未完成，请核对配置并重试') }
      }
    } catch (error) {
      const message = error instanceof FeishuError ? error.message : '飞书备份失败，请重试'
      for (const job of jobs) store!.finish(job.recordId, 'backup', job.version, 'failed', message)
    }
  }
  return {
    status,
    project,
    run() {
      if (!inFlight) inFlight = (async () => { await project(); await backup(); return status() })().finally(() => { inFlight = null })
      return inFlight.then(() => status())
    },
    uploadAttachment: async (input: Parameters<typeof store.upload>[0]) => store.upload(input),
    downloadAttachment: async (token: string) => store.download(token),
    async stop() { await inFlight },
  }
}
