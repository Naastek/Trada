import { createHash } from 'node:crypto'
import { createFeishuClient, FeishuError, FOLIO_KINDS, type FeishuConfig, type FeishuBackupConfig, type FeishuKind } from './feishuClient.js'

const API_ORIGIN = 'https://open.feishu.cn'
const AUTH_PATH = '/open-apis/auth/v3/tenant_access_token/internal'
type Destination = Pick<FeishuConfig, 'appToken' | 'tables'>

/** Business reads only. Tenant authentication is the sole permitted POST. */
export function createFeishuReadTransport(destination: Destination, fetcher: typeof fetch): typeof fetch {
  const prefixes = FOLIO_KINDS.map((kind) =>
    `/open-apis/bitable/v1/apps/${encodeURIComponent(destination.appToken)}/tables/${encodeURIComponent(destination.tables[kind].tableId)}`)
  return async (input, init = {}) => {
    // The SDK uses URL strings. Reject Request objects so inherited method/body
    // or redirects cannot bypass the policy checked here.
    if (typeof input !== 'string' && !(input instanceof URL)) throw new FeishuError('只读采集拒绝不支持的请求')
    const url = new URL(String(input))
    const method = (init.method ?? 'GET').toUpperCase()
    const originAllowed = url.origin === API_ORIGIN && !url.username && !url.password && !url.hash
    const authentication = url.pathname === AUTH_PATH && !url.search && method === 'POST'
    const sourceRead = method === 'GET' && init.body == null && prefixes.some((prefix) => {
      if (url.pathname === `${prefix}/fields` || url.pathname === `${prefix}/records`) {
        const keys = [...url.searchParams.keys()]
        return keys.every((key) => key === 'page_size' || key === 'page_token') &&
          new Set(keys).size === keys.length &&
          (!url.searchParams.has('page_size') || url.searchParams.get('page_size') === '500')
      }
      return url.pathname.startsWith(`${prefix}/records/`) && !url.search &&
        /^[A-Za-z0-9_-]+$/.test(url.pathname.slice(`${prefix}/records/`.length))
    })
    if (!originAllowed || (!authentication && !sourceRead)) throw new FeishuError('只读采集拒绝非读取请求')
    return fetcher(url.href, { ...init, redirect: 'error' })
  }
}

export function feishuSourceIdentity(config: Pick<FeishuBackupConfig, 'appToken' | 'tables' | 'retiredSkuTableId'>) {
  const tables = FOLIO_KINDS.map(kind => {
    // The installed fence binds to the original source fingerprint. The retired ID
    // remains an identity input only and cannot be reached by the backup client.
    const id = config.tables[kind]?.tableId ?? (kind === 'skus' ? config.retiredSkuTableId : undefined)
    if (!id) throw new FeishuError('飞书来源身份配置不完整')
    return [kind, id]
  })
  return createHash('sha256').update(JSON.stringify([config.appToken, ...tables])).digest('hex')
}

export function createFeishuReadClient(config: FeishuConfig, fetcher: typeof fetch = fetch) {
  // Snapshot caller-owned configuration: later mutation cannot redirect reads.
  const owned = structuredClone(config)
  for (const kind of FOLIO_KINDS) {
    Object.freeze(owned.tables[kind].fields)
    Object.freeze(owned.tables[kind])
  }
  Object.freeze(owned.tables)
  Object.freeze(owned)
  const client = createFeishuClient(owned, createFeishuReadTransport(owned, fetcher))
  // Do not spread the full client or expose its config (which contains secrets).
  return Object.freeze({
    sourceIdentity: feishuSourceIdentity(owned),
    tables: owned.tables,
    listFields: (kind: FeishuKind) => client.listFields(kind),
    listRecords: (kind: FeishuKind) => client.listRecords(kind),
    getRecord: (kind: FeishuKind, id: string) => client.getRecord(kind, id),
    getRecordIfExists: (kind: FeishuKind, id: string) => client.getRecordIfExists(kind, id),
  })
}
export type FeishuReadClient = ReturnType<typeof createFeishuReadClient>
