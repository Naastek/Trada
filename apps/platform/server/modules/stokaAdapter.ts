import type { ModuleAdapterResult, StokaModuleAdapter, StokaModuleProfile } from './moduleAdapter.js'

interface CreateStokaAdapterOptions {
  baseUrl: string
  internalToken: string
  fetch?: typeof globalThis.fetch
}

async function requestProfile(
  options: CreateStokaAdapterOptions,
  path: string,
  init: RequestInit = {},
): Promise<ModuleAdapterResult<StokaModuleProfile>> {
  try {
    const baseUrl = options.baseUrl.endsWith('/') ? options.baseUrl : `${options.baseUrl}/`
    const response = await (options.fetch ?? fetch)(new URL(path, baseUrl), {
      ...init,
      headers: {
        'X-Trada-Internal-Token': options.internalToken,
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...init.headers,
      },
    })

    if (!response.ok) {
      let message = 'Stoka adapter request failed'

      try {
        const body = (await response.json()) as { message?: string }
        message = body.message ?? message
      } catch {
        // Keep normalized fallback.
      }

      return { available: false, status: response.status, message }
    }

    const body = (await response.json()) as { profile?: StokaModuleProfile }

    if (!body.profile) {
      return { available: false, status: 502, message: 'Stoka adapter response is invalid' }
    }

    return { available: true, profile: body.profile }
  } catch (error) {
    return {
      available: false,
      status: 503,
      message: error instanceof Error ? error.message : 'Stoka adapter unavailable',
    }
  }
}

export function createStokaAdapter(options: CreateStokaAdapterOptions): StokaModuleAdapter {
  return {
    moduleKey: 'stoka',
    getProfile(authUserId) {
      return requestProfile(options, `/internal/platform/users/${encodeURIComponent(authUserId)}/profile`)
    },
    updateRole(authUserId, input) {
      return requestProfile(options, `/internal/platform/users/${encodeURIComponent(authUserId)}/role`, {
        method: 'PUT',
        body: JSON.stringify(input),
      })
    },
    updateModulePermissions(authUserId, input) {
      return requestProfile(options, `/internal/platform/users/${encodeURIComponent(authUserId)}/module-permissions`, {
        method: 'PUT',
        body: JSON.stringify(input),
      })
    },
  }
}
