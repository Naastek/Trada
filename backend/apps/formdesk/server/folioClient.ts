import { localHttpOrigin, TRADA_LOCAL_PORTS } from '@trada/shared/runtimeTopology'

import { HttpError } from './httpError.js'
import type {
  FolioCatalog,
  FolioCategory,
  FolioCreateOwnEntityInput,
  FolioCreatePartyInput,
  FolioCreateProductInput,
  FolioCustomerGroup,
  FolioOwnEntity,
  FolioParty,
  FolioProduct,
} from './folioTypes.js'

export interface FolioClient {
  listCatalog(cookieHeader: string | undefined): Promise<FolioCatalog>
  createParty(cookieHeader: string | undefined, input: FolioCreatePartyInput): Promise<FolioParty>
  createOwnEntity(cookieHeader: string | undefined, input: FolioCreateOwnEntityInput): Promise<FolioOwnEntity>
  createProduct(cookieHeader: string | undefined, input: FolioCreateProductInput): Promise<FolioProduct>
  createCategory(cookieHeader: string | undefined, name: string): Promise<FolioCategory>
  createCustomerGroup(cookieHeader: string | undefined, name: string): Promise<FolioCustomerGroup>
}

export function defaultFolioApiBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.FOLIO_API_BASE_URL?.trim() || env.RICHER_API_BASE_URL?.trim()
  if (configured) {
    return configured.replace(/\/$/, '')
  }

  return `${localHttpOrigin(TRADA_LOCAL_PORTS.richer)}/api`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requiredArray<T>(value: unknown, label: string): T[] {
  if (!Array.isArray(value)) {
    throw new HttpError(502, `Folio 返回的 ${label} 格式无效`)
  }
  return value as T[]
}

function unwrap<T>(payload: unknown, field: string): T {
  if (!isRecord(payload) || payload[field] === undefined || payload[field] === null) {
    throw new HttpError(502, `Folio 返回的 ${field} 缺失`)
  }
  return payload[field] as T
}

export function createHttpFolioClient(options: {
  baseUrl: string
  fetchImpl?: typeof fetch
} ): FolioClient {
  const baseUrl = options.baseUrl.replace(/\/$/, '')
  const fetchImpl = options.fetchImpl ?? fetch

  async function requestJson<T>(path: string, cookieHeader: string | undefined, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers)
    if (init.body && !headers.has('content-type')) {
      headers.set('content-type', 'application/json')
    }
    if (cookieHeader) {
      headers.set('cookie', cookieHeader)
    }

    let response: Response
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        ...init,
        headers,
      })
    } catch {
      throw new HttpError(503, 'Folio 资料服务暂时不可用。')
    }

    if (!response.ok) {
      const body = await response.json().catch(() => null)
      const message = isRecord(body) && typeof body.message === 'string' && body.message.trim()
        ? body.message.trim()
        : response.status === 401
          ? '请先登录后再保存 Folio 资料。'
          : response.status === 403
            ? '没有 Folio 资料维护权限。'
            : 'Folio 资料请求失败。'
      throw new HttpError(response.status === 401 || response.status === 403 || response.status === 409 || response.status === 400
        ? response.status
        : 502, message)
    }

    if (response.status === 204) {
      return undefined as T
    }

    return response.json() as Promise<T>
  }

  return {
    async listCatalog(cookieHeader) {
      const [parties, ownEntities, products, categories, customerGroups] = await Promise.all([
        requestJson<unknown>('/parties', cookieHeader),
        requestJson<unknown>('/own-entities', cookieHeader),
        requestJson<unknown>('/products', cookieHeader),
        requestJson<unknown>('/categories', cookieHeader),
        requestJson<unknown>('/customer-groups', cookieHeader),
      ])

      return {
        parties: requiredArray<FolioParty>(unwrap(parties, 'parties'), 'parties'),
        ownEntities: requiredArray<FolioOwnEntity>(unwrap(ownEntities, 'ownEntities'), 'ownEntities'),
        products: requiredArray<FolioProduct>(unwrap(products, 'products'), 'products'),
        categories: requiredArray<FolioCategory>(unwrap(categories, 'categories'), 'categories'),
        customerGroups: requiredArray<FolioCustomerGroup>(unwrap(customerGroups, 'customerGroups'), 'customerGroups'),
      }
    },
    async createParty(cookieHeader, input) {
      const payload = await requestJson<unknown>('/parties', cookieHeader, {
        method: 'POST',
        body: JSON.stringify(input),
      })
      return unwrap<FolioParty>(payload, 'party')
    },
    async createOwnEntity(cookieHeader, input) {
      const payload = await requestJson<unknown>('/own-entities', cookieHeader, {
        method: 'POST',
        body: JSON.stringify(input),
      })
      return unwrap<FolioOwnEntity>(payload, 'ownEntity')
    },
    async createProduct(cookieHeader, input) {
      const payload = await requestJson<unknown>('/products', cookieHeader, {
        method: 'POST',
        body: JSON.stringify(input),
      })
      return unwrap<FolioProduct>(payload, 'product')
    },
    async createCategory(cookieHeader, name) {
      const payload = await requestJson<unknown>('/categories', cookieHeader, {
        method: 'POST',
        body: JSON.stringify({ name }),
      })
      return unwrap<FolioCategory>(payload, 'category')
    },
    async createCustomerGroup(cookieHeader, name) {
      const payload = await requestJson<unknown>('/customer-groups', cookieHeader, {
        method: 'POST',
        body: JSON.stringify({ name }),
      })
      return unwrap<FolioCustomerGroup>(payload, 'customerGroup')
    },
  }
}
