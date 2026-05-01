import type { FormDeskModuleAdapter, FormDeskModuleProfile, ModuleAdapterResult } from './moduleAdapter.js'

interface CreateFormDeskAdapterOptions {
  baseUrl: string
  internalToken: string
  fetch?: typeof globalThis.fetch
}

async function requestProfile(
  options: CreateFormDeskAdapterOptions,
  path: string,
  init: RequestInit = {},
): Promise<ModuleAdapterResult<FormDeskModuleProfile>> {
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
      let message = 'FormDesk adapter request failed'

      try {
        const body = (await response.json()) as { message?: string }
        message = body.message ?? message
      } catch {
        // Keep normalized fallback.
      }

      return { available: false, status: response.status, message }
    }

    const body = (await response.json()) as { profile?: FormDeskModuleProfile }

    if (!body.profile) {
      return { available: false, status: 502, message: 'FormDesk adapter response is invalid' }
    }

    return { available: true, profile: body.profile }
  } catch (error) {
    return {
      available: false,
      status: 503,
      message: error instanceof Error ? error.message : 'FormDesk adapter unavailable',
    }
  }
}

export function createFormDeskAdapter(options: CreateFormDeskAdapterOptions): FormDeskModuleAdapter {
  return {
    moduleKey: 'formdesk',
    getProfile(authUserId) {
      return requestProfile(options, `/internal/platform/users/${encodeURIComponent(authUserId)}/profile`)
    },
    updateProfile(authUserId, input) {
      return requestProfile(options, `/internal/platform/users/${encodeURIComponent(authUserId)}/profile`, {
        method: 'PUT',
        body: JSON.stringify(input),
      })
    },
    updateCustomerPermissions(authUserId, input) {
      return requestProfile(options, `/internal/platform/users/${encodeURIComponent(authUserId)}/customer-permissions`, {
        method: 'PUT',
        body: JSON.stringify(input),
      })
    },
  }
}
