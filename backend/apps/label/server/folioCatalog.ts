import { HttpError } from './httpError.js'

export interface FolioEntity { id: string; version: number; code?: string | null; name: string; usage: string[]; roles?: string[]; supplierSubtypes?: string[] }
export interface FolioContact { id: string; version: number; name: string; phone: string; role?: string; entityId: string; entityVersion: number }
export interface FolioCatalog { entities: FolioEntity[]; contacts: FolioContact[] }
export interface FolioCatalogOptions { baseUrl?: string; token?: string; fetcher?: typeof fetch }

function object(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid catalog record')
  return input as Record<string, unknown>
}
function text(input: unknown, max = 200): string {
  if (typeof input !== 'string' || !input.trim() || input.length > max) throw new Error('invalid catalog text')
  return input
}
function version(input: unknown): number {
  if (!Number.isSafeInteger(input) || (input as number) < 1) throw new Error('invalid catalog version')
  return input as number
}
function parseCatalog(input: unknown): FolioCatalog {
  const data = object(input)
  if (!Array.isArray(data.entities) || !Array.isArray(data.contacts) || data.entities.length > 10_000 || data.contacts.length > 220_000) throw new Error('invalid catalog arrays')
  const entities: FolioEntity[] = data.entities.map((item) => {
    const entity = object(item)
    if (!Array.isArray(entity.usage) || entity.usage.length > 20) throw new Error('invalid entity usage')
    const roles = Array.isArray(entity.roles) ? entity.roles.slice(0, 20).map((value: unknown) => text(value, 100)) : undefined
    const supplierSubtypes = Array.isArray(entity.supplierSubtypes)
      ? entity.supplierSubtypes.slice(0, 40).map((value: unknown) => text(value, 100))
      : undefined
    return {
      id: text(entity.id, 100),
      version: version(entity.version),
      code: entity.code == null || typeof entity.code === 'string' && !entity.code.trim() ? null : text(entity.code, 100),
      name: text(entity.name),
      usage: entity.usage.map((value: unknown) => text(value, 100)),
      ...(roles ? { roles } : {}),
      ...(supplierSubtypes ? { supplierSubtypes } : {}),
    }
  })
  const entityVersions = new Map(entities.map((entity) => [entity.id, entity.version]))
  if (entityVersions.size !== entities.length) throw new Error('duplicate entity')
  const contacts: FolioContact[] = data.contacts.map((item) => {
    const contact = object(item)
    const entityId = text(contact.entityId, 100)
    const entityVersion = version(contact.entityVersion)
    if (entityVersions.get(entityId) !== entityVersion) throw new Error('unknown contact entity')
    return { id: text(contact.id, 100), version: version(contact.version), name: text(contact.name), phone: text(contact.phone, 100), ...(contact.role === undefined ? {} : { role: text(contact.role, 40) }), entityId, entityVersion }
  })
  if (new Set(contacts.map((contact) => contact.id)).size !== contacts.length) throw new Error('duplicate contact')
  return { entities, contacts }
}

export async function readFolioCatalog(options: FolioCatalogOptions): Promise<FolioCatalog> {
  if (!options.baseUrl || !options.token) throw new HttpError(503, 'Folio 资料尚未配置')
  let url: URL
  try {
    const base = new URL(options.baseUrl)
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) throw new Error('invalid base')
    url = new URL('/internal/label/catalog', base)
  } catch { throw new HttpError(503, 'Folio 资料地址无效') }
  let response: Response
  try {
    response = await (options.fetcher ?? fetch)(url, { headers: { 'x-folio-service-token': options.token }, signal: AbortSignal.timeout(5_000), redirect: 'error' })
  } catch { throw new HttpError(502, '暂时无法读取 Folio 资料') }
  if (!response.ok) throw new HttpError(502, '暂时无法读取 Folio 资料')
  try {
    return parseCatalog(await response.json())
  } catch { throw new HttpError(502, 'Folio 资料格式无效') }
}
