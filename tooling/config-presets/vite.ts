import type { ProxyOptions } from 'vite'

interface ApiProxyBaseOptions {
  application: string
  apiProxyTarget: string
}

type TargetOwnership<Options extends ApiProxyBaseOptions> =
  Options['application'] extends 'platform'
    ? { passAuthApiProxyTarget?: never }
    : { passAuthApiProxyTarget: string }

export type TradaApiProxyOptions<Options extends ApiProxyBaseOptions = ApiProxyBaseOptions> =
  Options & TargetOwnership<Options>

const legacyAppApiPaths = {
  formdesk: '/formdesk/api',
  stoka: '/stoka/api',
  seal: '/seal/api',
} as const

function rewriteToApi(prefix: string) {
  return (path: string) => path.replace(prefix, '/api')
}

function apiProxy(target: string): ProxyOptions {
  return { target, changeOrigin: true }
}

/**
 * Creates only Trada's stable development API routes. App-specific build, test,
 * aliases and legacy-route exceptions remain owned by the application's Vite config.
 */
export function createTradaApiProxy<const Options extends ApiProxyBaseOptions>(
  options: TradaApiProxyOptions<Options>,
): Record<string, string | ProxyOptions> {
  const runtimeOptions = options as ApiProxyBaseOptions & { passAuthApiProxyTarget?: unknown }
  const { application, apiProxyTarget } = runtimeOptions

  if (application === 'platform') {
    if ('passAuthApiProxyTarget' in runtimeOptions) {
      throw new TypeError('platform proxy options must not include passAuthApiProxyTarget')
    }

    return {
      '/trada/passauth/api': {
        ...apiProxy(apiProxyTarget),
        rewrite: rewriteToApi('/trada/passauth/api'),
      },
      '/passauth/api': {
        ...apiProxy(apiProxyTarget),
        rewrite: rewriteToApi('/passauth/api'),
      },
      '/api': apiProxy(apiProxyTarget),
    }
  }

  const { passAuthApiProxyTarget } = runtimeOptions
  if (typeof passAuthApiProxyTarget !== 'string' || !passAuthApiProxyTarget.trim()) {
    throw new TypeError(`${application} proxy options require passAuthApiProxyTarget`)
  }

  const canonicalAppApiPath = `/trada/${application}/api`
  const proxy: Record<string, string | ProxyOptions> = {
    '/trada/passauth/api': {
      ...apiProxy(passAuthApiProxyTarget),
      rewrite: rewriteToApi('/trada/passauth/api'),
    },
    [canonicalAppApiPath]: {
      ...apiProxy(apiProxyTarget),
      rewrite: rewriteToApi(canonicalAppApiPath),
    },
  }

  const legacyAppApiPath = legacyAppApiPaths[application as keyof typeof legacyAppApiPaths]
  if (legacyAppApiPath) {
    proxy[legacyAppApiPath] = {
      ...apiProxy(apiProxyTarget),
      rewrite: rewriteToApi(legacyAppApiPath),
    }
  }

  proxy['/api'] = apiProxy(apiProxyTarget)
  return proxy
}
