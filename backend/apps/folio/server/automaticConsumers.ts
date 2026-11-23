import type { FolioRecord, Repository } from './repository.js'
import type { BaselineInput, ProjectionConfig, ProjectionFailure } from './projectionService.js'

type Candidate = { resource: string; record: FolioRecord }
export type AutomaticConsumerAdapter = { candidates(records: FolioRecord[], unifiedProducts?: boolean): Candidate[]; sourceTable(resource: string): string }
const available = (record: FolioRecord) => record.availability === 'available' && record.fields['资料状态'] !== '归档'

const formdesk: AutomaticConsumerAdapter = {
  sourceTable: resource => resource === 'serviceCompanies' ? 'service_companies' : resource === 'upstreamCompanies' ? 'upstream_companies' : resource,
  candidates(records, unifiedProducts) {
    const result: Candidate[] = []
    for (const record of records.filter(available)) {
      if (record.kind === 'entities') {
        const uses = record.fields['主体用途'] as string[], roles = record.fields['往来角色'] as string[]
        if (uses?.includes('往来主体') && roles?.includes('客户')) result.push({ resource: 'customers', record })
        if (uses?.includes('往来主体') && roles?.includes('供应商')) result.push({ resource: 'upstreamCompanies', record })
        if (uses?.includes('我方主体')) result.push({ resource: 'serviceCompanies', record })
      } else if (record.kind === 'locations') result.push({ resource: 'warehouses', record })
      else if (record.kind === 'products' && (unifiedProducts || !records.some(row => row.kind === 'skus' && (row.fields['所属产品'] as string[])?.includes(record.id)))) result.push({ resource: 'products', record })
      else if (record.kind === 'skus') {
        const parents = record.fields['所属产品'] as string[]
        if (parents?.length === 1 && records.some(row => row.id === parents[0] && row.kind === 'products' && available(row))) result.push({ resource: 'products', record })
      }
    }
    return result
  },
}

const skuCandidates = (records: FolioRecord[]) => records.filter(record => available(record) && record.kind === 'skus' && (record.fields['所属产品'] as string[])?.length === 1 && records.some(parent => parent.id === (record.fields['所属产品'] as string[])[0] && parent.kind === 'products' && available(parent)))
const productCandidates = (records: FolioRecord[], unifiedProducts?: boolean) => unifiedProducts ? records.filter(record => available(record) && record.kind === 'products') : skuCandidates(records)
const stoka: AutomaticConsumerAdapter = {
  sourceTable: resource => resource,
  candidates: (records, unifiedProducts) => [
    ...records.filter(record => available(record) && record.kind === 'groups' && (record.fields['往来角色'] as string[])?.includes('客户')).map(record => ({ resource: 'customers', record })),
    ...productCandidates(records, unifiedProducts).map(record => ({ resource: 'products', record })),
    ...records.filter(record => available(record) && record.kind === 'locations').map(record => ({ resource: 'warehouses', record })),
  ],
}
const richer: AutomaticConsumerAdapter = {
  sourceTable: resource => resource,
  candidates: (records, unifiedProducts) => [
    ...records.filter(record => available(record) && record.kind === 'groups' && (record.fields['往来角色'] as string[])?.includes('客户')).map(record => ({ resource: 'customer_groups', record })),
    ...records.filter(record => available(record) && record.kind === 'entities' && (record.fields['主体用途'] as string[])?.includes('我方主体')).map(record => ({ resource: 'own_entities', record })),
    ...records.filter(record => available(record) && record.kind === 'entities' && (record.fields['主体用途'] as string[])?.includes('往来主体')).map(record => ({ resource: 'parties', record })),
    ...productCandidates(records, unifiedProducts).map(record => ({ resource: 'products', record })),
  ],
}

