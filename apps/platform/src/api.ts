import type { ModuleGrant, ModuleKey } from '@trada/shared/moduleAccess'

export type AccountStatus = 'active' | 'disabled'

export interface PublicAccount {
  id: string
  username: string
  status: AccountStatus
  isPlatformAdmin: boolean
  createdAt: string
  updatedAt: string
}

export interface AccountWithGrants extends PublicAccount {
  grants: ModuleGrant[]
}

export type ModuleAdapterResult<TProfile> =
  | {
      available: true
      profile: TProfile
    }
  | {
      available: false
      status: number
      message: string
    }

export interface FormDeskModuleProfile {
  authUserId: string
  username: string
  customerIds?: string[]
}

export interface StokaModuleProfile {
  authUserId: string
  username: string
  displayName?: string
  role?: string
  status?: string
  modulePermissions?: {
    mode: 'role-only'
    role: string
  }
}

export interface ModulePermissionSummaries {
  formdesk: ModuleAdapterResult<FormDeskModuleProfile>
  stoka: ModuleAdapterResult<StokaModuleProfile>
}

interface ApiErrorBody {
  message?: string
}

const apiBasePath = (import.meta.env.VITE_API_BASE_PATH?.replace(/\/$/, '') || '/api')

function apiUrl(path: string): string {
  return path.startsWith('/api') ? `${apiBasePath}${path.slice('/api'.length)}` : path
}

async function requestJson<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(apiUrl(path), {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...options.headers,
    },
  })

  if (!response.ok) {
    let body: ApiErrorBody = {}

    try {
      body = (await response.json()) as ApiErrorBody
    } catch {
      body = {}
    }

    throw new Error(body.message ?? 'PassAuth request failed')
  }

  return (await response.json()) as T
}

export async function getCurrentAccount() {
  return requestJson<{ account: PublicAccount | null }>('/api/auth/me')
}

export async function login(username: string, password: string) {
  return requestJson<{ account: PublicAccount }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  })
}

export async function logout() {
  return requestJson<{ ok: true }>('/api/auth/logout', { method: 'POST' })
}

export async function listAccounts() {
  return requestJson<{ accounts: AccountWithGrants[] }>('/api/passauth/accounts')
}

export async function setAccountStatus(accountId: string, status: AccountStatus, confirmation: string) {
  return requestJson<{ account: PublicAccount }>(`/api/passauth/accounts/${accountId}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status, confirmation }),
  })
}

export async function resetAccountPassword(accountId: string, newPassword: string, confirmation: string) {
  return requestJson<{ ok: true }>(`/api/passauth/accounts/${accountId}/password-reset`, {
    method: 'POST',
    body: JSON.stringify({ newPassword, confirmation }),
  })
}

export async function setModuleGrant(accountId: string, moduleKey: ModuleKey, enabled: boolean, confirmation?: string) {
  return requestJson<{ grant: ModuleGrant }>(`/api/passauth/accounts/${accountId}/module-grants/${moduleKey}`, {
    method: 'PUT',
    body: JSON.stringify(confirmation ? { enabled, confirmation } : { enabled }),
  })
}

export async function getModulePermissionSummaries(accountId: string) {
  return requestJson<{ modules: ModulePermissionSummaries }>(`/api/passauth/accounts/${accountId}/module-permissions`)
}

export async function updateFormDeskCustomerPermissions(
  accountId: string,
  customerIds: string[],
  confirmation: string,
) {
  return requestJson<{ result: ModuleAdapterResult<FormDeskModuleProfile> }>(
    `/api/passauth/accounts/${accountId}/module-permissions/formdesk/customer-permissions`,
    {
      method: 'PUT',
      body: JSON.stringify({ customerIds, confirmation }),
    },
  )
}

export async function updateStokaRole(
  accountId: string,
  input: { role: string; displayName?: string; status?: string; confirmation: string },
) {
  return requestJson<{ result: ModuleAdapterResult<StokaModuleProfile> }>(
    `/api/passauth/accounts/${accountId}/module-permissions/stoka/role`,
    {
      method: 'PUT',
      body: JSON.stringify(input),
    },
  )
}