// App adapters define domain eligibility; delivery, retry and receipt verification stay central.
const adapters: Partial<Record<keyof ProjectionConfig, AutomaticConsumerAdapter>> = { formdesk, stoka, richer }
export function createAutomaticConsumers(repository: Repository, config: ProjectionConfig | null, getBaseline: (app: keyof ProjectionConfig, table: string, sourceId: string) => BaselineInput, fetcher: typeof fetch = fetch) {
  return {
    async run() {
      let errors = 0
      const failures: string[] = []
      const recordFailures: ProjectionFailure[] = []
      const records = repository.listRecords()
      const targets = new Set((Object.keys(config ?? {}).length ? Object.keys(config!) : ['formdesk']) as Array<keyof ProjectionConfig>)
      for (const app of targets) {
        const adapter = adapters[app], target = config?.[app]
        if (!adapter || !target) { errors++; failures.push(`${app} 自动接入${!target ? '尚未配置' : '尚未支持'}`); recordFailures.push({ app, error: failures.at(-1)! }); continue }
        let inventoryLocations: Set<string> | undefined
        if (app === 'stoka') {
          try {
            const response = await fetcher(`${target.baseUrl}/internal/folio/inventory-locations`, { headers: { 'x-folio-service-token': target.token }, signal: AbortSignal.timeout(15000), redirect: 'error' })
            if (!response.ok) throw new Error('库存仓范围读取失败')
            const payload = await response.json() as { recordIds?: unknown }
            if (!Array.isArray(payload.recordIds) || payload.recordIds.some(id => typeof id !== 'string')) throw new Error('库存仓范围无效')
            inventoryLocations = new Set(payload.recordIds)
          } catch { errors++; failures.push('stoka 库存仓范围读取失败'); inventoryLocations = new Set()
            for (const candidate of adapter.candidates(records, repository.unifiedProducts)) {
              if (candidate.resource === 'warehouses') recordFailures.push({ app, recordId: candidate.record.id, error: '库存仓范围读取失败' })
            } }
        }
        for (const { resource, record } of adapter.candidates(records, repository.unifiedProducts).filter(candidate => app !== 'stoka' || candidate.resource !== 'warehouses' || inventoryLocations?.has(candidate.record.id))) {
          try {
            const response = await fetcher(`${target.baseUrl}/internal/folio/ensure/${encodeURIComponent(resource)}`, {
              method: 'POST', headers: { 'x-folio-service-token': target.token, 'content-type': 'application/json' },
              body: JSON.stringify({ folioRecordId: record.id, recordVersion: record.version }), signal: AbortSignal.timeout(15000), redirect: 'error',
            })
            if (!response.ok) throw new Error('接入失败')
            const receipt = await response.json() as Record<string, unknown>
            const table = adapter.sourceTable(resource)
            if (receipt.app !== app || receipt.sourceTable !== table || receipt.resource !== resource || receipt.folioRecordId !== record.id || receipt.recordVersion !== record.version || receipt.state !== 'active' || typeof receipt.sourceRecordId !== 'string') throw new Error('接入回执无效')
            const mapping = repository.listSourceMappings().find(row => row.sourceSystem === app && row.sourceTable === table && row.sourceRecordId === receipt.sourceRecordId && row.recordId === record.id)
            const baseline = getBaseline(app, table, receipt.sourceRecordId)
            if (!mapping || !Object.values(baseline.fieldBindings).some(binding => binding.recordId === record.id) && !(record.kind === 'skus' && Object.values(baseline.fieldBindings).some(binding => (record.fields['所属产品'] as string[])?.includes(binding.recordId)))) throw new Error('来源登记尚未完成')
            const readback = await fetcher(`${target.baseUrl}/internal/folio/projections/${table}/${encodeURIComponent(receipt.sourceRecordId)}`, { headers: { 'x-folio-service-token': target.token }, signal: AbortSignal.timeout(15000), redirect: 'error' })
            if (!readback.ok) throw new Error('接入读回失败')
            const source = await readback.json() as { app?: string; collection?: string; sourceId?: string; registeredBinding?: { status?: string; folioRecordId?: string; fieldRecords?: Record<string, string> } }
            const registration = source.registeredBinding
            if (source.app !== app || source.collection !== table || source.sourceId !== receipt.sourceRecordId || registration && (
              registration.status !== 'active' || registration.folioRecordId !== record.id ||
              Object.entries(baseline.fieldBindings).some(([field, binding]) => registration.fieldRecords?.[field] !== binding.recordId)
            )) throw new Error('来源身份未核对或尚未激活')
            if (repository.getRecord(record.kind, record.id).version !== record.version) throw new Error('接入期间资料已变化')
          } catch { errors++; failures.push(`${app} ${record.code ?? record.id} 自动接入未完成`); recordFailures.push({ app, recordId: record.id, error: '应用自动接入未完成' }) }
        }
      }
      return { errors, error: failures.slice(0, 3).join('；'), failures: recordFailures }
    },
  }
}
